// Audit HSE — fonction « notify » : reçoit les changements de docs (déclencheur SQL) et envoie les notifications Web Push.
// Réglages lus dans app_private.settings via notify_config() (service uniquement) ; SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY fournis par Supabase.
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
// clés VAPID et secret lus dans la base (schéma privé, réservé au service) : aucun secret dans le code
let CFG: Record<string, string> | null = null;
async function cfg() {
  if (!CFG) { const { data, error } = await sb.rpc('notify_config'); if (error) throw error; CFG = data; webpush.setVapidDetails('mailto:noreply@audit-hse.app', CFG!.vapid_public, CFG!.vapid_private); }
  return CFG!;
}

type Msg = { to: string[]; title: string; body: string; url: string };

async function admins(project: string): Promise<string[]> {
  const { data } = await sb.from('profiles').select('id, role, active, projects').eq('active', true).eq('role', 'admin');
  return (data || []).filter((p: any) => !p.projects || p.projects.includes(project)).map((p: any) => p.id);
}

async function rules(e: any): Promise<Msg[]> {
  const n = e.new || {}, o = e.old || {}, out: Msg[] = [];
  const t = (n.title || n.description || n.name || n.corrective || n.observation || '').toString().slice(0, 90);
  if (e.kind === 'incident') {
    const grave = ['Major', 'Serious'].includes(n.severity);
    // choix du 01/12 : seuls les incidents majeurs et sérieux déclenchent une notification aux admins (les autres restent visibles dans l'app)
    if (grave && n.stage === 'validate' && o.stage !== 'validate')
      out.push({ to: await admins(e.project), title: grave ? `Incident ${n.severity === 'Major' ? 'majeur' : 'sérieux'} à valider` : 'Incident à valider', body: t, url: `#/incident/${e.id}` });
    if (n.stage === 'investigation' && o.stage !== 'investigation')
      out.push({ to: [n.leader, ...(n.team || []), ...(n.qhse || [])].filter(Boolean), title: 'Enquête d’incident à mener', body: t, url: `#/incident/${e.id}` });
  }
  if (e.kind === 'permit' || e.kind === 'rams') {
    const what = e.kind === 'permit' ? 'Permis' : 'RAMS';
    if (n.status === 'pending' && n.approver && n.approver !== o.approver)
      out.push({ to: [n.approver], title: `${what} à approuver`, body: t, url: `#/${e.kind === 'permit' ? 'permit' : 'rams'}/${e.id}` });
    if (['approved', 'refused'].includes(n.status) && n.status !== o.status)
      out.push({ to: [e.owner], title: `${what} ${n.status === 'approved' ? (e.kind === 'permit' ? 'approuvé' : 'approuvée') : (e.kind === 'permit' ? 'refusé' : 'refusée')}`, body: n.status === 'refused' ? (n.refusal?.note || t) : t, url: `#/${e.kind === 'permit' ? 'permit' : 'rams'}/${e.id}` });
  }
  if (e.kind === 'action') {
    if (n.assignee && n.assignee !== o.assignee) out.push({ to: [n.assignee], title: 'Nouvelle action assignée', body: t, url: `#/action/${e.id}` });
    if (n.status === 'To verify' && o.status !== 'To verify') out.push({ to: n.verifier ? [n.verifier] : await admins(e.project), title: 'Action à vérifier', body: t, url: `#/action/${e.id}` });
    if (o.status === 'To verify' && n.status === 'In progress' && n.assignee) out.push({ to: [n.assignee], title: 'Action refusée à reprendre', body: t, url: `#/action/${e.id}` });
  }
  if (e.kind === 'metric') {
    if (n.status === 'submitted' && o.status !== 'submitted') out.push({ to: n.validator ? [n.validator] : await admins(e.project), title: 'Metrics HSE à valider', body: `${n.month}/${n.year}`, url: `#/metric/${e.id}` });
    if (n.status === 'returned' && o.status !== 'returned') out.push({ to: [e.owner], title: 'Metrics HSE renvoyées', body: n.returned?.note || '', url: `#/metric/${e.id}` });
  }
  // on ne se notifie jamais soi-même
  return out.map(m => ({ ...m, to: [...new Set(m.to.filter((u: string) => u && u !== e.by))] })).filter(m => m.to.length);
}

Deno.serve(async req => {
  const c = await cfg();
  if (!c.notify_secret || req.headers.get('x-notify-secret') !== c.notify_secret) return new Response('forbidden', { status: 403 });
  const e = await req.json();
  let sent = 0;
  for (const m of await rules(e)) {
    const { data: subs } = await sb.from('push_subs').select('id, endpoint, p256dh, auth').in('user_id', m.to);
    for (const s of subs || []) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: m.title, body: m.body, url: m.url, tag: `${e.kind}-${e.id}` }), { TTL: 86400 });
        sent++;
      } catch (err: any) { if ([404, 410].includes(err?.statusCode)) await sb.from('push_subs').delete().eq('id', s.id); }
    }
  }
  return Response.json({ sent });
});
