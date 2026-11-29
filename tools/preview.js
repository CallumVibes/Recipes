/* Layout preview.  node tools/preview.js [outdir]
 *
 * Builds static mock pages that pull the LIVE <style> block out of index.html,
 * so the CSS can be checked at the kitchen tablet's 1280x800 without the app
 * running (index.html needs esm.sh, which the mocks don't). Markup here is a
 * stand-in and will drift from the components — it is for judging layout, not
 * for testing behaviour.
 *
 * Writes cook.html and view.html, then screenshots them if a Chrome is found.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const out = process.argv[2] || '/tmp/recipes-preview';
mkdirSync(out, { recursive: true });
const style = readFileSync('index.html', 'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];

const INGS = [
  ['1 tbsp', 'olive oil'], ['1', 'medium onion, diced'], ['2', 'carrots, diced'],
  ['1', 'red pepper, chopped'], ['3 cloves', 'garlic'], ['200g', 'red lentils'],
  ['1 tin', 'chopped tomatoes'], ['1.2l', 'vegetable stock'], ['1 tsp', 'smoked paprika'],
  ['', 'Salt and pepper'],
];
const STEPS = [
  'Soften the vegetables. Heat the oil in a large saucepan over medium heat. Add the onion and carrot and cook until they start to soften. Add the red pepper and garlic and cook for a couple more minutes.',
  'Stir in the paprika and lentils.',
  'Add the tomatoes and stock and bring to a simmer.',
  'Simmer for 25 minutes until the lentils are soft.',
];
const rows = INGS.map(([q, n]) =>
  `<div class="ing"><span class="q">${q}</span><span class="n">${n}</span><button>+ list</button></div>`).join('\n');
const page = (bodyHtml) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style></head>
<body>${bodyHtml}</body></html>`;

writeFileSync(join(out, 'cook.html'), page(`
<div class="cook">
  <div class="cook-top"><button>&#10005; Done</button><span class="count">2 of 6</span><span class="grow"></span></div>
  <div class="progress"><i style="width:33%"></i></div>
  <div class="cook-main">
    <div class="cook-body"><p class="cook-step">${STEPS[0]}</p></div>
    <aside class="cook-side"><div class="side-head">Ingredients</div>${rows}</aside>
  </div>
  <div class="cook-tools cook-timerbtn"><button>&#9201; Start 25 min</button></div>
  <div class="cook-tools toggle-ings"><button>Ingredients (10)</button></div>
  <div class="cook-nav"><button class="back">Back</button><button class="primary next">Next</button></div>
</div>`));

writeFileSync(join(out, 'view.html'), page(`
<div id="app">
<header><button class="ghost">&lsaquo; Back</button><h1>Recipes</h1><div class="dot on"></div><span class="pill">synced</span></header>
<div class="card">
  <h2 style="margin:.1rem 0 .3rem;font-size:1.3rem;line-height:1.25">Tomato and red lentil soup</h2>
  <div class="meta" style="font-size:.82rem;color:var(--faint)">serves 4 &middot; soup, vegan, batch</div>
  <div class="row" style="margin-top:.9rem;align-items:center"><span style="font-size:.82rem;color:var(--soft)">Scale</span>
    <div class="scaler"><button>&frac12;&times;</button><button aria-pressed="true">1&times;</button><button>2&times;</button><button>3&times;</button></div>
  </div>
</div>
<div class="view-cols">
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
</div>
</div>`));

console.log(`mocks: ${out}/cook.html, ${out}/view.html`);

const chrome = ['google-chrome', 'chromium', 'chromium-browser']
  .find((c) => { try { execFileSync('which', [c], { stdio: 'pipe' }); return true; } catch { return false; } });
if (!chrome) { console.log('no chrome found — open the files in a browser at 1280x800'); process.exit(0); }

// The kitchen tablet, both ways up, plus a phone for the portrait path.
for (const [name, w, h] of [['cook-landscape', 1280, 800], ['view-landscape', 1280, 800],
                            ['cook-portrait', 800, 1280], ['view-portrait', 800, 1280],
                            ['cook-phone', 412, 915]]) {
  const src = name.startsWith('cook') ? 'cook.html' : 'view.html';
  execFileSync(chrome, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    `--window-size=${w},${h}`, `--screenshot=${join(out, name + '.png')}`,
    `file://${join(process.cwd(), out, src).replace(process.cwd() + '/' + out, join(out))}`],
    { stdio: 'pipe' });
  console.log(`  ${name}.png  ${w}x${h}`);
}
