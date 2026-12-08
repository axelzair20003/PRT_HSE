// v5.42 : connecteur Atlas pour Claude (serveur MCP distant, transport HTTP « streamable », réponses JSON).
// Authentification : OAuth 2.1 de Supabase Auth (inscription automatique du client). Chaque appel agit avec le jeton
// de la personne connectée : la base applique ses droits (RLS) exactement comme dans l'app.
// Règle : Claude lit et prépare. Il ne signe, n'approuve, ne clôture et ne supprime jamais rien (aucun outil ne le permet).
import { createClient } from 'npm:@supabase/supabase-js@2';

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
];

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
      case 'initialize': return ok({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'Atlas HSE', version: '5.42.0' },
        instructions: 'Atlas est l’app HSE du chantier (Jan De Nul). Tu agis avec les droits de la personne connectée. Tu peux lire et préparer, jamais signer, approuver, clôturer ni supprimer : ces décisions se prennent dans l’app par une personne compétente. Réponds en français.' });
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
