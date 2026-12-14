// Scénario : cartes de chantier (Configuration, PC) — même hauteur avec ou sans plan, boutons alignés — v5.77
import { start, sleep } from './_harness.mjs';
const vp = { width: 1224, height: 900 };
const t = await start({ viewport: vp }); await t.page.setViewport(vp);
await t.go('#/'); await sleep(600);
await t.ev(async () => { const c = document.createElement('canvas'); c.width = 1600; c.height = 900; const g = c.getContext('2d'); g.fillStyle = '#6b6457'; g.fillRect(0, 0, 1600, 900);
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .8)); const db = await import('/js/db.js'); await db.put('plans', { name: 'Vue', blobId: await db.putBlob(b), projectId: 'proj-fleurus', zones: [] }); });
await t.go('#/studio'); await sleep(1500);
const c = await t.ev(() => [...document.querySelectorAll('.ck-card')].slice(0, 2).map(k => ({ plan: Math.round(k.querySelector('.ck-plan').getBoundingClientRect().height), top: Math.round(k.querySelector('.ck-top').getBoundingClientRect().top), acts: Math.round(k.querySelector('.ck-acts').getBoundingClientRect().top), box: getComputedStyle(k.querySelector('.ck-plan')).boxShadow, img: !!k.querySelector('.ck-plan img') })));
t.check('une carte avec plan et une sans plan', c.length === 2 && c[0].img !== c[1].img, c);
t.check('même hauteur de plan avec ou sans photo', c[0].plan === c[1].plan, c);
t.check('noms et boutons alignés d’une carte à l’autre', c[0].top === c[1].top && c[0].acts === c[1].acts, c);
t.check('le cadre « Pas encore de plan » n’a plus le style des écrans vides', c.every(x => x.box === 'none'), c.map(x => x.box));
await t.done('Cartes de chantier alignées');
