// Scénario : rapport mensuel HSE — bons chiffres du mois (et seulement du mois), PDF professionnel sans trou ni mention d'IA — v5.77
import { start, sleep } from './_harness.mjs';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const t = await start({ viewport: { width: 1280, height: 860 } });
await t.go('#/'); await sleep(800);
await t.ev(async () => {
  const db = await import('/js/db.js'), P = 'proj-sam2a', put = (s, o) => db.put(s, { projectId: P, ...o });
  // novembre 2026 : 2 actes dangereux, 1 condition dangereuse, 1 bonne pratique
  for (const [k, type] of [[1, 'act'], [2, 'act'], [3, 'condition'], [4, 'good']]) await put('observations', { id: 'rm-o' + k, type, date: `2026-11-0${k}`, description: 'Observation ' + k, status: 'open' });
  await put('observations', { id: 'rm-o-oct', type: 'act', date: '2026-10-20', description: 'Mois d’avant', status: 'open' }); // ne compte pas
  await put('observations', { id: 'rm-o-dec', type: 'act', date: '2026-12-02', description: 'Mois d’après', status: 'open' }); // ne compte pas
  // actions : 2 créées en novembre, 1 clôturée, 1 restée ouverte après son échéance → en retard
  await put('actions', { id: 'rm-a1', corrective: 'Baliser', priority: 'High', status: 'Closed', createdAt: '2026-11-10T08:00:00Z', closedAt: '2026-11-20T08:00:00Z', dueDate: '2026-11-25' });
  await put('actions', { id: 'rm-a2', corrective: 'Réparer le garde-corps', priority: 'Medium', status: 'Open', createdAt: '2026-11-12T08:00:00Z', dueDate: '2026-11-15' });
  // incidents : 1 sérieux en novembre ; un brouillon n'est jamais compté
  await put('incidents', { id: 'rm-i1', ref: 'INC-RM1', stage: 'closed', title: 'Chute', date: '2026-11-18', severity: 'Serious', types: ['Near miss'] });
  await put('incidents', { id: 'rm-i2', ref: 'INC-RM2', stage: 'draft', title: 'Brouillon', date: '2026-11-19', severity: 'Minor', types: ['Near miss'] });
});
await t.go('#/stats'); await t.go('#/monthly?m=2026-11'); await sleep(1800);
const k = await t.ev(() => Object.fromEntries([...document.querySelectorAll('.mr-k')].map(c => [c.querySelector('span').textContent.trim(), c.querySelector('b').textContent.trim()])));
const sum = await t.ev(() => document.querySelector('.mr-sum')?.textContent || '');
t.check('écran : 1 incident dont 1 grave (le brouillon n’est pas compté)', k['Incidents'] === '1 · 1 grave', k);
t.check('écran : 4 observations (ni octobre ni décembre)', k['Observations'] === '4', k);
t.check('écran : 1 action en retard à la fin du mois', k['Actions en retard'] === '1', k);
t.check('écran : détail des observations et des actions', ['2 actes dangereux', '1 condition dangereuse', '1 bonne pratique', '2 actions créées', '1 action clôturée'].every(x => sum.includes(x)), sum);

// PDF : téléchargé, lisible, complet, sans trou ni mention d'IA
const dir = mkdtempSync(join(tmpdir(), 'atlas-rm-'));
const cdp = await t.page.createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
await t.ev(() => document.querySelector('#mr-pdf').click());
for (let n = 0; n < 30 && !(await t.ev(() => !!document.querySelector('.sheet [data-d]'))); n++) await sleep(500);
t.check('PDF : fenêtre « Fichier prêt » avec le nom du projet et du mois', await t.ev(() => /Fichier prêt/.test(document.querySelector('.sheet')?.innerText || '') && /2026-11\.pdf/.test(document.querySelector('.sheet')?.innerText || '')));
await t.ev(() => document.querySelector('.sheet [data-d]').click());
let file = null; for (let n = 0; n < 40 && !file; n++) { await sleep(500); file = readdirSync(dir).find(f => f.endsWith('.pdf')); }
t.check('PDF : téléchargé', !!file, readdirSync(dir));
if (file) {
  const path = join(dir, file), txt = execFileSync('pdftotext', ['-layout', path, '-']).toString(), info = execFileSync('pdfinfo', [path]).toString();
  const pages = +(/Pages:\s+(\d+)/.exec(info)?.[1] || 0);
  t.check('PDF : plusieurs pages, taille raisonnable', pages >= 2 && statSync(path).size < 3e6, { pages, size: statSync(path).size });
  t.check('PDF : mois et projet sur le rapport', /Novembre 2026/i.test(txt) && /Chantier A/.test(txt));
  t.check('PDF : aucun trou (undefined, NaN, null, [object)', !/undefined|NaN|\bnull\b|\[object/.test(txt), (txt.match(/.{0,40}(undefined|NaN|\bnull\b|\[object).{0,40}/) || [])[0]);
  t.check('PDF : aucune mention d’IA', !/\bIA\b|\bAI\b|intelligence artificielle|artificial intelligence|Claude|ChatGPT|GPT|Anthropic|OpenAI/i.test(txt + info), (txt.match(/.{0,40}(\bIA\b|\bAI\b|Claude|GPT).{0,40}/i) || [])[0]);
  t.check('PDF : l’incident du mois y figure', /INC-RM1/.test(txt) && !/INC-RM2/.test(txt));
}
await t.done('Rapport mensuel');
