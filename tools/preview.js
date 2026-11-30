/* Layout preview.  node tools/preview.js [outdir]
 *
 * Builds static mock pages that pull the LIVE <style> block out of index.html,
 * so every screen can be checked at the kitchen tablet's shape without the app
 * running (index.html needs esm.sh, which won't load headless).
 *
 * Rendered at two sizes deliberately: 1280x800 and 800x500. They are the same
 * SHAPE, and which one a tablet reports depends on its pixel density — so the
 * layout has to hold at both, which is why the CSS keys off aspect ratio and
 * auto-fit columns rather than a pixel breakpoint.
 *
 * The markup here is a stand-in and will drift from the components. It is for
 * judging layout, not for testing behaviour.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] || '/tmp/recipes-preview');
mkdirSync(out, { recursive: true });
const style = readFileSync('index.html', 'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];

const INGS = [
  ['1 tbsp', 'olive oil'], ['1', 'medium onion, diced'], ['2', 'carrots, diced'],
  ['1', 'red pepper, chopped'], ['3 cloves', 'garlic'], ['200g', 'red lentils'],
  ['1 tin', 'chopped tomatoes'], ['5 cups', '(1.2 L) vegan vegetable stock, plus more if needed'],
  ['1 tsp', 'smoked paprika'], ['', 'Salt and black pepper, to taste'],
];
const STEPS = [
  'Soften the vegetables. Heat the oil in a large saucepan over medium heat. Add the onion and carrot and cook until they start to soften. Add the red pepper and garlic and cook for a couple more minutes.',
  'Stir in the paprika and lentils.',
  'Add the tomatoes and stock and bring to a simmer.',
  'Simmer for 25 minutes until the lentils are soft.',
  'Blend until smooth and season to taste.',
];
const rows = '<div class="inglist">' + INGS.map(([q, n]) =>
  `<span class="q">${q}</span><span class="n">${n}</span><button class="addbtn">+ list</button>`).join('\n')
  + '</div>';
const header = (back) => `<header>${back ? '<button class="ghost">&lsaquo; Back</button>' : ''}` +
  `<h1>Recipes</h1><div class="dot on"></div><span class="pill">synced</span>` +
  `${back ? '' : '<button class="ghost">Sync</button>'}</header>`;
const page = (body) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style></head>
<body>${body}</body></html>`;
const app = (inner) => page(`<div id="app">${inner}</div>`);

const card = (title, sub, fav) => `<div class="card rcard"><div class="grow">
  <h3>${title}</h3><div class="meta">${sub}</div></div>
  <button class="star ${fav ? 'on' : ''}">${fav ? '&#9733;' : '&#9734;'}</button></div>`;

const SCREENS = {
  list: app(header(false) + `<div class="searchbar">
    <input type="search" placeholder="Search recipes" value="lentil" />
    <button class="clearq" aria-label="Clear search">&times;</button>
  </div><div class="auto-cols">
    ${card('Tomato and red lentil soup', '10 ingredients &middot; 5 steps &middot; serves 4 &middot; soup, vegan', true)}
    ${card('Dal with spinach', '9 ingredients &middot; 6 steps &middot; serves 4')}
    ${card('Pancakes', '6 ingredients &middot; 4 steps &middot; serves 2')}
  </div><button class="primary fab">+ Recipe</button>`),

  view: app(header(true) + `
  <div class="card">
    <div class="titlerow">
      <h2 style="margin:.1rem 0 .3rem;font-size:1.3rem;line-height:1.25">Tomato and red lentil soup</h2>
      <button class="star on">&#9733;</button>
    </div>
    <div class="meta" style="font-size:.82rem;color:var(--faint)">soup, vegan, batch</div>
    <div class="servings"><span class="slabel">How many does this make?</span>
      <button class="step">&minus;</button><span class="scount">4</span><button class="step">+</button>
      <button>Save</button></div>
    <p class="hint" style="margin:.5rem 0 0">This recipe doesn&rsquo;t say how many it serves &mdash;
      set it once and quantities scale from then on.</p>
  </div>
  <div class="auto-cols">
    <div class="card">
      <div class="row" style="margin-bottom:.3rem"><strong class="grow" style="font-size:.95rem">Ingredients</strong><button>All to list</button></div>
      ${rows}
    </div>
    <div class="card"><strong style="font-size:.95rem">Method</strong>
      <ol class="steps">${STEPS.map((t) => `<li>${t}</li>`).join('')}</ol>
    </div>
  </div>
  <div class="row" style="margin:.8rem 0 2rem">
    <button class="primary grow" style="min-height:3.6rem;font-size:1.05rem">Start cooking</button><button>Edit</button>
  </div>`),

  edit: app(header(true) + `<div class="card">
    <label>Title</label><input value="Tomato and red lentil soup">
    <div class="row"><div class="grow"><label>Serves</label><input value="4"></div>
      <div class="grow"><label>Tags</label><input value="soup, vegan, batch"></div></div>
    <div class="auto-cols" style="margin-top:.2rem">
      <div><label>Ingredients &mdash; one per line</label>
        <textarea rows="9">${INGS.map(([q, n]) => `${q} ${n}`.trim()).join('\n')}</textarea>
        <p class="hint">Parsed: 10 ingredients, 8 with a scalable quantity.</p></div>
      <div><label>Steps &mdash; one per line</label><textarea rows="9">${STEPS.join('\n')}</textarea></div>
    </div>
    <label>Notes</label><textarea rows="2">Freezes well.</textarea>
    <div class="row" style="margin-top:1.1rem"><button class="primary grow">Save</button>
      <button>Cancel</button><button class="danger">Delete</button></div>
  </div>`),

  import: app(header(true) + `<div class="narrow">
    <div class="seg">
      <button aria-pressed="true">Link</button><button>Photo</button>
    </div>
    <div class="card">
      <input placeholder="https://&hellip;" />
      <button class="primary" style="width:100%;margin-top:.6rem">Import</button>
    </div>
    <p class="hint" style="text-align:center">You check it before anything is saved. &middot; <a href="#">settings</a></p>
  </div>`),

  importPhoto: app(header(true) + `<div class="narrow">
    <div class="seg">
      <button>Link</button><button aria-pressed="true">Photo</button>
    </div>
    <div class="card">
      <div class="row">
        <label class="filebtn grow">&#128247; Take a photo</label>
        <label class="filebtn grow">Choose an image</label>
      </div>
    </div>
    <p class="hint" style="text-align:center">You check it before anything is saved. &middot; <a href="#">settings</a></p>
  </div>`),

  diag: app(header(true) + `<div class="diag auto-cols">
    <div class="card"><div class="row" style="margin-bottom:.6rem"><button>Pull now</button><button>Copy share link</button></div>
      <table>${[['relay status', 'online'], ['events seen', '14'], ['recipes', '3'],
        ['foreign (Pantry etc.)', '1'], ['shopping list', '7 items'], ['list writes', '2 (1840 B)'],
        ['total payload', '6120 B across 3 events'], ['client id', 'a41f'], ['storage persisted', 'true']]
        .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table></div>
    <div class="card"><strong style="font-family:var(--sans);font-size:.9rem">Per recipe</strong>
      <table style="margin-top:.4rem">${['Tomato and red lentil soup', 'Dal with spinach', 'Pancakes']
        .map((t, i) => `<tr><td>${t}</td><td class="k">a1b2c3d4 &middot; d=f09f82f0b2a5&hellip; &middot; ${2800 + i * 40} B</td></tr>`).join('')}</table></div>
    <div class="card"><strong style="font-family:var(--sans);font-size:.9rem">Log</strong>
      <div class="log" style="margin-top:.4rem">21:14:02 pulled 14 events from 4 relays
21:14:02 restored 3 recipes from cache, 0 unsent
21:15:41 published a1b2c3d4 (2800 B, 4/4 relays)
21:16:09 Plain flour added to the list</div></div>
  </div>`),

  cook: page(`<div class="cook">
    <div class="cook-top"><button>&#10005; Done</button><span class="count">1 of 5</span><span class="grow"></span>
      <span class="timerpill ringing">2 min &#10005;</span><span class="timerpill">18:42</span></div>
    <div class="progress"><i style="width:20%"></i></div>
    <div class="timer ringing">2 min &mdash; time&rsquo;s up<span class="timersub">2 min &middot; 1 more</span></div>
    <div class="cook-main">
      <div class="cook-body"><p class="cook-step">${STEPS[0]}</p></div>
      <aside class="cook-side"><div class="side-head">Ingredients</div>${rows}</aside>
    </div>
    <div class="cook-tools cook-timerbtn"><button>&#9201; Start 25 min</button></div>
    <div class="cook-tools toggle-ings"><button>Ingredients (10)</button></div>
    <div class="cook-nav"><button class="back">Back</button><button class="primary next">Next</button></div>
  </div>`),
};

for (const [name, html] of Object.entries(SCREENS)) writeFileSync(join(out, `${name}.html`), html);

const chrome = ['google-chrome', 'chromium', 'chromium-browser']
  .find((c) => { try { execFileSync('which', [c], { stdio: 'pipe' }); return true; } catch { return false; } });
if (!chrome) { console.log(`mocks in ${out} — open them at 1280x800`); process.exit(0); }

// Same shape, two densities, plus a phone to prove the stacked path survives.
const SIZES = [['1280x800', 1280, 800], ['800x500', 800, 500], ['phone', 412, 915]];
for (const [label, w, h] of SIZES) {
  for (const name of Object.keys(SCREENS)) {
    const file = join(out, `${name}-${label}.png`);
    execFileSync(chrome, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      `--window-size=${w},${h}`, `--screenshot=${file}`, `file://${join(out, name + '.html')}`],
      { stdio: 'pipe' });
  }
  console.log(`  ${label.padEnd(9)} ${Object.keys(SCREENS).length} screens`);
}
console.log(`\n${out}`);
