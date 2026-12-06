// Atlas — rappel du matin des levages : previent l'auteur, ceux qui ont valide et les lift directors du projet quand un levage commence aujourd'hui.
// Fonction separee de « notify » pour ne rien risquer sur les autres notifications. Meme secret (lu dans la base, jamais dans le code).
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const TXT: Record<string, (n: number) => { title: string; body: string }> = {
  fr: n => ({ title: n > 1 ? `${n} levages prévus aujourd'hui` : "Levage prévu aujourd'hui", body: 'Touchez pour voir où sur le plan' }),
  en: n => ({ title: n > 1 ? `${n} lifts planned today` : 'Lift planned today', body: 'Tap to see where on the plan' }),
  nl: n => ({ title: n > 1 ? `${n} hijswerken gepland vandaag` : 'Hijswerk gepland vandaag', body: 'Tik om te zien waar op het plan' }),
  pt: n => ({ title: n > 1 ? `${n} elevações previstas hoje` : 'Elevação prevista hoje', body: 'Toque para ver onde na planta' }),
  pl: n => ({ title: n > 1 ? `Podnoszenia zaplanowane na dziś: ${n}` : 'Podnoszenie zaplanowane na dziś', body: 'Dotknij, aby zobaczyć miejsce na planie' }),
  ro: n => ({ title: n > 1 ? `${n} ridicări prevăzute azi` : 'Ridicare prevăzută azi', body: 'Atingeți pentru a vedea unde pe plan' }),
  tr: n => ({ title: n > 1 ? `Bugün ${n} kaldırma planlandı` : 'Bugün kaldırma planlandı', body: 'Planda nerede olduğunu görmek için dokunun' }),
};

Deno.serve(async req => {
  const { data: c, error } = await sb.rpc('notify_config');
  if (error || !c?.notify_secret || req.headers.get('x-notify-secret') !== c.notify_secret) return new Response('forbidden', { status: 403 });
  webpush.setVapidDetails('mailto:noreply@audit-hse.app', c.vapid_public, c.vapid_private);
  const today = new Date().toISOString().slice(0, 10);
  const { data: lifts } = await sb.from('docs').select('owner, project, data').eq('kind', 'lift').eq('deleted', false);
  const { data: projs } = await sb.from('docs').select('id, data').eq('kind', 'project').eq('deleted', false);
  const dirs: Record<string, string[]> = Object.fromEntries((projs || []).map((p: any) => [p.id, p.data?.liftDirectors || []]));
  const per: Record<string, number> = {};
  for (const d of lifts || []) {
    const l: any = d.data || {};
    if (l.status !== 'approved' || l.startDate !== today) continue;
    const who = new Set<string>([d.owner, ...(l.participants || []), ...(l.approvals || []).map((a: any) => a.by), ...(dirs[d.project] || [])].filter(Boolean));
    for (const u of who) per[u] = (per[u] || 0) + 1;
  }
  let sent = 0;
  for (const [u, n] of Object.entries(per)) {
    const { data: subs } = await sb.from('push_subs').select('id, endpoint, p256dh, auth, prefs').eq('user_id', u);
    for (const s of (subs || []).filter((x: any) => x.prefs?.late !== false)) {
      try {
        const L = (TXT[s.prefs?.lang] || (s.prefs?.lang && s.prefs.lang !== 'fr' ? TXT.en : TXT.fr))(n);
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: L.title, body: L.body, url: '#/map?view=lift', tag: 'levages' }), { TTL: 43200 });
        sent++;
      } catch (err: any) { if ([404, 410].includes(err?.statusCode)) await sb.from('push_subs').delete().eq('id', s.id); }
    }
  }
  return Response.json({ sent, people: Object.keys(per).length });
});
