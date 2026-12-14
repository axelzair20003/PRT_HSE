// Scénario : incident de bout en bout — déclaration complète, validation, enquête, renvoi motivé, clôture, historique — v5.77
import { start, sleep, S, ME } from './_harness.mjs';
const SAMIR = '00000000-0000-4000-8000-000000000001', THOMAS = '00000000-0000-4000-8000-000000000002';
const t = await start({ viewport: { width: 1280, height: 860 } });
const get = () => t.ev(async () => (await import('/js/db.js')).get('incidents', 'inc-e2e'));
const patch = o => t.ev(async o => { const db = await import('/js/db.js'), i = await db.get('incidents', 'inc-e2e'); Object.assign(i, o); await db.put('incidents', i); }, o);
const click = async sel => { await t.ev(s => document.querySelector(s)?.click(), sel); await sleep(900); };
const d = new Date().toISOString().slice(0, 10);
await t.go('#/'); await sleep(800);

// 1. Déclaration : un champ obligatoire manque (l'heure) → refusée ; complétée → envoyée pour validation
await t.ev(async ([ME, SAMIR, THOMAS, d]) => { await (await import('/js/db.js')).put('incidents', { id: 'inc-e2e', ref: 'INC-E2E', owner: ME, projectId: 'proj-sam2a', stage: 'draft',
  title: 'Chute de plain-pied', date: d, time: '', what: 'Glissade sur une plaque de boue', immediate: 'Zone nettoyée et balisée', types: ['Injury'], severity: 'Minor', witnesses: false, qhse: [SAMIR], manager: THOMAS }); }, [ME, SAMIR, THOMAS, d]);
await t.go('#/incident/inc-e2e'); await sleep(1000);
await click('#i-submit');
t.check('déclaration incomplète (heure manquante) : refusée', (await get()).stage === 'draft');
await t.go('#/incidents'); await patch({ time: '09:15' }); await t.go('#/incident/inc-e2e'); await sleep(800);
await click('#i-submit');
let i = await get();
t.check('déclaration complète : envoyée pour validation, heure de déclaration gardée', i.stage === 'validate' && !!i.reportedAt, i.stage);

// 2. Validation par l'admin HSE : gravité potentielle (proposée = gravité réelle), relevée à « Sérieuse »
await click('[data-igo="validate"]');
t.check('validation : la gravité potentielle part de la gravité réelle', await t.ev(() => document.querySelector('#v-pot .on')?.dataset.v === 'Minor'));
await t.ev(() => document.querySelector('#v-pot [data-v="Serious"]').click()); await sleep(300);
await t.ev(() => { document.querySelector('#v-note').value = 'Enquête simple'; }); await click('#v-ok'); await sleep(600);
i = await get();
t.check('validée : enquête lancée, gravité potentielle et validateur gardés', i.stage === 'investigation' && i.potential === 'Serious' && i.validation?.by === ME && i.validation?.result === 'basic', { st: i.stage, pot: i.potential });

// 3. Enquête : impossible de la terminer sans causes
await click('[data-igo="finish"]');
t.check('enquête sans causes : ne peut pas être terminée', (await get()).stage === 'investigation');
await t.go('#/incidents'); await patch({ investigation: { immediateCauses: 'Sol glissant après la pluie', rootCauses: 'Pas de caillebotis sur le passage' } });
await t.go('#/incident/inc-e2e'); await sleep(800);
await click('[data-igo="finish"]');
t.check('enquête terminée : en attente de clôture', (await get()).stage === 'review');

// 4. Renvoi par l'admin : commentaire obligatoire, visible par l'enquêteur
await click('[data-igo="back"]');
await click('#ig-go');
t.check('renvoi sans commentaire : bloqué', (await get()).stage === 'review');
await t.ev(() => { document.querySelector('#ig-note').value = 'Ajoutez les photos de la zone'; }); await click('#ig-go'); await sleep(600);
i = await get();
t.check('renvoyée : retour en enquête avec le commentaire', i.stage === 'investigation' && i.refusal?.note === 'Ajoutez les photos de la zone');
t.check('renvoyée : le commentaire est affiché sur la fiche', await t.ev(() => /Ajoutez les photos de la zone/.test(document.querySelector('main').innerText)));

// 5. Enquête reprise puis clôture
await click('[data-igo="finish"]'); await sleep(400);
await click('[data-igo="close"]'); await sleep(800);
i = await get();
t.check('clôturé : date de clôture gardée', i.stage === 'closed' && !!i.closedAt, i.stage);
const steps = (i.history || []).map(h => h.what).join(' → ');
t.check('historique complet et dans l’ordre', steps === 'declared → validated → investigated → refuse → investigated → closed', steps);
t.check('chaque étape dit qui et quand', (i.history || []).every(h => h.by === ME && !!h.at));
t.check('clôturé : seul « Rouvrir » reste proposé', await t.ev(() => !!document.querySelector('[data-igo="reopen"]') && !document.querySelector('[data-igo="close"], [data-igo="finish"]')));
await sleep(3000);
t.check('la clôture part au serveur', S.sent.some(r => r.id === 'inc-e2e' && r.data?.stage === 'closed'));
await t.done('Incident de bout en bout');
