/*
 * A very small browser driver, over the Chrome DevTools Protocol.
 *
 * Pantry's browser tests use Playwright. This repo cannot install it — the
 * workspace has no package registry — but Chrome itself is here, and Node 22
 * has a WebSocket built in, so the few things these tests need are a couple
 * of hundred lines rather than a dependency. CI gets the same: a browser it
 * already has, and nothing to download.
 *
 * Only what the offline tests actually use: a page, evaluate, navigate,
 * waiting for a condition, and pulling the network out from under it.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* find(Boolean) was here, which picks the first element whether or not it
 * exists — so a machine without that exact path failed with ENOENT rather
 * than trying the next one. */
export const CHROME = process.env.CHROME
  || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => existsSync(p));

export async function launch() {
  if (!CHROME) throw new Error('no Chrome found; set CHROME to its path');
  const dir = mkdtempSync(join(tmpdir(), 'cdp-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`,
    '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('chrome did not report a debugging port')), 20000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/ws:\/\/\S+/);
      if (m) { clearTimeout(t); res(m[0]); }
    });
    proc.on('exit', (c) => { clearTimeout(t); rej(new Error(`chrome exited (${c}): ${buf.slice(-400)}`)); });
  });

  const conn = await connect(wsUrl);
  return {
    conn,
    newPage: (opts) => newPage(conn, opts),
    close: async () => {
      try { conn.ws.close(); } catch {}
      proc.kill('SIGKILL');
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) {
      const { res, rej } = waiting.get(msg.id); waiting.delete(msg.id);
      msg.error ? rej(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data || '')})`)) : res(msg.result);
    }
    for (const fn of listeners) fn(msg);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const n = ++id;
    waiting.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    setTimeout(() => { if (waiting.has(n)) { waiting.delete(n); rej(new Error(`${method} timed out`)); } }, 30000);
  });
  return new Promise((res, rej) => {
    ws.addEventListener('open', () => res({ ws, send, listeners }));
    ws.addEventListener('error', () => rej(new Error('could not connect to chrome')));
  });
}

async function newPage(conn, { } = {}) {
  // Its own browser context: separate storage, like a different phone.
  const { browserContextId } = await conn.send('Target.createBrowserContext', { disposeOnDetach: false });
  const { targetId } = await conn.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (m, p) => conn.send(m, p, sessionId);
  await call('Page.enable'); await call('Runtime.enable'); await call('Network.enable');

  const errors = [];
  conn.listeners.add((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description
        || msg.params.exceptionDetails?.text || 'error');
    }
  });

  const page = {
    errors,
    call,
    async goto(url) {
      await call('Page.navigate', { url });
      // Navigation only; readiness is a condition the caller waits for.
      await page.waitFor('the document to parse',
        () => document.readyState === 'interactive' || document.readyState === 'complete');
    },
    async evaluate(fn, arg) {
      const r = await call('Runtime.evaluate', {
        expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`,
        awaitPromise: true, returnByValue: true,
      });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result.value;
    },
    /* Wait for a condition, never for a duration — a fixed sleep passes on a
     * quiet machine and fails on a busy one. Borrowed from Pantry's helpers,
     * which learned it the hard way. */
    async waitFor(label, fn, { timeout = 20000, every = 150, arg = null } = {}) {
      const deadline = Date.now() + timeout;
      let last;
      for (;;) {
        try { if (await page.evaluate(fn, arg)) return; } catch (e) { last = e; }
        if (Date.now() > deadline) {
          throw new Error(`timed out after ${timeout}ms waiting for ${label}`
            + (last ? ` (last: ${String(last.message).split('\n')[0]})` : ''));
        }
        await new Promise((r) => setTimeout(r, every));
      }
    },
    /* A picture of the page, for looking at a screen rather than asserting
     * about it. Returns base64 PNG. */
    async screenshot() {
      const r = await call('Page.captureScreenshot', { format: 'png' });
      return r.data;
    },
    async setViewport(width, height) {
      await call('Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 2, mobile: true });
    },
    text: (sel) => page.evaluate((s) => document.querySelector(s)?.textContent ?? null, sel),
    /* Real typing. Setting .value and dispatching an event looks right and
     * is not: a controlled Preact input re-renders from its own state and
     * throws the value away. Input.insertText goes in as keystrokes do. */
    async type(selector, value) {
      const ok = await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        el.focus(); el.select?.();
        return true;
      }, selector);
      if (!ok) throw new Error(`nothing to type into: ${selector}`);
      await call('Input.insertText', { text: value });
    },
    click: (selector) => page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing to click: ${s}`);
      el.click(); return true;
    }, selector),
    /* Page-level only. The service worker is a separate target and keeps its
     * own network, so the tests pull the plug at the server as well — that is
     * what actually takes the modules and the shell away. */
    setOffline: (offline) => call('Network.emulateNetworkConditions', {
      offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    }),
    close: async () => {
      await conn.send('Target.closeTarget', { targetId }).catch(() => {});
      await conn.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    },
  };
  return page;
}
