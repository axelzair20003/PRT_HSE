// Scénario : PDF automatique rangé dans le Drive (permis approuvé, incident clôturé) — v5.67
import { start, S, ME, sleep } from './_harness.mjs';
const { ev, go, reload, check, done } = await start();
S.drv.on = true; S.drv.files = 3; await reload(); S.freeze = true;
const pid = await ev(async ME => { const db = await import('/js/db.js'); const p = (await db.all('permits')).find(p => p.projectId === 'proj-sam2a' && !p.deleted && p.type && p.type !== 'doc');
  Object.assign(p, { status: 'pending', approver: ME, step: 3, approvals: [], links: [] }); await db.put('permits', p); return p.id; }, ME);
await go('#/permit/' + pid);
await ev(() => document.querySelector('[data-pgo="approve"]')?.click()); await sleep(5000);
const p = await ev(async id => (await (await import('/js/db.js')).get('permits', id)), pid);
check('permis approuvé', p.status === 'approved', p.status);
check('PDF du permis envoyé au Drive (dossier de la fiche)', S.drv.uploads.some(u => /_approuve/.test(u) && u.includes(pid)), S.drv.uploads);
check('lien du PDF ajouté au permis', (p.links || []).some(l => l.auto), p.links);
S.drv.uploads.length = 0;
const iid = await ev(async () => { const db = await import('/js/db.js'); const i = (await db.all('incidents')).find(i => i.projectId === 'proj-sam2a' && !i.deleted);
  Object.assign(i, { stage: 'review', links: [], investigation: { immediateCauses: 'Test', rootCauses: 'Test' } }); await db.put('incidents', i); return i.id; });
await go('#/incident/' + iid);
await ev(() => document.querySelector('[data-igo="close"]')?.click()); await sleep(1200);
await ev(() => document.querySelector('.sheet .btn.primary')?.click()); await sleep(5000);
const i = await ev(async id => (await (await import('/js/db.js')).get('incidents', id)), iid);
check('incident clôturé', i.stage === 'closed', i.stage);
check('PDF de l’incident envoyé au Drive', S.drv.uploads.some(u => /_cloture/.test(u)), S.drv.uploads);
// sans Drive : rien ne part
S.drv.on = false; S.drv.uploads.length = 0; S.freeze = false; await reload(); S.freeze = true;
await ev(async ME => { const db = await import('/js/db.js'); const p = (await db.all('permits')).find(p => p.projectId === 'proj-sam2a' && !p.deleted && p.type && p.type !== 'doc');
  Object.assign(p, { status: 'pending', approver: ME, step: 3, approvals: [], links: [] }); await db.put('permits', p); }, ME);
await go('#/permit/' + pid); await ev(() => document.querySelector('[data-pgo="approve"]')?.click()); await sleep(4000);
check('sans Drive relié : aucun envoi', S.drv.uploads.length === 0, S.drv.uploads);
await done('PDF automatiques dans le Drive');
