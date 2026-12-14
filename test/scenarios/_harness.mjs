// Banc d'essai des scénarios : l'app tourne dans un vrai navigateur (Chrome), le serveur Supabase est simulé.
// Données 100 % fictives (aucun nom réel, aucune adresse réelle, aucune clé). Utilisé par test/scenarios/*.test.mjs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';

export const ROOT = normalize(join(import.meta.dirname, '..', '..'));
export const FIX = join(ROOT, 'test', 'fixtures');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
export const MOCK = 'https://mock.supabase.co';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const exp = Math.floor(Date.now() / 1000) + 86400 * 30;
export const jwt = (sub, aal = 'aal2', email = 'marc.dubois@example.com') => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', aal, exp, email })}.sig`;
export const ME = '11111111-1111-4111-8111-111111111111';
const JWT = jwt(ME);
const XS = ' garde-corps';
export const P = { s2: 'proj-sam2a', fl: 'proj-fleurus', mo: 'proj-mons' };
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const people = [
  [ME, 'Marc Dubois', 'marc.dubois@example.com', { [P.s2]: ['admin', 'cm', 'Entreprise générale'], [P.fl]: ['inspector', 'hse', 'Entreprise générale'] }],
  [uid(1), 'Samir Haddad', 'samir.haddad@example.com', { [P.s2]: ['inspector', 'hsem', 'Entreprise générale'] }],
  [uid(2), 'Thomas Leroy', 'thomas@example.com', { [P.s2]: ['inspector', 'site', 'Échafaudages Démo'], [P.fl]: ['admin', 'pm', 'Échafaudages Démo'], [P.mo]: ['inspector', 'foreman', 'Échafaudages Démo'] }],
  [uid(3), 'Lena Kowalski', 'lena@example.com', { [P.s2]: ['inspector', 'client_hse', 'Client Démo'] }],
  [uid(4), 'Jan Peeters', 'jan@example.com', { [P.s2]: ['inspector', 'worker', 'Électricité Démo'] }],
  [uid(5), 'Karim Maes', 'karim@example.com', { [P.s2]: ['inspector', 'crane', 'Levage Démo'], [P.mo]: ['inspector', 'crane', 'Levage Démo'] }],
];
const PERMS = { hsem: { obs: 'all', audit: 'all', permit: 'all' }, site: { obs: true, permit: true }, worker: { obs: true }, crane: { obs: true }, client_hse: { obs: 'all' }, foreman: { obs: true }, pm: {}, cm: {}, hse: { obs: 'all' } };
const rows = [];
for (const [id, name, email, ms] of people) for (const [pr, [role, job, company]] of Object.entries(ms)) rows.push({ id, name: id === ME ? name : name + XS, email, project: pr, role, job, company: company + XS, perms: PERMS[job] || {} });

/** état partagé du faux serveur (chaque scénario le modifie) */
export const S = { owner: false, freeze: false, inactive: false, auth: null, drv: { on: false, files: 0, err: null, uploads: [], started: false }, store: [], opened: null, sent: [], base: { edits: [], undos: [], log: [] } };
function api(url, method, body) {
  const u = new URL(url), path = u.pathname;
  if (S.auth) { const a = S.auth(path, method, body, u); if (a !== undefined) return a; } // scénario de connexion
  if (path.startsWith('/auth/v1/user')) return { id: ME, email: 'marc.dubois@example.com', aud: 'authenticated', role: 'authenticated', factors: [{ id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'Atlas' }] }; // double authentification déjà active (admin)
  if (path.startsWith('/auth/v1/')) return {};
  if (path === '/rest/v1/profiles') {
    const id = (u.searchParams.get('id') || '').replace('eq.', ''), x = people.find(p => p[0] === id) || people[0];
    return [{ id: x[0], name: x[1], email: x[2], role: S.owner && x[0] === ME ? 'admin' : 'inspector', owner: S.owner && x[0] === ME, active: S.inactive && x[0] === ME ? false : true, projects: Object.keys(x[3]), perms: {}, job: null, company: null }];
  }
  if (path === '/rest/v1/memberships') return rows.filter(r => r.id === ME).map(r => ({ user_id: ME, project: r.project, role: r.role, job: r.job, perms: r.perms, company: r.company, manager: null, active: true }));
  if (path === '/rest/v1/rpc/team_of') return rows.filter(r => r.project === body.p).map(r => ({ id: r.id, email: r.email, name: r.name, role: r.role, perms: r.perms, job: r.job, company: r.company, manager: null, active: true, owner: false, account_active: true, pending: false, code: null, created_at: '2026-11-02T08:00:00Z', projects: Object.keys(people.find(p => p[0] === r.id)[3]), global: false }))
    .concat(body.p === P.s2 ? [{ id: null, email: 'olivier@example.com', name: 'Olivier Simon', role: 'inspector', perms: {}, job: 'foreman', company: 'Sous-traitant Démo', manager: null, active: true, owner: false, account_active: true, pending: true, code: 'ABC123', created_at: '2026-12-07T08:00:00Z', projects: [P.s2], global: false }] : []);
  if (path === '/rest/v1/rpc/member_projects') return rows.filter(r => r.id === body.target && (r.id === ME || S.owner || rows.some(m => m.id === ME && m.project === r.project && m.role === 'admin'))).map(r => ({ project: r.project, role: r.role, job: r.job, company: r.company, perms: r.perms, active: true, manager: null }));
  if (path === '/rest/v1/rpc/directory') return rows.filter(r => rows.some(m => m.id === ME && m.project === r.project)).map(r => ({ id: r.id, name: r.name, job: r.job, company: r.company, role: r.role, projects: [r.project], manager: null, project: r.project }))
    .concat([{ id: uid(99), name: 'Équipe Atlas', job: null, company: null, role: null, projects: [], manager: null, project: null }]);
  if (path === '/rest/v1/rpc/link_info') return { ok: true, note: 'Projet de démonstration', expires: '2026-12-31', copy: false, locks: {} };
  if (path === '/rest/v1/rpc/drive_status') return S.drv.on ? { connected: true, provider: 'google', folder: 'Atlas – Chantier A', url: 'https://drive.google.com/drive/folders/x', at: '2026-12-12T12:00:00Z', by: 'Marc Dubois', files: S.drv.files, error: S.drv.err, folders: S.drv.folders || {}, slim: S.drv.slim || 0, saved: S.drv.saved || 0, backup: S.drv.backup || null } : null;
  if (path === '/functions/v1/drive/backup_now') { S.drv.backupNow = body; S.drv.backup = { at: new Date().toISOString(), docs: 193, bytes: 52000, ok: true, note: '193 fiches relues et identiques', n: 1 }; return { ok: true, docs: 193, bytes: 52000, note: '193 fiches relues et identiques' }; }
  if (path === '/functions/v1/drive/start') { S.drv.started = true; return { url: MOCK.replace(/\/$/, '') + '/fake-google' }; }
  if (path === '/functions/v1/drive/upload') { S.drv.last = body.data; S.drv.uploads.push(body.name + ' [doc ' + body.docId + '] (' + Math.round(body.data.length * 0.75 / 1024) + ' Ko)'); return { ok: true, url: 'https://drive.google.com/file/d/GID123/view', id: 'GID123', name: body.name + (/word/.test(body.mime) ? '.docx' : '.pdf') }; }
  if (path === '/functions/v1/drive/disconnect') { S.drv.on = false; return { ok: true }; }
  if (path === '/rest/v1/rpc/creator_doc_edit') { if (!S.owner) return { __status: 400, body: { message: 'not allowed: creators with two-step verification only' } }; S.base.edits.push(body); const id = S.base.log.length + 1; S.base.log.unshift({ id, at: '2026-12-14T12:00:00Z', by_name: 'Marc Dubois', doc_id: body.d, kind: 'observation', project: P.s2, path: body.p, before: body.expected, after: body.val, reason: body.why, undo_of: null, undone_at: null }); return { ok: true, id }; }
  if (path === '/rest/v1/rpc/creator_edit_log') return S.owner ? S.base.log : { __status: 400, body: { message: 'not allowed: creators with two-step verification only' } };
  if (path === '/rest/v1/rpc/creator_edit_undo') { S.base.undos.push(body); const l = S.base.log.find(x => x.id === body.i); if (l) l.undone_at = '2026-12-14T12:05:00Z'; return { ok: true }; }
  if (path.startsWith('/rest/v1/rpc/')) return null;
  if (S.inactive && path === '/rest/v1/docs' && method !== 'GET') return { __status: 403, body: { code: '42501', message: 'new row violates row-level security policy for table "docs"' } }; // compte bloqué : le serveur refuse
  if (path === '/rest/v1/docs' && method !== 'GET') S.sent.push(...[].concat(body)); // fiches reçues par le serveur (scénario hors ligne)
  if (path === '/rest/v1/docs') {
    const now = '2026-12-08T08:00:00Z', since = (u.searchParams.get('updated_at') || '').replace('gt.', '');
    if (method !== 'GET' || S.freeze || (since && since >= now)) return [];
    const d = '2026-12-08', O = uid(2), mk = (id, kind, data, owner = O) => ({ id, kind, owner, project: P.s2, data: { id, projectId: P.s2, owner, ...data }, deleted: false, updated_at: now });
    return [[P.s2, 'Chantier A' + XS, 'S2'], [P.fl, 'Chantier B', 'FL'], [P.mo, 'Chantier C', 'MO']].map(([id, name, code]) => ({ id, kind: 'project', owner: ME, project: id, data: { id, name, code, site: XS, emergency: XS, companyIds: ['sx1'], muster: [{ id: 'm1', name: XS }], roles: [{ id: 'r1', name: 'Rôle' + XS }] }, deleted: false, updated_at: now }))
      .concat([
        mk('sx1', 'sub', { name: 'Échafaudages Démo' + XS, contact: XS, phone: XS, docs: [{ type: XS, expiry: d }] }),
        mk('o1', 'observation', { type: 'act', date: d, description: XS, immediate: XS, zone: XS, inspectors: XS }),
        mk('a1', 'action', { observation: XS, corrective: XS, responsibility: XS, priority: 'High', status: 'Open', dueDate: d, comments: [{ by: O, text: XS, at: now }], history: [{ at: now, by: O, what: XS }] }),
        mk('i1', 'incident', { stage: 'validate', title: XS, description: XS, date: d, types: ['Injury'], severity: 'Serious', injury: { person: XS }, investigation: { causes: XS }, location: XS }),
        mk('p1', 'permit', { type: 'hot', status: 'pending', approver: ME, step: 0, startDate: d, endDate: d, description: XS, zone: XS, ref: 'PTW-1', x: { a__why: XS }, refusal: { note: XS } }),
        mk('r1', 'rams', { name: XS, status: 'pending', approver: ME, risks: [{ task: XS, hazard: XS, measures: XS }], description: XS }),
        mk('e1', 'event', { type: 'comm', title: XS, date: d, notes: XS, place: XS, attendees: [{ name: XS }] }),
        mk('q1', 'equipment', { cat: 'emergency', sub: 'Fire extinguisher', name: XS, serial: XS, zone: XS, reqs: ['ii'], next: { ii: d }, last: {} }),
        mk('c1', 'chemical', { name: XS, supplier: XS, use: XS, hazards: XS }),
        mk('l1', 'lift', { title: XS, status: 'pending', approver: ME, date: d, zone: XS, load: XS, crane: XS }),
        mk('ar1', 'article', { title: XS, body: XS, cat: XS }),
      ]);
  }
  if (path.startsWith('/storage/')) return null;
  return [];
}

/** Lance l'app connectée (ou sur l'écran de connexion si loggedIn: false) sur un téléphone 390 px */
export async function start({ loggedIn = true, viewport = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } } = {}) {
  const server = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(ROOT, p)); if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    try { let body = await readFile(file);
      if (p === '/js/config.js') body = Buffer.from(String(body).replace(/url: '[^']*'/, `url: '${MOCK}'`));
      if (p === '/index.html') body = Buffer.from(String(body).replaceAll('js/app.min.js', 'js/app.js').replace(/connect-src [^;]*;/, m => m.replace('connect-src', 'connect-src ' + MOCK)));
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }).end(body); } catch { res.writeHead(404).end(); }
  }).listen(0);
  const URL0 = `http://localhost:${server.address().port}/`;
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errs = [];
  const page = await browser.newPage(); await page.setBypassServiceWorker(true); await page.setViewport(viewport);
  page.on('pageerror', e => errs.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', r => {
    const url = r.url();
    if (url.startsWith('https://api.pwnedpasswords.com/')) return r.respond({ status: 200, contentType: 'text/plain', body: '' }); // jamais de vrai appel réseau
    if (!url.startsWith(MOCK)) return r.continue();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
    let body = {}; try { body = JSON.parse(r.postData() || '{}'); } catch { /* binaire */ }
    if (url.includes('/storage/v1/object/') && ['POST', 'PUT'].includes(r.method())) { S.store.push(decodeURIComponent(new URL(url).pathname.replace('/storage/v1/object/', ''))); return r.respond({ status: 200, contentType: 'application/json', headers: cors, body: '{"Key":"ok"}' }); }
    if (url.includes('/functions/v1/drive/file')) { S.opened = body; const f = body.photo ? 'photo.jpg' : 'plan.pdf';
      return r.respond({ status: 200, contentType: body.photo ? 'image/jpeg' : 'application/pdf', headers: { ...cors, 'x-file-name': f }, body: readFileSync(join(FIX, f)) }); }
    let out = api(url, r.method(), body);
    if (out && out.__status) return r.respond({ status: out.__status, contentType: 'application/json', headers: cors, body: JSON.stringify(out.body) });
    if (/vnd\.pgrst\.object/.test(r.headers()['accept'] || '') && Array.isArray(out)) out = out[0] ?? null;
    r.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(out) });
  });
  await page.evaluateOnNewDocument((s) => {
    localStorage.setItem('lang', 'fr'); localStorage.setItem('guideSeen', '1');
    if (s) localStorage.setItem('prt-hse-auth', JSON.stringify(s));
  }, loggedIn ? { access_token: JWT, refresh_token: 'r', token_type: 'bearer', expires_in: 86400 * 30, expires_at: exp, user: { id: ME, email: 'marc.dubois@example.com', aud: 'authenticated', role: 'authenticated', factors: [{ id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'Atlas' }] } } : null);
  const ev = (f, ...a) => page.evaluate(f, ...a);
  const go = async h => { await ev(x => { location.hash = x; }, h); await sleep(1600); };
  const reload = async () => { await page.reload({ waitUntil: 'networkidle0' }); await sleep(3500); };
  await page.goto(URL0, { waitUntil: 'networkidle0' }); await sleep(3500);
  if (loggedIn) await ev(async () => { const db = await import('/js/db.js'); await db.setMeta('project', 'proj-sam2a'); });
  // vérifications : chaque échec est noté, le scénario finit en rouge
  const fails = [], oks = [];
  const check = (name, ok, detail = '') => { (ok ? oks : fails).push(name + (ok || !detail ? '' : ' → ' + JSON.stringify(detail).slice(0, 300))); };
  const done = async title => {
    for (const e of errs.filter(e => !/404|Failed to load resource/.test(e))) fails.push('erreur JavaScript : ' + e);
    await browser.close(); server.close();
    console.log(`${fails.length ? '❌' : '✅'} ${title} : ${oks.length} vérification(s) OK${fails.length ? `, ${fails.length} échec(s)` : ''}`);
    fails.forEach(f => console.log('   ✗ ' + f));
    if (fails.length) process.exitCode = 1;
  };
  return { page, ev, go, reload, check, done, errs, URL0 };
}
