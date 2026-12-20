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
/* Three shopping-list states across the rows, so the mark, the dimmed name
 * and the ordinary button can be compared in one glance. */
const SHOP_STATE = ['none', 'listed', 'none', 'ticked', 'listed'];
const rows = '<div class="inglist">' + INGS.map(([q, n], i) => {
  const st = SHOP_STATE[i % SHOP_STATE.length];
  const cell = st === 'listed' ? '<button class="addbtn listed">on list</button>'
    : st === 'ticked' ? '<button class="addbtn got">&#10003; got it</button>'
    : '<button class="addbtn">+ list</button>';
  return `<span class="q">${q}</span><span class="n${st === 'listed' ? ' onlist' : ''}">${n}</span>${cell}`;
}).join('\n') + '</div>';
/* Mirrors Header() in index.html. The fixture is hand-written, so it can drift
 * from the real markup and show a header the app no longer has — it did once.
 * Change this whenever Header() changes; check-app pins the real one. */
const header = (back, state = 'on') => `<header>${back ? '<button class="ghost">&lsaquo; Back</button>' : ''}` +
  `<button class="h1btn"><h1>Recipes</h1><span class="caret">&#9662;</span></button>` +
  `${back ? '' : '<a class="pantrylink" href="#">Pantry<span class="go">&#8599;</span></a>'}` +
  `${back ? '' : '<span class="rcount">24 recipes</span>'}` +
  `<div class="hspacer"></div>` +
  `<button class="statusbtn"><span class="dot ${state}"></span>` +
  `${state === 'on' ? '' : `<span class="statusword">${state === 'pending' ? 'syncing' : 'offline'}</span>`}` +
  `</button></header>`;
const page = (body) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style>
<style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head>
<body>${body}</body></html>`;
const app = (inner) => page(`<div id="app">${inner}</div>`);

const PIC = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAsICAoIBwsKCQoNDAsNERwSEQ8PESIZGhQcKSQrKigkJyctMkA3LTA9MCcnOEw5PUNFSElIKzZPVU5GVEBHSEX/2wBDAQwNDREPESESEiFFLicuRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUX/wAARCAEWAUADASIAAhEBAxEB/8QAGwAAAgMBAQEAAAAAAAAAAAAAAAECAwQFBgf/xABEEAABBAECAwQFCQYDCQEBAAABAAIDEQQSIQUxQRMUIlEyYXGBkQYVM0JSkqGx0SMkNILB4UNVciU1U2Jjg5Pw8URF/8QAGQEBAQEBAQEAAAAAAAAAAAAAAAECAwQF/8QAJBEBAQABAwQCAwEBAAAAAAAAAAERAjGRAxIhURNhIjJBUqH/2gAMAwEAAhEDEQA/ALhjwE7CI+0BI4kRPoR+4rV3KA/4YR3KHo1Ms4jN3RgGzPg4/qjuo6doPUJD+q1d0jQcNnQlMmIyd2O1GYf9xyfdJP8AjT+6U/otXcxWzyPel3Ij/Fd8U8GGYYsgH8TkD/uf2SME3TLyB/MP0Wrub+kz/in3WXpM74qePRhjEEx//bP95v6KXYSgfx83xatIxZ+s7vimMaYCu2KYnqcLhi7HIJ2z5a9jVHssrn84SfBq3d1l/wCKfwR3WavpPy/RPx9ThO37/wCsPZZf+YS7/wDK1HZZv+YS/cb+i3d1mr6T8B+iO7T16bfgP0T8fU4h2/d5rB2GceXEJPuNT7DPH/8ARf8AcatvdZ/tt+6E+6zfaZ90J49TiHb93mucYs+6+cZP/EEdjxD/ADF//iC6IxZx9Zn3Al3Sbf6Lfn4An4/5nETt+7zWAwcR6cSef+0EHG4ldfObv/EF0O6S/wDS+4EHDl/6X3E/H/M4h2fd5rn904mbvibx/wBsJDD4pf8AvJw9rF0e5zb/AEX3ExizdTH7mq5nqcROz7vNc3uXEyd+KOr1MR3LiP8Amj/uLp92lHLR91Pu83mz7qZnqcQ+Oe7zXMbg8SI34o8fyKDsDil7cTefcur3eb/kPuR3ebyj+6r3T1OIfHPd5rk9y4sDtxF5Hmn3bjFf7xcV1e7znrH9xHd8gdYh/Ir3T1OIz8U93muc3B4kefFJB7lP5r4id/nZ59xW7u8/nH9z+6kIsgcjH93+6vf9TiJ8M93mua7hPEzy4o8/eCQ4TxQ7HijgB63Lqacn/pH+X+6mG5B5iL4H9Vfk+pxE+GffNcj5n4n/AJm74uUHcK4sz0eIPd7CV3hDP9mL4H9VIQzc6Z8D+qvyfU4T4NPu8vNT8G4pOzTLlGRt3TiVlf8AJnM0GjE43fkV6/sJPss/H9U+xk+w34lTV1O6YxGtPTmi5lvL53kYk+HL2UzCxwVQbv4ja+iZHD2ZTNE8DHjp4jsvJ8c4G/hzO3a64XOqjzb6l5rpezTry4rx5JEbbm0CiOXNRDeYBpZbfR00IXZ5jQgJoBNJNAIQmopITQgEITQJCaEAhFJoCkUmhAIQhAIQhAUkmhAIQhAkJoQKkJoQJMIQgm11K0OtZ1IGkGhCra/zVl2qyFxvlSzVwV5+y9p/Fdlc35QM18Dyh5NB+BClWbvnh9KvJQNk1+SbhuSenRIct9lzeh9HTSTXV5zCEIQNCEKKoZI52bIwSW1oFs08veqsnOaImmB41OdpBI6+pOEA8RyDW7QN1mZpbgx0W6nSkNJaDRJQdEStDgxx/aabLVXiyufA5z3tkIJ3a0j8FTKZBxIAt1N7IhtedbqzEa6PA8QIfTjyooLceR0jXFxvfbb1KEcznZ00Tj4WgFopSxHOdCS4km+ZNqEe+fOC1oIaKcOe6AZkl2PLNqsNNDw/3UJ8qSLHic3d0h5ltfgljx6+GvZj3ZJDdYpGTCAcRri7w+HQ2iDy530QaDN++Nh1VYutPP32qYMqSQ5AOn9lyJFb2easoDiVkt3joCjZVAYI4MwyF0YOwcQdh/8ASgvdO5uKyTtGW4+kQa9wU3yluRFFq3cLI08/xWSbs+5YjTKALGk0adS0PDBxOM+LWWHptW6CcmQ3s5DG9upmx1A0FTk5Esbcfs3tJfzNc/YFXLCXNzNdsDninfaCnO1ofhu0tc6w0PIO3LkgvM/752OrkLI0/wBVTFlOdiSzCRkgaNiGkb/+0psY8cSkea0lgA39iohaZcPLa53Z/tDZAAoCkFgyJXYsT9TGveSDqGyvMp702LVXh1EaefvWWRre44zmuIAc1w3on2q94PznH5aCgunc5kEjm+kGkja1VhzSTB/aiiDsNNV+qumoQSEkUGnn7Fj4W0NEoAo2LG9dfP3oN6EIQJCaECTQhAlgOdKZHxMY0zGQtYyjTWj6zj5ddvYugsOZG+w6LJkB1gujEob4fIXyQX4c75onOfWzy0OAIDgOoBWtrlgwO00ymRxIL/AHSB5AocyPXa1gojSDYWXijO04Xlt84nfkrWuTmb2mPI37TCPwVR8td5qADepqlJwIJHkqxYN/muT0vpSYSTXRwNNJNAJpJoMsLh33Ibpa12245uVcuK2KKCNslESagXefuU8Yk5uV5AgWpZhAfj70e02HmgJYnHJL9JLTGWu5f/UsMu+bwTd0fatT6EbiboA8lRg/wjKBANkWb6oDDbpgrSWnUb2pQiI+cJqBFDc2d/ctdLNDG5udkO0U11eK+aA4cQcSwdtRr1BSysd08kBaQBG/Ub5+5XRRNiZpYKHNTUVlAHzkXB4vs929aVGLKX4mW4t+u4gEK1pPzu4A/wCEL+Kqxfoczm23E3X4qhygDh2OPDuQL6BXTH/aUAonwuOw5KqRg+bom6wACKOk78+anKL4jA6xrDSKIO92gqex2rPDGEl1Ebc0Samw4QLKp4tvVOe2jOLGafCDqs7lMjs4cJoAAJGz96680RYB/tXZ1Hs7I81GJ7ZMfLsUAXAkN35K49oM4HRcZZWoDl71RAXVm6ujjzHqQRc0ScOgDX6W2KJFGvcuiKO469Vy3jXwiK+QcKPvK6gFdb9ZQJ7Q5jmkkAgixzWXA0kPcBOCavtRXnyWxJA0IQgSEIQCE0IEudNGZ857C2GPYFpdBrL9tzfLbkuiqMiPJffYZDYhW1x6t/igpwHeKaMNYWsIHaMj0Bx6ivUtqy4kUsbn9tqc8gftDJqB9g6fBakDCsab2KrTBRHzTKZoypWfZe4fiqT5UFs4s3RxbKHQSu/NYy7T61zeibPpCaSa6OATSTQNCAmgyYh1ZWWdtnhvwRmkCfFFWTJt5p4u8+QSGinVsOavfEyRzHOG7DbT5ICb6CT/AEn8lVw8Vgw7V4f6rQQHAgiwdiEMjbG3SxoaPIKKax4n8dl7ACwtqzY8T48vJc4U15BaQg0oQhBHs29p2mka6q/UsUAjEOYbcfE7VYo+5b1z4HVDm16Qc7p6kEZD/suFwO4ILfxV0wd85Y7/AKukj81LDY2bAiD220i6JUpoHSZsMlAsYDZJ6qjO5rp8jNhvctAbfIBW5MMnZY0cVnS9ocQByHVXsgbHPJKCS6SrB5BWqAWTFH7xlA7+MfDda1lxXOORktc4kNdtfvQSzQxuL4tQaCPQ5hXQvEkTHi6cAd1m4mT3QgML7cBQNLRjCseMAg00bhBYhNCISaEKgpCaSASTQgSzS96fkhsLmsiDLLizVbr5c/JalhzIoDkRyZJtoY5obTjvYN7IL4o52uJmma8VsBHp/qrlycEYbMqCKCcGeNjg9tOt+3M2usgEIQiPAfKBujjmV63A/EBc80RdLtfKiPTxl5+0xp/BcY7DmsXd307PoyYSTC24mhCEDTSTUVkwmOY6fU0jVIXCxVhbEk0AmEk0AhCEDSTSQCKFVQpNCCLWNY0NaKA5AKSEIGhCECVMWMIp5ZdVmQ8q5K9CAItAQmgEITRAhNCBITQqIoTQgFj4jHHJE0TTzQsv/CJGr20FsVGZOYImuEzYi5waC5hdfqoKDDjPxseaGOCaZwkfp06NI5Hc+EeS6lLBHkulmiEmQyQBwIHdnjf1E8l0VQqQmhEeO+V7dOdC/wA4/wAivP6hVlen+WTKOI//AFN/JeXIBWLu76Nn0dNIJrbiaEIUUmyMcwuB8I6pdvGIu0LqZ5lZm0cKQg879yWVYx8UX9dvqtUbmuDmhw5EWFATsMRkvwjrSsdsDSy7uw30SXHY2bUF5la0NJunctkPnjjmZE409/o7c1VICRANJqxddFGRrvnONwNDRWxFnmg0ySNjYXu5BBka3Tz8XJQyPoXb161VI7w4xFGyOSDR2re17PfVVphwJNDkqiCctpvk3koRtPa5BI3N0TaC3HyI8mPXHdXW4pTLgHBtGz6lm4cC3F0lwdTiNiCFYf4wctmILGytdrq/Bz2SE7DD2u+lVxG5MjoQaulEWcJ1Hqd+vNBbNkMhaxzgaeQBXrVxOlpJ6C1hymOd3NzWFwY8E10C2u9E9dkFZnAgdLpdpF2OqnFIJYmvbdOFi1ke4ScNJcaHmBfVaoXB8MbgbtoN+aAZIHh1A+E1SUGQ3IjL2BwANUVTHqEeSG05wJoD8lPBa5uFGHinUb2rqUFskoiaHOB38kdu3tGs3twBUZ7EQrmTW5pVEATY5o1pHWv/AKtyTDFvlsQhCw2jrGjVvSNY06uii0fs3ABBFw0dkRJzg0WU1XI3UxpuiFaigBQmEQa2SZwa2J2sOc6gDy/qrAFnz2xnFc6V4Y1hDw4t1UQdtuu/RVFrp4mOa10rWuf6ILt3exSXHc2NzHundOHyuaZJn45HhHJo+yP7rs80CQmhEec+WMerCx3/AGZa+I/svIL2/wAqmauD39mRp/NeJ025Z1bu3T2fRU0k1XM0HkfYhJ/oO9hQZ4i0YVn0b6j1oyX/ALPHAa0Oc8BocOqXhGAbvTe2+/NTyCWyYjQGkF3Vt+XJUaX7g1zpZmt0YZ7RpBveud2tLqLTfKllJAwiRqBPPVsoLHHQ2FvO9lFzNXE2k6abHY33v2JyAmSADTp2O/M+xRquKXQNx8/JBblGoHc99tlCYU2EmwWkdL8lZklwhOkkH1KEht0ANaib5+xBKj3wGjWnn0Siae0ncRQ5CzseaZaTktJ9EDz6qMLfHkes/qgXDmacRtlpcSSS02Dureyd3ntL8Omqvqq+HgtxGhxtwc4E1V7rUgzQinzkHYmz5jmosJ7gSHG99+vNShaWyZAJ3Jv81GMgYPhrc1dc90EcppnixtLXEOeLI+qPNbH+g72FY8wExY2ggHWKNbLafRPsQYSA/hThqLb2sDfmtsddkyuWkVtXRYnkP4ZKXk6T5CiN1rxzqx4yPsjp6kFUDSO33sOJ2BtS4e1ww26w4FxJId03UIi2J2SQ3SG7mvepcLeZMFjnc7P5oLMnSMfxMDxtbSVW8Oc+Ata+qFgHYe1W5BrH1XWmjdWq3S6Gwk0XO8zR/DZb07MXdqQhCw2rZ6LrPwSI/YnTW/Wtk4xWsXaQ+hNboB19kKVoVbhcP6qxvIIGqc3sxiSumDjG0ajp57cq9dq9Qlbrie3SH2CNLuR9SqOY+GeVhZLFnvjds5hljFjyNbrqDkNq9XkuK+Nscr45MTHYWMD7dlOAI35fBdbGeJcWKQN0h7A4DysILUk0IjlfKJmrgmR/y6XfivCM3cvoPG26+DZY/wCmSvAxt5rOp36T6AmophVyNKU1E8jnRTCjKSIXkGjSClp/cm+Kj5891Kejk4p7UNNmmkelyUXWcNhdR3G6nkBxycZwbqDSSSKtBfIaY4+orK41gAnr7+q0TfQv9hVBaZMNgsWd9ygskJY6BrQKuuVqAa0cTLtY1GOtN7qcxHaRc+e1GrUNQHEq0Gyz0r26dEFuVXYO1AEes0oSsa6SBzjof0/RSzCBAbaDuNilN6UPo7H2XyQNzLy2uvlvV/8Au6UdasimEOs9efsQWA5jTq3AuqRHQdkbmt7Pr3QLh7XNxGh7S02TRFGrWtY+GV3JoBuiRubPPqtaCiJmmSZx0249OaXZ6cN7ed+qgnEalmHUG7+Khjj91eGgXfnzQV5T4xj4z3NDwHAgknb1reT4bHkseS8jGiJf2RsX/wCi1sPI0isJPa8Lk7Szd/mtWN/CxcvQHL2LPo7PAkEtAHpV1fsWjG2xYvFq8A380EIj+8TAAV1I81HhBBw6B2Djt5KcLgciYACxz2UOEb4rjY9M8kRon/hjVbUd+SocD2ETgdgN6F3utmkOZpcLB5hUzRhpj0GNlWBqF/Bb03+MWf1chCFhtWwHW+0MIMZrbmmweN297qMYBa6r95QSFiKxd+tTZ6Is2aUG/QkEWRzVjfRHsQNCEIISQxy12kbH1y1NBpSTQiEhCFRm4i3Xw7Jb5xO/JfPAPI0vpGQNWNKPNjh+C+cdVnU7dJ71MJJquRqvJvu7y1xaa5hWKMrTJE5rSASNrQV+HukWsEjyb1SyBfEsTbkHdETMLIIWk7ggc+qc7f8AaGM6roH3INJF7FU5RLYfDY3Ho81cqMs1D03NCxaKUtdtj2TY81Fmn5zl8LtXZgE6tq9iska3tYS5wBbyHmk2EDPfNYss01e/RA8w/u55cxzSnIEsBJrxeankuLItTQCQRzRIwPfG7e2m+SIQ/jOfJvK+aIq1Tluq7rfle/JAY7vZfXhDav1qEF9pk8+fL4op8OLnYgdIbeSb+K1LJw2N8eLT2lpLidJFELWgpia0SSkHxHmAFU0Okw5PSJcdg7mpxH9vMAb3UG74cmom7IO+/REQy2l2HA1xYwam6g/ax5Lf0XPy6dhQb/WG4PqXQRWEf7vyDVXdj4LRhu14kRAPojmq2HtMSUBo3JFEXft81djX3aPUADXJtUECjN5cgo2ArMZ+ovAAppoEGwVWwsblOFeN3PYqWGKY4BwcNR3CI0t5BZs3cR7A0STYugFobyVGY9zGM0hp8XUA/C1rTuzq2aKSUkLLSlo/bOTj31+oqTQe0dY26JRj0rNoBrQIiDyTj9AKLK7Fymz0AgaEIQCEIRAhCFRF4tjh5gr5uW0T6l9JPIr5zKKkdXmVjU7dL+vbppBNacjCm0KAVgRVWUAWMBNeIVte6hKSc2JvaAACywOq+fTqp5TXPjAaaIKpyPDxDGcXNDaLaJG53pEalTlO0xD/AFDpauVOSGmMa7IBuhzKKJWudNCWl1DmQhoIzXGti3nR9SUoL54aa6rsnyTAJzSacAG8+hQSyiBCdXn5qrIaXOx2mue97qzLBMBAaXGxsAlMAJIBX1uZ6IH4u+jnRaiKTU+ZpAAb1HlukH6s7Tv4W+WycTgZJgGgEcze5O6B4ZHYAA3RPVXqjFc50PjJJs7lXoM8JHeJwB13oKMOpmG6zyO1e5WRlpmmAaQepvmox+LEcHuN8iTeyIryy04sPaB5BcN2mjfRbgK2WHLazucY7WhYp+nV0W5FZGgnDmpusm9vPZWYTDHhxNIIOmyD0VTCG4uQAwgCzubvZW4X8HDvfh5oCIjv0m24AVuKNIeCADqvalUw/vrwA30d65+pTwyD2pqjr96DU3ks+ZfZgggEXuT06q9p2VOYHGNujVYd9Xmtad2dWzQ30R7EIb6IQsqgAe1clGKL/amAe0ceiTD4nb3ugbDcZNC99qQw2wf0UWfRu5Dn7k4tmDe0E00kIBCEIBCFJrbKqBrC47L5zOwdu+/tH819Sji0MJPkvl0pt7r6uKzrdej/AF7JSCimFWFjVJRapIM2Y8NMVj63peSjkV844+p21EAXzO/6KzKNMaSfCHbi6tQnaTnwGiWgG66INKoy/ohuBR5k0r1RlO0w2Od/ZtAPszw1fKzum0VmP22Ivmk8M7zCTeroU7Y3N3FOc2gb5oHl2cd1NJPkFCdrrgYBe+9jyU8sgY7tyPWEpC9nY6L07A17kAJNWcWA7Nb6+aIC50kri1zfLUluM7bkW+ScIPeJnEOHQX1QTxi4sJeXElx9LorlTA7W0kl3OtyrkFLBpnkOq9XqO3vUIonjFe19guJO+6cNnImuxWw3VbHOdiyiMB5ug0j80EMrUOHxFo1U9pN359V0CseRrhwo/wBoYS0jUQL28lsQY4zpwpjG2iLNHff4K3BP7lCd923vXn6lCB2iCRwcCGm7H91bA/XEHaSPUUEYyTmSDSAKG9blWYrmuDw0EU7e9/xVUYPfnmjVVfwVmLs14tpOr6qDS07KExosAG5P29Kk3ks+bvE0UDvdHkrp81m+I1jkmkOQTUUKthtz/L2KarYfSoEb9UUChE7fYee1JxfRtUG/QHUPips9AIiaEkIBCKVjIy47BEJrS4rbBAGiynDAGiyr6pbkZtVZDuzxpXfZY4/gvlDiHe9fUeLSdlwnLf5RO/JfKyDey59R36G1e2U2hQCsaqwmE0kIKcpzmsYWuo6gPaq8l5ZxDGGp2kggtHInoVZlV2YsXv6/L1KvI0HNxmOYXHcg2KFfiUGpUZR0wk0DR6mlcqMuux3bq3G10oCbVrhNhu9kE0nqJzdAcaDbIPJEzgJIRQOo+QKZJ74BqNabpUXOa14pwBHkVRk6Q6Jzgdj09yvVGRWuEkkU/ahzQSLQcmy66GzfL1qEJvInJrY0KQ8kZrNtiKJ3ThLDNMQ2nXRO+6B4Zb2Phrmdh09S0LPibQkAEDVtZtX2goicXZUwskN25nZRxyXwymNrQCfDp5lSi/iJSHfy6a/FVY2nujyTW5shBXnXHw6MElvjF6vxXRDgQCDYO9rm5OkcPa5tloeC4Hr5ro7DYcggywtHdp6rcndX4193ZYI26qiJ5GLISA3ST6CuxiewYSSSRdlBeOarxRTXk6SS7m1StU4bj2brFAu87Qa2nZUZTGvDNUgZRvdWtPhCoyyKbyvcixdfirp3Z1bNg5JqAKdqNHaqiotcW9fUrLVmJA6SNxIPvRFQBdFuD7CpsYdI2rZa24ZEVbArRHjNY0Chy6K4TLn9mfJSbA49F0eyb5J6QOiYMsceLvutLIgxWIWsM2hCVpEqsuZ8o5NHA8mubgG/Er5w6vevc/K/Jng4ZGMZodI+QbHyAXgjnubITlYrgfVtv71y6ktr1dHVJPL27QrAoNCsaLNI5rI4y/kEOjcOi6uHjBsIJG5VrsZruiuEy85l32Po3uL9XrVeTAZcrHeHtaY99+Z9i6vFcPRhve0ejvyXKnJ7fH677nzRWhVZTXOhpoB3FgqzqqcujjOu+nI0oFP6cDiPFq2F9dlMFnfKIPaFux6Uq5NLxjkPbzBGx3UnH98Z4m8vRJNqjSVlzLuIhurx8lpKz5XoNOlriHbAmt0A8k5kYtw2JPkpxh3bykimnltzVchd3yIF1Ag+G+qWO68qcFmk3zu7QWYrtUV+s+SvWXDcXMeTXpdFotBnhJOTkURZTikecR5kA1NseEbJxtIyZXEgh1bA8lUx1YMhvle4N+XJBHLmezAiLSdbnNGoAGr60txOlpqyQPeVhmg71hwtB0EU4UC79FtJ2JQZoCO6PJDmjewd6/BaIQBCwA2ABuszGk4kgIcHEmwQf6rXhsc9kbHburfe0DPJVYxZpIYRzs/+0tM8Ziv2LJh/QAm9RJLr5oNTPRHsVOQC6SOmuO/MfV35q5voj2KiZxM8TWlw33o81Zuzq2awU7VYKm2yVGljGF5oLpQRhmLXMn1qvGg0RlxG5CvcahFqxmm4HsmgCyrKoUqZbtjRy81baqC0JWlaqHaVpWlaIdpEpEqJKo8j8s8i8nGgB9Fhefef7LzbZn1RdY8jut3yiyO9cZyHA21h0D3LmLza7mvd09ONMj2wWvCh7WYeQWUc12+Gw6YtRG5XWPLWxrdLQE0yktIx8ULmcPlLDRrmvOStJdA5o1aSLNdF6XiP8BNX2V5bIcQIXaiDYPl8VKsalXOXdi7Qad0U73VWQQIHkixXJZVGQl0MDqJFgkgXSlIB3qJxeAeVdTzVEr3DEhLHVy39ytlcRkRDzO/hCo02qMv6MGwKPMmlbaozN4ebQNQsuNIHKNWXGdQFC6vcpRu/fpQAOQtN7C6eJ7QNLb3vdJjnd7eDyoEbBA8Q/s3HWHkuO4Wi1lxbDX2B6V7EUtFoKYtsqY0Rft3UGFpw3kAkHyJ9SkwPGRKSDpI2VUTwcJ5NMaSdwglkEDGhA3bY+tXTzWsnw+5ZHlzYYWNc6yQLH9VfI6o3ewoKGtc3Bd4fE43pcupwyOpY2jk0LjEkcNZ0JortcNNZAryRG3PhBge7lTTuFyIARjts2aO5K9ERYorBlY2xLQrYkrEoFmqQOLfRNg6j+SsLSCm2MuNAKKQFroYmNyc4JY+JVOetw2FK4LRIQ2PfkoyfUaEpDqc1vrU9rVZRcQZh5gfBTtVgU8uPMqVoJWokpWlaqJWlajaRKoZKz5uU3Ew5p3HaNpPv6K0uXmPldxANhjw2HxPOt9eXRS3EXTp7rh5V7i97nHck2fal0SHopgFeWvoPcwN1yAetejibojA9S4/C4tUmo8gu0DS9EeGmop2okqoqyye6yFtWGki15LJkuFrwQfdzK9fIA+NzTyIpeUngYLiNloPmpViYNgKL3UxxG9BJtNAA5DZO1lWZ7rwmk0d9tIqlbK6pYaAJJoWVIgOFOAI8iEFrSWktHh5epUW2qMvU6EaASQ4clZaLQSs1vzVDHfvsg32aPerbS9aCvFcdDrBBDuqvtRtK0RBrC2WR5A3GxVcYMmIQPSJPP2q87ggoFAUNginGHNja1xsgAEhDxrYW3VirRadoKzjtMTYyTTTftXQwJGxTW40KWQKQVR6JkjXi2mwm4A0FysB7hJV7dV09asZqDsdjjZCkyJrOQUtQS1IJotVl4HMqDsiNvN7R7SqL7RayHOx285ox/MFA8UxR/jNPs3TA22la554tj9C8+xhUDxeP6sUp/lTCOnaiSuWeKvPo4z/eQoHiWQfRgaPa5XA6xcol65Jzcs8mRj4lUTz8QdGezfG13TwpgdHO4hFg4zppnbDkOrj5BfPMzLkzcuSeU+J5v2epTzsjKnyHd8e5z2GqPIewLKLvdcdWrL19PR2+Vjd1MD1qu+ala5V2fUMBnZwA9StZeALKysla1gAI2VeRO0wuAcASF6cPAryOK6XFsYuuqhj8TL3hslUeq8/PxHHieQ+VoI6ErMeOYjT9MPcp5V7nXYXns4acl49azYXyoxnVG5z3eRDCVXxbisYIkjjkfexAaVcJFlotcQ8ZnPoYUp9tBL5yz3ejhV/qephp3NSNS4fe+KO5Qwt9riUtfFnfXhb7GkphHd1BGoLg9lxR3PLDfYwI7lnO9POl9wA/omB3tY80doPNcH5rmd6eXO7+chSHBIz6b5He15Qdkzxt5vaPaVW7iGKz0siIe14XMbwLF6xg+3dWs4Nit5Qs+CDQ7jOA3nlR+42qzx7BHKRzv9LCf6KTeGwt5Rj4KYwoxyYEFB4/j/Vjnd7IykeOk+hhzn20P6rV3Vo5NCmMdv2Qgw/PGU70ME/zSf2QOJcRd6ONE32uJXREA8lY2IeSAwMjiBjt3ZNJ8mlbg/OdznA9jQrcaICIbLQGepalZrII8p3pZMnuoJHEkd6U8p9ryt4anoVymHO7g0+kXH2kpjh8X2B8F0dKNKZXDEMOMfUHwUxjNH1QtWhPQfJMjL2DR0R2Tb5LVoPkjsz5IM/ZDyS7MLRpUSEFBjHkomNaCEtKI8x8ouG3GMuMbt2fXl5rzVWF9JlhbLE6N4trxRXgcvHdiZMkLh4mOIXHqTHl6ujqzMMwFdU7PTkmW7qNLk7vZtxzXikefa4ofisDCSL9qEL1vnuY/Agc8kxts9aQ3DibyaPghCy01Y8DA8UAp5Ube0quSEIKRA3yUhE1CFFPswn2YQhEBjCNAQhFMMCekIQgKUgEIRD0p6QhCADd1MRexCEExD6wpCGuqEKDp48QELd1YWt9aELUQtTG9Co94Zv4ChCCIy2kmo+XrQcvyahCCDs13QUqX5kgaTrcPZSELUQu9PAoucfepNynA3bj7ShCWIvjzC7YttWhzZDyIKEKKHNpRpCFYh0vKfKrGazJjnbsZG0faEIWep+rp0f3eeIJ3tSAF7oQvM9r/9k=';

const card = (title, sub, fav, nopic) => `<div class="card rcard pic">
  ${nopic ? '<span class="noshot" style="--h:94">R</span>' : `<img class="shot" src="${PIC}" alt="" />`}
  <div class="grow"><h3>${title}</h3><div class="meta">${sub}</div></div>
  <button class="star ${fav ? 'on' : ''}">${fav ? '&#9733;' : '&#9734;'}</button></div>`;

const SCREENS = {
  list: app(header(false) + `<div class="searchbar">
    <input type="search" placeholder="Search by name, meal, tag or ingredient" value="lentil" />
    <button class="clearq" aria-label="Clear search">&times;</button>
  </div>
  <div class="auto-cols">
    ${card('1-Bowl Vegan Chocolate Cake', '10 ingredients &middot; 8 steps &middot; serves 4 &middot; dessert, vegan')}
    ${card('Easy Vegan Naan', '13 ingredients &middot; 12 steps &middot; serves 6 &middot; vegan naan, side, snack, indian-inspired, vegan')}
    ${card('Easy lentil and chickpea curry', '13 ingredients &middot; 5 steps &middot; serves 4 &middot; quick, 10 easiest curry, budget curry, easy curry, easy veggie family dinners, healthy 30 minute meals, healthy freezer foods, student batch cooking', true)}
    ${card('Leek &amp; Marmite Cheesy Wheels', '10 ingredients &middot; 9 steps &middot; serves 10')}
    ${card('Roasted Butternut Squash Soup', '14 ingredients &middot; 6 steps &middot; serves 6', false, true)}
  </div><button class="primary fab">+ Recipe</button>`),

  view: app(header(true) + `
  <div class="card">
    <div class="headrow">
      <img class="hero" src="${PIC}" alt="" />
      <div class="grow titlerow">
        <h2 style="margin:.1rem 0 .3rem;font-size:1.3rem;line-height:1.25">Tomato and red lentil soup</h2>
        <button class="star on">&#9733;</button>
      </div>
    </div>
    <div class="meta" style="font-size:.82rem;color:var(--faint)">soup, vegan, batch</div>
    <div class="toprow"><div class="servings"><span class="slabel">How many does this make?</span>
      <button class="step">&minus;</button><span class="scount">4</span><button class="step">+</button>
      <button>Save</button></div><button class="ghost editbtn">Edit</button></div>
    <p class="hint" style="margin:.5rem 0 0">This recipe doesn&rsquo;t say how many it serves &mdash;
      set it once and quantities scale from then on.</p>
  </div>
  <div class="auto-cols">
    <div class="card">
      <div class="row" style="margin-bottom:.3rem"><strong class="grow" style="font-size:.95rem">Ingredients</strong><button>All to list</button><a class="pantrylink" href="#">Pantry<span class="go">&#8599;</span></a></div>
      ${rows}
    </div>
    <div class="card"><strong style="font-size:.95rem">Method</strong>
      <ol class="steps">${STEPS.map((t) => `<li>${t}</li>`).join('')}</ol>
    </div>
  </div>
  <div class="row" style="margin:.8rem 0 2rem">
    <button class="primary grow" style="min-height:3.6rem;font-size:1.05rem">Start cooking</button>
  </div>`),

  help: app(header(true) + `<div class="card">
    <h4>Backup</h4>
    <p class="hint" style="margin:0 0 .6rem">24 recipes, saved as one file. Plain
      JSON &mdash; readable without this app, and it carries no key, so keep it
      wherever you keep anything else of yours.</p>
    <div class="row"><button class="primary">Save a backup</button>
      <label class="filebtn">Restore</label></div>
    <p class="hint" style="margin:.5rem 0 0">Restoring adds what is missing and
      leaves alone anything already here.</p>
  </div>
  <div class="card guide">
    <h4>How to use Recipes</h4>
    <h5>Adding a recipe</h5>
    <p>Tap <strong>+ Recipe</strong>. Paste a link to a recipe page and it reads
      the ingredients and steps off it. Or photograph a cookbook page and it reads
      those instead.</p>
    <h5>Cooking from it</h5>
    <p>Open a recipe and change <strong>serves</strong> &mdash; every quantity moves
      with it. <strong>Start cooking</strong> keeps the screen awake and turns any
      time mentioned in a step into a timer.</p>
    <h5>The shopping list</h5>
    <p>Each ingredient says whether it is already on your Pantry list.
      <strong>+ list</strong> adds it; tap it again when you already have it.</p>
    <h5>Pantry</h5>
    <p>The <strong>Pantry &#8599;</strong> link at the top opens your shopping list in
      a new tab. Turn it off if you don&rsquo;t use it &mdash; this only changes your
      own device, and the <strong>+ list</strong> buttons on a recipe keep working
      either way.</p>
    <label class="toggle"><input type="checkbox" checked /><span>Show the Pantry link</span></label>
  </div>
  <details class="card tech"><summary>Technical details</summary></details>
  <div class="credit">
    <p class="help-credit">Vibed with 🧡 by <a href="#">Callum</a></p>
    <p class="help-tip">Free, no accounts. <button type="button">Tip cal@cake.cash</button> &middot;
      <button type="button">on-chain</button></p>
  </div>`),

  pages: app(header(true) + `<div class="seg">
    <button>Link</button><button aria-pressed="true">Photo</button></div>
  <div class="card">
    <div class="pages">
      ${[1, 2, 3].map((n) => `<div class="page">
        <img src="data:image/svg+xml;utf8,${encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="120">'
          + '<rect width="90" height="120" fill="%23efece3"/></svg>')}" alt="" />
        <span class="num">${n}</span><button class="drop">&times;</button></div>`).join('')}
    </div>
    <div class="row">
      <label class="filebtn grow">&#128247; Add a page</label>
      <label class="filebtn grow">Add from gallery</label>
    </div>
    <div class="dish">
      <div class="dishtext"><strong>Picture of the dish</strong>
        <span class="hint">Optional. In a cookbook it is usually the facing page.
          It becomes the recipe&rsquo;s picture and is not read for text.</span></div>
    </div>
    <div class="row">
      <label class="filebtn grow">&#128247; Take a photo</label>
      <label class="filebtn grow">Choose an image</label>
    </div>
    <button class="primary" style="width:100%;margin-top:.6rem">Read 3 pages</button>
    <button class="ghost" style="width:100%;margin-top:.4rem">Start again</button>
    <p class="hint">All of these are read together as one recipe, in this order.</p>
  </div>`),

  share: app(header(false) + `<div class="sheet-overlay"><div class="sheet share-sheet">
    <div class="row" style="margin-bottom:.2rem">
      <h2 class="grow" style="margin:0;font-size:1.05rem">Share this box</h2>
      <button class="ghost">&times;</button>
    </div>
    <p class="hint" style="margin:.2rem 0 1rem">Point a phone camera at this, or send the
      link. Either way they get these recipes and can add to them.</p>
    <figure class="qr"><div class="qr-ph" aria-hidden="true"></div></figure>
    <button class="primary" style="width:100%">Copy link</button>
    <p class="hint" style="margin:.9rem 0 0">Anyone who scans this can read and change every
      recipe in this box, and its shopping list. It is the key itself on screen, so
      don&rsquo;t leave it up in a room you wouldn&rsquo;t hand the key to.</p>
  </div></div>`),

  recover: app(header(false) + `<div class="card">
    <h2 style="margin-top:0">This device&rsquo;s saved recipes are gone</h2>
    <p>The store opened fine, but the boxes this device had are no longer in it.
      That normally means the browser cleared its site data &mdash; through a
      setting that clears on exit, a storage cleanup, or &ldquo;clear browsing
      data&rdquo;.</p>
    <p>Your recipes are safe: they live on the relays, under the same key Pantry
      uses. Paste the Pantry share link again and they all come back.</p>
    <button style="width:100%;margin-top:.6rem">Reload and try again</button>
    <button class="ghost" style="width:100%;margin-top:.5rem">Enter a key instead</button>
    <p class="hint" style="margin-bottom:0">Diagnostics are still readable from the
      setup screen if you want the detail.</p>
  </div>`),

  edit: app(header(true) + `<div class="card editor">
    <div class="startrow"><button class="primary grow">Import from a link or photo</button>
      <span class="hint">or write it out</span></div>
    <label>Title</label><input value="Tomato and red lentil soup" />
    <div class="row">
      <div class="grow"><label>Serves</label><input value="4" /></div>
      <div class="grow"><label>Tags</label><input value="soup, batch" /></div>
    </div>
    <label>Picture</label>
    <div class="picrow"><img class="thumb" src="${PIC}" alt="" />
      <label class="filebtn">&#128247; Retake</label>
      <label class="filebtn">Choose another</label>
      <button class="ghost">Remove</button></div>
    <div class="auto-cols" style="margin-top:.9rem">
      <div><label>Ingredients <span class="hint">one per line</span></label>
        <textarea rows="6">2 tbsp olive oil
1 onion, diced
200g red lentils
1 tin chopped tomatoes</textarea>
        <p class="hint">4 ingredients &middot; 3 scale with the servings, the rest stay as written</p></div>
      <div><label>Method <span class="hint">one step per line</span></label>
        <textarea rows="6">Heat the oil and soften the onion.
Add the lentils and tomatoes.
Simmer 25 minutes.</textarea></div>
    </div>
    <label>Notes</label><textarea rows="2">Freezes well.</textarea>
    <div class="editbar"><button class="primary grow">Save</button><button>Cancel</button></div>
    <div class="dangerzone"><button class="ghost danger">Delete this recipe</button></div>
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

  boxes: app(header(false) + `
    <div class="sheet-overlay"><div class="sheet">
      <h2>Your recipe boxes</h2>
      <div class="boxrow active"><span class="tick">&#10003;</span>
        <button class="boxname grow">Household</button>
        <button class="ghost">&#9998;</button><button class="ghost">&times;</button></div>
      <div class="boxrow"><span class="tick"></span>
        <button class="boxname grow">Callum&rsquo;s own</button>
        <button class="ghost">&#9998;</button><button class="ghost">&times;</button></div>
      <div class="sheet-actions">
        <button class="ghost">Join with a link</button>
        <button class="primary">Add a new box</button>
        <p class="hint" style="margin:.6rem 0 0">A new box gets its own key, so nothing in it reaches anyone
          until you share that box&rsquo;s link.</p>
      </div>
    </div></div>`),

  gate: app(header(false) + `<div class="auto-cols">
    ${card('Tomato and red lentil soup', '10 ingredients &middot; 5 steps &middot; serves 4', true)}
    ${card('Dal with spinach', '9 ingredients &middot; 6 steps &middot; serves 4')}
    ${card('Pancakes', '6 ingredients &middot; 4 steps &middot; serves 2', false, true)}
  </div>` + `<div class="gate"><div class="card gatecard">
    <img class="mark" src="icon.svg" alt="" width="88" height="88" />
    <h2>You&rsquo;re in</h2>
    <p class="lead">Install it before you start.</p>
    <ul>
      <li><span>&#10003;</span> Opens in one tap, no browser in the way</li>
      <li><span>&#10003;</span> Works with the wifi down</li>
      <li><span>&#10003;</span> Keeps the screen awake while you cook</li>
    </ul>
    <button class="primary big">Add to home screen</button>
    <button class="ghost skip">Continue in the browser</button>
  </div></div>`),

  gateManual: app(header(false) + `<div class="auto-cols">
    ${card('Tomato and red lentil soup', '10 ingredients &middot; 5 steps &middot; serves 4', true)}
    ${card('Dal with spinach', '9 ingredients &middot; 6 steps &middot; serves 4')}
    ${card('Pancakes', '6 ingredients &middot; 4 steps &middot; serves 2', false, true)}
  </div>` + `<div class="gate"><div class="card gatecard">
    <img class="mark" src="icon.svg" alt="" width="88" height="88" />
    <h2>You&rsquo;re in</h2>
    <p class="lead">Install it before you start.</p>
    <ul>
      <li><span>&#10003;</span> Opens in one tap, no browser in the way</li>
      <li><span>&#10003;</span> Works with the wifi down</li>
      <li><span>&#10003;</span> Keeps the screen awake while you cook</li>
    </ul>
    <p class="steps">Open in browser &rarr; menu &rarr; Add to Home screen</p>
    <button class="primary big">Copy the link first</button>
    <p class="hint">The link carries the key, so the installed app opens the same box.</p>
    <button class="ghost skip">Continue in the browser</button>
  </div></div>`),

  diag: app(header(true) + `<div class="diag auto-cols">
    <div class="card"><h4>Backup</h4>
      <p class="hint" style="margin:0 0 .6rem">7 recipes, saved as one file. Plain JSON &mdash; readable without
        this app, and it carries no key, so keep it wherever you keep anything else of yours.</p>
      <div class="row"><button class="primary">Save a backup</button><label class="filebtn">Restore</label></div>
      <p class="hint" style="margin:.5rem 0 0">Restoring adds what is missing and leaves alone anything already here.</p>
    </div>
    <div class="card"><div class="row" style="margin-bottom:.6rem"><button>Pull now</button><button>Copy share link</button><button>Force update</button><button>Copy auth secret</button></div>
      <h4>Sync</h4>
      <table>${[['relay status', 'online'], ['recipes in the box', '5 (+1 deleted)'], ['events seen', '7'],
        ['new this session', '0'], ['foreign (Pantry etc.)', '0'], ['undecryptable', '0'],
        ['d-tag mismatches', '0'], ['events published', '5'], ['healing republishes', '5'],
        ['unsent', 'none'], ['total payload', '12291 B across 5 events'],
        ['largest single', '3186 B of 48000 B cap']]
        .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table></div>
    <div class="card"><h4>Shopping list</h4>
      <table>${[['shopping list', '59 items'], ['list events seen', '3'], ['list writes', '2 (1840 B)'],
        ['list created_at', '1796039482']]
        .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}
        <tr class="wide"><td>pantry d tag</td><td class="k">9083353 45d1a0f3c77b1e4a9d2f6b8c</td></tr></table></div>
    <div class="card"><h4>This device</h4>
      <table>${[['build', '2026-11-30.4'], ['viewport', '411\u00d7809 css px \u00b7 dpr 2.63 \u00b7 1rem = 16px'],
        ['columns', '1 \u00b7 installed app'], ['client id', '11f5b44d'], ['clock', '1795995567000'],
        ['storage persisted', 'false']]
        .map(([k, v]) => `<tr class="${k === 'viewport' ? 'wide' : ''}"><td>${k}</td><td>${v}</td></tr>`).join('')}
        <tr class="wide"><td>vision model</td><td class="k">qwen/qwen3-vl-30b-a3b-instruct</td></tr>
        <tr class="wide"><td>npub</td><td class="k">npub1xcf5ekfu4j9mm5hnanvjee52sjpq3g98r0lv2n8ylxe2zlwkylwszknkmt</td></tr>
        <tr class="wide"><td>relays</td><td class="k">wss://relay.damus.io wss://nos.lol wss://relay.primal.net</td></tr></table></div>
    <div class="card"><h4>Per recipe</h4>
      <table>${['Tomato and red lentil soup', 'Spicy Lentil Soup', 'Pancakes']
        .map((t, i) => `<tr class="wide"><td>${t}</td><td class="k sub">${2800 + i * 40} B &middot; a1b2c3d4&hellip; &middot; d=f09f82f0&hellip; &middot; at=179603948${i}</td></tr>`).join('')}</table></div>
    <div class="card"><h4>Log</h4>
      <div class="log">11:51:17 pulled 8 events from 4 relays
11:51:16 peer behind on c06697661fc9c610 &mdash; republishing
11:51:16 restored 5 recipes from cache, 4 unsent</div></div>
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
const SIZES = [['tablet', 640, 376], ['1280x800', 1280, 800], ['800x500', 800, 500], ['phone', 412, 915], ['narrow', 360, 800]];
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
