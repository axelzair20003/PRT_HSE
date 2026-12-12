// Atlas — fonction « drive » (test) : relie un projet à un dossier Google Drive et y range automatiquement les fichiers.
// - /start (app, personne connectée) : un responsable du projet demande l'adresse de connexion Google
// - /callback (Google) : Google renvoie le code ; on garde le jeton côté serveur et on crée le dossier « Atlas – <projet> »
// - /sync (base de données) : une fiche avec photos vient d'arriver → les photos sont copiées dans le Drive
// - /upload (app) : un PDF (ex. rapport du mois) est envoyé dans le Drive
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
const MOD: Record<string, string> = { observation: 'Observations', incident: 'Incidents', action: 'Actions', permit: 'Permis', rams: 'RAMS', inspection: 'Audits', event: 'Communication', equipment: 'Matériel', chemical: 'Produits dangereux', metric: 'Indicateurs', lift: 'Levages', report: 'Rapports' };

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
async function access(link: any) { return (await googleToken({ grant_type: 'refresh_token', refresh_token: link.refresh_token })).access_token as string; }

async function gfetch(at: string, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${at}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || `Drive ${r.status}`);
  return j;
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
async function upload(at: string, parent: string, name: string, mime: string, bytes: Uint8Array) {
  const b = 'atlas' + crypto.randomUUID();
  const head = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent] })}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`;
  const body = new Blob([head, bytes, `\r\n--${b}--`]);
  return await gfetch(at, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body });
}
const safe = (t: unknown) => String(t ?? '').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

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
  try { at = await access(link); } catch (e) { await rpc('drive_link_status', { p: d.project, err: (e as Error).message === 'expired' ? 'expired' : 'token' }); return { error: 'token' }; }
  const mod = MOD[d.kind] || 'Autres', ym = String(rec.date || new Date().toISOString()).slice(0, 7);
  const parent = await subFolder(at, link, d.project, mod, ym);
  let n = 0;
  for (const [i, pid] of todo.entries()) {
    const path = `${rec.photoBy?.[pid] || d.owner}/${pid}`;
    const { data: file, error } = await sb.storage.from('photos').download(path);
    if (error || !file) continue; // pas encore arrivée : la prochaine modification la reprendra
    const ext = file.type.includes('png') ? 'png' : file.type.includes('pdf') ? 'pdf' : 'jpg';
    const name = safe(`${mod.replace(/s$/, '')} ${rec.date || ''} ${rec.ref || rec.code || ''} ${i + 1} ${pid.slice(-6)}`) + '.' + ext;
    const g = await upload(at, parent, name, file.type || 'image/jpeg', new Uint8Array(await file.arrayBuffer()));
    await rpc('drive_file_add', { photo: pid, p: d.project, gid: g.id });
    n++;
  }
  await rpc('drive_link_status', { p: d.project, err: null });
  return { copied: n };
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
    if (path === 'sync') {
      const cfg = await rpc('notify_config', {});
      if (req.headers.get('x-notify-secret') !== cfg?.notify_secret) return json({ error: 'secret' }, 401);
      return json(await syncDoc(String(body.id || '')));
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
      const mime = ['application/pdf', 'image/jpeg', 'image/png'].includes(body.mime) ? body.mime : 'application/pdf';
      let at: string;
      try { at = await access(link); } catch (e) { await rpc('drive_link_status', { p: project, err: (e as Error).message === 'expired' ? 'expired' : 'token' }); return json({ error: 'expired' }, 409); }
      const parent = await subFolder(at, link, project, MOD[body.mod] || 'Rapports', String(body.ym || new Date().toISOString().slice(0, 7)).slice(0, 7));
      const g = await upload(at, parent, safe(body.name || 'Document') + (mime === 'application/pdf' ? '.pdf' : '.jpg'), mime, bytes);
      await rpc('drive_link_status', { p: project, err: null });
      return json({ ok: true, url: g.webViewLink });
    }
    return json({ error: 'route' }, 404);
  } catch (e) {
    console.error('drive', e);
    if (path === 'callback') return back('error', st?.project || '');
    return json({ error: 'server', detail: String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
});
