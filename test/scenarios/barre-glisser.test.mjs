// Scénario : barre du bas — glisser le doigt, simple toucher, aller-retour — v5.68
import { start, sleep } from './_harness.mjs';
const { page, ev, go, check, done } = await start();
await go('#/'); await sleep(600);
const pos = await ev(() => Object.fromEntries([...document.querySelectorAll('#tabbar a[data-tab]')].filter(a => a.offsetWidth).map(a => { const r = a.getBoundingClientRect(); return [a.dataset.tab, [r.left + r.width / 2, r.top + r.height / 2]]; })));
const [x0, y] = pos.home, x1 = pos.menu[0];
await page.touchscreen.touchStart(x0, y);
let mid = null;
for (let k = 1; k <= 12; k++) { await page.touchscreen.touchMove(x0 + (x1 - x0) * k / 12, y); await sleep(30); if (k === 6) mid = await ev(() => ({ scrub: document.querySelector('#tabbar').classList.contains('scrub'), lens: document.getElementById('tab-lens')?.style.transform })); }
await page.touchscreen.touchEnd(); await sleep(1500);
check('pendant le glissé : la pastille suit le doigt', mid?.scrub && /translateX/.test(mid?.lens || ''), mid);
check('relâché sur « Suivi » : l’onglet s’ouvre', (await ev(() => location.hash)) === '#/suivi');
await page.touchscreen.tap(...pos.map); await sleep(1500);
check('simple toucher sur « Plan »', (await ev(() => location.hash)) === '#/map');
await page.touchscreen.touchStart(...pos.map); await page.touchscreen.touchMove(pos.todo[0], y); await sleep(50); await page.touchscreen.touchMove(pos.map[0] + 2, y); await page.touchscreen.touchEnd(); await sleep(1200);
check('aller-retour : on reste sur l’onglet de départ', (await ev(() => location.hash)) === '#/map');
await done('Barre du bas à glisser');
