// Scénario : menu de gauche replié sur PC — seules les icônes, aucun bout de libellé, un seul trait entre deux groupes — v5.74
import { start, sleep } from './_harness.mjs';
const vp = { width: 1440, height: 900 };
const t = await start({ viewport: vp }); await t.page.setViewport(vp);
await t.ev(() => localStorage.setItem('atlas-side', 'rail')); await t.go('#/'); await sleep(1500);
await t.page.mouse.move(900, 400); await sleep(1000);
const rail = await t.ev(() => {
  const tb = document.querySelector('#tabbar');
  const links = [...tb.querySelectorAll('a:not(#side-user)')].filter(a => a.getBoundingClientRect().height > 0);
  const leaks = links.filter(a => getComputedStyle(a).fontSize !== '0px' && [...a.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(a => a.dataset.tab);
  const foot = getComputedStyle(tb.querySelector('.side-foot'));
  const first = tb.querySelector('.side-brand + .side-g');
  return { w: tb.getBoundingClientRect().width, leaks, footTop: foot.borderTopColor, firstLine: first ? getComputedStyle(first, '::after').display : 'none' };
});
t.check('menu replié : 64 px de large', rail.w === 64, rail.w);
t.check('menu replié : aucun libellé qui dépasse à droite des icônes', rail.leaks.length === 0, rail.leaks);
t.check('menu replié : pas de trait entre le logo et le projet', /rgba\(0, 0, 0, 0\)|transparent/.test(rail.footTop), rail.footTop);
t.check('menu replié : un seul trait entre le projet et le premier groupe', rail.firstLine === 'none', rail.firstLine);
await t.page.mouse.move(30, 300); await sleep(1000);
const peek = await t.ev(() => ({ w: document.querySelector('#tabbar').getBoundingClientRect().width, fs: getComputedStyle(document.querySelector('#tabbar a[data-tab="obs"]')).fontSize }));
t.check('menu ouvert au survol : libellés lisibles', peek.w > 200 && peek.fs !== '0px', peek);
await t.done('Menu replié PC');
