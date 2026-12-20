/* Joining a household, and staying joined.
 *
 * The share link carries the key in the fragment. boot() saves it and strips
 * it from the address bar, so in an ordinary browser the key is in IndexedDB
 * and installing the PWA afterwards keeps it — same origin, same storage.
 *
 * The case that breaks is a link opened inside another app. WhatsApp, Signal
 * and the rest open links in their own webview, which has storage of its own
 * and usually cannot install anything. The key is adopted in a container the
 * real browser cannot see, and when the person later opens the app properly
 * they land on the setup screen with an empty cookbook and no idea why.
 *
 * Nothing can move them to the real browser for them. What it can do is
 * notice, say so, and hand them back the link with the key still in it so
 * that pasting it into the browser finishes the job.
 */

// Webviews that announce themselves. The list is not exhaustive and is not
// relied on: a missing install prompt is the real signal, and this only makes
// the wording more specific when we happen to recognise the app.
const IN_APP = /\b(FBAN|FBAV|FB_IAB|Instagram|Line|Twitter|WhatsApp|Snapchat|TikTok|Pinterest|LinkedInApp|GSA)\b/i;

export function isInAppBrowser(ua) {
  return IN_APP.test(String(ua || ''));
}

/* What to tell someone about getting this onto their home screen.
 *
 *   'none'    already installed, or nothing useful to say yet
 *   'prompt'  the browser offered us an install prompt: one tap
 *   'manual'  no prompt available — explain, and give the link back
 */
export function installAdvice({ standalone, canPrompt, ua, joined, dismissed } = {}) {
  if (standalone) return 'none';
  if (dismissed) return 'none';
  if (canPrompt) return 'prompt';
  // Without a prompt there is only advice worth giving to someone who has
  // just joined, or who is plainly in the wrong browser for it.
  if (joined || isInAppBrowser(ua)) return 'manual';
  return 'none';
}

/* iOS never fires beforeinstallprompt, and the steps differ enough that
 * naming the right menu is the difference between someone doing it and not. */
export function manualSteps(ua) {
  const s = String(ua || '');
  if (/iPhone|iPad|iPod/i.test(s)) return 'Share → Add to Home Screen';
  if (isInAppBrowser(s)) return 'Open in browser → menu → Add to Home screen';
  return 'Browser menu → Add to Home screen';
}

/* iOS gives a home-screen web app storage of its own, separate from Safari's
 * — by design, and unchanged for years. So "add to home screen" does not
 * carry the key across the way it does everywhere else: the installed app
 * starts empty and has to be given the link again. Worth saying out loud on
 * the gate, because otherwise it looks like the share link simply failed. */
export function appleish(ua) {
  return /iPhone|iPad|iPod/i.test(String(ua || ''))
    // iPadOS reports itself as a Mac, and a Mac with a touchscreen is an iPad.
    || (/Macintosh/i.test(String(ua || '')) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
}
