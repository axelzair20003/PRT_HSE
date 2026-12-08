// v5.42 : page d'autorisation OAuth — « Claude veut accéder à Atlas avec votre compte ».
// Reprend la session Atlas déjà ouverte dans ce navigateur (même stockage que l'app).
import { CLOUD } from './config.js';
const $ = s => document.querySelector(s), box = $('#oc-body');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sb = window.supabase.createClient(CLOUD.url, CLOUD.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'prt-hse-auth' } });
const aid = new URLSearchParams(location.search).get('authorization_id');
const fail = m => { box.innerHTML = `<p class="oc-err">${esc(m)}</p><div class="oc-btns"><a class="oc-btn" href="./">Ouvrir Atlas</a></div>`; };

async function run() {
  if (!aid) return fail('Lien d’autorisation incomplet. Relancez la connexion depuis Claude.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    box.innerHTML = `<h2>Connectez-vous d’abord</h2><p class="oc-muted">Ouvrez Atlas dans ce navigateur, connectez-vous, puis revenez sur cette page et touchez « Réessayer ».</p>
      <div class="oc-btns"><a class="oc-btn primary" href="./" target="_blank" rel="noopener">Ouvrir Atlas</a><button class="oc-btn" id="oc-retry">Réessayer</button></div>`;
    $('#oc-retry').onclick = () => location.reload(); return;
  }
  const { data, error } = await sb.auth.oauth.getAuthorizationDetails(aid);
  if (error) return fail('Autorisation introuvable ou expirée : ' + error.message);
  if (data?.redirect_url && !data?.client) { location.assign(data.redirect_url); return; } // déjà autorisé
  const app = data?.client?.client_name || data?.client?.name || 'Une application';
  box.innerHTML = `<h2>${esc(app)} veut accéder à Atlas</h2>
    <p class="oc-muted">Avec le compte <b>${esc(session.user.email || '')}</b>, et uniquement avec vos droits actuels.</p>
    <ul class="oc-list"><li>Voir vos permis, actions et matériel à contrôler</li><li>Créer une observation en votre nom, après votre accord dans la conversation</li>
      <li class="oc-no">Jamais signer, approuver, clôturer ni supprimer</li></ul>
    <p class="oc-muted">Vous pouvez couper cet accès à tout moment dans les réglages des connecteurs de ${esc(app)}.</p>
    <div class="oc-btns"><button class="oc-btn primary" id="oc-ok">Autoriser</button><button class="oc-btn" id="oc-no">Refuser</button></div>`;
  const busy = () => box.querySelectorAll('button').forEach(b => { b.disabled = true; });
  $('#oc-ok').onclick = async () => { busy();
    // v5.42 : la double authentification d'Atlas reste obligatoire — Atlas enregistre que l'accord vient d'une session vérifiée
    const cid = data?.client?.client_id || data?.client?.id;
    const at = await sb.rpc('oauth_attest', { p_client: cid });
    if (at.error) return fail(/two-factor/i.test(at.error.message) ? 'Validez d’abord la double authentification dans Atlas (ouvrez Atlas, entrez votre code), puis revenez et réessayez.' : 'Autorisation impossible : ' + at.error.message);
    const r = await sb.auth.oauth.approveAuthorization(aid); if (r.error) fail('Autorisation impossible : ' + r.error.message); };
  $('#oc-no').onclick = async () => { busy(); const r = await sb.auth.oauth.denyAuthorization(aid); if (r.error) fail(r.error.message); };
}
run().catch(e => fail('Erreur : ' + e.message));
