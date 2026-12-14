// Scénario : sauvegarde complète du projet dans le Drive (carte Drive, bouton « Sauvegarder maintenant ») — v5.73
import { start, S, sleep } from './_harness.mjs';
const t = await start({ viewport: { width: 1440, height: 900 } });
S.drv.on = true; S.drv.files = 12; await t.reload();
await t.go('#/project/proj-sam2a/s/projet'); await sleep(1500);
const txt0 = await t.ev(() => document.querySelector('#sec-drive')?.innerText || '');
t.check('sans sauvegarde : la carte explique la règle du dimanche', /chaque dimanche/.test(txt0), txt0.slice(0, 200));
t.check('bouton « Sauvegarder maintenant » présent', await t.ev(() => !!document.querySelector('#drv-bk')));
await t.ev(() => document.querySelector('#drv-bk').click()); await sleep(2500);
t.check('la sauvegarde est demandée pour le bon projet', S.drv.backupNow?.project === 'proj-sam2a', S.drv.backupNow);
const toast = await t.ev(() => document.querySelector('#toast')?.textContent || '');
t.check('message clair : rangée et vérifiée', /vérifiée/.test(toast), toast);
await sleep(800);
const txt1 = await t.ev(() => document.querySelector('#sec-drive')?.innerText || '');
t.check('la carte affiche la dernière sauvegarde vérifiée', /Dernière sauvegarde complète.*193 fiches.*relue et vérifiée/s.test(txt1), txt1.slice(0, 300));
await t.page.screenshot({ path: '/tmp/sauvegarde-carte.png' });
await t.done('Sauvegarde dans le Drive');
