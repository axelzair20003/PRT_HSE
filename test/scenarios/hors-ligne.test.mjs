// Scénario : chantier sans réseau — les saisies restent sur le téléphone, puis partent seules au retour du réseau — v5.75
import { start, sleep, S } from './_harness.mjs';
const t = await start();
const bar = () => t.ev(() => { const b = document.querySelector('#net-bar'); return { on: b?.classList.contains('on') || false, txt: b?.textContent.trim() || '' }; });
await t.go('#/observations'); await sleep(1500);
const before = S.sent.length;

// 1. Le réseau tombe
await t.page.setOfflineMode(true); await sleep(600);
let b = await bar();
t.check('hors ligne : le bandeau le dit', b.on && /Hors ligne/.test(b.txt), b);

// 2. Deux saisies sans réseau (dont une modifiée deux fois)
await t.ev(async () => {
  const db = await import('/js/db.js'), d = new Date().toISOString().slice(0, 10);
  const o = await db.put('observations', { id: 'obs-off-1', projectId: 'proj-sam2a', type: 'act', date: d, description: 'Garde-corps manquant zone B', status: 'open' });
  o.description = 'Garde-corps manquant zone B, niveau 2'; await db.put('observations', o);
  await db.put('actions', { id: 'act-off-1', projectId: 'proj-sam2a', observation: 'Garde-corps', corrective: 'Remettre le garde-corps', priority: 'High', status: 'Open', dueDate: d });
});
await sleep(600); // tout de suite, sans attendre une tentative d'envoi
b = await bar();
t.check('hors ligne : les 2 saisies sont gardées sur le téléphone', /2 saisies gardées/.test(b.txt), b);
const geo = await t.ev(() => { const b = document.querySelector('#net-bar').getBoundingClientRect(), q = document.querySelector('main input')?.getBoundingClientRect(); return { h: Math.round(b.height), bottom: Math.round(b.bottom), search: q ? Math.round(q.top) : 999, right: Math.round(b.right) }; });
t.check('hors ligne : bandeau sur une seule ligne, sans cacher la recherche', geo.h <= 34 && geo.bottom <= geo.search && geo.right <= 390, geo);
t.check('hors ligne : rien n’est parti au serveur', S.sent.length === before, S.sent.length - before);
t.check('hors ligne : les saisies sont dans la file d’envoi (IndexedDB)', await t.ev(async () => (await (await import('/js/db.js')).outboxAll()).length >= 2));

// 3. Le réseau revient : envoi automatique, sans toucher à rien
await t.page.setOfflineMode(false); await sleep(5000);
const got = S.sent.slice(before), obs = got.filter(r => r.id === 'obs-off-1'), act = got.find(r => r.id === 'act-off-1');
t.check('retour du réseau : l’observation est arrivée au serveur', obs.length >= 1, got.map(r => r.id));
t.check('retour du réseau : avec la dernière version du texte', /niveau 2/.test(obs.at(-1)?.data?.description || ''), obs.at(-1)?.data?.description);
t.check('retour du réseau : l’action est arrivée au serveur', !!act && act.project === 'proj-sam2a');
t.check('retour du réseau : file d’envoi vide', await t.ev(async () => (await (await import('/js/db.js')).outboxAll()).filter(o => ['observations', 'actions'].includes(o.store)).length === 0));
b = await bar();
t.check('retour du réseau : le bandeau disparaît', !b.on, b);
await t.done('Hors ligne puis retour du réseau');
