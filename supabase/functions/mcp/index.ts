// v5.42 : connecteur Atlas pour Claude (serveur MCP distant, transport HTTP « streamable », réponses JSON).
// Authentification : OAuth 2.1 de Supabase Auth (inscription automatique du client). Chaque appel agit avec le jeton
// de la personne connectée : la base applique ses droits (RLS) exactement comme dans l'app.
// Règle : Claude lit et prépare. Il ne signe, n'approuve, ne clôture et ne supprime jamais rien (aucun outil ne le permet).
// v5.79 : un permis peut être PRÉPARÉ en brouillon (questions posées dans la conversation) ; l'envoi et les signatures restent dans l'app.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { PERMIT_TYPES } from './permit_types.ts'; // v5.79 : mêmes types et mêmes questions que l'app (copie générée par npm run build)

const URL_ = Deno.env.get('SUPABASE_URL')!, ANON = Deno.env.get('SUPABASE_ANON_KEY') || 'sb_publishable_s-I5u-hfXcredF7Ia_Xp4A_OD74XPeX'; // clé publique
const ISSUER = `${URL_}/auth/v1`, RESOURCE = `${URL_}/functions/v1/mcp`, META = `${RESOURCE}/.well-known/oauth-protected-resource`;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE', 'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id' };
const json = (b: unknown, s = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json', ...h } });
const today = () => new Date().toISOString().slice(0, 10);

const PERMIT_FR: Record<string, string> = { hot: 'Permis feu', confined: 'Espace confiné', hv: 'Haute tension', lifting: 'Levage', ladder: 'Échelle', dig: 'Fouille', roof: 'Accès toiture', ope: 'OPE', special: 'Conditions spéciales', coshh: 'Stockage produits dangereux', access: 'Accès chantier / transport exceptionnel' };
const OBS_FR: Record<string, string> = { good: 'Bonne pratique', act: 'Acte dangereux', condition: 'Condition dangereuse' };

const TOOLS = [
  { name: 'qui_suis_je', description: 'Donne le nom, la fonction, l’entreprise et les projets Atlas de la personne connectée.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, title: 'Mon profil Atlas' } },
  { name: 'permis_a_signer', description: 'Liste les permis de travail en attente de MA signature (je suis le signataire de l’étape en cours), avec les réponses à risque à évaluer. La signature se fait uniquement dans l’app Atlas.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, title: 'Permis à signer' } },
  { name: 'mes_permis', description: 'Liste les permis que j’ai demandés et leur statut (brouillon, en attente, approuvé, refusé, clôturé).', inputSchema: { type: 'object', properties: { statut: { type: 'string', enum: ['draft', 'pending', 'approved', 'refused', 'closed', 'cancelled'], description: 'Filtrer sur un statut (facultatif)' } } }, annotations: { readOnlyHint: true, title: 'Mes permis' } },
  { name: 'actions_ouvertes', description: 'Liste les actions correctives non clôturées que je peux voir, les plus en retard d’abord.', inputSchema: { type: 'object', properties: { en_retard_seulement: { type: 'boolean', description: 'Seulement celles dont l’échéance est dépassée' } } }, annotations: { readOnlyHint: true, title: 'Actions ouvertes' } },
  { name: 'materiel_a_controler', description: 'Liste l’équipement QHSE (extincteurs, harnais, échelles, détecteurs…) dont un contrôle est dépassé ou arrive dans les 14 jours, et le matériel hors service.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, title: 'Matériel à contrôler' } },
  { name: 'creer_observation', description: 'Enregistre une observation HSE dans Atlas au nom de la personne connectée (marquée « via Claude »). Avant d’appeler cet outil, montre le texte à la personne et attends son accord.', inputSchema: { type: 'object', required: ['type', 'description'], properties: {
      type: { type: 'string', enum: ['condition', 'act', 'good'], description: 'condition = condition dangereuse, act = acte dangereux, good = bonne pratique' },
      description: { type: 'string', description: 'Ce qui a été vu, factuel, en français' },
      mesure_immediate: { type: 'string', description: 'Ce qui a été fait tout de suite (facultatif)' },
      zone: { type: 'string', description: 'Zone ou bâtiment (facultatif)' },
      projet: { type: 'string', description: 'Code du projet (ex. SAM2), obligatoire si la personne a plusieurs projets' } } }, annotations: { readOnlyHint: false, destructiveHint: false, title: 'Créer une observation' } },
  { name: 'questions_permis', description: 'Lit dans Atlas ce qu’il faut pour un permis de travail : sans « type », la liste des permis possibles sur le projet ; avec un type, les champs généraux (description, zone, dates, titulaire, entreprise, RAMS…) et TOUTES les questions du formulaire de ce type, avec leurs options, conditions et réponses à risque à justifier. Utilise-le avant preparer_permis, puis pose les questions en français, étape par étape (« etapes »), avec des boutons à toucher (« choix ») plutôt que du texte à écrire, sans inventer de réponse.', inputSchema: { type: 'object', properties: {
      projet: { type: 'string', description: 'Code du projet (ex. SAM2), obligatoire si la personne a plusieurs projets' },
      type: { type: 'string', description: 'Code du type de permis (ex. hot, confined, ladder) — voir la liste renvoyée sans type' } } }, annotations: { readOnlyHint: true, title: 'Questions d’un permis' } },
  { name: 'preparer_permis', description: 'Crée un permis de travail en BROUILLON dans Atlas au nom de la personne connectée (marqué « via Claude »), avec les réponses données dans la conversation. Il n’est ni envoyé ni signé : la personne l’ouvre dans l’app, vérifie, complète si besoin et appuie elle-même sur « Envoyer ». Avant d’appeler cet outil, récapitule toutes les réponses et attends son accord. Renvoie ce qui reste à compléter.', inputSchema: { type: 'object', required: ['type', 'description', 'zone', 'debut'], properties: {
      projet: { type: 'string', description: 'Code du projet (ex. SAM2)' },
      type: { type: 'string', description: 'Code du type de permis (ex. hot)' },
      description: { type: 'string', description: 'Description des travaux' },
      zone: { type: 'string', description: 'Zone ou bâtiment' },
      debut: { type: 'string', description: 'Date de début AAAA-MM-JJ' }, fin: { type: 'string', description: 'Date de fin AAAA-MM-JJ (facultatif : même jour)' },
      heure_debut: { type: 'string', description: 'HH:MM (défaut 07:00)' }, heure_fin: { type: 'string', description: 'HH:MM (défaut 17:00)' },
      titulaire: { type: 'string', description: 'Nom du titulaire du permis (défaut : la personne connectée)' }, titulaire_email: { type: 'string' }, titulaire_tel: { type: 'string' },
      entreprise: { type: 'string', description: 'Entreprise qui fait les travaux (nom d’une entreprise du projet)' },
      rams: { type: 'string', description: 'Référence ou nom de la RAMS approuvée' }, plan_levage: { type: 'string', description: 'Référence du plan de levage validé (permis de levage)' },
      travailleurs: { type: 'string', description: 'Noms des travailleurs' },
      reponses: { type: 'object', description: 'Réponses aux questions du formulaire : { cle: valeur } — oui/non : true, false ou "na" ; choix multiple : liste des options exactes ; choix unique : l’option exacte ; date AAAA-MM-JJ ; nombre' },
      justifications: { type: 'object', description: 'Justification des réponses à risque : { cle: texte }' } } }, annotations: { readOnlyHint: false, destructiveHint: false, title: 'Préparer un permis (brouillon)' } },
];

// ---------- v5.79 : permis préparés dans la conversation ----------
const T_FR: Record<string, string> = { text: 'texte', area: 'texte long', date: 'date (AAAA-MM-JJ)', time: 'heure (HH:MM)', num: 'nombre', yn: 'oui / non', sel: 'choix unique', multi: 'choix multiple', eqsel: 'matériel du registre (à choisir dans l’app)', roofs: 'toitures (à choisir dans l’app)' };
const APP_ONLY = new Set(['eqsel', 'roofs', 'phr']);
const qShown = (f: any, x: any) => { if (!f.if) return true; const [k, want] = f.if, v = x[k]; return (Array.isArray(want) ? want : [want]).some((w: any) => Array.isArray(v) ? v.includes(w) : v === w); };
const badAns = (f: any, v: any) => (f.t === 'yn' && ((v === false && !f.noOk) || (v === true && !!f.badYes))) || (f.t === 'multi' && !!f.all && Array.isArray(v) && v.length > 0 && v.length < f.o.length);
const isEmpty = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const ref6 = () => { const d = new Date(), A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return `PTW-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${Array.from(crypto.getRandomValues(new Uint8Array(3)), b => A[b % 32]).join('')}`; };
const norm = (t: unknown) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
async function projectOf(sb: any, projs: any[], code?: string) {
  let p = code ? projs.find((x: any) => norm(x.code) === norm(code) || norm(x.name) === norm(code)) : projs.length === 1 ? projs[0] : null;
  if (!p) throw new Error(`Précisez le projet parmi : ${projs.map((x: any) => x.code).join(', ')}`);
  const d = (await sb.from('docs').select('data').eq('id', p.id).maybeSingle()).data?.data || {};
  return { ...p, data: d };
}
function typeOf(proj: any, t: string) {
  const k = Object.keys(PERMIT_TYPES).find(x => x === t || norm(PERMIT_TYPES[x].fr) === norm(t) || norm(PERMIT_TYPES[x].l) === norm(t));
  if (!k || (proj.data.permitsOff || []).includes(k)) throw new Error(`Type de permis inconnu ou fermé sur ce projet. Possibles : ${Object.keys(PERMIT_TYPES).filter(x => !(proj.data.permitsOff || []).includes(x)).join(', ')}`);
  const form = Array.isArray(proj.data.forms?.['permit_' + k]) ? proj.data.forms['permit_' + k] : PERMIT_TYPES[k].f; // le formulaire du projet s'il a été adapté
  return { k, T: PERMIT_TYPES[k], form };
}
const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const days3 = () => [0, 1, 2].map(d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10)); // aujourd'hui, demain, après-demain
const qLabel = (form: any[], k: string) => form.find((f: any) => f.k === k)?.l || k;
function describeQ(form: any[], f: any) {
  const choix = f.t === 'yn' ? ['Oui', 'Non', ...(f.na ? ['N/A'] : [])] : (f.t === 'sel' || f.t === 'multi') ? f.o : undefined;
  return { cle: f.k, question: f.l, type: T_FR[f.t] || f.t, obligatoire: !!f.req, choix, plusieurs_reponses: f.t === 'multi' ? true : undefined, a_ecrire: !choix && !APP_ONLY.has(f.t) ? true : undefined,
    seulement_si: f.if ? `« ${qLabel(form, f.if[0])} » = ${(Array.isArray(f.if[1]) ? f.if[1] : [f.if[1]]).map((v: any) => v === true ? 'oui' : v === false ? 'non' : v).join(' ou ')}` : undefined,
    reponse_a_risque: f.t === 'yn' ? (f.badYes ? 'oui → à justifier' : f.noOk ? undefined : 'non → à justifier') : f.all ? 'toutes les options doivent être cochées, sinon à justifier' : undefined,
    dans_l_app: APP_ONLY.has(f.t) ? 'à choisir dans l’app (liste du registre)' : undefined };
}
function parseAns(f: any, v: any): [any, string?] {
  if (v === undefined || v === null || v === '') return [undefined];
  if (f.t === 'yn') { const s = norm(v); if (v === true || ['oui', 'yes', 'true', 'o', 'y'].includes(s)) return [true]; if (v === false || ['non', 'no', 'false', 'n'].includes(s)) return [false];
    if (f.na && ['na', 'n/a', 'n.a.', 'sans objet', 'non applicable'].includes(s)) return ['na']; return [undefined, 'oui, non' + (f.na ? ' ou N/A' : '')]; }
  if (f.t === 'multi' || f.t === 'sel') { const list = (Array.isArray(v) ? v : f.t === 'sel' ? [v] : String(v).split(/\s*;\s*/)).map(String); const out: string[] = [], bad: string[] = [];
    for (const it of list) { const o = (f.o || []).find((x: string) => norm(x) === norm(it)); o ? out.push(o) : bad.push(it); }
    if (bad.length) return [undefined, `options exactes : ${(f.o || []).join(' | ')}`]; return [f.t === 'sel' ? out[0] : out]; }
  if (f.t === 'num') { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? [n] : [undefined, 'un nombre']; }
  if (f.t === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? [String(v)] : [undefined, 'une date AAAA-MM-JJ'];
  if (f.t === 'time') return /^\d{1,2}:\d{2}$/.test(String(v)) ? [String(v).padStart(5, '0')] : [undefined, 'une heure HH:MM'];
  if (APP_ONLY.has(f.t)) return [undefined, 'à choisir dans l’app'];
  return [String(v).slice(0, f.t === 'area' ? 3000 : 500)];
}

async function call(sb: any, uid: string, name: string, a: any) {
  const prof = (await sb.from('profiles').select('name, email, role, job, company, projects').eq('id', uid).maybeSingle()).data;
  const projs = ((await sb.from('docs').select('id, data').eq('kind', 'project').eq('deleted', false)).data || []).map((p: any) => ({ id: p.id, code: p.data?.code || '', name: p.data?.name || '' }));
  const pname = (id: string) => projs.find((p: any) => p.id === id)?.code || id;
  if (name === 'qui_suis_je') { // v5.43 : un rôle par projet
    const ms = (await sb.from('memberships').select('project, role, job, company').eq('user_id', uid).eq('active', true)).data || [];
    const byP: Record<string, any> = Object.fromEntries(ms.map((m: any) => [m.project, m]));
    return { nom: prof?.name, general: prof?.role === 'admin' ? 'administrateur de tous les chantiers' : undefined,
      projets: projs.map((p: any) => { const m = byP[p.id]; return `${p.code} · ${p.name}${m ? ` — ${m.role === 'admin' ? 'administrateur' : (m.job || 'utilisateur')}${m.company ? ', ' + m.company : ''}` : ''}`; }) };
  }
  if (name === 'permis_a_signer' || name === 'mes_permis') {
    let q = sb.from('docs').select('id, project, data').eq('kind', 'permit').eq('deleted', false);
    q = name === 'permis_a_signer' ? q.eq('data->>status', 'pending').eq('data->>approver', uid) : q.eq('owner', uid);
    if (name === 'mes_permis' && a?.statut) q = q.eq('data->>status', a.statut);
    const rows = ((await q.order('updated_at', { ascending: false }).limit(40)).data || []);
    return rows.map((r: any) => { const d = r.data || {}, x = d.x || {}, risk = Object.keys(x).filter(k => k.endsWith('__why')).map(k => x[k]);
      return { ref: d.ref, type: PERMIT_FR[d.type] || d.type, projet: pname(r.project), statut: d.status, etape: d.step, zone: d.zone || '', du: d.startDate, au: d.endDate, description: d.description || '', reponses_a_risque_justifiees: risk.length ? risk : undefined, lien: `https://axelzair20003.github.io/PRT_HSE/#/permit/${r.id}` }; });
  }
  if (name === 'actions_ouvertes') {
    const rows = ((await sb.from('docs').select('id, project, data').eq('kind', 'action').eq('deleted', false).neq('data->>status', 'Closed').limit(200)).data || []);
    const t = today();
    return rows.map((r: any) => ({ projet: pname(r.project), constat: r.data?.observation || '', action: r.data?.corrective || '', responsable: r.data?.responsibility || '', echeance: r.data?.dueDate || '', statut: r.data?.status, en_retard: !!r.data?.dueDate && r.data.dueDate < t }))
      .filter((x: any) => !a?.en_retard_seulement || x.en_retard).sort((x: any, y: any) => (x.echeance || '9') < (y.echeance || '9') ? -1 : 1).slice(0, 50);
  }
  if (name === 'materiel_a_controler') {
    const rows = ((await sb.from('docs').select('id, project, data').eq('kind', 'equipment').eq('deleted', false).limit(500)).data || []);
    const lim = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), t = today();
    return rows.filter((r: any) => !r.data?.bulk).map((r: any) => { const n = Object.values(r.data?.next || {}).filter(Boolean).sort()[0] as string | undefined;
      return { projet: pname(r.project), materiel: r.data?.name || r.data?.model || '', numero: r.data?.serial || '', zone: r.data?.zone || '', prochain_controle: n || '', etat: r.data?.outOfService ? 'hors service' : n && n < t ? 'contrôle dépassé' : n && n <= lim ? 'contrôle bientôt' : 'ok' }; })
      .filter((x: any) => x.etat !== 'ok').slice(0, 60);
  }
  if (name === 'creer_observation') {
    if (!OBS_FR[a?.type] || !String(a?.description || '').trim()) throw new Error('type et description obligatoires');
    let pid = '';
    if (a?.projet) pid = projs.find((p: any) => p.code.toLowerCase() === String(a.projet).toLowerCase() || p.name.toLowerCase() === String(a.projet).toLowerCase())?.id || '';
    else if (projs.length === 1) pid = projs[0].id;
    if (!pid) throw new Error(`Précisez le projet parmi : ${projs.map((p: any) => p.code).join(', ')}`);
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const data = { id, projectId: pid, owner: uid, date: today(), type: a.type, description: String(a.description).slice(0, 2000), immediate: String(a.mesure_immediate || '').slice(0, 1000), zone: String(a.zone || '').slice(0, 80),
      rate: false, subId: null, pin: null, planId: null, themeRef: null, inspectors: prof?.name || '', via: 'claude', createdAt: now, updatedAt: now };
    const { error } = await sb.from('docs').insert({ id, kind: 'observation', owner: uid, project: pid, data });
    if (error) throw new Error('Atlas a refusé : ' + error.message);
    return { ok: true, message: `${OBS_FR[a.type]} enregistrée dans ${pname(pid)}`, lien: `https://axelzair20003.github.io/PRT_HSE/#/obs/${id}` };
  }
  if (name === 'questions_permis') {
    const proj = await projectOf(sb, projs, a?.projet);
    if (!a?.type) return { projet: proj.code, permis_possibles: Object.entries(PERMIT_TYPES).filter(([k]) => !(proj.data.permitsOff || []).includes(k)).map(([k, t]: any) => ({ code: k, nom: t.fr, nom_anglais: t.l })) };
    const { k, T, form } = typeOf(proj, String(a.type));
    const subs = ((await sb.from('docs').select('id, data').eq('kind', 'sub').eq('deleted', false).in('id', proj.data.companyIds || ['-'])).data || []).filter((r: any) => !r.data?.archived).map((r: any) => r.data?.name).filter(Boolean);
    const rams = ((await sb.from('docs').select('data').eq('kind', 'rams').eq('project', proj.id).eq('deleted', false).eq('data->>status', 'approved').limit(100)).data || []).map((r: any) => [r.data?.ref, r.data?.name].filter(Boolean).join(' · '));
    const zones = [...new Set(((await sb.from('docs').select('data').eq('kind', 'plan').eq('project', proj.id).eq('deleted', false).limit(20)).data || []).flatMap((r: any) => (r.data?.zones || []).map((z: any) => String(z?.name || '').trim())).filter(Boolean))].sort().slice(0, 30) as string[];
    const lifts = k === 'lifting' ? ((await sb.from('docs').select('data').eq('kind', 'lift').eq('project', proj.id).eq('deleted', false).eq('data->>status', 'approved').limit(100)).data || []).map((r: any) => [r.data?.ref, r.data?.rev, r.data?.title].filter(Boolean).join(' · ')) : undefined;
    return { projet: proj.code, type: k, nom: T.fr, nom_anglais: T.l,
      limites: T.maxDays ? `${T.maxDays} jour(s) maximum` : T.maxWorkDays ? `${T.maxWorkDays} jours ouvrables maximum` : undefined,
      champs_generaux: [
        { cle: 'description', question: 'Description des travaux', obligatoire: true, a_ecrire: true }, { cle: 'zone', question: 'Zone ou bâtiment', obligatoire: true, choix: zones.length ? zones : undefined, a_ecrire: zones.length ? undefined : true },
        { cle: 'debut', question: 'Date de début', obligatoire: true, choix: days3() }, { cle: 'fin', question: 'Date de fin', obligatoire: !!(T.maxDays || T.maxWorkDays), choix: days3() },
        { cle: 'heure_debut', question: 'Heure de début', choix: ['07:00', '08:00', '13:00'] }, { cle: 'heure_fin', question: 'Heure de fin', choix: ['12:00', '16:00', '17:00'] },
        { cle: 'titulaire', question: 'Titulaire du permis', obligatoire: true, defaut: prof?.name, choix: [prof?.name, 'Une autre personne'].filter(Boolean) }, { cle: 'titulaire_email', question: 'E-mail du titulaire', obligatoire: true, defaut: prof?.email }, { cle: 'titulaire_tel', question: 'Téléphone du titulaire' },
        { cle: 'entreprise', question: 'Entreprise qui fait les travaux', options: subs, choix: subs.length ? subs : undefined },
        ...(T.noRams ? [] : [{ cle: 'rams', question: 'RAMS approuvée', obligatoire: true, options: rams, choix: rams.length ? rams : undefined, remarque: rams.length ? undefined : 'aucune RAMS approuvée sur ce projet : le permis ne pourra pas être envoyé' }]),
        ...(lifts ? [{ cle: 'plan_levage', question: 'Plan de levage validé', obligatoire: true, options: lifts, choix: lifts.length ? lifts : undefined }] : []),
        { cle: 'travailleurs', question: 'Noms des travailleurs' }],
      questions: form.map((f: any) => describeQ(form, f)),
      etapes: [
        { titre: 'Le chantier', cles: ['description', 'zone', 'debut', 'fin'] }, { titre: 'Qui fait les travaux', cles: ['entreprise', ...(T.noRams ? [] : ['rams']), ...(lifts ? ['plan_levage'] : []), 'titulaire'] },
        ...chunks(form.filter((f: any) => !APP_ONLY.has(f.t)).map((f: any) => f.k), 3).map((c: string[], i: number) => ({ titre: `Questions du permis (${i + 1})`, cles: c }))],
      presentation: 'Pose chaque étape avec ton outil de questions à choix (boutons à toucher), jamais en liste à recopier : « choix » = les boutons exacts (plusieurs_reponses = cases à cocher ; découpe une longue liste en plusieurs questions si ton outil limite le nombre de boutons). Ne demande d’écrire que pour « a_ecrire ». Dates : propose « Aujourd’hui / Demain / Après-demain » ; heures : propose 07:00 et 17:00 ; titulaire : propose la personne connectée ; entreprise, RAMS et plan de levage : propose leurs « options ». Saute les questions « seulement si » dont la condition n’est pas remplie. Demande la justification d’une réponse à risque juste après. À la fin, récapitule et demande « Je crée le brouillon ? » avec deux boutons.',
      a_savoir: 'Les questions sont en anglais (formulaires du chantier) : pose-les en français, garde les options exactes pour les réponses. Une question « seulement si » ne se pose que si la condition est remplie.' };
  }
  if (name === 'preparer_permis') {
    const proj = await projectOf(sb, projs, a?.projet);
    const { k, T, form } = typeOf(proj, String(a?.type || ''));
    const day = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
    const start = day(a?.debut); if (!start) throw new Error('debut : date AAAA-MM-JJ obligatoire');
    const end = day(a?.fin) || start; if (end < start) throw new Error('fin avant le début');
    if (!String(a?.description || '').trim() || !String(a?.zone || '').trim()) throw new Error('description et zone obligatoires');
    const x: Record<string, any> = {}, refus: string[] = [], ignore: string[] = [];
    for (const [key, v] of Object.entries(a?.reponses || {})) { const f = form.find((q: any) => q.k === key); if (!f) { ignore.push(key); continue; }
      const [val, why] = parseAns(f, v); if (why) refus.push(`${f.l} : attendu ${why}`); else if (val !== undefined) x[key] = val; }
    for (const [key, v] of Object.entries(a?.justifications || {})) if (form.some((q: any) => q.k === key) && String(v || '').trim()) x[key + '__why'] = String(v).slice(0, 1000);
    const findIn = async (kind: string, q: string, extra: string[] = []) => { if (!q) return null; const rows = ((await sb.from('docs').select('id, data').eq('kind', kind).eq('project', proj.id).eq('deleted', false).eq('data->>status', 'approved').limit(200)).data || []);
      return rows.find((r: any) => [r.data?.ref, r.data?.name, r.data?.title, [r.data?.ref, r.data?.rev].filter(Boolean).join(' '), ...extra].filter(Boolean).some((t: any) => norm(t) === norm(q) || norm(q).startsWith(norm(t)))) || null; };
    const ramsR = T.noRams ? null : await findIn('rams', String(a?.rams || '')), liftR = k === 'lifting' ? await findIn('lift', String(a?.plan_levage || '')) : null;
    let subId: string | null = null, company = String(a?.entreprise || '').slice(0, 120);
    if (company) { const r = ((await sb.from('docs').select('id, data').eq('kind', 'sub').eq('deleted', false).in('id', proj.data.companyIds || ['-'])).data || []).find((s: any) => norm(s.data?.name) === norm(company)); if (r) { subId = r.id; company = r.data?.name || company; } }
    const id = crypto.randomUUID(), now = new Date().toISOString(), ref = ref6();
    const data = { id, ref, owner: uid, projectId: proj.id, type: k, status: 'draft', step: 0, approver: null, approvals: [],
      holderName: String(a?.titulaire || prof?.name || '').slice(0, 120), holderPhone: String(a?.titulaire_tel || '').slice(0, 40), holderEmail: String(a?.titulaire_email || prof?.email || '').slice(0, 160),
      subId, company, ramsId: ramsR?.id || null, liftId: liftR?.id || null, zone: String(a.zone).slice(0, 80), planId: null, pin: null, description: String(a.description).slice(0, 3000),
      startDate: start, startTime: /^\d{1,2}:\d{2}$/.test(String(a?.heure_debut || '')) ? String(a.heure_debut).padStart(5, '0') : '07:00',
      endDate: end, endTime: /^\d{1,2}:\d{2}$/.test(String(a?.heure_fin || '')) ? String(a.heure_fin).padStart(5, '0') : '17:00',
      workers: String(a?.travailleurs || '').slice(0, 2000), x, photos: [], via: 'claude', createdAt: now, updatedAt: now };
    const { error } = await sb.from('docs').insert({ id, kind: 'permit', owner: uid, project: proj.id, data });
    if (error) throw new Error('Atlas a refusé : ' + error.message);
    const missing = [...form.filter((f: any) => f.req && qShown(f, x) && isEmpty(x[f.k])).map((f: any) => f.l),
      ...(!T.noRams && !ramsR ? ['RAMS approuvée'] : []), ...(k === 'lifting' && !liftR ? ['plan de levage validé'] : []), ...(!data.holderEmail ? ['e-mail du titulaire'] : [])];
    const risky = form.filter((f: any) => qShown(f, x) && badAns(f, x[f.k]) && !String(x[f.k + '__why'] || '').trim()).map((f: any) => f.l);
    return { ok: true, message: `Brouillon ${ref} (${T.fr}) créé dans ${proj.code} : ouvre-le dans Atlas, vérifie et appuie sur « Envoyer ». Rien n’est envoyé ni signé.`, lien: `https://axelzair20003.github.io/PRT_HSE/#/permit/${id}`,
      encore_a_completer: missing.length ? missing : undefined, reponses_a_risque_sans_justification: risky.length ? risky : undefined,
      reponses_refusees: refus.length ? refus : undefined, cles_inconnues: ignore.length ? ignore : undefined,
      entreprise_non_trouvee: company && !subId ? company : undefined,
      duree: T.maxDays && (new Date(end).getTime() - new Date(start).getTime()) / 864e5 > T.maxDays ? `attention : ${T.maxDays} jour(s) maximum pour ce permis` : undefined };
  }
  throw new Error('outil inconnu');
}

Deno.serve(async req => {
  const u = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (u.pathname.endsWith('/.well-known/oauth-protected-resource'))
    return json({ resource: RESOURCE, authorization_servers: [ISSUER], scopes_supported: ['openid', 'email', 'profile'], bearer_methods_supported: ['header'], resource_name: 'Atlas HSE' });
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const deny = () => json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': `Bearer resource_metadata="${META}"` });
  if (!tok) return deny();
  const sb = createClient(URL_, ANON, { global: { headers: { Authorization: `Bearer ${tok}` } }, auth: { persistSession: false } });
  const { data: who, error: ue } = await sb.auth.getUser(tok);
  if (ue || !who?.user) return deny();
  const uid = who.user.id;
  if (req.method === 'GET' || req.method === 'DELETE') return new Response(null, { status: 405, headers: { ...CORS, Allow: 'POST' } });
  let body: any; try { body = await req.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  const one = async (m: any) => {
    if (m?.id === undefined || m?.id === null) return null; // notification
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result });
    switch (m.method) {
      case 'initialize': return ok({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'Atlas HSE', version: '5.80.0' },
        instructions: 'Atlas est l’app HSE du chantier (Jan De Nul). Tu agis avec les droits de la personne connectée. Tu peux lire et préparer, jamais signer, approuver, clôturer ni supprimer : ces décisions se prennent dans l’app par une personne compétente. Pour un permis : lis d’abord questions_permis, pose les questions étape par étape avec ton outil de questions à choix (boutons à toucher : la personne clique, elle n’écrit que les noms, numéros et la description), sans inventer de réponse ; récapitule, puis crée le brouillon avec preparer_permis après son accord. Réponds en français.' });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': try { const r = await call(sb, uid, m.params?.name, m.params?.arguments || {});
          return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], structuredContent: Array.isArray(r) ? { items: r } : r });
        } catch (e) { return ok({ content: [{ type: 'text', text: 'Erreur : ' + (e as Error).message }], isError: true }); }
      default: return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } };
    }
  };
  if (Array.isArray(body)) { const out = (await Promise.all(body.map(one))).filter(Boolean); return out.length ? json(out) : new Response(null, { status: 202, headers: CORS }); }
  const r = await one(body); return r ? json(r) : new Response(null, { status: 202, headers: CORS });
});
