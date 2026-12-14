// Atlas — fonction « drive » (test) : relie un projet à un dossier Google Drive et y range automatiquement les fichiers.
// - /start (app, personne connectée) : un responsable du projet demande l'adresse de connexion Google
// - /callback (Google) : Google renvoie le code ; on garde le jeton côté serveur et on crée le dossier « Atlas – <projet> »
// - /sync (base de données) : une fiche avec photos vient d'arriver → les photos sont copiées dans le Drive
// - /upload (app) : un PDF (ex. rapport du mois) ou le document d'un conducteur (PDF, Word) est envoyé dans le Drive
// - /file (app) : un membre du projet ouvre un document rangé par Atlas, sans compte Google (droits vérifiés par Atlas)
// - /slim (base de données, la nuit) : photos de plus de 30 jours confirmées dans le Drive → version légère sur Atlas
// - /backup (base de données, dimanche 2 h 30) et /backup_now (app, responsable) : sauvegarde complète du projet dans son Drive, vérifiée
// - /disconnect (app) : le responsable coupe le lien
// Secrets Supabase : GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET. Aucun jeton n'est jamais renvoyé à l'app.
// Autorisation Google demandée : drive.file → Atlas ne voit que les fichiers qu'il a créés lui-même.
import { createClient } from 'npm:@supabase/supabase-js@2';

const URL = Deno.env.get('SUPABASE_URL')!;
const sb = createClient(URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
// espaces et retours à la ligne collés par erreur dans les réglages : retirés
const CID = (Deno.env.get('GOOGLE_CLIENT_ID') || '').replace(/\s+/g, ''), CSEC = (Deno.env.get('GOOGLE_CLIENT_SECRET') || '').replace(/\s+/g, '');
const APP = Deno.env.get('ATLAS_APP_URL') || 'https://axelzair20003.github.io/PRT_HSE/';
const REDIRECT = `${URL}/functions/v1/drive/callback`;
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const back = (q: string, pid = '') => Response.redirect(`${APP}?drive=${q}#/project/${encodeURIComponent(pid)}/s/projet`, 302);

// dossiers par type de fiche
const MOD: Record<string, string> = { observation: 'Observations', incident: 'Incidents', action: 'Actions', permit: 'Permis', rams: 'RAMS', inspection: 'Audits', event: 'Communication', equipment: 'Matériel', chemical: 'Produits dangereux', metric: 'Indicateurs', lift: 'Levages', report: 'Rapports', backup: 'Sauvegardes' };

async function rpc(fn: string, args: Record<string, unknown>) { const { data, error } = await sb.rpc(fn, args); if (error) throw new Error(error.message); return data; }

/** La personne qui appelle (jeton de l'app) et ce qu'elle peut faire sur le projet */
async function caller(req: Request, project: string) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await sb.auth.getUser(token);
  if (!u?.user) return null;
  const user = createClient(URL, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data, error } = await user.rpc('drive_rights', { p: project });
  if (error) return null;
  return { uid: u.user.id, rights: data as { member: boolean; manage: boolean; name: string } };
}

async function googleToken(body: Record<string, string>) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CID, client_secret: CSEC, ...body }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error === 'invalid_grant' ? 'expired' : (j.error_description || j.error || 'google'));
  return j;
}
const TOK = new Map<string, { at: string; exp: number }>();
async function access(link: any) {
  const c = TOK.get(link.project); if (c && c.exp > Date.now() + 60_000) return c.at;
  const j = await googleToken({ grant_type: 'refresh_token', refresh_token: link.refresh_token });
  TOK.set(link.project, { at: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 }); return j.access_token as string;
}
class DriveErr extends Error { constructor(public code: string, msg: string) { super(msg); } }

async function gfetch(at: string, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${at}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = j?.error?.errors?.[0]?.reason || '';
    if (r.status === 404) throw new DriveErr('notfound', j?.error?.message || 'introuvable');
    if (/storageQuotaExceeded|quotaExceeded/i.test(reason)) throw new DriveErr('quota', 'Drive plein');
    if (r.status === 401) throw new DriveErr('token', 'jeton refusé');
    throw new DriveErr(r.status >= 500 || r.status === 429 ? 'temp' : 'drive', j?.error?.message || `Drive ${r.status}`);
  }
  return j;
}
/** Le dossier du projet existe-t-il encore (pas supprimé, pas à la corbeille) ? Sinon Atlas le recrée et prévient. Une fois par appel. */
const ROOT_OK = new Set<string>();
async function ensureRoot(at: string, link: any) {
  if (ROOT_OK.has(link.project)) return;
  let ok = false;
  try { const f = await gfetch(at, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(link.root_id)}?fields=id,trashed`); ok = !f.trashed; } catch (e) { if ((e as DriveErr).code !== 'notfound') throw e; }
  if (!ok) {
    const root = await folder(at, safe(link.root_name || 'Atlas'));
    await rpc('drive_link_root', { p: link.project, rid: root.id, rurl: root.webViewLink });
    link.root_id = root.id; link.root_url = root.webViewLink; link.folders = {};
  }
  ROOT_OK.add(link.project);
}
async function folder(at: string, name: string, parent?: string) {
  return (await gfetch(at, 'https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', ...(parent ? { parents: [parent] } : {}) }) }));
}
/** Dossier « Module/AAAA-MM » sous le dossier du projet (créé une fois, mémorisé) */
async function subFolder(at: string, link: any, project: string, mod: string, ym: string) {
  const folders = link.folders || {}, key = `${mod}/${ym}`;
  if (folders[key]) return folders[key];
  if (!folders[mod]) folders[mod] = (await folder(at, mod, link.root_id)).id;
  folders[key] = (await folder(at, ym, folders[mod])).id;
  await rpc('drive_link_folders', { p: project, f: folders });
  link.folders = folders;
  return folders[key];
}
// v5.66 : un dossier par fiche pour les documents qui vont ensemble (permis, RAMS, incidents, levages) ; par mois pour le reste
const REC_KINDS = new Set(['permit', 'rams', 'incident', 'lift']);
const titleOf = (r: any) => String(r?.title || r?.dtName || r?.description || r?.what || r?.activity || r?.name || '').trim();
async function recFolder(at: string, link: any, project: string, kind: string, d: any) {
  const folders = link.folders || {}, key = `rec:${d.id}`, mod = MOD[kind] || 'Autres';
  if (folders[key]) return folders[key];
  if (!folders[mod]) folders[mod] = (await folder(at, mod, link.root_id)).id;
  const rec = d.data || {}, name = safe([rec.ref || rec.code, titleOf(rec)].filter(Boolean).join(' – ')) || `Fiche ${String(d.id).slice(-8)}`;
  folders[key] = (await folder(at, name, folders[mod])).id;
  await rpc('drive_link_folders', { p: project, f: folders });
  link.folders = folders;
  return folders[key];
}
const target = (at: string, link: any, project: string, kind: string, d: any | null, ym: string) =>
  d && REC_KINDS.has(kind) ? recFolder(at, link, project, kind, d) : subFolder(at, link, project, MOD[kind] || 'Rapports', ym);
async function uploadIn(at: string, link: any, project: string, kind: string, d: any | null, ym: string, name: string, mime: string, bytes: Uint8Array) {
  try { return await upload(at, await target(at, link, project, kind, d, ym), name, mime, bytes, project); }
  catch (e) {
    if ((e as DriveErr).code !== 'notfound') throw e;
    link.folders = {}; await rpc('drive_link_folders', { p: project, f: {} }); // dossier d'une fiche, du mois ou du module supprimé à la main
    return await upload(at, await target(at, link, project, kind, d, ym), name, mime, bytes, project);
  }
}
// noms de fichiers : Projet_Module_Réf_Titre_…, comme les PDF d'Atlas
const PROJ = new Map<string, any>();
async function projInfo(p: string) {
  if (!PROJ.has(p)) { const { data } = await sb.from('docs').select('data').eq('id', p).eq('kind', 'project').maybeSingle(); PROJ.set(p, data?.data || {}); }
  return PROJ.get(p);
}
const slug = (t: unknown) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
const MODN: Record<string, string> = { permit: 'Permis', rams: 'RAMS', incident: 'Incident', lift: 'Levage', observation: 'Observation', action: 'Action', inspection: 'Inspection', event: 'Communication', equipment: 'Materiel', chemical: 'Produit', metric: 'Indicateur' };
const fileBase = (pi: any, kind: string, rec: any) => [slug(pi.code || pi.name).slice(0, 20) || 'Atlas', MODN[kind] || slug(kind), slug(rec.ref || rec.code).slice(0, 20), slug(titleOf(rec)).slice(0, 40)].filter(Boolean).join('_');
async function upload(at: string, parent: string, name: string, mime: string, bytes: Uint8Array, project = '') {
  const b = 'atlas' + crypto.randomUUID();
  // v5.68 : chaque fichier porte le projet (appProperties, invisibles) → seul un membre de ce projet peut l'ouvrir via /file
  const head = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent], ...(project ? { appProperties: { atlasProject: project } } : {}) })}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`;
  const body = new Blob([head, bytes, `\r\n--${b}--`]);
  return await gfetch(at, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body });
}
// types de fichiers acceptés depuis l'app (PDF d'Atlas, photos, documents des conducteurs)
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx' };
const safe = (t: unknown) => String(t ?? '').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

// ---------- copie des photos d'une fiche ----------
async function syncDoc(id: string) {
  const { data: d } = await sb.from('docs').select('id, kind, owner, project, data, deleted').eq('id', id).maybeSingle();
  if (!d || d.deleted || !d.project) return { skipped: 'doc' };
  const link = await rpc('drive_link_get', { p: d.project });
  if (!link) return { skipped: 'link' };
  const rec = d.data || {};
  const ids: string[] = [...(rec.photos || []), ...(rec.photosAfter || [])].filter((x: unknown) => typeof x === 'string');
  if (!ids.length) return { skipped: 'photos' };
  const done: string[] = await rpc('drive_files_known', { ids }) || [];
  const todo = ids.filter(x => !done.includes(x));
  if (!todo.length) return { copied: 0 };
  let at: string;
  try { at = await access(link); } catch (e) { throw new DriveErr((e as Error).message === 'expired' ? 'expired' : 'token', 'connexion Google'); }
  await ensureRoot(at, link);
  const ym = String(rec.date || new Date().toISOString()).slice(0, 7), base = fileBase(await projInfo(d.project), d.kind, rec), day = String(rec.date || new Date().toISOString()).slice(0, 10);
  let n = 0, missing = 0;
  for (const [i, pid] of todo.entries()) {
    const path = `${rec.photoBy?.[pid] || d.owner}/${pid}`;
    const { data: file, error } = await sb.storage.from('photos').download(path);
    if (error || !file) { missing++; continue; } // photo pas encore arrivée sur le serveur : on réessaiera
    const ext = file.type.includes('png') ? 'png' : file.type.includes('pdf') ? 'pdf' : 'jpg';
    const after = (rec.photosAfter || []).includes(pid) ? 'apres-' : '';
    const name = `${base}_photo-${after}${ids.indexOf(pid) + 1}_${day}_${pid.slice(-4)}.${ext}`;
    const g = await uploadIn(at, link, d.project, d.kind, d, ym, name, file.type || 'image/jpeg', new Uint8Array(await file.arrayBuffer()));
    await rpc('drive_file_add', { photo: pid, p: d.project, gid: g.id });
    n++;
  }
  await rpc('drive_link_status', { p: d.project, err: null });
  if (missing) throw new DriveErr('missing', `${missing} photo(s) pas encore sur le serveur`);
  return { copied: n };
}
/** Une fiche de la file : réussite → retirée ; échec → reprise plus tard (attente croissante) */
const WAIT: Record<string, number> = { expired: 3600, token: 3600, quota: 21600, missing: 300 };
async function runQueued(id: string, attempts = 0) {
  try { const r = await syncDoc(id); await rpc('drive_queue_done', { d: id }); return r; }
  catch (e) {
    const code = (e as DriveErr).code || 'temp', msg = (e as Error).message || String(e);
    const wait = WAIT[code] ?? Math.min(21600, 300 * 2 ** Math.min(attempts, 6));
    await rpc('drive_queue_retry', { d: id, err: `${code}: ${msg}`, wait_s: wait });
    const { data: doc } = await sb.from('docs').select('project').eq('id', id).maybeSingle();
    if (doc?.project) {
      if (code === 'expired' || code === 'token') await rpc('drive_link_status', { p: doc.project, err: 'expired' });
      if (code === 'quota') await rpc('drive_link_notice', { p: doc.project, msg: 'quota' });
    }
    return { error: code };
  }
}
/** v5.69 : allègement — 30 jours après la copie confirmée dans le Drive, la copie légère prend la place de l'original sur Atlas.
 *  Remplacement en un seul envoi (upsert) : si quelque chose échoue, l'original reste intact. */
async function slim(budgetMs = 40_000) {
  const t0 = Date.now(); let n = 0, saved = 0, failed = 0;
  const st = sb.storage.from('photos');
  while (Date.now() - t0 < budgetMs) {
    const rows: { photo_id: string; path: string; slim: string; saved: number }[] = await rpc('drive_slim_claim', { n: 25 }) || [];
    if (!rows.length) break;
    for (const r of rows) {
      if (Date.now() - t0 > budgetMs) return { n, saved, failed };
      try {
        if (r.saved > 0 && r.path) {
          const { data: b, error: e1 } = await st.download(r.slim); if (e1 || !b) throw e1 || new Error('copie légère illisible');
          const { error: e2 } = await st.upload(r.path, b, { upsert: true, contentType: 'image/jpeg' }); if (e2) throw e2;
        }
        await st.remove([r.slim]);
        await rpc('drive_slim_done', { photo: r.photo_id, saved: r.path ? Math.max(0, r.saved) : 0 }); n++; saved += Math.max(0, r.saved);
      } catch (e) { failed++; console.error('slim', r.photo_id, e); await rpc('drive_slim_done', { photo: r.photo_id, saved: -1 }); } // -1 : ne pas réessayer en boucle
    }
  }
  return { n, saved, failed };
}
/** v5.73 : sauvegarde hors du serveur — copie complète du projet (fiches, entreprises, membres) dans son Drive, relue et vérifiée aussitôt */
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function backupProject(project: string) {
  const link = await rpc('drive_link_get', { p: project });
  if (!link) return { project, skipped: 'link' };
  let at: string;
  try { at = await access(link); } catch (e) { await rpc('drive_link_status', { p: project, err: (e as Error).message === 'expired' ? 'expired' : 'token' }); return { project, error: 'expired' }; }
  await ensureRoot(at, link);
  const payload = await rpc('drive_backup_payload', { p: project });
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  const sha = hex(await crypto.subtle.digest('SHA-256', raw));
  const gz = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const pi = await projInfo(project), day = new Date().toISOString().slice(0, 10), n = (payload.docs || []).length;
  const name = `${slug(pi.code || pi.name).slice(0, 20) || 'Atlas'}_sauvegarde_${day}.json.gz`;
  const g = await uploadIn(at, link, project, 'backup', null, day.slice(0, 4), name, 'application/gzip', gz);
  const id = await rpc('drive_backup_add', { p: project, gid: g.id, nm: name, n, b: gz.length, sh: sha });
  // vérification : le fichier est relu depuis le Drive, décompressé, son empreinte et son contenu recomptés
  let ok = false, note = '';
  try {
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${g.id}?alt=media`, { headers: { Authorization: `Bearer ${at}` } });
    if (!r.ok || !r.body) throw new Error('relecture impossible');
    const back = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    if (hex(await crypto.subtle.digest('SHA-256', back)) !== sha) throw new Error('empreinte différente');
    const j = JSON.parse(new TextDecoder().decode(back));
    if (j.format !== 'atlas-sauvegarde-1' || j.project !== project || (j.docs || []).length !== n) throw new Error('contenu incomplet');
    ok = true; note = `${n} fiches relues et identiques`;
  } catch (e) { note = (e as Error).message || 'vérification impossible'; }
  await rpc('drive_backup_verified', { i: id, ok, nt: note });
  // 12 semaines gardées : les plus anciennes partent à la corbeille du Drive (30 jours pour changer d'avis)
  for (const old of (await rpc('drive_backup_old', { p: project, keep: 12 }) || [])) {
    if (old) await gfetch(at, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(old)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }).catch(() => {});
  }
  return { project, ok, docs: n, bytes: gz.length, note };
}
async function backupAll() {
  const out = [];
  for (const p of (await rpc('drive_backup_projects', {}) || [])) { try { out.push(await backupProject(String(p))); } catch (e) { out.push({ project: p, error: (e as Error).message }); } }
  return { backups: out };
}
async function drain(budgetMs = 45_000) {
  const t0 = Date.now(); let done = 0, failed = 0;
  while (Date.now() - t0 < budgetMs) {
    const batch: { doc_id: string; attempts: number }[] = await rpc('drive_queue_claim', { n: 20 }) || [];
    if (!batch.length) break;
    for (const b of batch) {
      if (Date.now() - t0 > budgetMs) { await rpc('drive_queue_retry', { d: b.doc_id, err: 'temps écoulé', wait_s: 60 }); continue; }
      const r: any = await runQueued(b.doc_id, b.attempts); r?.error ? failed++ : done++;
    }
  }
  return { done, failed };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const path = new globalThis.URL(req.url).pathname.split('/').pop();
  let st: any = null; // projet de la connexion en cours (pour revenir au bon endroit même en cas d'erreur)
  try {
    // ---- retour de Google (navigateur) ----
    if (path === 'callback') {
      const q = new globalThis.URL(req.url).searchParams;
      st = await rpc('drive_state_take', { s: q.get('state') || '' });
      if (!st) return back('expired');
      if (q.get('error') || !q.get('code')) return back('refused', st.project);
      const tok = await googleToken({ grant_type: 'authorization_code', code: q.get('code')!, redirect_uri: REDIRECT });
      if (!tok.refresh_token) return back('norefresh', st.project);
      const root = await folder(tok.access_token, safe(`Atlas – ${st.project_name || 'Projet'}`));
      await rpc('drive_link_put', { p: st.project, d: { refresh_token: tok.refresh_token, root_id: root.id, root_name: `Atlas – ${st.project_name || 'Projet'}`, root_url: root.webViewLink, by: st.uid } });
      return back('ok', st.project);
    }
    if (path === 'health') return json({ ok: true, google: !!(CID && CSEC) }); // réglage présent ? (aucune valeur renvoyée)
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    const body = await req.json().catch(() => ({}));
    // ---- appel de la base de données (déclencheur) ----
    if (path === 'sync' || path === 'drain' || path === 'slim' || path === 'backup') {
      const cfg = await rpc('notify_config', {});
      if (req.headers.get('x-notify-secret') !== cfg?.notify_secret) return json({ error: 'secret' }, 401);
      return json(path === 'sync' ? await runQueued(String(body.id || '')) : path === 'slim' ? await slim() : path === 'backup' ? await backupAll() : await drain());
    }
    // ---- appels de l'app ----
    const project = String(body.project || '');
    const who = await caller(req, project);
    if (!who?.rights?.member) return json({ error: 'rights' }, 403);
    if (path === 'start') {
      if (!who.rights.manage) return json({ error: 'rights' }, 403);
      if (!CID || !CSEC) return json({ error: 'setup' }, 503);
      const state = crypto.randomUUID() + crypto.randomUUID().slice(0, 8);
      await rpc('drive_state_put', { s: state, p: project, u: who.uid, n: who.rights.name || '' });
      const u = new globalThis.URL('https://accounts.google.com/o/oauth2/v2/auth');
      Object.entries({ client_id: CID, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state }).forEach(([k, v]) => u.searchParams.set(k, v));
      return json({ url: u.toString() });
    }
    if (path === 'backfill') { // historique : toutes les photos du projet pas encore dans le Drive
      if (!who.rights.manage) return json({ error: 'rights' }, 403);
      if (!(await rpc('drive_link_get', { p: project }))) return json({ error: 'nolink' }, 404);
      return json({ ok: true, queued: await rpc('drive_backfill', { p: project }) });
    }
    if (path === 'backup_now') { // un responsable lance la sauvegarde de son projet tout de suite
      if (!who.rights.manage) return json({ error: 'rights' }, 403);
      return json(await backupProject(project));
    }
    if (path === 'disconnect') {
      if (!who.rights.manage) return json({ error: 'rights' }, 403);
      const link = await rpc('drive_link_get', { p: project });
      if (link) await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(link.refresh_token), { method: 'POST' }).catch(() => {});
      await rpc('drive_link_del', { p: project });
      return json({ ok: true });
    }
    if (path === 'upload') {
      const link = await rpc('drive_link_get', { p: project });
      if (!link) return json({ error: 'nolink' }, 404);
      const bytes = Uint8Array.from(atob(String(body.data || '')), c => c.charCodeAt(0));
      if (!bytes.length || bytes.length > 15 * 1024 * 1024) return json({ error: 'size' }, 413);
      const mime = Object.keys(EXT).includes(body.mime) ? body.mime : 'application/pdf';
      let at: string;
      try { at = await access(link); } catch (e) { await rpc('drive_link_status', { p: project, err: (e as Error).message === 'expired' ? 'expired' : 'token' }); return json({ error: 'expired' }, 409); }
      await ensureRoot(at, link);
      // PDF d'une fiche (permis, RAMS, incident, levage) : rangé dans le dossier de cette fiche
      let d: any = null;
      if (body.docId) { const r = await sb.from('docs').select('id, kind, project, data').eq('id', String(body.docId)).maybeSingle(); if (r.data?.project === project) d = r.data; }
      const kind = d?.kind || (MOD[body.mod] ? body.mod : 'report');
      const g = await uploadIn(at, link, project, kind, d, String(body.ym || new Date().toISOString().slice(0, 7)).slice(0, 7), safe(body.name || 'Document') + '.' + EXT[mime], mime, bytes);
      await rpc('drive_link_status', { p: project, err: null });
      return json({ ok: true, url: g.webViewLink, id: g.id, name: g.name });
    }
    if (path === 'file') { // v5.68 : ouvrir un document du Drive dans l'app, avec les droits Atlas (sans compte Google)
      const link = await rpc('drive_link_get', { p: project });
      if (!link) return json({ error: 'nolink' }, 404);
      // v5.69 : une photo est demandée par son id Atlas ; le serveur retrouve sa copie dans le Drive (même anciennes photos)
      const byPhoto = !!body.photo;
      const gid = byPhoto ? String(await rpc('drive_photo_gid', { p: project, photo: String(body.photo).slice(0, 100) }) || '') : String(body.gid || '');
      if (byPhoto && !gid) return json({ error: 'notfound' }, 404);
      if (!/^[A-Za-z0-9_-]{2,200}$/.test(gid)) return json({ error: 'id' }, 400);
      let at: string;
      try { at = await access(link); } catch (e) { await rpc('drive_link_status', { p: project, err: (e as Error).message === 'expired' ? 'expired' : 'token' }); return json({ error: 'expired' }, 409); }
      let meta: any;
      try { meta = await gfetch(at, `https://www.googleapis.com/drive/v3/files/${gid}?fields=id,name,mimeType,size,trashed,appProperties`); }
      catch (e) { return json({ error: (e as DriveErr).code === 'notfound' ? 'notfound' : 'drive' }, (e as DriveErr).code === 'notfound' ? 404 : 502); }
      if (!byPhoto && meta.appProperties?.atlasProject !== project) return json({ error: 'rights' }, 403); // fichier d'un autre projet ou pas créé par Atlas
      if (meta.trashed) return json({ error: 'notfound' }, 404);
      if (+meta.size > 25 * 1024 * 1024) return json({ error: 'size' }, 413);
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${gid}?alt=media`, { headers: { Authorization: `Bearer ${at}` } });
      if (!r.ok) return json({ error: 'drive' }, 502);
      return new Response(r.body, { headers: { ...cors, 'Access-Control-Expose-Headers': 'x-file-name', 'Content-Type': meta.mimeType || 'application/octet-stream', 'x-file-name': encodeURIComponent(meta.name || 'document'), 'Cache-Control': 'no-store' } });
    }
    return json({ error: 'route' }, 404);
  } catch (e) {
    console.error('drive', e);
    if (path === 'callback') return back('error', st?.project || '');
    return json({ error: 'server', detail: String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
});
