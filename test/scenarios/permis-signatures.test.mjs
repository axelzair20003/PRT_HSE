// Scénario : permis à plusieurs signatures — chaque étape à la bonne personne, jamais deux fois la même, refus motivé — v5.76
import { start, sleep, S, ME } from './_harness.mjs';
const SAMIR = '00000000-0000-4000-8000-000000000001', THOMAS = '00000000-0000-4000-8000-000000000002', LENA = '00000000-0000-4000-8000-000000000003', JAN = '00000000-0000-4000-8000-000000000004';
const t = await start({ viewport: { width: 1280, height: 860 } });
const get = id => t.ev(async i => (await import('/js/db.js')).get('permits', i), id);
const put = p => t.ev(async x => { await (await import('/js/db.js')).put('permits', x); }, p);
const d = new Date().toISOString().slice(0, 10);
const base = { projectId: 'proj-sam2a', type: 'hot', owner: THOMAS, startDate: d, endDate: d, description: 'Soudure garde-corps', zone: 'Zone B', x: {} };
await t.go('#/'); await sleep(1000);

// 1. Étape 1 (CM) : c'est mon tour → j'approuve et je choisis l'étape suivante
await t.go('#/permit/p1'); await sleep(1200);
t.check('étape 1 : le bouton « Approuver » est là (mon tour)', await t.ev(() => !!document.querySelector('[data-pgo="approve"]')));
await t.ev(() => document.querySelector('[data-pgo="approve"]').click()); await sleep(1000);
const cands = await t.ev(() => [...document.querySelectorAll('.person-row[data-pid]')].map(b => b.dataset.pid));
t.check('étape 2 : le HSE manager est proposé', cands.includes(SAMIR), cands);
t.check('étape 2 : ni le demandeur ni moi (déjà signé) ne sont proposés', !cands.includes(THOMAS) && !cands.includes(ME), cands);
await t.ev(id => document.querySelector(`.person-row[data-pid="${id}"]`).click(), SAMIR); await sleep(1500);
let p = await get('p1');
t.check('après ma signature : étape 2, chez le HSE manager', p.status === 'pending' && p.step === 1 && p.approver === SAMIR, { st: p.status, step: p.step, ap: p.approver });
t.check('après ma signature : ma signature est gardée (qui, quand)', p.approvals?.length === 1 && p.approvals[0].by === ME && p.approvals[0].step === 0 && !!p.approvals[0].at);
t.check('ce n’est plus mon tour : plus de bouton, « en attente de » affiché', await t.ev(() => !document.querySelector('[data-pgo="approve"]') && /En attente de/.test(document.querySelector('.flow-wait')?.textContent || '') && /2\s*\/\s*4/.test(document.querySelector('.flow-wait')?.textContent || '')));
await sleep(3500);
t.check('la signature part au serveur', S.sent.some(r => r.id === 'p1' && r.data?.step === 1 && r.data?.approver === SAMIR), S.sent.filter(r => r.id === 'p1').map(r => r.data?.step));

// 2. Dernière étape : je signe en dernier → permis approuvé, sans nouvelle personne à choisir
await put({ ...base, id: 'p-last', ref: 'PTW-LAST', status: 'pending', step: 3, approver: ME, submittedAt: new Date().toISOString(),
  approvals: [{ step: 0, by: JAN, at: '2026-12-14T07:00:00Z' }, { step: 1, by: SAMIR, at: '2026-12-14T07:30:00Z' }, { step: 2, by: LENA, at: '2026-12-14T08:00:00Z' }] });
await t.go('#/permit/p-last'); await sleep(1200);
await t.ev(() => document.querySelector('[data-pgo="approve"]').click()); await sleep(1500);
p = await get('p-last');
t.check('dernière étape : pas de choix de personne', await t.ev(() => !document.querySelector('.person-row')));
t.check('dernière étape : permis approuvé, plus personne en attente', p.status === 'approved' && p.approver === null && !!p.approvedAt, { st: p.status, ap: p.approver });
t.check('dernière étape : les 4 signatures sont gardées dans l’ordre', p.approvals.map(a => a.step).join() === '0,1,2,3' && p.approvals[3].by === ME);
t.check('historique : les 4 étapes signées sont affichées', await t.ev(() => document.querySelectorAll('.history .h-approve').length === 4));

// 3. Refus : une raison est obligatoire, le demandeur la voit
await put({ ...base, id: 'p-ref', ref: 'PTW-REF', status: 'pending', step: 0, approver: ME, approvals: [], submittedAt: new Date().toISOString() });
await t.go('#/permit/p-ref'); await sleep(1200);
await t.ev(() => document.querySelector('[data-pgo="refuse"]').click()); await sleep(700);
await t.ev(() => document.querySelector('#pr-go').click()); await sleep(500);
t.check('refus sans raison : bloqué', (await get('p-ref')).status === 'pending');
await t.ev(() => { const n = document.querySelector('#pr-note'); n.value = 'Extincteur absent sur la zone'; document.querySelector('#pr-go').click(); }); await sleep(1200);
p = await get('p-ref');
t.check('refus motivé : permis refusé, raison et auteur gardés', p.status === 'refused' && p.refusal?.note === 'Extincteur absent sur la zone' && p.refusal?.by === ME && p.approver === null, p.refusal);
t.check('fiche refusée : la raison est affichée au demandeur', await t.ev(() => /Extincteur absent sur la zone/.test(document.querySelector('main').innerText)));
t.check('fiche refusée : plus de bouton pour signer', await t.ev(() => !document.querySelector('[data-pgo="approve"]')));

// 4. Un admin ne signe pas à la place de la personne désignée (le serveur le refuse) : pas de bouton
await put({ ...base, id: 'p-other', ref: 'PTW-OTH', status: 'pending', step: 1, approver: SAMIR, approvals: [{ step: 0, by: JAN, at: '2026-12-14T07:00:00Z' }], submittedAt: new Date().toISOString() });
await t.go('#/permit/p-other'); await sleep(1200);
t.check('admin non désigné : ni « Approuver » ni « Refuser »', await t.ev(() => !document.querySelector('[data-pgo="approve"]') && !document.querySelector('[data-pgo="refuse"]')));
await t.done('Permis à plusieurs signatures');
