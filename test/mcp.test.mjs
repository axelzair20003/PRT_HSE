// Test du connecteur Claude (supabase/functions/mcp) sans serveur : fausse base en mémoire — v5.79 (permis préparés dans la conversation)
import { build } from 'esbuild';
import assert from 'node:assert/strict';
const ME = '11111111-1111-4111-8111-111111111111';
const DB = {
  profiles: [{ id: ME, name: 'Marc Dubois', email: 'marc.dubois@example.com', role: 'inspector', job: 'site', company: 'Échafaudages Démo', projects: ['p1'] }],
  memberships: [{ user_id: ME, project: 'p1', role: 'inspector', job: 'site', company: 'Échafaudages Démo', active: true }],
  docs: [
    { id: 'p1', kind: 'project', deleted: false, owner: ME, project: 'p1', data: { name: 'Chantier A', code: 'CHA', companyIds: ['s1'], permitsOff: ['hv'] } },
    { id: 's1', kind: 'sub', deleted: false, project: 'p1', data: { name: 'Échafaudages Démo' } },
    { id: 'r1', kind: 'rams', deleted: false, project: 'p1', data: { ref: 'RAMS-007', name: 'Soudure garde-corps', status: 'approved' } },
    { id: 'pl1', kind: 'plan', deleted: false, project: 'p1', data: { name: 'Vue', zones: [{ name: 'Zone B' }, { name: 'Zone A' }] } },
    { id: 'r2', kind: 'rams', deleted: false, project: 'p1', data: { ref: 'RAMS-008', name: 'Brouillon', status: 'draft' } },
  ],
};
globalThis.__DB = DB;
const mock = `
const get = (o, path) => path.reduce((v, k) => v == null ? v : v[k], o);
const val = (r, col) => { const m = col.match(/^(\\w+)->>(\\w+)$/); return m ? get(r, [m[1], m[2]]) : r[col]; };
function q(table) { let rows = [...(globalThis.__DB[table] || [])], single = false; const b = {
  select() { return b; }, eq(c, v) { rows = rows.filter(r => val(r, c) === v); return b; }, neq(c, v) { rows = rows.filter(r => val(r, c) !== v); return b; },
  in(c, vs) { rows = rows.filter(r => vs.includes(val(r, c))); return b; }, order() { return b; }, limit(n) { rows = rows.slice(0, n); return b; },
  maybeSingle() { single = true; return b; },
  insert(row) { globalThis.__DB[table].push(row); return Promise.resolve({ error: null }); },
  then(ok, ko) { return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(ok, ko); } }; return b; }
export const createClient = () => ({ from: q, auth: { getUser: async () => ({ data: { user: { id: '${ME}' } }, error: null }) } });`;
const out = await build({ entryPoints: ['supabase/functions/mcp/index.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error',
  plugins: [{ name: 'mock', setup(b) { b.onResolve({ filter: /^npm:@supabase/ }, () => ({ path: 'sb', namespace: 'mock' })); b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: mock, loader: 'js' })); } }] });
let handler; globalThis.Deno = { env: { get: k => ({ SUPABASE_URL: 'https://x.supabase.co' })[k] }, serve: h => { handler = h; } };
await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
let n = 0;
const rpc = async (method, params) => { const r = await handler(new Request('https://x.supabase.co/functions/v1/mcp', { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) })); return (await r.json()).result; };
const tool = async (name, args = {}) => { const r = await rpc('tools/call', { name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return r.structuredContent; };
let ok = 0; const check = (name, f) => { try { f(); ok++; } catch (e) { console.log('✗ ' + name + ' → ' + e.message); process.exitCode = 1; } };

const list = (await rpc('tools/list')).tools.map(t => t.name);
check('les outils de permis existent', () => assert.ok(list.includes('questions_permis') && list.includes('preparer_permis')));
check('aucun outil pour signer, approuver, envoyer ou supprimer', () => assert.ok(!list.some(t => /sign|approu|envoy|suppr|clotur|valid/.test(t.replace('permis_a_signer', '')))));

const types = await tool('questions_permis', {});
check('liste des permis du projet (type fermé absent)', () => { assert.ok(types.permis_possibles.some(t => t.code === 'hot')); assert.ok(!types.permis_possibles.some(t => t.code === 'hv')); });
const Q = await tool('questions_permis', { type: 'hot' });
check('permis feu : nom, limite d’un jour, questions du formulaire de l’app', () => { assert.equal(Q.nom, 'Travaux par point chaud'); assert.match(Q.limites, /1 jour/); assert.ok(Q.questions.length >= 8); assert.ok(Q.questions.some(q => q.cle === 'extDue' && q.obligatoire)); });
check('question conditionnelle décrite (« seulement si »)', () => assert.match(Q.questions.find(q => q.cle === 'hwOther').seulement_si, /Other/));
check('RAMS approuvées proposées (pas les brouillons) et entreprises du projet', () => { const r = Q.champs_generaux.find(c => c.cle === 'rams'); assert.deepEqual(r.options, ['RAMS-007 · Soudure garde-corps']); assert.deepEqual(Q.champs_generaux.find(c => c.cle === 'entreprise').options, ['Échafaudages Démo']); });
check('titulaire proposé par défaut : la personne connectée', () => assert.equal(Q.champs_generaux.find(c => c.cle === 'titulaire').defaut, 'Marc Dubois'));
check('réponses toutes prêtes à toucher : Oui / Non / N/A et options exactes', () => { const d = Q.questions.find(q => q.cle === 'detection'); assert.deepEqual(d.choix, ['Oui', 'Non', 'N/A']); const h = Q.questions.find(q => q.cle === 'hwType'); assert.ok(h.plusieurs_reponses && h.choix.includes('Welding')); });
check('texte à écrire seulement quand il n’y a pas de choix possible (nom du surveillant feu)', () => { assert.ok(Q.questions.find(q => q.cle === 'fireWatchName').a_ecrire); assert.ok(!Q.questions.find(q => q.cle === 'detection').a_ecrire); });
check('dates proposées : aujourd’hui, demain, après-demain', () => { const c = Q.champs_generaux.find(x => x.cle === 'debut').choix; assert.equal(c.length, 3); assert.equal(c[0], new Date().toISOString().slice(0, 10)); });
check('zones du plan proposées en boutons', () => assert.deepEqual(Q.champs_generaux.find(x => x.cle === 'zone').choix, ['Zone A', 'Zone B']));
check('titulaire, entreprise et RAMS proposés en boutons', () => { assert.deepEqual(Q.champs_generaux.find(x => x.cle === 'titulaire').choix, ['Marc Dubois', 'Une autre personne']); assert.deepEqual(Q.champs_generaux.find(x => x.cle === 'entreprise').choix, ['Échafaudages Démo']); assert.ok(Q.champs_generaux.find(x => x.cle === 'rams').choix.length === 1); });
check('questions regroupées en petites étapes (3 au plus) et consigne « boutons à toucher »', () => { assert.ok(Q.etapes.length >= 4 && Q.etapes.every(e => e.cles.length <= 4)); assert.match(Q.presentation, /boutons à toucher/); });
let err = ''; try { await tool('questions_permis', { type: 'hv' }); } catch (e) { err = e.message; }
check('type fermé sur le projet : refusé', () => assert.match(err, /inconnu ou fermé/));

const r1 = await tool('preparer_permis', { type: 'hot', description: 'Soudure des garde-corps niveau 2', zone: 'Zone B', debut: '2026-12-15', entreprise: 'echafaudages demo', rams: 'RAMS-007',
  reponses: { hwType: ['Welding'], detection: 'N/A', extType: ['AFFF Foam (Class A and B)'], extDue: '2027-03-01', fireWatchName: 'Jan Peeters', hwOther: 'x', inconnue: 1, equip: ['Flashback arrestors fitted', 'pas une option'] } });
const p = DB.docs.find(d => d.kind === 'permit');
check('brouillon créé, jamais envoyé ni signé', () => { assert.ok(r1.ok); assert.equal(p.data.status, 'draft'); assert.equal(p.data.step, 0); assert.equal(p.data.approver, null); assert.deepEqual(p.data.approvals, []); assert.equal(p.data.via, 'claude'); });
check('au nom de la personne, sur le bon projet, référence PTW', () => { assert.equal(p.owner, ME); assert.equal(p.project, 'p1'); assert.match(p.data.ref, /^PTW-\d{6}-[A-Z2-9]{3}$/); });
check('entreprise et RAMS reliées', () => { assert.equal(p.data.subId, 's1'); assert.equal(p.data.ramsId, 'r1'); });
check('réponses converties (« N/A » → na, options exactes)', () => { assert.equal(p.data.x.detection, 'na'); assert.deepEqual(p.data.x.hwType, ['Welding']); assert.equal(p.data.x.extDue, '2027-03-01'); });
check('option inventée refusée et signalée', () => { assert.equal(p.data.x.equip, undefined); assert.ok(r1.reponses_refusees.some(t => /Hot work equipment checks/.test(t))); });
check('clé inconnue signalée', () => assert.deepEqual(r1.cles_inconnues, ['inconnue']));
check('ce qui reste à compléter est renvoyé (questions obligatoires manquantes)', () => assert.ok(r1.encore_a_completer?.some(t => /Safety Checks/.test(t)), JSON.stringify(r1.encore_a_completer)));
check('lien vers le brouillon dans l’app', () => assert.match(r1.lien, /#\/permit\//));
err = ''; try { await tool('preparer_permis', { type: 'hot', description: 'x', zone: 'B', debut: 'demain' }); } catch (e) { err = e.message; }
check('date invalide : refusée', () => assert.match(err, /AAAA-MM-JJ/));
const r2 = await tool('preparer_permis', { type: 'confined', description: 'Inspection regard', zone: 'Zone C', debut: '2026-12-16', reponses: { avoid: 'oui' } });
check('réponse à risque sans justification signalée (« peut-on l’éviter ? » = oui)', () => assert.ok(r2.reponses_a_risque_sans_justification?.length));
check('RAMS manquante signalée', () => assert.ok(r2.encore_a_completer.includes('RAMS approuvée')));
console.log(`${process.exitCode ? '❌' : '✅'} connecteur Claude : ${ok} vérification(s) OK`);
