// Connexion + synchronisation avec Supabase.
// Principe : l'app reste 100 % utilisable hors ligne. Chaque écriture locale est
// journalisée (outbox) puis envoyée dès qu'il y a du réseau ; les données des autres
// (visibles uniquement par l'admin, filtrées par le serveur) sont récupérées en retour.
import { CLOUD } from './config.js';
import * as db from './db.js';
import { overallScore } from './calc.js';

export const enabled = !!(CLOUD.url && CLOUD.anonKey);
let sb = null;
export let session = null;
export let profile = null;
// v5.43 : un rôle par projet — BASE = le compte, MEMB = ses appartenances (rôle, fonction, droits, entreprise, N+1 par projet), CUR = projet ouvert
let BASE = null, MEMB = {}, CUR = null, LEGACY = false; // LEGACY : appartenances pas encore lues (1er lancement après la mise à jour, hors ligne)
const globalAdmin = () => BASE?.role === 'admin' || BASE?.owner === true;
/** Profil vu par l'app = le compte + son appartenance au projet ouvert */
function applyProject() {
  if (!BASE) { profile = null; return; }
  if (LEGACY) { profile = BASE; return; }
  const m = CUR ? MEMB[CUR] : null, mine = Object.keys(MEMB).filter(k => MEMB[k]?.active !== false);
  if (globalAdmin()) profile = { ...BASE, role: 'admin', ...(m ? { job: m.job || BASE.job || '', company: m.company || BASE.company || '', manager: m.manager || null } : {}) };
  else profile = { ...BASE, role: m && m.active !== false && m.role === 'admin' ? 'admin' : 'inspector', job: m?.job || '', perms: m?.perms || {}, company: m?.company || '', manager: m?.manager || null, projects: mine };
}
/** Le projet ouvert change : le rôle suit */
export function setProject(id) { CUR = id || null; applyProject(); }
export const memberships = () => MEMB;
/** Admin sur ce projet (créateur et admin général : partout) */
export const adminIn = p => !enabled || globalAdmin() || (LEGACY && realAdmin()) || (MEMB[p]?.role === 'admin' && MEMB[p]?.active !== false);
const anyAdmin = () => !enabled || globalAdmin() || (LEGACY && realAdmin()) || Object.values(MEMB).some(m => m.role === 'admin' && m.active !== false);

const KIND = { projects: 'project', inspections: 'inspection', actions: 'action', observations: 'observation', incidents: 'incident', permits: 'permit', rams: 'rams', events: 'event', equipment: 'equipment', chemicals: 'chemical', metrics: 'metric', articles: 'article', subs: 'sub', plans: 'plan', staff: 'staff', lifts: 'lift', eqreqs: 'eqreq', feedback: 'feedback', exzones: 'exzone' };
const ADMIN_ONLY = ['subs', 'plans', 'projects'];
const STORE = Object.fromEntries(Object.entries(KIND).map(([k, v]) => [v, k]));

// ---------- état de synchro (affiché dans l'app) ----------
export const status = { state: 'idle', pending: 0, last: null, error: null };
const listeners = new Set();
export const onStatus = f => { listeners.add(f); return () => listeners.delete(f); };
const emit = p => { Object.assign(status, p); listeners.forEach(f => f(status)); };

export const uid = () => session?.user?.id || null;
const realAdmin = () => !enabled || profile?.role === 'admin';
export const isRealAdmin = realAdmin;
// v4.69 : « Voir comme » — l'admin voit l'app avec les droits d'une fonction (aperçu à l'écran seulement : la synchro et le serveur restent admin)
let VIEW = null;
try { VIEW = JSON.parse(localStorage.getItem('viewAs') || 'null'); } catch { VIEW = null; }
export const viewAs = () => (VIEW && realAdmin() ? VIEW : null);
export function setViewAs(v) { VIEW = v || null; try { v ? localStorage.setItem('viewAs', JSON.stringify(v)) : localStorage.removeItem('viewAs'); } catch { /* stockage indisponible */ } }
export const isAdmin = () => !viewAs() && realAdmin();
/** v5.38 : fonction et entreprise de la personne (ou de l’aperçu « Voir comme ») */
export const myJob = () => (viewAs() ? viewAs().job : profile?.job) || '';
export const mySub = () => (viewAs() ? viewAs().perms?.ownSub : profile?.perms?.ownSub) || null;
/** v4.92 : créateur de l'app (au-dessus des admins de chantier). Tant que le serveur n'a pas la colonne, les admins comptent comme créateurs. */
export const isOwner = () => !viewAs() && realAdmin() && (!enabled || profile?.owner !== false);
/** v5.14 : admin de chantier = admin (pas créateur) limité à certains chantiers ; null = pas de limite */
export const myScope = () => (enabled && isAdmin() && !isOwner() && !globalAdmin() ? Object.keys(MEMB).filter(k => MEMB[k].role === 'admin' && MEMB[k].active !== false) : null);
/** v5.28.2 : admin d'entreprise = compte non admin, limité à une entreprise, qui gère les personnes de cette entreprise (vérifié au serveur) */
export const isCompAdmin = () => enabled && !viewAs() && !!profile && profile.role !== 'admin' && profile.perms?.compAdmin === true && !!profile.perms?.ownSub;
export const myComp = () => (isCompAdmin() ? profile.perms.ownSub : null);
/** v5.30 : propriétaire du projet (personne qui l'a reçu par lien ou par remise) — admin limité à ce projet */
export const isProjOwner = p => enabled && !viewAs() && isAdmin() && !isOwner() && !!p?.projOwnerEmail && String(p.projOwnerEmail).toLowerCase() === String(profile?.email || '').toLowerCase();
export const myName = () => profile?.name || profile?.email || '';
export const myEmail = () => profile?.email || '';

export async function init() {
  if (!enabled) return;
  sb = window.supabase.createClient(CLOUD.url, CLOUD.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'prt-hse-auth' },
    global: { fetch: timedFetch },
  });
  // v4.59 : au démarrage sans réseau (ou réseau trop faible), on ne bloque pas et on ne déconnecte pas :
  // la session enregistrée sur le téléphone suffit pour travailler ; elle se renouvelle quand le réseau revient
  const got = await Promise.race([sb.auth.getSession().then(r => r.data.session).catch(() => null), new Promise(r => setTimeout(() => r(null), 5000))]);
  session = got || storedSession();
  sb.auth.onAuthStateChange((e, s) => { if (s || e === 'SIGNED_OUT' && !storedSession()) session = s; });
  if (session) { BASE = await db.getMeta('profile'); MEMB = await db.getMeta('memberships', null); LEGACY = !MEMB; MEMB ||= {}; CUR = await db.getMeta('project'); applyProject();
    if (BASE) loadProfile(); else await Promise.race([loadProfile(), new Promise(r => setTimeout(r, 6000))]); }
  db.setBlobResolver(fetchBlob);
  // v5.75 : sans réseau, le bandeau le dit tout de suite et compte chaque saisie gardée dès son enregistrement
  const offNow = () => { if (enabled && session && !navigator.onLine) { emit({ state: 'offline' }); refreshPending().catch(() => {}); } };
  db.onWrite(store => { if (KIND[store]) { offNow(); syncSoon(); } });
  window.addEventListener('online', () => syncSoon(300));
  window.addEventListener('offline', offNow);
  window.addEventListener('prt:blob-deleted', async e => { const l = await db.getMeta('blobDeletes', []); if (!l.includes(e.detail)) { l.push(e.detail); await db.setMeta('blobDeletes', l); } });
  // v5.63 : synchro toutes les 60 s seulement quand l'app est à l'écran ; au retour, synchro tout de suite
  setInterval(() => { if (document.visibilityState !== 'hidden') syncSoon(0); }, 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncSoon(300); });
  await refreshPending();
}

/** Session enregistrée sur le téléphone (même expirée) : permet de travailler hors ligne sans être renvoyé à l'écran de connexion */
function storedSession() {
  try { const x = JSON.parse(localStorage.getItem('prt-hse-auth') || 'null'); return x?.user?.id ? x : null; } catch { return null; }
}
/** v4.59 : aucune requête ne reste bloquée indéfiniment (signal faible en sous-sol) — sinon tout l'envoi restait figé jusqu'au redémarrage de l'app */
function timedFetch(input, init = {}) {
  const ms = init.body instanceof Blob || init.body instanceof ArrayBuffer || init.body instanceof FormData ? 60_000 : 25_000;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(new DOMException('Délai dépassé', 'TimeoutError')), ms);
  if (init.signal) { if (init.signal.aborted) ctl.abort(init.signal.reason); else init.signal.addEventListener('abort', () => ctl.abort(init.signal.reason), { once: true }); }
  return fetch(input, { ...init, signal: ctl.signal }).finally(() => clearTimeout(t));
}

async function loadProfile() {
  try {
    const [{ data, error }, ms] = await Promise.all([sb.from('profiles').select('*').eq('id', uid()).single(), sb.from('memberships').select('*').eq('user_id', uid())]);
    if (error) throw error;
    BASE = data; await db.setMeta('profile', data);
    if (!ms.error) { MEMB = Object.fromEntries((ms.data || []).map(m => [m.project, { role: m.role, job: m.job || '', perms: m.perms || {}, company: m.company || '', manager: m.manager || null, active: m.active }])); await db.setMeta('memberships', MEMB); LEGACY = false; }
    applyProject();
    // un droit d'aperçu vient d'être accordé : on récupère aussi l'historique de l'équipe
    const key = OPT_IN.map(k => k + ':' + Object.values(MEMB).some(m => m.perms?.[k] === true)).join(',');
    if (key !== await db.getMeta('optInSeen')) { await db.setMeta('optInSeen', key); await db.setMeta('pullCursors', {}); }
  } catch { BASE = await db.getMeta('profile'); MEMB = await db.getMeta('memberships', null); LEGACY = !MEMB; MEMB ||= {}; applyProject(); }
}

const friendly = e => {
  const m = e?.message || String(e);
  if (/invalid login/i.test(m)) return new Error('Email ou mot de passe incorrect.');
  if (/bad invite code/i.test(m)) return new Error('Code d’invitation incorrect : utilisez le lien reçu dans le message d’invitation.');
  if (/database error saving new user|not invited/i.test(m)) return new Error('Adresse non invitée ou code d’invitation incorrect. Utilisez le lien reçu, ou demandez une nouvelle invitation.');
  if (/already registered|already been registered/i.test(m)) return new Error('Ce compte existe déjà : utilisez « Se connecter ».');
  if (/password should|at least/i.test(m)) return new Error('Mot de passe trop court (8 caractères minimum).');
  if (/fetch|network/i.test(m)) return new Error('Pas de connexion internet. La première connexion nécessite du réseau.');
  return new Error(m);
};

/** v5.15 : compte sans e-mail (ouvriers) = identifiant « prenom.nom.1234 », stocké avec un domaine réservé qui ne reçoit jamais de courrier */
export const NO_MAIL = '@atlas.invalid';
export const loginId = v => { const t = String(v || '').trim().toLowerCase(); return t && !t.includes('@') ? t + NO_MAIL : t; };
export const shownId = v => String(v || '').endsWith(NO_MAIL) ? String(v).slice(0, -NO_MAIL.length) : String(v || '');
export async function signIn(email, password) {
  const { data, error } = await sb.auth.signInWithPassword({ email: loginId(email), password });
  if (error) throw friendly(error);
  session = data.session;
  if (mfaPending()) return { mfa: true }; // v5.3 : le code à 6 chiffres est demandé avant d'ouvrir l'app
  await finishLogin(); return { mfa: false };
}
export async function finishLogin() { await loadProfile(); await afterLogin(); }

// ---------- v5.3 : double authentification (code à 6 chiffres d'une app d'authentification) ----------
const jwtPart = t => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; } };
/** Facteurs vérifiés de ce compte (lus dans la session, marche hors ligne) */
export const mfaFactors = () => (session?.user?.factors || []).filter(f => f.status === 'verified');
/** Vrai si ce compte a la double authentification et que cette session n'a pas encore donné le code */
export const mfaPending = () => !!session && mfaFactors().length > 0 && jwtPart(session.access_token || '').aal !== 'aal2';
export const mfaOn = () => mfaFactors().length > 0;
async function refreshSession() { const { data } = await sb.auth.getSession(); if (data.session) session = data.session; }
/** Vérifie le code de la double authentification pour cette session */
export async function mfaVerify(code) {
  const f = mfaFactors()[0]; if (!f) throw new Error('Aucune double authentification sur ce compte');
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: f.id, code: String(code).replace(/\D/g, '') });
  if (error) throw new Error(/invalid|expired/i.test(error.message) ? 'Code incorrect ou expiré. Prenez le code affiché maintenant.' : friendly(error).message);
  await refreshSession();
}
/** Commence l'activation : renvoie le QR code à scanner et la clé à taper à la main */
export async function mfaEnroll() {
  const { data: list } = await sb.auth.mfa.listFactors();
  for (const f of (list?.all || []).filter(f => f.status !== 'verified')) await sb.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
  const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Atlas ' + new Date().toISOString().slice(0, 16), issuer: 'Atlas HSE' });
  if (error) throw friendly(error);
  return { id: data.id, qr: data.totp.qr_code, secret: data.totp.secret, uri: data.totp.uri };
}
/** Termine l'activation avec le premier code */
export async function mfaConfirm(factorId, code) {
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: String(code).replace(/\D/g, '') });
  if (error) throw new Error(/invalid|expired/i.test(error.message) ? 'Code incorrect. Vérifiez l’heure du téléphone et prenez le code affiché maintenant.' : friendly(error).message);
  await sb.auth.refreshSession().catch(() => {}); await refreshSession();
}
/** Désactive la double authentification de ce compte (le code a déjà été donné dans cette session) */
export async function mfaDisable() {
  for (const f of mfaFactors()) { const { error } = await sb.auth.mfa.unenroll({ factorId: f.id }); if (error) throw friendly(error); }
  await sb.auth.refreshSession().catch(() => {}); await refreshSession();
}
/** Admin ou créateur : retire la double authentification d'une personne qui a perdu son téléphone */
export async function adminResetMfa(id) {
  const { error } = await sb.rpc('admin_reset_mfa', { target: id });
  if (error) throw friendly(error);
}
/** v5.41 : refuse un mot de passe déjà vu dans des fuites (Have I Been Pwned, k-anonymat : seuls 5 caractères de l'empreinte SHA-1 partent, jamais le mot de passe).
 *  Remplace le réglage Supabase réservé à l'offre payante. Sans réseau, on laisse passer. */
export async function pwLeaked(pw) {
  try {
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(pw)))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const r = await fetch('https://api.pwnedpasswords.com/range/' + h.slice(0, 5), { headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) return false;
    return (await r.text()).split('\n').some(l => { const [s, n] = l.trim().split(':'); return s === h.slice(5) && +n > 0; });
  } catch { return false; }
}
const LEAKED = 'Ce mot de passe apparaît dans des fuites de données connues : choisissez-en un autre.';
export async function signUp(email, password, name, code = '') {
  if (await pwLeaked(password)) throw new Error(LEAKED);
  const { data, error } = await sb.auth.signUp({ email: loginId(email), password, options: { data: { name: name.trim(), code: code.trim().toUpperCase() } } });
  if (error) throw friendly(error);
  if (!data.session) throw new Error('Compte créé, mais Supabase demande une confirmation par email : désactivez « Confirm email » (voir guide).');
  session = data.session; await loadProfile(); await afterLogin();
}
/** Changer son propre mot de passe (connecté) */
export async function changePassword(pw) {
  if (await pwLeaked(pw)) throw new Error(LEAKED);
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) throw friendly(error);
}
/** Admin : mot de passe provisoire pour un inspecteur qui l'a oublié (pas besoin d'email) */
export async function adminSetPassword(id, pw) {
  const { error } = await sb.rpc('admin_set_password', { target: id, new_password: pw });
  if (error) throw friendly(error);
}
export async function signOut() {
  try { await sync(); } catch { /* on déconnecte quand même */ }
  const left = await db.outboxCount(Object.keys(KIND));
  if (left) throw new Error(`${left} élément(s) pas encore envoyé(s). Connectez-vous à internet avant de vous déconnecter.`);
  await sb.auth.signOut();
  await db.wipe();
}

/** Les audits faits avant la connexion deviennent ceux de l'utilisateur */
async function afterLogin() {
  for (const store of ['inspections', 'actions', 'observations', 'incidents', 'permits', 'rams', 'events', 'equipment', 'chemicals', 'metrics', 'articles', 'lifts', 'eqreqs', 'exzones']) {
    for (const r of await db.all(store, { includeDeleted: true })) if (!r.owner) await db.put(store, { ...r, owner: uid() });
  }
  if (!anyAdmin()) { // l'inspecteur reçoit les sous-traitants/plans du serveur
    for (const store of ADMIN_ONLY) {
      const ids = (await db.outboxAll()).filter(o => o.store === store).map(o => o.seq);
      await db.outboxClear(ids);
    }
  }
  await sync();
}

// ---------- synchronisation ----------
let timer = null, running = null;
export function syncSoon(ms = 2500) {
  if (!enabled || !session) return;
  clearTimeout(timer); timer = setTimeout(() => sync().catch(() => {}), ms);
}
export async function refreshPending() {
  if (!enabled) return;
  emit({ pending: await db.outboxCount(Object.keys(KIND)) });
}
export function sync() {
  if (!enabled || !session) return Promise.resolve();
  if (running) return running;
  running = (async () => {
    if (!navigator.onLine) { emit({ state: 'offline' }); await refreshPending(); return; }
    emit({ state: 'syncing', error: null });
    try {
      await push();
      await purgeRemoteBlobs();
      await pull();
      await refreshDirectory().catch(() => {});
      await db.setMeta('lastSync', new Date().toISOString());
      emit({ state: 'ok', last: new Date().toISOString() });
    } catch (e) {
      console.warn('sync', e);
      const net = !navigator.onLine || /fetch|network|délai|timeout|abort|retryable|load failed/i.test(`${e?.name || ''} ${e?.message || ''}`); // réseau absent ou trop faible : pas une « erreur »
      emit({ state: net ? 'offline' : 'error', error: net ? null : friendly(e).message });
    } finally { await refreshPending(); }
  })().finally(() => { running = null; });
  return running;
}

const photosOf = (store, r) => store === 'inspections' ? [...Object.values(r.scores || {}).flatMap(s => s?.photos || []), ...(r.goods || []).flatMap(g => g.photos || []), r.signature?.blobId]
  : store === 'actions' ? [...(r.photos || []), ...(r.photosAfter || [])] : store === 'observations' || store === 'incidents' || store === 'permits' ? [...(r.photos || [])] : store === 'rams' ? [...(r.photos || []), ...(r.signatures || []).map(x => x.blobId)] : store === 'events' ? [...(r.photos || []), ...(r.attendees || []).map(x => x.blobId)] : store === 'equipment' ? [...(r.photos || []), ...(r.moves || []).map(m => m.sig?.blobId), ...(r.issues || []).map(m => m.sig?.blobId)] : store === 'eqreqs' ? [r.sign?.blobId, r.signBack?.blobId] : store === 'chemicals' || store === 'metrics' ? [...(r.photos || [])] : store === 'plans' ? [r.blobId] : store === 'projects' ? [r.logoId, r.logo2Id, r.logo3Id, r.appLogoId, r.reportCfg?.coverId, ...Object.values(r.reportCfg?.pages || {}).flat().flatMap(x => x?.photos || [])] : store === 'subs' ? [r.logoId] : [];
const blobPath = (store, owner, id, rec = null) => ADMIN_ONLY.includes(store) ? { bucket: 'shared', path: id } : { bucket: 'photos', path: `${rec?.photoBy?.[id] || owner}/${id}` };
/** Personnes qui ont accès à l'action : créateur, personne assignée, vérificateur (et ceux qui l'ont eue avant) */
const participantsOf = (r, owner) => [...new Set([...(r.participants || []), owner, r.assignee, r.verifier].filter(Boolean))];

// v5.61 : fiche → ligne du serveur (participants, éditeurs…) ; mode « update » pour la fiche d'un autre
function rowOf(store, rec) {
  const owner = rec.owner || uid(), recP = store === 'projects' ? rec?.id : rec?.projectId;
  const data = { ...rec, owner }; delete data._base;
  if (store === 'actions') data.participants = participantsOf(rec, owner);
  if (store === 'metrics') data.participants = [...new Set([owner, rec.validator, rec.validation?.by, rec.returned?.by].filter(Boolean))];
  if (store === 'incidents') {
    data.editors = [...new Set([rec.leader, ...(rec.team || []), ...(rec.qhse || [])].filter(Boolean))];
    data.participants = [...new Set([owner, rec.manager, rec.opsManager, ...(rec.info || []), ...(rec.involved || []), ...data.editors, ...(rec.participants || [])].filter(Boolean))];
  }
  if (store === 'permits') data.participants = [...new Set([owner, rec.approver, ...(rec.approvals || []).map(a => a.by), rec.refusal?.by, ...(rec.participants || [])].filter(Boolean))];
  if (store === 'lifts') data.participants = [...new Set([owner, rec.approver, ...(rec.approvals || []).map(a => a.by), rec.approval?.by, rec.refusal?.by, ...(rec.participants || [])].filter(Boolean))];
  if (store === 'rams') {
    data.editors = [...new Set([rec.supervisor, rec.ehsLead].filter(Boolean))];
    data.participants = [...new Set([owner, rec.approver, ...(rec.approvals || []).map(a => a.by), rec.approval?.by, rec.refusal?.by, ...data.editors, ...(rec.participants || [])].filter(Boolean))];
  }
  return { owner, recP, data, update: owner !== uid() && !adminIn(recP) };
}
const BATCH = 100;
async function push() {
  const out = await db.outboxAll();
  const bases = await db.getMeta('bases', {}); // v5.49 : version du serveur vue en dernier, fiche par fiche
  const groups = new Map();
  const done = [];
  for (const o of out) {
    if (!KIND[o.store]) { done.push(o.seq); continue; }
    const k = o.store + '|' + o.recordId;
    (groups.get(k) || groups.set(k, []).get(k)).push(o);
  }
  // v5.61 : fiches simples (les miennes, sans photo à envoyer) → envoi par paquets de 100 ; le reste fiche par fiche
  const lists = [...groups.values()], single = [], batch = [];
  for (const list of lists) {
    const { store, recordId } = list[0];
    const rec = await db.get(store, recordId);
    const ok = rec && store !== 'inspections' && !ADMIN_ONLY.includes(store) && !photosOf(store, rec).some(Boolean) && !rowOf(store, rec).update;
    (ok ? batch : single).push({ list, store, rec });
  }
  for (let i = 0; i < batch.length; i += BATCH) {
    const part = batch.slice(i, i + BATCH);
    const rows = part.map(({ store, rec }) => { const r = rowOf(store, rec), bk = store + '|' + rec.id; if (bases[bk]) r.data._base = bases[bk]; return { id: rec.id, kind: KIND[store], owner: r.owner, project: rec.projectId || null, data: r.data, deleted: !!rec.deleted }; });
    const { data: saved, error } = await sb.from('docs').upsert(rows).select('id,kind,updated_at');
    if (error) { if (!refused(error) && !isConflict(error) && !/23505|duplicate/i.test(`${error.code} ${error.message}`)) { await db.setMeta('bases', bases); await db.outboxClear(done); throw error; } single.push(...part); continue; }
    for (const r of saved || []) bases[STORE[r.kind] + '|' + r.id] = r.updated_at;
    for (const { list } of part) done.push(...list.map(o => o.seq));
  }
  for (const { list } of single) await pushGroup(list, bases, done);
  await db.setMeta('bases', bases);
  await db.outboxClear(done);
}
async function pushGroup(list, bases, done) {
    const { store, recordId } = list[0];
    const seqs = list.map(o => o.seq);
    const rec = await db.get(store, recordId);
    // une entreprise ajoutée par un utilisateur (conducteur) part au serveur ; le reste du paramétrage reste à l'admin
    const recP = store === 'projects' ? rec?.id : rec?.projectId;
    if (!rec || (ADMIN_ONLY.includes(store) && !adminIn(recP) && !(store === 'subs' && rec.owner && rec.owner === uid()))) { done.push(...seqs); return; }
    const owner = rec.owner || uid();
    try {
      for (const id of photosOf(store, rec).filter(Boolean)) await uploadBlob(id, blobPath(store, owner, id, rec), SLIM.has(recP));
      const bk = store + '|' + rec.id, data = { ...rec, owner };
      delete data._base; if (bases[bk]) data._base = bases[bk];
      if (store === 'actions') data.participants = participantsOf(rec, owner);
      if (store === 'metrics') data.participants = [...new Set([owner, rec.validator, rec.validation?.by, rec.returned?.by].filter(Boolean))];
      // incident : qui le voit (déclarant, QHSE, responsables, pour info, enquête) et qui peut faire l'enquête
      if (store === 'incidents') {
        data.editors = [...new Set([rec.leader, ...(rec.team || []), ...(rec.qhse || [])].filter(Boolean))];
        data.participants = [...new Set([owner, rec.manager, rec.opsManager, ...(rec.info || []), ...(rec.involved || []), ...data.editors, ...(rec.participants || [])].filter(Boolean))];
      }
      // permis : demandeur + approbateurs ; RAMS : auteur, approbateur, superviseur et EHS lead (qui font signer)
      if (store === 'permits') data.participants = [...new Set([owner, rec.approver, ...(rec.approvals || []).map(a => a.by), rec.refusal?.by, ...(rec.participants || [])].filter(Boolean))];
      if (store === 'lifts') data.participants = [...new Set([owner, rec.approver, ...(rec.approvals || []).map(a => a.by), rec.approval?.by, rec.refusal?.by, ...(rec.participants || [])].filter(Boolean))];
      if (store === 'rams') {
        data.editors = [...new Set([rec.supervisor, rec.ehsLead].filter(Boolean))];
        data.participants = [...new Set([owner, rec.approver, ...(rec.approvals || []).map(a => a.by), rec.approval?.by, rec.refusal?.by, ...data.editors, ...(rec.participants || [])].filter(Boolean))];
      }
      // action d'un autre (qu'on m'a assignée ou que je dois vérifier) : simple mise à jour, le propriétaire ne change pas
      const { data: saved, error } = owner !== uid() && !adminIn(recP)
        ? await sb.from('docs').update({ data, deleted: !!rec.deleted }).eq('id', rec.id).select('updated_at')
        : await sb.from('docs').upsert({ id: rec.id, kind: KIND[store], owner, project: store === 'projects' ? rec.id : (rec.projectId || null), data, deleted: !!rec.deleted }).select('updated_at');
      if (error) throw error;
      if (saved?.[0]?.updated_at) bases[bk] = saved[0].updated_at;
      // aperçu de l'audit (sans notes détaillées, commentaires ni photos) : visible des HSE qui ont le droit « aperçu équipe »
      if (store === 'inspections') {
        const { error: e2 } = await sb.from('docs').upsert({
          id: 'sum-' + rec.id, kind: 'summary', owner, project: rec.projectId || null, data: summaryOf(rec), deleted: !!rec.deleted,
        });
        if (e2) throw e2;
      }
      done.push(...seqs);
    } catch (e) {
      // v5.49 : quelqu'un a modifié la même fiche entre-temps → on garde sa version, la mienne est mise de côté (accueil : garder / remettre)
      if (isConflict(e)) {
        try {
          const { data: cur } = await sb.from('docs').select('*').eq('id', rec.id).maybeSingle();
          const cf = await db.getMeta('conflicts', {});
          cf[store + '|' + recordId] = { store, id: recordId, ref: rec.ref || rec.title || rec.name || rec.observation || rec.description || '', mine: rec, at: new Date().toISOString() };
          await db.setMeta('conflicts', cf);
          if (cur) { await db.putRaw(store, { ...cur.data, id: cur.data?.id || cur.id, owner: cur.owner, deleted: cur.deleted, updatedAt: cur.updated_at }); bases[store + '|' + recordId] = cur.updated_at; }
        } catch (x) { console.warn('conflit', x); }
        done.push(...seqs); return;
      }
      if (!refused(e)) { await db.setMeta('bases', bases); await db.outboxClear(done); throw e; }        // réseau : on réessaiera plus tard
      await loadProfile();
      if (profile && profile.active === false) { await db.outboxClear(done); throw new Error('Votre accès a été bloqué par l’administrateur HSE. Vos audits restent sur ce téléphone.'); }
      // refusé par le serveur (droits retirés, projet non autorisé…) : on le met de côté au lieu de bloquer tout l'envoi
      const rej = await db.getMeta('rejected', {});
      rej[store + '|' + recordId] = { store, id: recordId, ref: rec.ref || rec.title || rec.name || '', at: new Date().toISOString() };
      await db.setMeta('rejected', rej);
      done.push(...seqs);
    }
}
const isConflict = e => e?.code === 'AT409' || /conflit/i.test(e?.message || '');
/** v5.49 : modifications mises de côté (quelqu'un d'autre avait changé la fiche) */
export async function conflicts() { return Object.entries(await db.getMeta('conflicts', {})).map(([k, v]) => ({ key: k, ...v })); }
/** garder = true : on remet ma version par-dessus l'actuelle ; false : on garde l'actuelle */
export async function resolveConflict(key, keepMine) {
  const cf = await db.getMeta('conflicts', {}), c = cf[key]; if (!c) return;
  delete cf[key]; await db.setMeta('conflicts', cf);
  if (keepMine) { const cur = await db.get(c.store, c.id); await db.put(c.store, { ...c.mine, updatedAt: cur?.updatedAt }); sync().catch(() => {}); }
}
const refused = e => /row-level security|permission denied|42501|violates|not allowed|unauthorized|403/i.test(`${e?.code || ''} ${e?.message || ''} ${e?.statusCode || ''}`);
/** Éléments refusés par le serveur (à signaler à l'admin) */
export async function rejected() { return Object.values(await db.getMeta('rejected', {})); }
export async function clearRejected() { await db.setMeta('rejected', {}); }

function summaryOf(i) {
  const o = overallScore(i.scores || {}, i.bonus, i.penalty);
  return { id: i.id, date: i.date, zone: i.zone || '', area: i.area || null, pin: i.pin || null, planId: i.planId || null, projectId: i.projectId || null,
    subIds: i.subIds || (i.subId ? [i.subId] : []), visitId: i.visitId || null, inspectors: i.inspectors || '', ref: i.ref || '',
    pct: o.pct, done: o.themes.reduce((a, t) => a + t.done, 0) };
}
/** Aperçu des audits des autres HSE (droit « aperçu équipe ») */
export async function teamAudits() { return Object.values(await db.getMeta('teamAudits', {})).filter(a => !a.deleted); }

/** Photos effacées dans l'app → effacées aussi du stockage (sinon on paie pour des photos inutiles) */
async function purgeRemoteBlobs() {
  const ids = await db.getMeta('blobDeletes', []);
  if (!ids.length) return;
  const paths = await db.getMeta('blobPaths', {});
  for (const id of ids) {
    const p = paths[id] || { bucket: 'photos', path: `${uid()}/${id}` };
    if (p.bucket === 'shared' && !anyAdmin()) continue;
    await sb.storage.from(p.bucket).remove(p.bucket === 'photos' ? [p.path, slimPath(p.path)] : [p.path]).catch(() => {});
    delete paths[id];
  }
  await db.setMeta('blobPaths', paths); await db.setMeta('blobDeletes', []);
}

// v5.69 : projet relié à un Drive → une copie légère (640 px) de chaque photo part aussi (…/slim/<id>) ;
// 30 jours après la copie confirmée dans le Drive, le serveur la met à la place de l'original (l'original reste dans le Drive).
const SLIM = new Set();
export function setSlimProject(pid, on) { if (pid) on ? SLIM.add(pid) : SLIM.delete(pid); }
const slimPath = p => p.replace(/\/([^/]+)$/, '/slim/$1');
async function uploadBlob(id, { bucket, path }, slim = false) {
  const r = await db.blobRecord(id);
  if (!r || r.synced) return;
  const { error } = await sb.storage.from(bucket).upload(path, r.blob, { upsert: true, contentType: r.type || 'image/jpeg' });
  if (error && !/exists/i.test(error.message)) throw error;
  if (slim && bucket === 'photos' && /^image\/(jpeg|png|webp)$/.test(r.type || 'image/jpeg')) {
    try {
      const { compressImage } = await import('./images.js');
      const s = await compressImage(r.blob, 640, 0.6);
      if (s && s.size < r.blob.size * 0.8) await sb.storage.from('photos').upload(slimPath(path), s, { upsert: true, contentType: 'image/jpeg' });
    } catch (e) { console.warn('copie légère', id, e); } // jamais bloquant : l'original est parti
  }
  await db.markBlobSynced(id);
}

// v5.61 : synchronisation projet par projet (index serveur projet + date) — tient 3 chantiers × 500 personnes
// Les gros volumes (observations, audits, communication) : seulement les 3 derniers mois au premier chargement ;
// le reste (matériel, produits, entreprises, plans, actions, permis, RAMS, incidents…) toujours en entier.
const WIN_KINDS = ['observation', 'inspection', 'summary', 'event'];
const WIN_DAYS = 92, OVERLAP_MS = 5_000, PAGE = 500; // v5.63 : 5 s suffisent (heure exacte de chaque fiche depuis la 5.61)
/** Projets à synchroniser : mes appartenances, ou tous les projets pour l'équipe Atlas */
async function pullProjects() {
  if (LEGACY) return null;
  if (!globalAdmin()) return Object.keys(MEMB).filter(k => MEMB[k]?.active !== false);
  const { data, error } = await sb.from('docs').select('id').eq('kind', 'project');
  if (error) throw error;
  return (data || []).map(r => r.id);
}
/** Écrit une page reçue du serveur (une seule transaction locale) */
async function applyRows(rows, ctx) {
  const pendingSet = new Set((await db.outboxAll()).map(o => o.store + '|' + o.recordId));
  const batch = [];
  for (const row of rows) {
    if (row.kind === 'catalog' && row.id === 'catalog-absences') { await db.setMeta('absences', row.data?.list || []); continue; }
    if (row.kind === 'catalog' && row.id === 'catalog-roles') { await db.setMeta('roleTemplates', row.data?.list || []); continue; }
    if (row.kind === 'catalog') { await db.setMeta('catalog', row.data); await db.setMeta('catalogSynced', row.data?.importedAt || ''); continue; }
    if (row.kind === 'summary') {
      if (!adminIn(row.project) && row.owner !== uid()) ctx.team[row.data.id] = { ...row.data, owner: row.owner, deleted: row.deleted, updatedAt: row.updated_at };
      continue;
    }
    const store = STORE[row.kind];
    if (!store) continue;
    if (!pendingSet.has(store + '|' + row.id)) {
      const d = { ...row.data }; delete d._base;
      batch.push([store, { ...d, id: row.data?.id || row.id, owner: row.owner, deleted: row.deleted, updatedAt: row.updated_at }]);
      ctx.bases[store + '|' + row.id] = row.updated_at;
    }
    for (const id of photosOf(store, row.data || {}).filter(Boolean)) ctx.paths[id] = blobPath(store, row.owner, id, row.data);
  }
  // un document mal formé ne doit jamais bloquer toute la synchronisation : en cas d'échec, fiche par fiche
  try { await db.putRawMany(batch); } catch { for (const [s, o] of batch) { try { await db.putRaw(s, o); } catch (e) { console.warn('doc ignoré', o.id, e); } } }
}
async function pullOne(pid, since, ctx, opts = {}) {
  let from = since ? new Date(Date.parse(since) - OVERLAP_MS).toISOString() : '1970-01-01T00:00:00Z', max = since || null;
  for (;;) {
    let q = sb.from('docs').select('*').gt('updated_at', from).order('updated_at').limit(PAGE);
    q = pid === '_none' ? q.is('project', null) : q.eq('project', pid);
    if (opts.win) q = q.or(`kind.not.in.(${WIN_KINDS.join(',')}),updated_at.gt."${opts.win}"`);
    const { data, error } = await q;
    if (error) throw error;
    await applyRows(data, ctx);
    if (data.length) { from = data[data.length - 1].updated_at; if (!max || from > max) max = from; }
    if (data.length < PAGE) break;
  }
  return max;
}
async function pull() {
  const ctx = { paths: await db.getMeta('blobPaths', {}), team: await db.getMeta('teamAudits', {}), bases: await db.getMeta('bases', {}) };
  const pids = await pullProjects();
  let cur = await db.getMeta('pullCursors', null);
  if (!cur) { // passage à la 5.61 : ce téléphone a déjà tout reçu jusqu'au dernier passage
    const lp = await db.getMeta('lastPull', null); cur = {};
    if (lp && lp > '1970-01-02') for (const k of ['_none', ...(pids || [])]) cur[k] = lp;
  }
  const hist = await db.getMeta('histFrom', {});
  if (!pids) { // appartenances pas encore lues (hors ligne au 1er lancement) : ancienne méthode, tout d'un coup
    cur._all = await pullOneAll(cur._all, ctx);
  } else {
    for (const pid of ['_none', ...pids]) {
      const first = !cur[pid], win = first && pid !== '_none' ? new Date(Date.now() - WIN_DAYS * 864e5).toISOString() : null;
      const max = await pullOne(pid, cur[pid], ctx, { win });
      cur[pid] = max || win || cur[pid] || '1970-01-02T00:00:00Z';
      if (win) hist[pid] = win;
      await db.setMeta('pullCursors', cur);
    }
  }
  await db.setMeta('histFrom', hist);
  await db.setMeta('bases', ctx.bases);
  await db.setMeta('blobPaths', ctx.paths);
  await db.setMeta('teamAudits', ctx.team);
  await db.setMeta('pullCursors', cur);
}
async function pullOneAll(since, ctx) {
  let from = since || '1970-01-01T00:00:00Z';
  for (;;) {
    const { data, error } = await sb.from('docs').select('*').gt('updated_at', from).order('updated_at').limit(PAGE);
    if (error) throw error;
    await applyRows(data, ctx);
    if (data.length) from = data[data.length - 1].updated_at;
    if (data.length < PAGE) break;
  }
  return from;
}
/** v5.61 : depuis quand ce téléphone a les observations, audits et communications du projet (null = tout) */
export async function historyFrom(pid) { return enabled ? (await db.getMeta('histFrom', {}))[pid] || null : null; }
/** v5.61 : charge les fiches plus anciennes d'un projet (par paquets de 2 000), du plus récent au plus ancien */
export async function loadOlder(pid, max = 2000) {
  const hist = await db.getMeta('histFrom', {}); let to = hist[pid]; if (!to) return 0;
  const ctx = { paths: await db.getMeta('blobPaths', {}), team: await db.getMeta('teamAudits', {}), bases: await db.getMeta('bases', {}) };
  let got = 0, done = false, strict = false;
  while (got < max) {
    const q = sb.from('docs').select('*').eq('project', pid).in('kind', WIN_KINDS).order('updated_at', { ascending: false }).limit(PAGE);
    const { data, error } = await (strict ? q.lt('updated_at', to) : q.lte('updated_at', to));
    if (error) throw error;
    await applyRows(data, ctx); got += data.length;
    if (data.length < PAGE) { done = true; break; }
    to = data[data.length - 1].updated_at; strict = true; // on repart juste avant la dernière fiche reçue
  }
  if (done) delete hist[pid]; else hist[pid] = to;
  await db.setMeta('histFrom', hist); await db.setMeta('bases', ctx.bases); await db.setMeta('blobPaths', ctx.paths); await db.setMeta('teamAudits', ctx.team);
  return got;
}
/** v5.61 : une fiche ancienne pas encore sur le téléphone (ex. observation liée à une action) : on la va chercher */
export async function fetchOne(store, id) {
  if (!enabled || !session || !navigator.onLine || !KIND[store] || !id) return null;
  const { data, error } = await sb.from('docs').select('*').eq('id', id).limit(1);
  if (error || !data?.length) return null;
  const ctx = { paths: await db.getMeta('blobPaths', {}), team: await db.getMeta('teamAudits', {}), bases: await db.getMeta('bases', {}) };
  await applyRows(data, ctx); await db.setMeta('bases', ctx.bases); await db.setMeta('blobPaths', ctx.paths);
  return db.get(store, id);
}
/** v5.61 : le rapport d'un mois plus ancien que la fenêtre va chercher ce mois-là (une seule fois) */
export async function ensureMonth(pid, ym) {
  const from = await historyFrom(pid); if (!from || !navigator.onLine) return false;
  const seen = await db.getMeta('monthsLoaded', {}), key = pid + '|' + ym;
  if (seen[key] || `${ym}-01` >= from.slice(0, 10)) return false;
  const ctx = { paths: await db.getMeta('blobPaths', {}), team: await db.getMeta('teamAudits', {}), bases: await db.getMeta('bases', {}) };
  let last = '';
  for (;;) {
    let q = sb.from('docs').select('*').eq('project', pid).in('kind', WIN_KINDS).like('data->>date', ym + '%').lte('updated_at', from).order('id').limit(PAGE);
    if (last) q = q.gt('id', last);
    const { data, error } = await q;
    if (error) throw error;
    await applyRows(data, ctx);
    if (data.length) last = data[data.length - 1].id;
    if (data.length < PAGE) break;
  }
  seen[key] = true;
  await db.setMeta('monthsLoaded', seen); await db.setMeta('bases', ctx.bases); await db.setMeta('blobPaths', ctx.paths); await db.setMeta('teamAudits', ctx.team);
  return true;
}

async function fetchBlob(id) {
  if (!session || !navigator.onLine) return null;
  const p = (await db.getMeta('blobPaths', {}))[id];
  if (!p) return null;
  const { data, error } = await sb.storage.from(p.bucket).download(p.path);
  return error ? null : data;
}

// ---------- équipe (v5.43 : par projet) ----------
let TEAM = {}; // dernières fiches lues : e-mail, nom, projets (pour ajouter / retirer un projet)
const teamRow = x => ({ id: x.id, email: x.email, name: x.name, role: x.global ? 'admin' : x.role, projRole: x.role, global: !!x.global, owner: x.owner === true,
  active: x.account_active !== false && x.active !== false, memberActive: x.active !== false, perms: x.perms || {}, job: x.job || '', company: x.company || '', manager: x.manager || null,
  projects: x.projects || [], created_at: x.created_at, code: x.code || null, state: x.state || (x.id ? 'member' : 'invite'), request: x.request || null });
/** L'équipe du projet ouvert (ou d'un autre projet), telle que je peux la gérer */
export async function team(p = CUR) {
  if (!p) return { profiles: [], invites: [] };
  const { data, error } = await sb.rpc('team_of', { p });
  if (error) throw friendly(error);
  const rows = (data || []).map(teamRow), profiles = rows.filter(x => x.id), invites = rows.filter(x => !x.id);
  profiles.forEach(x => { TEAM[x.id] = x; });
  const known = await db.getMeta('profiles', {});
  profiles.forEach(x => { known[x.id] = { name: x.name, email: x.email, role: x.role, owner: x.owner, active: x.active, audit: !!x.perms?.audit, job: x.job, company: x.company, manager: x.manager }; });
  await db.setMeta('profiles', known);
  return { profiles, invites, project: p };
}
/** Fiche « Personne » : le compte et ses projets (ceux que je gère) */
export async function person(id) {
  const [pr, ms] = await Promise.all([sb.from('profiles').select('id, email, name, role, owner, active, projects').eq('id', id).maybeSingle(), sb.rpc('member_projects', { target: id })]);
  if (pr.error) throw friendly(pr.error); if (ms.error) throw friendly(ms.error);
  if (!pr.data) return null;
  const x = { ...pr.data, global: pr.data.role === 'admin', memberships: Object.fromEntries((ms.data || []).map(m => [m.project, { role: m.role, job: m.job || '', company: m.company || '', perms: m.perms || {}, manager: m.manager || null, active: m.active !== false }])) };
  TEAM[id] = { ...(TEAM[id] || {}), id, email: x.email, name: x.name, projects: x.projects || [], global: x.global };
  return x;
}
/** Inviter / ajouter une personne sur un ou plusieurs projets. Un compte existant reçoit le projet tout de suite (pas de lien). */
export async function invite(email, name, role = 'inspector', perms = null, projects = null, job = '', company = '', manager = null) {
  const mail = email.trim().toLowerCase(), list = projects && projects.length ? projects : (CUR ? [CUR] : []);
  if (role === 'admin' && !(projects && projects.length) && isOwner()) { // admin général (créateurs seulement)
    const { error } = await sb.from('invites').upsert({ email: mail, name: name.trim(), role: 'admin', projects: null, job: job || null, company: (company || '').trim() || null, manager: manager || null });
    if (error) throw friendly(error); return { account: false };
  }
  let out = { account: false };
  if (!mfaStrict()) throw new Error('Activez la double authentification (Réglages) pour gérer les personnes');
  for (const p of list) {
    const { data, error } = await sb.rpc('member_add', { p, mail, person: name.trim(), nrole: role === 'admin' ? 'admin' : 'inspector', njob: job || null, nperms: perms || {}, ncompany: (company || '').trim() || null, nmanager: manager || null });
    if (error) throw friendly(error); out = data || out;
  }
  return out;
}
/** Code d'invitation personnel (lisible par qui gère l'invitation) */
export async function inviteCode(email) {
  const { data, error } = await sb.from('invites').select('code').eq('email', email.trim().toLowerCase()).maybeSingle();
  if (error) throw friendly(error);
  return data?.code || '';
}
/** Modifier une personne sur un projet (rôle, fonction, droits, entreprise, N+1), ses projets, ou son rôle général (créateurs) */
export async function setAccess(id, { role, perms, projects, job, company, manager, owner, project }) {
  const p = project || CUR, cur = TEAM[id] || {};
  const prof = {};
  if (owner !== undefined) prof.owner = !!owner;
  if (role && isOwner()) {
    if (cur.global && (role !== 'admin' || Array.isArray(projects))) prof.role = 'inspector';
  }
  if (Object.keys(prof).length) { const { error } = await sb.from('profiles').update(prof).eq('id', id); if (error) throw friendly(error); if ('role' in prof) cur.global = prof.role === 'admin'; }
  const nrole = role && role !== cur.projRole && !(prof.role === 'admin') ? (role === 'admin' ? 'admin' : 'inspector') : null;
  if (p && (nrole || perms || job !== undefined || company !== undefined || manager !== undefined)) {
    const { error } = await sb.rpc('member_set', { p, target: id, nrole, njob: job === undefined ? null : (job || ''), nperms: perms || null,
      ncompany: company === undefined ? null : ((company || '').trim()), nmanager: manager || null, clear_manager: manager === null });
    if (error && !/n’est pas sur ce projet|not on this project/i.test(error.message)) throw friendly(error);
    if (nrole) cur.projRole = nrole;
  }
  if (Array.isArray(projects) && cur.email) { // projets ajoutés / retirés
    const had = new Set(cur.projects || []), want = new Set(projects);
    for (const x of want) if (!had.has(x)) { const { error } = await sb.rpc('member_add', { p: x, mail: cur.email, person: cur.name || '', nrole: role === 'admin' ? 'admin' : 'inspector', njob: job ?? cur.job ?? null, nperms: perms || cur.perms || {}, ncompany: company ?? cur.company ?? null, nmanager: null }); if (error) throw friendly(error); }
    for (const x of had) if (!want.has(x)) { const { error } = await sb.rpc('member_remove', { p: x, target: id }); if (error) throw friendly(error); }
    cur.projects = [...want];
  }
}
/** v5.64 : activer / désactiver une personne sur un projet (actions groupées de l'Équipe) */
export async function setMemberActive(p, id, active) {
  const { error } = await sb.rpc('member_set', { p, target: id, nactive: !!active });
  if (error) throw friendly(error);
}
/** Retirer une invitation (du projet ouvert, ou toute l'invitation pour un admin général en attente) */
export async function removeInvite(email, p = CUR) {
  const r = p ? await sb.rpc('member_remove', { p, mail: email }) : { error: null };
  if (r.error) throw friendly(r.error);
  if (!p || isOwner()) { const { error } = await sb.from('invites').delete().eq('email', email).is('projects', null); if (error && p) throw friendly(error); }
}
// ---------- v5.44 : personnes et places (Axel et Ahmed restent maîtres des personnes) ----------
/** Double authentification réellement en place sur cette session (exigée pour gérer des personnes) */
export const mfaStrict = () => !enabled || (mfaOn() && !mfaPending());
const rpc = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); if (error) throw friendly(error); return data; };
/** Places, mode et état d'un projet : { seats, used, pending, mode, state, ends_on, open } */
export const usage = p => rpc('project_usage', { p: p || CUR });
/** Créateurs : tous les comptes, invitations, demandes et projets */
export const peopleOverview = () => rpc('people_overview');
export const decideRequest = (rid, accept, why = null) => rpc('request_decide', { rid, accept, why });
// v5.53 : contrats des projets (équipe Atlas seulement, contrôlé par le serveur)
export const billingGet = p => rpc('billing_get', { p });
export const billingOverview = () => rpc('billing_overview');
export const billingSet = (p, j) => rpc('billing_set', { p, j });
export const billingPaid = (p, amt, until) => rpc('billing_paid', { p, amt, until });
export const planSet = (p, { seats = null, mode = null, state = null, ends = null, note = null, clearEnds = false } = {}) =>
  rpc('plan_set', { p, nseats: seats, nmode: mode, nstate: state, nends: ends, nnote: note, clear_ends: clearEnds });
/** Invitations à des projets que j'ai reçues (compte existant) : à accepter ou refuser */
export const myInvitations = async () => (enabled && session && navigator.onLine ? (await rpc('my_invitations')) || [] : []);
export async function answerInvite(p, accept) { await rpc('invite_answer', { p, accept }); if (accept) await loadProfile(); }
/** v5.45 : le lien d'une invitation est parti */
export const markSent = (p, mail) => rpc('invite_mark_sent', { p, mail });
/** Créateurs : nombre de demandes d'ajout qui attendent */
export async function pendingRequests() { const { count, error } = await sb.from('member_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending'); if (error) throw friendly(error); return count || 0; }
/** Journal des personnes (créateurs : tout ; admin d'un projet : son projet) */
export const peopleLog = (p = null, lim = 500) => rpc('people_log_list', { p, lim });
/** Retirer une personne d'un projet (son compte et ses fiches restent) */
export async function removeMember(id, p = CUR) { const { error } = await sb.rpc('member_remove', { p, target: id }); if (error) throw friendly(error); }
export async function setActive(id, active) {
  // v4.49 : blocage complet côté serveur (connexion refusée, sessions ouvertes coupées) ; repli sur l'ancien réglage si la fonction n'existe pas
  const r = await sb.rpc('admin_set_access', { target: id, allowed: !!active });
  if (!r.error) return;
  if (!/admin_set_access|function/i.test(r.error.message)) throw r.error;
  const { error } = await sb.from('profiles').update({ active }).eq('id', id);
  if (error) throw friendly(error);
}
// ---------- annuaire (toutes les personnes actives : à qui assigner, qui vérifie) ----------
// v5.63 : l'annuaire (240 Ko pour 1 000 personnes) n'est retéléchargé que s'il a changé (empreinte de 32 caractères)
// mode 'sync' : au plus une vérification toutes les 5 min ; 'check' : vérifie maintenant ; 'force' : retélécharge
let DIR_CHECK = 0;
export async function refreshDirectory(mode = 'sync') {
  if (!enabled || !session || !navigator.onLine) return;
  const have = await db.getMeta('directory2', null);
  if (mode === 'sync' && have && Date.now() - DIR_CHECK < 300_000) return;
  DIR_CHECK = Date.now();
  let ver = null;
  if (mode !== 'force') {
    const v = await sb.rpc('directory_version');
    if (!v.error) { ver = v.data; if (have && ver && ver === await db.getMeta('directoryVer', null)) return; }
  }
  const { data, error } = await sb.rpc('directory');
  if (error) throw error;
  // v5.43 : une ligne par personne et par projet → { id: { name, atlas, byP: { projet: { job, company, role, manager } } } }
  const d = {};
  for (const x of data || []) {
    const o = d[x.id] ||= { name: x.name || '', byP: {} };
    if (!x.project) { o.atlas = true; continue; } // créateur hors de mes projets : « Équipe Atlas »
    o.byP[x.project] = { job: x.job || '', company: x.company || '', role: x.role, manager: x.manager || null };
  }
  await db.setMeta('directory2', d);
  await db.setMeta('directoryVer', ver); // en mode « force », pas d'empreinte : la prochaine vérification la reprend
}
/** Annuaire en cache (marche hors ligne), vu depuis le projet ouvert ; mon propre profil y est toujours */
export async function directory() {
  const raw = await db.getMeta('directory2', null), d = {};
  if (raw) for (const [id, o] of Object.entries(raw)) {
    const ps = Object.keys(o.byP || {}), m = (CUR && o.byP[CUR]) || null, any = m || o.byP[ps[0]] || {};
    d[id] = o.atlas && !ps.length ? { name: o.name || 'Équipe Atlas', job: '', company: '', role: null, projects: ['-'], manager: null, atlas: true }
      : { name: o.name, job: any.job || '', company: any.company || '', role: m ? m.role : 'inspector', projects: ps, manager: m ? m.manager : null };
  }
  if (profile && uid()) d[uid()] = { ...(d[uid()] || {}), name: d[uid()]?.name || myName(), job: profile.job || d[uid()]?.job || '', company: profile.company || d[uid()]?.company || '', role: profile.role, projects: profile.projects, manager: profile.manager || d[uid()]?.manager || null };
  return d;
}
/** Fonctions possibles d'une personne (côté entreprise / côté client) */
export const JOBS = {
  site: 'Conducteur / chef de chantier',
  cm: 'Construction Manager',
  hse: 'HSE (advisor, inspecteur)',
  hsem: 'HSE Manager',
  pm: 'Project Manager',
  client_cm: 'Construction Manager client',
  client_hse: 'HSE Manager client',
  sub: 'Sous-traitant',
  other: 'Autre',
  // v5.10 : toutes les personnes d'un chantier, même avec peu d'accès
  ctx: 'Conducteur de travaux',
  prev: 'Conseiller en prévention',
  css: 'Coordinateur sécurité-santé',
  firstaid: 'Secouriste',
  foreman: 'Chef d’équipe',
  worker: 'Ouvrier',
  crane: 'Grutier',
  operator: 'Opérateur d’engins',
  rigger: 'Élingueur / signaleur',
  store: 'Magasinier',
  visitor: 'Visiteur / inspecteur',
};
/** Noms des inspecteurs (cache local pour l'affichage hors ligne) */
/** v5.78 : écran « Base de données » des créateurs — modifier une valeur simple d'une fiche (journal avant / après côté serveur) */
export const baseEdit = (d, p, expected, val, why) => rpc('creator_doc_edit', { d, p, expected: expected === undefined ? null : expected, val: val === undefined ? null : val, why });
export const baseLog = (n = 300) => rpc('creator_edit_log', { n });
export const baseUndo = (i, why = 'Annulation') => rpc('creator_edit_undo', { i, why });
export async function names() { return await db.getMeta('profiles', {}); }

// ---------- droits ----------
export const PERMS = {
  audit: 'Créer des audits',
  details: 'Voir le détail de ses audits',
  export: 'Exporter PDF / Excel',
  actions: 'Gérer les actions',
  team: 'Voir les audits de l’équipe (aperçu)',
  teamActions: 'Voir les actions ouvertes des autres',
  incident: 'Déclarer des incidents',
  permit: 'Demander des permis et des RAMS',
  event: 'Communication',
  registers: 'Équipements et produits dangereux',
  obs: 'Observations',
};
/** v4.49 : niveau d'accès d'un module — 'false' aucun · 'view' voir tout (lecture) · 'true' créer (voit les siens) · 'all' créer + voir tout */
export const level = p => {
  const V = viewAs();
  if (!V && (!enabled || isAdmin())) return 'all';
  const v = (V ? V.perms : profile?.perms)?.[p];
  return v === false ? 'false' : v === 'view' ? 'view' : v === 'all' ? 'all' : 'true';
};
export const canEdit = p => ['true', 'all'].includes(level(p));
/** droits proposés selon la fonction (l'admin peut toujours les ajuster) */
export const JOB_PERMS = {
  sub:        { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: false, permit: false, event: false, registers: true },
  other:      { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: false, permit: false, event: false, registers: false },
  site:       { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: true, permit: true, event: true, registers: true },
  hse:        { obs: 'all', audit: 'all', details: true, export: true, actions: 'all', team: true, teamActions: true, incident: 'all', permit: 'all', event: true, registers: true, eqEhs: true },
  hsem:       { obs: 'all', audit: 'all', details: true, export: true, actions: 'all', team: true, teamActions: true, incident: 'all', permit: 'all', event: true, registers: true, eqEhs: true },
  cm:         { obs: 'all', audit: 'view', details: false, export: true, actions: 'all', team: true, teamActions: true, incident: 'all', permit: 'all', event: true, registers: true },
  pm:         { obs: 'all', audit: 'view', details: false, export: true, actions: 'all', team: true, teamActions: true, incident: 'all', permit: 'all', event: true, registers: true },
  client_cm:  { obs: 'view', audit: 'view', details: false, export: true, actions: 'view', team: true, teamActions: true, incident: 'view', permit: 'view', event: 'view', registers: 'view' },
  client_hse: { obs: 'all', audit: 'all', details: true, export: true, actions: 'all', team: true, teamActions: true, incident: 'view', permit: 'view', event: true, registers: 'view' },
  ctx:        { obs: 'all', audit: 'view', details: false, export: true, actions: 'all', team: true, teamActions: true, incident: 'all', permit: 'all', event: true, registers: true },
  prev:       { obs: 'all', audit: 'all', details: true, export: true, actions: 'all', team: true, teamActions: true, incident: 'all', permit: 'all', event: true, registers: true, eqEhs: true },
  css:        { obs: 'all', audit: 'view', details: true, export: true, actions: 'view', team: true, teamActions: true, incident: 'view', permit: 'view', event: 'view', registers: 'view' },
  firstaid:   { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: true, permit: false, event: false, registers: 'view' },
  foreman:    { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: true, permit: true, event: true, registers: true },
  worker:     { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: false, permit: false, event: false, registers: 'view' },
  crane:      { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: true, permit: false, event: false, registers: 'view' },
  operator:   { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: true, permit: false, event: false, registers: 'view' },
  rigger:     { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: true, permit: false, event: false, registers: 'view' },
  store:      { obs: true, audit: false, details: false, export: false, actions: true, team: false, teamActions: false, incident: false, permit: false, event: false, registers: true, store: true },
  visitor:    { obs: true, audit: false, details: false, export: false, actions: false, team: false, teamActions: false, incident: false, permit: false, event: false, registers: false },
};
/** v5.10 : familles de fonctions (affichage de l'équipe du projet) */
export const JOB_FAM = {
  dir: ['pm', 'cm', 'ctx', 'site'], safe: ['hsem', 'hse', 'prev', 'css', 'firstaid'],
  field: ['foreman', 'worker', 'crane', 'operator', 'rigger', 'store', 'sub'], ext: ['client_hse', 'client_cm', 'visitor', 'other'],
};
/** droits à activer explicitement (décochés par défaut) */
export const OPT_IN = ['team', 'teamActions', 'store', 'eqEhs'];
/** v4.62 : rôle accordé explicitement (magasinier, validation EHS des équipements) — l'admin les a tous */
export const hasPerm = p => viewAs() ? viewAs().perms?.[p] === true : !enabled || isAdmin() || profile?.perms?.[p] === true;
/** Droit accordé ? (mode local ou admin : tout est permis) */
export const can = p => OPT_IN.includes(p) ? (viewAs() ? viewAs().perms?.[p] === true : enabled && !isAdmin() && profile?.perms?.[p] === true) : level(p) !== 'false';
/** Projet accessible ? (null = tous les projets) */
export const canProject = id => !enabled || (LEGACY ? realAdmin() || !Array.isArray(profile?.projects) || profile.projects.includes(id) : globalAdmin() || (!!MEMB[id] && MEMB[id].active !== false));

// ---------- notifications sur ce téléphone (Web Push) ----------
export const VAPID_PUBLIC = 'BNckti1XCKA7PaQQ0uhzfUfxhlKgIlZe9MWstymiru4OAbfSBYMlIZg_XX3xRB5Yo--k-JhsSvFE_I7hGZS__U4';
export function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
export function pushNeedsInstall() { return /iphone|ipad/i.test(navigator.userAgent) && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches; }
export async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(ok => setTimeout(() => ok(null), 4000))]);
  if (!reg) return 'off';
  const sub = await reg.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}
export async function pushEnable() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'autorisation refusée sur le téléphone (Réglages iPhone → Notifications → Atlas)' : 'autorisation non donnée');
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error('service de l’app non prêt : fermez complètement l’app et rouvrez-la')), 8000))]);
  if (!session?.user) throw new Error('reconnectez-vous puis réessayez');
  const key = Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - VAPID_PUBLIC.length % 4) % 4)), ch => ch.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== VAPID_PUBLIC) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const j = sub.toJSON();
  const { error } = await sb.from('push_subs').upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, ua: navigator.userAgent.slice(0, 120) }, { onConflict: 'endpoint' });
  if (error) throw error;
  await syncPushLang(document.documentElement.lang || 'fr');
}
export async function pushDisable() {
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
  if (sub) { await sb.from('push_subs').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe(); }
}

/** Bibliothèque de produits (CSV Oasis) : un seul document, écrit par un admin, lu par tous */
/** v4.49 : modèles de droits (« Sous-traitant », « Client »…) partagés entre admins */
/** v5.13 : absences avec remplaçant (dates et remplaçant seulement, jamais le motif) — lisibles par l'équipe, écrites par les admins */
export async function putAbsences(list) {
  const { error } = await sb.from('docs').upsert({ id: 'catalog-absences', kind: 'catalog', owner: uid(), project: null, data: { list, updatedAt: new Date().toISOString() }, deleted: false });
  if (error) throw error;
  await db.setMeta('absences', list);
}
export async function putRoleTemplates(list) {
  const { error } = await sb.from('docs').upsert({ id: 'catalog-roles', kind: 'catalog', owner: uid(), project: null, data: { list, updatedAt: new Date().toISOString() }, deleted: false });
  if (error) throw error;
  await db.setMeta('roleTemplates', list);
}
export async function putCatalog(data) {
  const { error } = await sb.from('docs').upsert({ id: 'catalog-products', kind: 'catalog', owner: uid(), project: null, data, deleted: false });
  if (error) throw error;
}

/** choix des notifications de CE téléphone : { inc, perm, act, met, late } (false = coupé) */
export async function pushPrefs() {
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (!sub) return null;
  const { data } = await sb.from('push_subs').select('prefs').eq('endpoint', sub.endpoint).maybeSingle();
  return data?.prefs || {};
}
/** v4.60 : langue des notifications = langue de l'app sur ce téléphone */
export async function syncPushLang(l) {
  try {
    const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (!sub || !sb) return;
    const { data } = await sb.from('push_subs').select('prefs').eq('endpoint', sub.endpoint).maybeSingle();
    if (data && (data.prefs?.lang || 'fr') !== l) await sb.from('push_subs').update({ prefs: { ...(data.prefs || {}), lang: l } }).eq('endpoint', sub.endpoint);
  } catch { /* hors ligne : on réessaiera au prochain démarrage */ }
}
export async function setPushPrefs(prefs) {
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (!sub) return;
  const { error } = await sb.from('push_subs').update({ prefs }).eq('endpoint', sub.endpoint); if (error) throw error;
}

/** admin : supprime un compte (les enregistrements HSE sont conservés et rattachés à l'admin) */
export async function deleteUser(id) { const { error } = await sb.rpc('admin_delete_user', { target: id }); if (error) throw error; }
/** v4.57 : réponse d'un invité (« Je serai présent / absent ») — mise à jour directe, le serveur n'autorise que sa propre réponse */
export async function rsvp(id, answer) {
  const { data: row, error: e1 } = await sb.from('docs').select('data').eq('id', id).single(); if (e1) throw e1;
  const data = { ...row.data, rsvp: { ...(row.data?.rsvp || {}), [uid()]: answer } };
  const { error } = await sb.from('docs').update({ data }).eq('id', id); if (error) throw error;
  return data;
}

/** v4.81 : IA — passe par la fonction serveur « ai » (la clé du service d'IA reste côté serveur). Délai long : la lecture d'un PDF prend 10 à 40 s. */
/** v4.88 : sauvegarde complète du SERVEUR (admin, sur PC) : toutes les fiches, les comptes (sans mot de passe) et les photos.
 *  Fichier à ranger hors de Supabase (OneDrive / SharePoint de l'entreprise). Restauration possible par l'admin technique. */
export async function serverBackup(onProgress = () => {}) {
  if (!enabled || !sb || !session || !isOwner()) throw new Error('Réservé à l’équipe Atlas connectée');
  // v5.48 : tout vient du serveur — fiches, comptes, appartenances, places, invitations, demandes, liens, journal, et la liste de TOUS les fichiers
  const { data: b, error } = await sb.rpc('backup_export');
  if (error) throw friendly(error);
  const list = b.files || [], files = [], missing = [];
  const b64 = blob => new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = ko; fr.readAsDataURL(blob); });
  for (let i = 0; i < list.length; i++) {
    onProgress(i + 1, list.length);
    const p = list[i], { data, error: de } = await sb.storage.from(p.bucket).download(p.path);
    if (de || !data) { missing.push(p.bucket + '/' + p.path); continue; }
    files.push({ bucket: p.bucket, path: p.path, type: data.type || p.type || 'application/octet-stream', data: await b64(data) });
  }
  const T = b.tables || {};
  return { ...b, counts: { docs: (T.docs || []).length, profiles: (T.profiles || []).length, memberships: (T.memberships || []).length, files: files.length, missing: missing.length }, files, missing };
}

export async function ai(task, payload = {}) {
  if (!enabled || !sb || !session) throw new Error('offline');
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 90000);
  try {
    const r = await fetch(`${CLOUD.url}/functions/v1/ai`, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', apikey: CLOUD.anonKey, Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify({ task, ...payload }) });
    return await r.json();
  } finally { clearTimeout(t); }
}

// ---------- v5.62 (test) : dossier Google Drive relié au projet ----------
async function driveFn(name, body) {
  if (!enabled || !sb || !session) throw new Error('offline');
  const r = await fetch(`${CLOUD.url}/functions/v1/drive/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CLOUD.anonKey, Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || String(r.status));
  return j;
}
/** État du lien (sans aucun jeton) : null si le projet n'est pas relié */
export async function driveStatus(pid, strict = false) {
  if (!enabled || !sb || !session || !pid) { if (strict) throw new Error('nosession'); return null; }
  const { data, error } = await sb.rpc('drive_status', { p: pid });
  if (error && strict) throw error;
  return error ? null : data;
}
export const driveConnect = async pid => (await driveFn('start', { project: pid })).url;
export const driveDisconnect = pid => driveFn('disconnect', { project: pid });
export const driveBackfill = async pid => (await driveFn('backfill', { project: pid })).queued || 0; // v5.65 : historique
export const driveBackupNow = pid => driveFn('backup_now', { project: pid }); // v5.73 : sauvegarde complète du projet dans son Drive, vérifiée
export async function driveUpload(pid, file, mod, ym, docId = null) {
  const b = new Uint8Array(await file.arrayBuffer()); let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return driveFn('upload', { project: pid, name: file.name.replace(/\.[a-z]+$/i, ''), mime: file.type, data: btoa(s), mod, ym, docId });
}

/** v5.68 : ouvrir un document rangé par Atlas dans le Drive, via le serveur (droits Atlas, sans compte Google) */
export async function driveFile(pid, gid, photo = '') {
  if (!enabled || !sb || !session) throw new Error('offline');
  const r = await fetch(`${CLOUD.url}/functions/v1/drive/file`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CLOUD.anonKey, Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify(photo ? { project: pid, photo } : { project: pid, gid }) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || String(r.status)); }
  return { blob: await r.blob(), name: decodeURIComponent(r.headers.get('x-file-name') || 'document') };
}

// ---------- v5.30 : liens de création de projet, remise d'un projet, passages des créateurs ----------
const anonRpc = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); if (error) throw new Error(error.message); return data; };
export const linkInfo = code => anonRpc('link_info', { c: code });
export const claimLink = (code, f) => anonRpc('claim_link', { c: code, project_name: f.project, tier: f.tier, company: f.company, person: f.name, mail: f.email });
export async function links() { const { data, error } = await sb.from('project_links').select('*').order('created_at', { ascending: false }); if (error) throw error; return data || []; }
export async function createLink(row) { const { data, error } = await sb.from('project_links').insert(row).select().single(); if (error) throw error; return data; }
export async function revokeLink(id) { const { error } = await sb.from('project_links').update({ revoked: true }).eq('id', id); if (error) throw error; }
export const handOver = (pid, email, name) => anonRpc('hand_over', { pid, mail: email, person: name });
export async function logVisit(pid) { if (!enabled || !isOwner() || !navigator.onLine) return; try { await sb.rpc('log_creator_visit', { pid }); } catch { /* sans gravité */ } }
export async function setCompRoles(pid, add, hide, names) { const { error } = await sb.rpc('set_comp_roles', { pid, add_roles: add, hide_roles: hide, names }); if (error) throw new Error(error.message); }
