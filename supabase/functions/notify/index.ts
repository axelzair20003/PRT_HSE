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
const ZONE_TXT: Record<string, { tNew: string; tChg: string; deny: string; allow: string }> = {
  fr: { tNew: 'Nouvelle zone d’exclusion', tChg: 'Zone d’exclusion modifiée', deny: 'Elle concerne votre entreprise : accès interdit. Touchez pour la voir sur le plan.', allow: 'Votre entreprise est autorisée à y entrer, avec l’accord du responsable. Touchez pour la voir.' },
  en: { tNew: 'New exclusion zone', tChg: 'Exclusion zone changed', deny: 'It concerns your company: no entry. Tap to see it on the plan.', allow: 'Your company may enter, with the approval of the person in charge. Tap to see it.' },
  nl: { tNew: 'Nieuwe uitsluitingszone', tChg: 'Uitsluitingszone gewijzigd', deny: 'Ze betreft uw bedrijf: geen toegang. Tik om ze op het plan te zien.', allow: 'Uw bedrijf mag ze betreden, met toestemming van de verantwoordelijke. Tik om ze te zien.' },
  pt: { tNew: 'Nova zona de exclusão', tChg: 'Zona de exclusão alterada', deny: 'Diz respeito à sua empresa: acesso proibido. Toque para a ver na planta.', allow: 'A sua empresa pode entrar, com o acordo do responsável. Toque para ver.' },
  pl: { tNew: 'Nowa strefa wykluczenia', tChg: 'Zmieniona strefa wykluczenia', deny: 'Dotyczy Twojej firmy: zakaz wstępu. Dotknij, aby zobaczyć ją na planie.', allow: 'Twoja firma może wejść za zgodą osoby odpowiedzialnej. Dotknij, aby zobaczyć.' },
  ro: { tNew: 'Zonă de excludere nouă', tChg: 'Zonă de excludere modificată', deny: 'Privește firma dumneavoastră: acces interzis. Atingeți pentru a o vedea pe plan.', allow: 'Firma dumneavoastră poate intra, cu acordul responsabilului. Atingeți pentru a vedea.' },
  tr: { tNew: 'Yeni yasak bölge', tChg: 'Yasak bölge değişti', deny: 'Şirketinizi ilgilendiriyor: giriş yasak. Planda görmek için dokunun.', allow: 'Şirketiniz sorumlunun onayıyla girebilir. Görmek için dokunun.' },
};
/** v5.27 (FS-PLAN-47) : zone d'exclusion créée ou changée → chaque compte d'une entreprise du projet, avec son statut (interdite / autorisée) */
async function zoneMsgs(e: any): Promise<Msg[]> {
  const n = e.new || {};
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Brussels' }).replace(' ', 'T').slice(0, 16);
  if (n.permanent !== true && (n.to || '') < now) return []; // zone déjà terminée : rien à dire
  const acc = await companyAccounts(e.project); if (!acc.length) return [];
  const allowed = new Set(Object.entries(n.companies || {}).filter(([, v]) => v === 'allow').map(([k]) => k));
  const url = `#/map?view=today${n.planId ? `&plan=${encodeURIComponent(n.planId)}` : ''}&exz=${encodeURIComponent(e.id)}`;
  const mk = (to: string[], ok: boolean): Msg => { const L = (l: string) => ({ title: e.op === 'INSERT' ? ZONE_TXT[l].tNew : ZONE_TXT[l].tChg, body: ok ? ZONE_TXT[l].allow : ZONE_TXT[l].deny });
    return { to, ...L('fr'), url, cat: 'zone', own: true, i18n: Object.fromEntries(Object.keys(ZONE_TXT).filter(l => l !== 'fr').map(l => [l, L(l)])) }; };
  return [mk(acc.filter(a => !allowed.has(a.comp)).map(a => a.id), false), mk(acc.filter(a => allowed.has(a.comp)).map(a => a.id), true)];
}

async function rules(e: any): Promise<Msg[]> {
  const n = e.new || {}, o = e.old || {}, out: Msg[] = [];
  const t = (n.title || n.description || n.name || n.corrective || n.observation || '').toString().slice(0, 90);
  if (e.kind === 'incident') {
    const grave = ['Major', 'Serious'].includes(n.severity);
    // choix du 01/12 : seuls les incidents majeurs et sérieux déclenchent une notification aux admins (les autres restent visibles dans l'app)
    if (grave && n.stage === 'validate' && o.stage !== 'validate')
      out.push({ to: await admins(e.project), title: grave ? `Incident ${n.severity === 'Major' ? 'majeur' : 'sérieux'} à valider` : 'Incident à valider', body: t, url: `#/incident/${e.id}`, cat: 'inc' });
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
      out.push({ to: [n.approver], title: `${what} à approuver`, body: t, url: `#/${e.kind === 'permit' ? 'permit' : 'rams'}/${e.id}`, cat: 'perm' });
    if (['approved', 'refused'].includes(n.status) && n.status !== o.status)
      out.push({ to: [e.owner], title: `${what} ${n.status === 'approved' ? (e.kind === 'permit' ? 'approuvé' : 'approuvée') : (e.kind === 'permit' ? 'refusé' : 'refusée')}`, body: n.status === 'refused' ? (n.refusal?.note || t) : t, url: `#/${e.kind === 'permit' ? 'permit' : 'rams'}/${e.id}`, cat: 'perm' });
  }
  if (e.kind === 'action') {
    if (n.assignee && n.assignee !== o.assignee) out.push({ to: [n.assignee], title: 'Nouvelle action assignée', body: t, url: `#/action/${e.id}`, cat: 'act' });
    if (n.status === 'To verify' && o.status !== 'To verify') out.push({ to: n.verifier ? [n.verifier] : await admins(e.project), title: 'Action à vérifier', body: t, url: `#/action/${e.id}`, cat: 'act' });
    if (o.status === 'To verify' && n.status === 'In progress' && n.assignee) out.push({ to: [n.assignee], title: 'Action refusée à reprendre', body: t, url: `#/action/${e.id}`, cat: 'act' });
  }
  if (e.kind === 'metric') {
    if (n.status === 'submitted' && o.status !== 'submitted') out.push({ to: n.validator ? [n.validator] : await admins(e.project), title: 'Metrics HSE à valider', body: `${n.month}/${n.year}`, url: `#/metric/${e.id}`, cat: 'met' });
    if (n.status === 'returned' && o.status !== 'returned') out.push({ to: [e.owner], title: 'Metrics HSE renvoyées', body: n.returned?.note || '', url: `#/metric/${e.id}`, cat: 'met' });
  }
  if (e.kind === 'event') {
    const before = new Set(o.participants || []), added = (n.participants || []).filter((u: string) => !before.has(u));
    if (added.length && (n.date || '') >= new Date().toISOString().slice(0, 10)) out.push({ to: added, title: 'Invitation', body: '', url: `#/event/${e.id}`, cat: 'ev' });
  }
  if (e.kind === 'exzone') out.push(...await zoneMsgs(e));
  if (e.kind === 'eqreq') { // v4.62 : demande de matériel → magasiniers ; décision → conducteur
    if (n.status === 'pending' && (e.op === 'INSERT' || o.status !== 'pending')) out.push({ to: await storekeepers(e.project), title: 'Demande de matériel', body: t, url: `#/eqreq/${e.id}`, cat: 'eq' });
    if (['approved', 'refused'].includes(n.status) && n.status !== o.status) out.push({ to: [e.owner], title: n.status === 'approved' ? 'Matériel attribué' : 'Demande de matériel refusée', body: t, url: `#/eqreq/${e.id}`, cat: 'eq' });
  }
  // choix du 02/12 : textes neutres (les notifications passent par Apple / Google et s'affichent sur l'écran verrouillé) — le détail est dans l'app
  const NEUTRE: Record<string, Record<string, string>> = {
    fr: { _t: 'Nouvel élément à traiter', _d: 'Touchez pour ouvrir l’app', inc: 'Un incident vous attend dans l’app', perm: 'Un permis ou une RAMS vous attend dans l’app', act: 'Une action vous attend dans l’app', met: 'Des metrics vous attendent dans l’app', ev: 'Vous êtes invité à une formation ou une réunion', eq: 'Une demande de matériel vous attend dans l’app' },
    en: { _t: 'New item to handle', _d: 'Tap to open the app', inc: 'An incident is waiting for you in the app', perm: 'A permit or RAMS is waiting for you in the app', act: 'An action is waiting for you in the app', met: 'Metrics are waiting for you in the app', ev: 'You are invited to a training or a meeting', eq: 'An equipment request is waiting for you in the app' },
    pt: { _t: 'Novo elemento a tratar', _d: 'Toque para abrir a app', inc: 'Um incidente espera por si na app', perm: 'Uma licença ou RAMS espera por si na app', act: 'Uma ação espera por si na app', met: 'Métricas esperam por si na app', ev: 'Está convidado para uma formação ou reunião', eq: 'Um pedido de material espera por si na app' },
    pl: { _t: 'Nowy element do załatwienia', _d: 'Dotknij, aby otworzyć aplikację', inc: 'W aplikacji czeka na Ciebie incydent', perm: 'W aplikacji czeka na Ciebie pozwolenie lub RAMS', act: 'W aplikacji czeka na Ciebie działanie', met: 'W aplikacji czekają na Ciebie wskaźniki', ev: 'Zaproszenie na szkolenie lub spotkanie', eq: 'W aplikacji czeka na Ciebie zamówienie sprzętu' },
    ro: { _t: 'Element nou de rezolvat', _d: 'Atingeți pentru a deschide aplicația', inc: 'Un incident vă așteaptă în aplicație', perm: 'Un permis sau un RAMS vă așteaptă în aplicație', act: 'O acțiune vă așteaptă în aplicație', met: 'Indicatori vă așteaptă în aplicație', ev: 'Sunteți invitat la o instruire sau o ședință', eq: 'O cerere de echipament vă așteaptă în aplicație' },
    tr: { _t: 'Ele alınacak yeni öğe', _d: 'Uygulamayı açmak için dokunun', inc: 'Uygulamada sizi bir olay bekliyor', perm: 'Uygulamada sizi bir izin veya RAMS bekliyor', act: 'Uygulamada sizi bir eylem bekliyor', met: 'Uygulamada sizi göstergeler bekliyor', ev: 'Bir eğitime veya toplantıya davetlisiniz', eq: 'Uygulamada sizi bir malzeme talebi bekliyor' },
    nl: { _t: 'Nieuw element te behandelen', _d: 'Tik om de app te openen', inc: 'Er wacht een incident op u in de app', perm: 'Er wacht een vergunning of RAMS op u in de app', act: 'Er wacht een actie op u in de app', met: 'Er wachten metrics op u in de app', ev: 'U bent uitgenodigd voor een opleiding of vergadering', eq: 'Er wacht een materiaalaanvraag op u in de app' },
  };
  const loc = (l: string, cat: string) => ({ title: NEUTRE[l]._t, body: NEUTRE[l][cat] || NEUTRE[l]._d });
  // on ne se notifie jamais soi-même
  return out.map(m => ({ ...m, ...(m.own ? {} : { ...loc('fr', m.cat), i18n: Object.fromEntries(['en', 'nl', 'pt', 'pl', 'ro', 'tr'].map(l => [l, loc(l, m.cat)])) }), to: [...new Set(m.to.filter((u: string) => u && u !== e.by))] })).filter(m => m.to.length);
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
  const out: Msg[] = Object.entries(per).map(([u, n]) => ({ to: [u], title: n > 1 ? `${n} actions en retard` : '1 action en retard', body: 'Touchez pour voir vos actions en retard', url: '#/actions', cat: 'late',
    i18n: { en: { title: n > 1 ? `${n} overdue actions` : '1 overdue action', body: 'Tap to see your overdue actions' }, nl: { title: n > 1 ? `${n} achterstallige acties` : '1 achterstallige actie', body: 'Tik om uw achterstallige acties te zien' } } }));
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
    out.push({ to, title: 'Contrôles d’équipement', body: parts.join(' · ') + ' — touchez pour voir la liste', url: '#/equipment', cat: 'eq',
      i18n: { en: { title: 'Equipment checks', body: pe.join(' · ') + ' — tap to see the list' }, nl: { title: 'Controles van uitrusting', body: pn.join(' · ') + ' — tik om de lijst te zien' } } });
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
  for (const [u, r] of Object.entries(ret)) out.push({ to: [u], title: r.late ? 'Matériel à rendre en retard' : 'Matériel à rendre aujourd’hui', body: 'Touchez pour voir votre matériel', url: '#/', cat: 'eq',
    i18n: { en: { title: r.late ? 'Equipment overdue for return' : 'Equipment to return today', body: 'Tap to see your equipment' }, nl: { title: r.late ? 'Materiaal te laat terug te brengen' : 'Materiaal vandaag terug te brengen', body: 'Tik om uw materiaal te zien' } } });
  if (monday) for (const [project, c] of Object.entries(sk)) {
    const to = await storekeepers(project); if (!to.length) continue;
    const parts = [c.late ? `${c.late} retour${c.late > 1 ? 's' : ''} en retard` : '', c.low ? `${c.low} article${c.low > 1 ? 's' : ''} en stock bas` : ''].filter(Boolean);
    if (parts.length) out.push({ to, title: 'Magasin', body: parts.join(' · '), url: '#/equipment', cat: 'eq',
      i18n: { en: { title: 'Store', body: [c.late ? `${c.late} late returns` : '', c.low ? `${c.low} low stock items` : ''].filter(Boolean).join(' · ') }, nl: { title: 'Magazijn', body: [c.late ? `${c.late} te late terugbrengingen` : '', c.low ? `${c.low} artikelen met lage voorraad` : ''].filter(Boolean).join(' · ') } } });
  }
  // v5.40 : retour annoncé mais pas réceptionné depuis plus de 24 h → rappel au détenteur et au magasinier (on attend toujours la signature au comptoir)
  const day1 = Date.now() - 864e5, wait: Record<string, number> = {}, hold: Record<string, number> = {};
  for (const d of eqs || []) {
    const e: any = d.data || {};
    if (e.bulk || e.stock !== 'out' || !e.returning?.at || new Date(e.returning.at).getTime() > day1) continue;
    wait[d.project] = (wait[d.project] || 0) + 1; if (e.holder) hold[e.holder] = (hold[e.holder] || 0) + 1;
  }
  for (const [u, n] of Object.entries(hold)) out.push({ to: [u], title: 'Retour pas encore réceptionné', body: (n > 1 ? `${n} retours annoncés attendent` : 'Votre retour annoncé attend') + ' le magasinier : passez au comptoir pour signer', url: '#/equipment', cat: 'eq',
    i18n: { en: { title: 'Return not yet received', body: 'Your announced return is waiting for the storekeeper: come to the counter to sign' }, nl: { title: 'Terugbrenging nog niet ontvangen', body: 'Uw aangekondigde terugbrenging wacht op de magazijnier: kom naar de balie om te tekenen' } } });
  for (const [project, n] of Object.entries(wait)) {
    const to = await storekeepers(project); if (!to.length) continue;
    out.push({ to, title: 'Retours à réceptionner', body: `${n} retour${n > 1 ? 's' : ''} annoncé${n > 1 ? 's' : ''} depuis plus de 24 h — touchez pour les voir`, url: '#/todo', cat: 'eq',
      i18n: { en: { title: 'Returns to receive', body: `${n} return${n > 1 ? 's' : ''} announced more than 24 h ago` }, nl: { title: 'Terugbrengingen te ontvangen', body: `${n} terugbrenging${n > 1 ? 'en' : ''} meer dan 24 u geleden aangekondigd` } } });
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
  for (const [u, l] of Object.entries(mine)) out.push({ to: [u], title: l.length > 1 ? 'Vos certificats arrivent à échéance' : 'Votre certificat arrive à échéance', body: l.slice(0, 3).join(' · ') + ' — pensez à le renouveler avec votre responsable', url: '#/', cat: 'cert',
    i18n: { en: { title: l.length > 1 ? 'Your certificates are expiring' : 'Your certificate is expiring', body: 'Tap to open the app — renew it with your manager' }, nl: { title: l.length > 1 ? 'Uw certificaten vervallen binnenkort' : 'Uw certificaat vervalt binnenkort', body: 'Tik om de app te openen — vernieuw het met uw leidinggevende' } } });
  for (const [project, l] of Object.entries(docP)) {
    const to = await admins(project); if (!to.length) continue;
    out.push({ to, title: l.length > 1 ? `${l.length} documents d’entreprise à renouveler` : 'Document d’entreprise à renouveler', body: l.slice(0, 3).join(' · ') + (l.length > 3 ? '…' : ''), url: '#/todo', cat: 'doc',
      i18n: { en: { title: l.length > 1 ? `${l.length} company documents to renew` : 'Company document to renew', body: 'Tap to see the list in the app' }, nl: { title: l.length > 1 ? `${l.length} bedrijfsdocumenten te vernieuwen` : 'Bedrijfsdocument te vernieuwen', body: 'Tik om de lijst in de app te zien' } } });
  }
  return out;
}

// v5.45 : personnes — textes neutres (écran verrouillé) : ni nom, ni e-mail, ni projet
const PEOPLE: Record<string, Record<string, { title: string; body: string }>> = {
  request: { fr: { title: 'Demande d’ajout à valider', body: 'Une personne attend votre accord pour rejoindre un projet' }, en: { title: 'Request to approve', body: 'Someone is waiting for your approval to join a project' }, nl: { title: 'Aanvraag goed te keuren', body: 'Iemand wacht op uw akkoord om een project te vervoegen' } },
  approved: { fr: { title: 'Demande acceptée', body: 'Envoyez maintenant le lien à la personne depuis l’écran Équipe' }, en: { title: 'Request accepted', body: 'Now send the link to the person from the Team screen' }, nl: { title: 'Aanvraag aanvaard', body: 'Stuur nu de link naar de persoon vanuit het scherm Team' } },
  approvedAcc: { fr: { title: 'Demande acceptée', body: 'La personne a déjà un compte : elle accepte le projet dans son app' }, en: { title: 'Request accepted', body: 'The person already has an account: they accept the project in their app' }, nl: { title: 'Aanvraag aanvaard', body: 'De persoon heeft al een account: die aanvaardt het project in de app' } },
  refused: { fr: { title: 'Demande refusée', body: 'Touchez pour voir le motif dans l’app' }, en: { title: 'Request declined', body: 'Tap to see the reason in the app' }, nl: { title: 'Aanvraag geweigerd', body: 'Tik om de reden in de app te zien' } },
  invited: { fr: { title: 'Un projet vous attend', body: 'Acceptez-le ou refusez-le depuis l’accueil de l’app' }, en: { title: 'A project is waiting for you', body: 'Accept or decline it from the app home screen' }, nl: { title: 'Een project wacht op u', body: 'Aanvaard of weiger het vanaf het startscherm van de app' } },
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
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: L.title, body: L.body, url: m.url, tag: e.op === 'people' ? `people-${e.ev}-${e.project}` : e.op === 'daily' ? ({ eq: 'controles', doc: 'documents', cert: 'certificats' } as Record<string, string>)[m.cat] || 'retard' : `${e.kind}-${e.id}` }), { TTL: 86400 });
        sent++;
      } catch (err: any) { if ([404, 410].includes(err?.statusCode)) await sb.from('push_subs').delete().eq('id', s.id); }
    }
  }
  return Response.json({ sent });
});
