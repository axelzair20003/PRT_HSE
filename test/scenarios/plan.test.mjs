// Scénario : plan propre — une seule barre (thèmes + secteur + filtres), panneau PC caché quand il est vide, rien ne déborde — v5.71
import { start, sleep } from './_harness.mjs';
const seed = async ev => ev(async () => {
  const c = document.createElement('canvas'); c.width = 2000; c.height = 1000; const g = c.getContext('2d'); g.fillStyle = '#6b6457'; g.fillRect(0, 0, 2000, 1000);
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8)); const db = await import('/js/db.js'); const blobId = await db.putBlob(b);
  const R = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }].map(p => ({ x: p.x / 2000, y: p.y / 1000 }));
  const pl = await db.put('plans', { name: 'Vue aérienne', code: '', blobId, projectId: 'proj-sam2a', zones: [{ id: 'z1', name: 'Stockage', sector: 'Stockage', pts: R(1550, 300, 400, 500) }, { id: 'z2', name: 'Voirie', sector: 'Voirie', pts: R(50, 40, 1900, 160) }] });
  const d = new Date().toISOString().slice(0, 10);
  await db.put('observations', { projectId: 'proj-sam2a', planId: pl.id, pin: { x: 0.8, y: 0.5 }, type: 'act', date: d, description: 'Dans le stockage', status: 'open' });
  await db.put('observations', { projectId: 'proj-sam2a', planId: pl.id, pin: { x: 0.3, y: 0.1 }, type: 'good', date: d, description: 'Sur la voirie', status: 'open' });
});
for (const [name, vp] of [['téléphone', { width: 390, height: 844, isMobile: true, hasTouch: true }], ['PC', { width: 1440, height: 900 }]]) {
  const t = await start({ viewport: vp }); await t.page.setViewport(vp); await seed(t.ev);
  await t.go('#/'); await t.go('#/map'); await sleep(2000);
  await t.ev(() => document.querySelector('[data-mv="obs"]')?.click()); await sleep(1200);
  const st = await t.ev(() => ({ secs2: !document.querySelector('#m-secs')?.hidden && document.querySelector('#m-secs').children.length > 0, sel: [...document.querySelectorAll('#m-sec-sel option')].map(o => o.textContent), over: document.documentElement.scrollWidth - innerWidth }));
  t.check(`${name} : secteurs dans un seul menu (plus de 2e rangée)`, !st.secs2 && st.sel.join('|') === 'Tout le plan|Stockage|Voirie', st);
  t.check(`${name} : rien ne déborde sur le côté`, st.over <= 2, st.over);
  await t.ev(() => { const s = document.querySelector('#m-sec-sel'); s.value = 'Stockage'; s.dispatchEvent(new Event('change', { bubbles: true })); }); await sleep(1200);
  const cnt = await t.ev(() => document.querySelector('.mk-foot span')?.textContent || '');
  t.check(`${name} : le secteur filtre le plan`, /^1 observation/.test(cnt), cnt);
  if (name === 'PC') {
    t.check('PC : panneau latéral visible quand il y a des éléments', await t.ev(() => !document.querySelector('#m-side').hidden));
    await t.ev(() => document.querySelector('[data-mv="lift"]')?.click()); await sleep(1200);
    t.check('PC : panneau caché quand il est vide (le plan prend toute la largeur)', await t.ev(() => document.querySelector('#m-side').hidden && document.querySelector('.map-main').classList.contains('no-side')));
    t.check('PC : message levage sur une seule ligne, sans légende vide', await t.ev(() => !document.querySelector('#m-key .mk-row') && !document.querySelector('#mk-info') && /Aucun levage/.test(document.querySelector('#m-key').innerText)));
  }
  await t.done('Plan ' + name);
}
