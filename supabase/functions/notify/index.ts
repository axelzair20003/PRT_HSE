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

// cat = catégorie que chacun peut couper dans Réglages → Notifications (inc, perm, act, met, late, eq, doc, ev, cert, zone)
// own = texte déjà neutre et traduit (pas remplacé par le texte générique de la catégorie)
type Msg = { to: string[]; title: string; body: string; url: string; cat: string; own?: boolean; i18n?: Record<string, { title: string; body: string }> };

// v5.43 : un rôle par projet — on lit les appartenances du projet (comptes actifs seulement)
async function members(project: string): Promise<any[]> {
  const { data: ms } = await sb.from('memberships').select('user_id, role, perms, company').eq('project', project).eq('active', true);
  if (!ms?.length) return [];
  const { data: act } = await sb.from('profiles').select('id').eq('active', true).in('id', ms.map((m: any) => m.user_id));
  const ok = new Set((act || []).map((p: any) => p.id));
  return ms.filter((m: any) => ok.has(m.user_id));
}
async function admins(project: string): Promise<string[]> {
  return (await members(project)).filter((m: any) => m.role === 'admin').map((m: any) => m.user_id);
}

async function storekeepers(project: string): Promise<string[]> {
  return (await members(project)).filter((m: any) => m.perms?.store === true).map((m: any) => m.user_id);
}


// v5.27 : comptes du chantier rattachés à une entreprise du projet (le nom d'entreprise du profil, comparé sans accents ni majuscules)
const norm = (t: unknown) => String(t ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
async function companyAccounts(project: string): Promise<{ id: string; comp: string }[]> {
  const { data: pr } = await sb.from('docs').select('data').eq('id', project).eq('kind', 'project').maybeSingle();
  const ids: string[] = Array.isArray(pr?.data?.companyIds) ? pr!.data.companyIds : [];
  if (!ids.length) return [];
  const { data: subs } = await sb.from('docs').select('id, data').eq('kind', 'sub').eq('deleted', false).in('id', ids);
  const byName: Record<string, string> = {};
  for (const s of subs || []) if (!s.data?.archived && s.data?.name) byName[norm(s.data.name)] = s.id;
  return (await members(project)).filter((m: any) => m.company && byName[norm(m.company)]).map((m: any) => ({ id: m.user_id, comp: byName[norm(m.company)] }));
}
// textes neutres (écran verrouillé) : ni lieu, ni nom, ni entreprise
const ZONE_TXT: Record<string, { tNew: string; tChg: string; deny: string; allow: string }> = { // v5.51 : une seule ligne
  fr: { tNew: 'Nouvelle zone', tChg: 'Zone modifiée', deny: 'accès interdit', allow: 'entrée avec accord' },
  en: { tNew: 'New zone', tChg: 'Zone changed', deny: 'no entry', allow: 'entry with approval' },
  nl: { tNew: 'Nieuwe zone', tChg: 'Zone gewijzigd', deny: 'geen toegang', allow: 'toegang met akkoord' },
  pt: { tNew: 'Nova zona', tChg: 'Zona alterada', deny: 'acesso proibido', allow: 'entrada com autorização' },
  pl: { tNew: 'Nowa strefa', tChg: 'Zmieniona strefa', deny: 'zakaz wstępu', allow: 'wstęp za zgodą' },
  ro: { tNew: 'Zonă nouă', tChg: 'Zonă modificată', deny: 'acces interzis', allow: 'intrare cu acord' },
  tr: { tNew: 'Yeni bölge', tChg: 'Bölge değişti', deny: 'giriş yasak', allow: 'onayla giriş' },
};
/** v5.27 (FS-PLAN-47) : zone d'exclusion créée ou changée → chaque compte d'une entreprise du projet, avec son statut (interdite / autorisée) */
async function zoneMsgs(e: any): Promise<Msg[]> {
  const n = e.new || {};
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Brussels' }).replace(' ', 'T').slice(0, 16);
  if (n.permanent !== true && (n.to || '') < now) return []; // zone déjà terminée : rien à dire
  const acc = await companyAccounts(e.project); if (!acc.length) return [];
  const allowed = new Set(Object.entries(n.companies || {}).filter(([, v]) => v === 'allow').map(([k]) => k));
  const url = `#/map?view=today${n.planId ? `&plan=${encodeURIComponent(n.planId)}` : ''}&exz=${encodeURIComponent(e.id)}`;
  const mk = (to: string[], ok: boolean): Msg => { const L = (l: string) => ({ title: `${e.op === 'INSERT' ? ZONE_TXT[l].tNew : ZONE_TXT[l].tChg}${l === 'fr' ? ' : ' : ': '}${ok ? ZONE_TXT[l].allow : ZONE_TXT[l].deny}`, body: '' });
    return { to, ...L('fr'), url, cat: 'zone', own: true, i18n: Object.fromEntries(Object.keys(ZONE_TXT).filter(l => l !== 'fr').map(l => [l, L(l)])) }; };
  return [mk(acc.filter(a => !allowed.has(a.comp)).map(a => a.id), false), mk(acc.filter(a => allowed.has(a.comp)).map(a => a.id), true)];
}

const SHORT: Record<string, Record<string, string>> = {
  'Incident grave à valider': { en: 'Serious incident to validate', nl: 'Ernstig incident te valideren', pt: 'Incidente grave a validar', pl: 'Poważny incydent do zatwierdzenia', ro: 'Incident grav de validat', tr: 'Onaylanacak ciddi olay' },
  'Enquête d’incident à mener': { en: 'Incident investigation to do', nl: 'Incidentonderzoek uit te voeren', pt: 'Investigação de incidente a fazer', pl: 'Dochodzenie w sprawie incydentu', ro: 'Anchetă de incident de făcut', tr: 'Yapılacak olay soruşturması' },
  'Lifting plan à valider': { en: 'Lifting plan to validate', nl: 'Hijsplan te valideren', pt: 'Plano de elevação a validar', pl: 'Plan podnoszenia do zatwierdzenia', ro: 'Plan de ridicare de validat', tr: 'Onaylanacak kaldırma planı' },
  'Lifting plan validé': { en: 'Lifting plan approved', nl: 'Hijsplan goedgekeurd', pt: 'Plano de elevação aprovado', pl: 'Plan podnoszenia zatwierdzony', ro: 'Plan de ridicare aprobat', tr: 'Kaldırma planı onaylandı' },
  'Lifting plan refusé': { en: 'Lifting plan declined', nl: 'Hijsplan geweigerd', pt: 'Plano de elevação recusado', pl: 'Plan podnoszenia odrzucony', ro: 'Plan de ridicare refuzat', tr: 'Kaldırma planı reddedildi' },
  'Permis à signer': { en: 'Permit to sign', nl: 'Vergunning te ondertekenen', pt: 'Licença a assinar', pl: 'Pozwolenie do podpisania', ro: 'Permis de semnat', tr: 'İmzalanacak izin' },
  'RAMS à signer': { en: 'RAMS to sign', nl: 'RAMS te ondertekenen', pt: 'RAMS a assinar', pl: 'RAMS do podpisania', ro: 'RAMS de semnat', tr: 'İmzalanacak RAMS' },
  'Permis approuvé': { en: 'Permit approved', nl: 'Vergunning goedgekeurd', pt: 'Licença aprovada', pl: 'Pozwolenie zatwierdzone', ro: 'Permis aprobat', tr: 'İzin onaylandı' },
  'Permis refusé': { en: 'Permit declined', nl: 'Vergunning geweigerd', pt: 'Licença recusada', pl: 'Pozwolenie odrzucone', ro: 'Permis refuzat', tr: 'İzin reddedildi' },
  'RAMS approuvée': { en: 'RAMS approved', nl: 'RAMS goedgekeurd', pt: 'RAMS aprovada', pl: 'RAMS zatwierdzony', ro: 'RAMS aprobat', tr: 'RAMS onaylandı' },
  'RAMS refusée': { en: 'RAMS declined', nl: 'RAMS geweigerd', pt: 'RAMS recusada', pl: 'RAMS odrzucony', ro: 'RAMS refuzat', tr: 'RAMS reddedildi' },
  'Action à traiter': { en: 'Action to handle', nl: 'Actie te behandelen', pt: 'Ação a tratar', pl: 'Działanie do wykonania', ro: 'Acțiune de rezolvat', tr: 'Yapılacak eylem' },
  'Action à vérifier': { en: 'Action to verify', nl: 'Actie te controleren', pt: 'Ação a verificar', pl: 'Działanie do sprawdzenia', ro: 'Acțiune de verificat', tr: 'Kontrol edilecek eylem' },
  'Action refusée à reprendre': { en: 'Action to redo', nl: 'Actie opnieuw te doen', pt: 'Ação a refazer', pl: 'Działanie do poprawy', ro: 'Acțiune de refăcut', tr: 'Yeniden yapılacak eylem' },
  'Metrics HSE à valider': { en: 'HSE metrics to validate', nl: 'HSE-metrics te valideren', pt: 'Métricas HSE a validar', pl: 'Wskaźniki HSE do zatwierdzenia', ro: 'Indicatori HSE de validat', tr: 'Onaylanacak İSG göstergeleri' },
  'Metrics HSE renvoyées': { en: 'HSE metrics sent back', nl: 'HSE-metrics teruggestuurd', pt: 'Métricas HSE devolvidas', pl: 'Wskaźniki HSE zwrócone', ro: 'Indicatori HSE returnați', tr: 'İSG göstergeleri geri gönderildi' },
  'Invitation : formation ou réunion': { en: 'Invitation: training or meeting', nl: 'Uitnodiging: opleiding of vergadering', pt: 'Convite: formação ou reunião', pl: 'Zaproszenie: szkolenie lub spotkanie', ro: 'Invitație: instruire sau ședință', tr: 'Davet: eğitim veya toplantı' },
  'Demande de matériel': { en: 'Equipment request', nl: 'Materiaalaanvraag', pt: 'Pedido de material', pl: 'Zamówienie sprzętu', ro: 'Cerere de echipament', tr: 'Malzeme talebi' },
  'Matériel attribué': { en: 'Equipment assigned', nl: 'Materiaal toegewezen', pt: 'Material atribuído', pl: 'Sprzęt przydzielony', ro: 'Echipament atribuit', tr: 'Malzeme verildi' },
  'Demande de matériel refusée': { en: 'Equipment request declined', nl: 'Materiaalaanvraag geweigerd', pt: 'Pedido de material recusado', pl: 'Zamówienie sprzętu odrzucone', ro: 'Cerere de echipament refuzată', tr: 'Malzeme talebi reddedildi' },
};
async function rules(e: any): Promise<Msg[]> {
  const n = e.new || {}, o = e.old || {}, out: Msg[] = [];
  const t = (n.title || n.description || n.name || n.corrective || n.observation || '').toString().slice(0, 90);
  if (e.kind === 'incident') {
    const grave = ['Major', 'Serious'].includes(n.severity);
    // choix du 01/12 : seuls les incidents majeurs et sérieux déclenchent une notification aux admins (les autres restent visibles dans l'app)
    if (grave && n.stage === 'validate' && o.stage !== 'validate')
      out.push({ to: await admins(e.project), title: 'Incident grave à valider', body: t, url: `#/incident/${e.id}`, cat: 'inc' });
    if (n.stage === 'investigation' && o.stage !== 'investigation')
      out.push({ to: [n.leader, ...(n.team || []), ...(n.qhse || [])].filter(Boolean), title: 'Enquête d’incident à mener', body: t, url: `#/incident/${e.id}`, cat: 'inc' });
  }
  if (e.kind === 'lift') { // v4.61 : lifting plan à valider, puis réponse au conducteur
    if (n.status === 'pending' && n.approver && (n.approver !== o.approver || o.status !== 'pending')) out.push({ to: [n.approver], title: 'Lifting plan à valider', body: t, url: `#/lift/${e.id}`, cat: 'perm' });
    if (['approved', 'refused'].includes(n.status) && n.status !== o.status) out.push({ to: [e.owner], title: n.status === 'approved' ? 'Lifting plan validé' : 'Lifting plan refusé', body: t, url: `#/lift/${e.id}`, cat: 'perm' });
  }
  if (e.kind === 'permit' || e.kind === 'rams') {
    const what = e.kind === 'permit' ? 'Permis' : 'RAMS';
    if (n.status === 'pending' && n.approver && n.approver !== o.approver)
      out.push({ to: [n.approver], title: `${what} à signer`, body: t, url: `#/${e.kind === 'permit' ? 'permit' : 'rams'}/${e.id}`, cat: 'perm' });
    if (['approved', 'refused'].includes(n.status) && n.status !== o.status)
      out.push({ to: [e.owner], title: `${what} ${n.status === 'approved' ? (e.kind === 'permit' ? 'approuvé' : 'approuvée') : (e.kind === 'permit' ? 'refusé' : 'refusée')}`, body: n.status === 'refused' ? (n.refusal?.note || t) : t, url: `#/${e.kind === 'permit' ? 'permit' : 'rams'}/${e.id}`, cat: 'perm' });
  }
  if (e.kind === 'action') {
    if (n.assignee && n.assignee !== o.assignee) out.push({ to: [n.assignee], title: 'Action à traiter', body: t, url: `#/action/${e.id}`, cat: 'act' });
    if (n.status === 'To verify' && o.status !== 'To verify') out.push({ to: n.verifier ? [n.verifier] : await admins(e.project), title: 'Action à vérifier', body: t, url: `#/action/${e.id}`, cat: 'act' });
    if (o.status === 'To verify' && n.status === 'In progress' && n.assignee) out.push({ to: [n.assignee], title: 'Action refusée à reprendre', body: t, url: `#/action/${e.id}`, cat: 'act' });
  }
  if (e.kind === 'metric') {
    if (n.status === 'submitted' && o.status !== 'submitted') out.push({ to: n.validator ? [n.validator] : await admins(e.project), title: 'Metrics HSE à valider', body: `${n.month}/${n.year}`, url: `#/metric/${e.id}`, cat: 'met' });
    if (n.status === 'returned' && o.status !== 'returned') out.push({ to: [e.owner], title: 'Metrics HSE renvoyées', body: n.returned?.note || '', url: `#/metric/${e.id}`, cat: 'met' });
  }
  if (e.kind === 'event') {
    const before = new Set(o.participants || []), added = (n.participants || []).filter((u: string) => !before.has(u));
    if (added.length && (n.date || '') >= new Date().toISOString().slice(0, 10)) out.push({ to: added, title: 'Invitation : formation ou réunion', body: '', url: `#/event/${e.id}`, cat: 'ev' });
  }
  if (e.kind === 'exzone') out.push(...await zoneMsgs(e));
  if (e.kind === 'eqreq') { // v4.62 : demande de matériel → magasiniers ; décision → conducteur
    if (n.status === 'pending' && (e.op === 'INSERT' || o.status !== 'pending')) out.push({ to: await storekeepers(e.project), title: 'Demande de matériel', body: t, url: `#/eqreq/${e.id}`, cat: 'eq' });
    if (['approved', 'refused'].includes(n.status) && n.status !== o.status) out.push({ to: [e.owner], title: n.status === 'approved' ? 'Matériel attribué' : 'Demande de matériel refusée', body: t, url: `#/eqreq/${e.id}`, cat: 'eq' });
  }
  // v5.51 : une seule ligne, neutre (écran verrouillé) et traduite ; le détail est dans l'app
  const loc = (m: Msg) => { const T = SHORT[m.title]; return T ? Object.fromEntries(Object.entries(T).map(([l, v]) => [l, { title: v, body: '' }])) : undefined; };
  // on ne se notifie jamais soi-même
  return out.map(m => ({ ...m, ...(m.own ? {} : { body: '', i18n: loc(m) }), to: [...new Set(m.to.filter((u: string) => u && u !== e.by))] })).filter(m => m.to.length);
}

/** rappel du matin : à chaque personne, le nombre de ses actions en retard */
async function daily(): Promise<Msg[]> {
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await sb.from('docs').select('owner, data').eq('kind', 'action').eq('deleted', false);
  const per: Record<string, number> = {};
  for (const d of data || []) {
    const a: any = d.data || {};
    if (a.status === 'Closed' || !a.dueDate || a.dueDate >= today) continue;
    const who = a.assignee || d.owner; if (who) per[who] = (per[who] || 0) + 1;
  }
  const out: Msg[] = Object.entries(per).map(([u, n]) => ({ to: [u], title: n > 1 ? `${n} actions en retard` : '1 action en retard', body: '', url: '#/actions', cat: 'late',
    i18n: { en: { title: n > 1 ? `${n} overdue actions` : '1 overdue action', body: '' }, nl: { title: n > 1 ? `${n} achterstallige acties` : '1 achterstallige actie', body: '' } } }));
  // contrôles d'équipement : prévenir les admins du chantier le jour J et 7 jours avant (le lundi : rappel des contrôles en retard)
  const in7 = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), monday = new Date().getUTCDay() === 1;
  const { data: eqs } = await sb.from('docs').select('project, data').eq('kind', 'equipment').eq('deleted', false);
  const byP: Record<string, { now: number; soon: number; late: number }> = {};
  for (const d of eqs || []) {
    const e: any = d.data || {}; if (e.outOfService || e.bulk) continue;
    const next = (e.reqs || []).map((r: string) => e.next?.[r]).filter(Boolean).sort()[0]; if (!next) continue;
    const c = byP[d.project] ||= { now: 0, soon: 0, late: 0 };
    if (next === today) c.now++; else if (next === in7) c.soon++; else if (next < today) c.late++;
  }
  for (const [project, c] of Object.entries(byP)) {
    const parts = [c.now ? `${c.now} aujourd’hui` : '', c.soon ? `${c.soon} dans 7 jours` : '', monday && c.late ? `${c.late} en retard` : ''].filter(Boolean);
    if (!parts.length) continue;
    const to = await admins(project); if (!to.length) continue;
    const pe = [c.now ? `${c.now} today` : '', c.soon ? `${c.soon} in 7 days` : '', monday && c.late ? `${c.late} overdue` : ''].filter(Boolean);
    const pn = [c.now ? `${c.now} vandaag` : '', c.soon ? `${c.soon} over 7 dagen` : '', monday && c.late ? `${c.late} achterstallig` : ''].filter(Boolean);
    out.push({ to, title: 'Contrôles : ' + parts.join(', '), body: '', url: '#/equipment', cat: 'eq',
      i18n: { en: { title: 'Checks: ' + pe.join(', '), body: '' }, nl: { title: 'Controles: ' + pn.join(', '), body: '' } } });
  }
  // v4.63 : matériel à rendre (le conducteur le jour J, en retard chaque lundi) ; le lundi, résumé au magasinier (retours en retard, stock bas)
  const ret: Record<string, { today: number; late: number }> = {}, sk: Record<string, { late: number; low: number }> = {};
  for (const d of eqs || []) {
    const e: any = d.data || {};
    if (e.bulk) { if ((e.qty || 0) <= (e.min || 0)) (sk[d.project] ||= { late: 0, low: 0 }).low++; continue; }
    if (e.stock !== 'out' || !e.due) continue;
    if (e.due < today) (sk[d.project] ||= { late: 0, low: 0 }).late++;
    if (e.holder && (e.due === today || (monday && e.due < today))) { const r = ret[e.holder] ||= { today: 0, late: 0 }; e.due === today ? r.today++ : r.late++; }
  }
  for (const [u, r] of Object.entries(ret)) out.push({ to: [u], title: r.late ? 'Matériel à rendre : en retard' : 'Matériel à rendre aujourd’hui', body: '', url: '#/', cat: 'eq',
    i18n: { en: { title: r.late ? 'Equipment return overdue' : 'Equipment to return today', body: '' }, nl: { title: r.late ? 'Materiaal te laat terug' : 'Materiaal vandaag terug te brengen', body: '' } } });
  if (monday) for (const [project, c] of Object.entries(sk)) {
    const to = await storekeepers(project); if (!to.length) continue;
    const parts = [c.late ? `${c.late} retour${c.late > 1 ? 's' : ''} en retard` : '', c.low ? `${c.low} article${c.low > 1 ? 's' : ''} en stock bas` : ''].filter(Boolean);
    if (parts.length) out.push({ to, title: 'Magasin : ' + parts.join(', '), body: '', url: '#/equipment', cat: 'eq',
      i18n: { en: { title: 'Store: ' + [c.late ? `${c.late} late returns` : '', c.low ? `${c.low} low stock` : ''].filter(Boolean).join(', '), body: '' }, nl: { title: 'Magazijn: ' + [c.late ? `${c.late} te laat terug` : '', c.low ? `${c.low} lage voorraad` : ''].filter(Boolean).join(', '), body: '' } } });
  }
  // v5.40 : retour annoncé mais pas réceptionné depuis plus de 24 h → rappel au détenteur et au magasinier (on attend toujours la signature au comptoir)
  const day1 = Date.now() - 864e5, wait: Record<string, number> = {}, hold: Record<string, number> = {};
  for (const d of eqs || []) {
    const e: any = d.data || {};
    if (e.bulk || e.stock !== 'out' || !e.returning?.at || new Date(e.returning.at).getTime() > day1) continue;
    wait[d.project] = (wait[d.project] || 0) + 1; if (e.holder) hold[e.holder] = (hold[e.holder] || 0) + 1;
  }
  for (const [u] of Object.entries(hold)) out.push({ to: [u], title: 'Retour à signer au comptoir', body: '', url: '#/equipment', cat: 'eq',
    i18n: { en: { title: 'Return to sign at the counter', body: '' }, nl: { title: 'Terugbrenging te tekenen aan de balie', body: '' } } });
  for (const [project, n] of Object.entries(wait)) {
    const to = await storekeepers(project); if (!to.length) continue;
    out.push({ to, title: `${n} retour${n > 1 ? 's' : ''} à réceptionner`, body: '', url: '#/todo', cat: 'eq',
      i18n: { en: { title: `${n} return${n > 1 ? 's' : ''} to receive`, body: '' }, nl: { title: `${n} terugbrenging${n > 1 ? 'en' : ''} te ontvangen`, body: '' } } });
  }
  // documents d'entreprise (assurances, VCA…) et certificats du personnel : prévenir les admins 30 jours avant, 7 jours avant et le jour de l'expiration
  const in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const { data: subsD } = await sb.from('docs').select('id, project, data').eq('kind', 'sub').eq('deleted', false);
  const { data: staffD } = await sb.from('docs').select('data').eq('kind', 'staff').eq('deleted', false);
  const staffBy: Record<string, any[]> = Object.fromEntries((staffD || []).map((d: any) => [d.data?.subId, d.data?.list || []]));
  const docP: Record<string, string[]> = {};
  for (const d of subsD || []) {
    const s: any = d.data || {}; if (s.archived) continue;
    for (const x of s.docs || []) if (x.expiry && [today, in7, in30].includes(x.expiry)) (docP[d.project] ||= []).push(`${s.name} : ${String(x.type).split(' (')[0]} ${x.expiry === today ? 'expire aujourd’hui' : x.expiry === in7 ? 'dans 7 jours' : 'dans 30 jours'}`);
    for (const w of [...(s.staff || []), ...(staffBy[d.id] || [])]) for (const c of w.certs || []) if (c.expiry && [today, in7, in30].includes(c.expiry)) (docP[d.project] ||= []).push(`${s.name} : certificat ${String(c.type).split(' (')[0]} ${c.expiry === today ? 'expire aujourd’hui' : c.expiry === in7 ? 'dans 7 jours' : 'dans 30 jours'}`);
  }
  // v4.57 : la personne elle-même (si elle a un compte) reçoit le rappel de ses propres certificats
  const mine: Record<string, string[]> = {};
  for (const list of Object.values(staffBy)) for (const w of list) if (w?.uid) for (const c of w.certs || []) if (c.expiry && [today, in7, in30].includes(c.expiry))
    (mine[w.uid] ||= []).push(`${String(c.type).split(' (')[0]} ${c.expiry === today ? 'expire aujourd’hui' : c.expiry === in7 ? 'expire dans 7 jours' : 'expire dans 30 jours'}`);
  for (const [u, l] of Object.entries(mine)) out.push({ to: [u], title: l.length > 1 ? 'Vos certificats arrivent à échéance' : 'Votre certificat arrive à échéance', body: '', url: '#/', cat: 'cert',
    i18n: { en: { title: l.length > 1 ? 'Your certificates are expiring' : 'Your certificate is expiring', body: '' }, nl: { title: l.length > 1 ? 'Uw certificaten vervallen binnenkort' : 'Uw certificaat vervalt binnenkort', body: '' } } });
  for (const [project, l] of Object.entries(docP)) {
    const to = await admins(project); if (!to.length) continue;
    out.push({ to, title: l.length > 1 ? `${l.length} documents d’entreprise à renouveler` : 'Document d’entreprise à renouveler', body: '', url: '#/todo', cat: 'doc',
      i18n: { en: { title: l.length > 1 ? `${l.length} company documents to renew` : 'Company document to renew', body: '' }, nl: { title: l.length > 1 ? `${l.length} bedrijfsdocumenten te vernieuwen` : 'Bedrijfsdocument te vernieuwen', body: '' } } });
  }
  // v5.56 : le 1er du mois (heure belge), le rapport HSE du mois écoulé est prêt — aux admins de chaque projet
  const be = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Brussels' }));
  if (be.getDate() === 1) {
    const pm = new Date(be.getFullYear(), be.getMonth() - 1, 1), m = pm.getMonth(), ym = `${pm.getFullYear()}-${String(m + 1).padStart(2, '0')}`;
    const MF = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
    const ME = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const MN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
    const { data: projs } = await sb.from('docs').select('id, data').eq('kind', 'project').eq('deleted', false);
    for (const pr of projs || []) {
      if ((pr as any).data?.archived) continue;
      const to = await admins(pr.id); if (!to.length) continue;
      out.push({ to, title: `Rapport HSE de ${MF[m]} prêt`, body: '', url: `#/monthly?m=${ym}&p=${encodeURIComponent(pr.id)}`, cat: 'met',
        i18n: { en: { title: `${ME[m]} HSE report ready`, body: '' }, nl: { title: `HSE-rapport van ${MN[m]} klaar`, body: '' } } });
    }
  }
  // v5.56 : résumé du matin pour l'équipe Atlas (créateurs) — des nombres, jamais de nom
  const { data: dg } = await sb.rpc('creator_digest');
  if (dg) {
    const monday2 = be.getDay() === 1, n = (k: string) => +(dg as any)[k] || 0, s = (x: number) => x > 1 ? 's' : '';
    const fr = [n('requests') ? `${n('requests')} demande${s(n('requests'))} à valider` : '', n('soon') ? `${n('soon')} projet${s(n('soon'))} bientôt non payé${s(n('soon'))}` : '',
      n('unpaid') ? `${n('unpaid')} projet${s(n('unpaid'))} non payé${s(n('unpaid'))}` : '', monday2 && n('nomfa') ? `${n('nomfa')} compte${s(n('nomfa'))} sans double authentification` : ''].filter(Boolean);
    if (fr.length) {
      const en = [n('requests') ? `${n('requests')} request${s(n('requests'))} to approve` : '', n('soon') ? `${n('soon')} project${s(n('soon'))} unpaid soon` : '',
        n('unpaid') ? `${n('unpaid')} unpaid project${s(n('unpaid'))}` : '', monday2 && n('nomfa') ? `${n('nomfa')} account${s(n('nomfa'))} without two-factor` : ''].filter(Boolean);
      const nl = [n('requests') ? `${n('requests')} aanvra${n('requests') > 1 ? 'gen' : 'ag'} goed te keuren` : '', n('soon') ? `${n('soon')} project${n('soon') > 1 ? 'en' : ''} binnenkort onbetaald` : '',
        n('unpaid') ? `${n('unpaid')} onbetaald${n('unpaid') > 1 ? 'e' : ''} project${n('unpaid') > 1 ? 'en' : ''}` : '', monday2 && n('nomfa') ? `${n('nomfa')} account${s(n('nomfa'))} zonder tweestapsverificatie` : ''].filter(Boolean);
      const { data: own } = await sb.from('profiles').select('id').eq('owner', true).eq('active', true);
      const to = (own || []).map((p: any) => p.id);
      if (to.length) out.push({ to, title: 'Atlas : ' + fr.join(' · '), body: '', url: '#/people', cat: 'people', i18n: { en: { title: 'Atlas: ' + en.join(' · '), body: '' }, nl: { title: 'Atlas: ' + nl.join(' · '), body: '' } } });
    }
  }
  return out;
}

// v5.45 : personnes — textes neutres (écran verrouillé) : ni nom, ni e-mail, ni projet
const PEOPLE: Record<string, Record<string, { title: string; body: string }>> = { // v5.51 : une seule ligne
  request: { fr: { title: 'Demande d’ajout à valider', body: '' }, en: { title: 'Request to approve', body: '' }, nl: { title: 'Aanvraag goed te keuren', body: '' } },
  approved: { fr: { title: 'Demande acceptée : lien à envoyer', body: '' }, en: { title: 'Request accepted: link to send', body: '' }, nl: { title: 'Aanvraag aanvaard: link te versturen', body: '' } },
  approvedAcc: { fr: { title: 'Demande acceptée', body: '' }, en: { title: 'Request accepted', body: '' }, nl: { title: 'Aanvraag aanvaard', body: '' } },
  refused: { fr: { title: 'Demande refusée', body: '' }, en: { title: 'Request declined', body: '' }, nl: { title: 'Aanvraag geweigerd', body: '' } },
  invited: { fr: { title: 'Un projet vous attend', body: '' }, en: { title: 'A project is waiting for you', body: '' }, nl: { title: 'Een project wacht op u', body: '' } },
};
async function peopleMsgs(e: any): Promise<Msg[]> {
  let to: string[] = [], key = e.ev, url = '#/';
  if (e.ev === 'request') { const { data } = await sb.from('profiles').select('id').eq('owner', true).eq('active', true); to = (data || []).map((p: any) => p.id); url = '#/people'; }
  else if (e.ev === 'approved' || e.ev === 'refused') { to = e.to ? [e.to] : []; url = '#/team'; if (e.ev === 'approved' && e.account) key = 'approvedAcc'; }
  else if (e.ev === 'invited') { to = e.to ? [e.to] : []; }
  const T = PEOPLE[key]; if (!T) return [];
  to = [...new Set(to.filter(u => u && u !== e.by))];
  return to.length ? [{ to, ...T.fr, url, cat: 'people', own: true, i18n: { en: T.en, nl: T.nl } }] : [];
}

Deno.serve(async req => {
  const c = await cfg();
  if (!c.notify_secret || req.headers.get('x-notify-secret') !== c.notify_secret) return new Response('forbidden', { status: 403 });
  const e = await req.json();
  let sent = 0;
  for (const m of e.op === 'daily' ? await daily() : e.op === 'people' ? await peopleMsgs(e) : await rules(e)) {
    const { data: all } = await sb.from('push_subs').select('id, endpoint, p256dh, auth, prefs').in('user_id', m.to);
    const subs = (all || []).filter((s: any) => s.prefs?.[m.cat] !== false); // catégorie coupée par la personne sur ce téléphone
    for (const s of subs) {
      try {
        const lg = s.prefs?.lang; // langue choisie dans l'app sur ce téléphone ; texte pas traduit dans cette langue → anglais (v5.8)
        const L = m.i18n?.[lg] || (lg && lg !== 'fr' ? m.i18n?.en : null) || m;
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: L.title, body: L.body, url: m.url, tag: e.op === 'people' ? `people-${e.ev}-${e.project}` : e.op === 'daily' ? ({ eq: 'controles', doc: 'documents', cert: 'certificats', met: 'rapport-mensuel', people: 'resume-createurs' } as Record<string, string>)[m.cat] || 'retard' : `${e.kind}-${e.id}` }), { TTL: 86400 });
        sent++;
      } catch (err: any) { if ([404, 410].includes(err?.statusCode)) await sb.from('push_subs').delete().eq('id', s.id); }
    }
  }
  return Response.json({ sent });
});
