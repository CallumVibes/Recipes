/* Cooking mode — the pure parts.
 *
 * No DOM, no imports beyond crdt.js, so the awkward bits (what counts as a
 * step, what counts as a duration) are tested in node rather than discovered
 * mid-recipe with wet hands.
 */
import { normaliseFractions } from './crdt.js';

/* --- grouping steps -------------------------------------------------------
 * Imported recipes carry section headings as their own entries, because
 * schema.org HowToSection puts them there — "For the sauce:" is not a step you
 * perform. Attach each heading to the steps that follow it instead of giving
 * it a screen of its own.
 */
/* Section labels that appear as their own line in pasted and imported
 * recipes. "Method" was turning up as step 1 of 6 on the tablet: a screen
 * telling you to do nothing, which is worse than useless when you're holding
 * a pan.
 *
 * Two kinds, because they want different treatment. A GENERIC heading just
 * announces that the method follows — dropping it entirely is right, and
 * stamping "METHOD" above every step would be noise. A SECTION heading ("For
 * the sauce") says which part of the dish you're on, which is worth carrying.
 */
const GENERIC_HEADINGS = new Set([
  'method', 'methods', 'ingredients', 'instructions', 'instruction',
  'directions', 'direction', 'preparation', 'prep', 'steps', 'step',
  'you will need', "you'll need", 'equipment', 'how to make it', 'what to do',
  'notes', 'note', 'tips', 'tip',
]);

/* Returns 'generic', 'section', or null for an ordinary step. */
export function headingKind(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  const bare = t.replace(/[:.]+$/, '').trim().toLowerCase();
  if (GENERIC_HEADINGS.has(bare)) return 'generic';
  if (t.length > 48) return null;                  // a real step, just terse
  if (t.endsWith(':')) return 'section';
  // "For the sauce" / "To serve" with no trailing punctuation
  if (/^(for|to)\b/i.test(t) && !/[.!?]$/.test(t) && t.split(/\s+/).length <= 6) return 'section';
  return null;
}

export function groupSteps(steps) {
  const out = [];
  let label = '';
  for (const raw of steps || []) {
    const t = String(raw == null ? '' : raw).trim();
    if (!t) continue;
    const kind = headingKind(t);
    if (kind === 'generic') { label = ''; continue; }       // drop it, and any stale section
    if (kind === 'section') { label = t.replace(/:$/, ''); continue; }
    out.push({ text: t, label });
  }
  // A recipe that is nothing but headings is not a recipe; fall back to
  // showing them as steps rather than an empty cooking mode.
  if (!out.length && (steps || []).length) {
    return (steps || []).filter(Boolean).map((t) => ({ text: String(t).trim(), label: '' }));
  }
  return out;
}

/* --- finding a timer in a step -------------------------------------------
 * "Simmer for 25 minutes" should offer a 25 minute timer. Ranges take the
 * LOWER bound — checking the pan early is free, burning it is not.
 */
const UNIT_SECONDS = {
  second: 1, seconds: 1, sec: 1, secs: 1,
  minute: 60, minutes: 60, min: 60, mins: 60,
  hour: 3600, hours: 3600, hr: 3600, hrs: 3600,
};
const NUM = String.raw`\d+(?:\.\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+`;
const RANGE_SEP = String.raw`\s*(?:-|–|—|to|or)\s*`;
const UNITS = Object.keys(UNIT_SECONDS).sort((a, b) => b.length - a.length).join('|');
const DURATION = new RegExp(
  String.raw`(${NUM})(?:${RANGE_SEP}(?:${NUM}))?\s*(${UNITS})\b`, 'i');
// "half an hour", "an hour", "a minute"
const WORDY = [
  [/\bhalf an hour\b/i, 1800],
  [/\bquarter of an hour\b/i, 900],
  [/\ban hour and a half\b/i, 5400],
  [/\ban hour\b/i, 3600],
  [/\ba minute\b/i, 60],
];

const toNumber = (s) => {
  const t = normaliseFractions(s);
  let m = t.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  m = t.match(/^(\d+)\/(\d+)$/);
  if (m) return Number(m[1]) / Number(m[2]);
  return Number(t);
};

/* Returns seconds, or null when the step has no time in it. */
export function parseStepDuration(text) {
  const s = normaliseFractions(text);
  if (!s) return null;
  const m = s.match(DURATION);
  if (m) {
    const n = toNumber(m[1]);
    const unit = UNIT_SECONDS[m[2].toLowerCase()];
    if (!isFinite(n) || !unit || n <= 0) return null;
    const secs = Math.round(n * unit);
    // A timer longer than six hours is a prove-overnight instruction, not
    // something to stand over.
    return secs > 6 * 3600 ? null : secs;
  }
  for (const [re, secs] of WORDY) if (re.test(s)) return secs;
  return null;
}

export function formatClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/* A short human label for the button: "25 min", "1 hr 30 min". */
export function durationLabel(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  if (h && m) return `${h} hr ${m} min`;
  if (h) return `${h} hr`;
  if (s < 60) return `${s} sec`;
  return `${m} min`;
}

/* --- timers ---------------------------------------------------------------
 * A kitchen runs more than one clock: the oven and the pan at the same time.
 * The list is kept raw — a label and a wall-clock target — and turned into
 * something displayable here, so the countdown is a pure function of the
 * time you ask about and can be tested without waiting for it.
 *
 * Counting against a target rather than accumulating ticks means a throttled
 * background tab cannot make a 25 minute timer run long. */
export function timerRows(timers, nowMs) {
  return (timers || []).map((t) => {
    const left = Math.max(0, Math.round((t.endsAt - nowMs) / 1000));
    return { id: t.id, label: t.label || '', left, ringing: t.endsAt <= nowMs };
  }).sort((a, b) => a.left - b.left || String(a.id).localeCompare(String(b.id)));
}

/* Two timers of the same length on the same recipe are indistinguishable by
 * duration alone, which is exactly when you most need to know which is which. */
export function timerLabelFor(seconds, stepIndex, existing) {
  const base = durationLabel(seconds);
  const clash = (existing || []).some((t) => (t.label || '').startsWith(base));
  return clash && stepIndex != null ? `${base} \u00b7 step ${stepIndex + 1}` : base;
}
