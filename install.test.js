import { installAdvice, isInAppBrowser, manualSteps, appleish } from './install.js';

let pass = 0, fail = 0;
const section = (s) => console.log(`\n${s}`);
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; } else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
};

const CHROME = 'Mozilla/5.0 (Linux; Android 11) Chrome/120 Mobile Safari/537.36';
const WHATSAPP = CHROME + ' WhatsApp/2.24';
const FB = 'Mozilla/5.0 (Linux; Android 11) [FB_IAB/FB4A;FBAV/450.0;]';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Mobile Safari';

section('spotting a browser inside another app');
{
  ok('whatsapp', isInAppBrowser(WHATSAPP));
  ok('facebook', isInAppBrowser(FB));
  ok('ordinary chrome is not one', !isInAppBrowser(CHROME));
  ok('nor is safari', !isInAppBrowser(IPHONE));
  ok('no user agent at all does not throw', isInAppBrowser(undefined) === false);
}

section('what to say about installing');
{
  ok('already installed, say nothing',
    installAdvice({ standalone: true, canPrompt: true, joined: true, ua: CHROME }) === 'none');
  ok('a prompt beats everything else',
    installAdvice({ standalone: false, canPrompt: true, ua: CHROME }) === 'prompt');
  ok('even in an in-app browser that somehow offers one',
    installAdvice({ standalone: false, canPrompt: true, ua: WHATSAPP }) === 'prompt');

  // The case this exists for: they followed a link into WhatsApp's webview.
  ok('no prompt, in an in-app browser: explain',
    installAdvice({ standalone: false, canPrompt: false, ua: WHATSAPP }) === 'manual');
  ok('no prompt, but they just joined: explain',
    installAdvice({ standalone: false, canPrompt: false, ua: IPHONE, joined: true }) === 'manual');

  // Don't nag someone who has been using it in a browser tab for weeks and
  // whose browser has no prompt to offer.
  ok('an ordinary visit with no prompt says nothing',
    installAdvice({ standalone: false, canPrompt: false, ua: CHROME }) === 'none');
  ok('dismissed means dismissed',
    installAdvice({ standalone: false, canPrompt: true, joined: true, dismissed: true }) === 'none');
  ok('called with nothing at all does not throw', installAdvice() === 'none');
}

section('the manual steps name the right menu');
{
  ok('ios says Share', /Share/.test(manualSteps(IPHONE)));
  ok('an in-app browser is told to leave it first', /Open in browser/.test(manualSteps(WHATSAPP)));
  ok('chrome just says the menu', manualSteps(CHROME) === 'Browser menu → Add to Home screen');
}


section('the gate always has a way out');
{
  // The gate forces the question on everyone who has not installed, so the
  // one thing that must hold is that nobody can be stuck behind it.
  const browsers = [CHROME, WHATSAPP, FB, IPHONE, '', undefined];
  for (const ua of browsers) {
    for (const canPrompt of [true, false]) {
      const advice = installAdvice({ standalone: false, canPrompt, ua, joined: true });
      ok(`${canPrompt ? 'prompt' : 'no prompt'} on ${String(ua).slice(0, 18) || '(no ua)'} gets a usable gate`,
        advice === 'prompt' || advice === 'manual', advice);
      ok('  and skipping always closes it',
        installAdvice({ standalone: false, canPrompt, ua, joined: true, dismissed: true }) === 'none');
    }
  }
  ok('an installed app never sees the gate, whatever else is true',
    browsers.every((ua) => [true, false].every((canPrompt) =>
      installAdvice({ standalone: true, canPrompt, ua, joined: true }) === 'none')));
}


section('iOS, where installing does not carry the key');
{
  ok('an iphone is apple-ish', appleish(IPHONE));
  ok('an ipad on iOS 12 too', appleish('Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X)'));
  ok('android is not', !appleish(CHROME));
  ok('a desktop mac is not, since it has no home screen to add to',
    !appleish('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605'));
  ok('no user agent does not throw', appleish(undefined) === false);

  // iOS never fires beforeinstallprompt, so it must always land on the
  // manual branch — the one that hands the link back.
  ok('an iphone always gets the manual route',
    installAdvice({ standalone: false, canPrompt: false, ua: IPHONE, joined: true }) === 'manual');
  ok('and is told to use the Share sheet', manualSteps(IPHONE) === 'Share → Add to Home Screen');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
