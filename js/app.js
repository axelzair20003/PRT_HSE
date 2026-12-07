// PRT HSE — application principale (routeur + écrans)
import { THEMES } from './prt-data.js';
import { initI18n, t, locale, lang, LANGS, langPref, setLangPref } from './i18n.js';
import { NA, SCALE, RATINGS, rating, themeScore, overallScore, criterionOfRef, themeOfRef, fmtPct } from './calc.js';
import * as db from './db.js';
import { createPlanViewer, centroid, bbox } from './plan.js';
import { compressImage, planFileToBlob, pdfPageCount } from './images.js';
import { ic } from './icons.js';
import { illus } from './illus.js';
import * as cloud from './cloud.js';
import { SEED_SUBS, SEED_LOCATIONS, SEED_PLAN, SEED_SITE, SEED_PROJECT, loadSeed } from './seed.js';
import { CRIT_FR, THEME_FR, TXT as RTXT, RATING_FR, RANGE_FR } from './report-fr.js';
import { lib, preloadLibs } from './libs.js';
import { REPORT_DEFAULTS, REPORT_TITLES, buildXLSX, buildPDF, shareFile, download, canShareFile, actionRef, readSheet } from './export.js';
import { INC_SUBTYPES, EVENT_TYPES, EV_OLD, evNorm, EV_DUR, EV_REC, parseCSV, PST, pctState, CLIENT_JOBS, CH_STAGES, CH_CLASS, chStage, CH_ST_C, COMPANY_TYPES, PRIOS, PRIO_FR, STATUSES, STATUS_FR, MOD_IC, LT_P, OBS_TYPES, INC_TYPES, INC_TYPE_FR, INC_ACTIVITIES, SEVERITIES, SEV, INJ_CLASS, INJ_EMPLOYER, INJ_MECHANISM, INJ_BODY, PERMIT_TYPES, EQ_CATS, EQ_ST, EQ_OWN, SECTORS, OBS_ST, INC_STAGE_FR, PERM_ST_FR, EQ_PST, EQ_IC, EQ_FR } from './domain.js';

export const APP_VERSION = '5.23.3';
try { window.__atlasV = APP_VERSION; window.Sentry?.setTag?.('version', APP_VERSION); } catch { /* suivi des erreurs absent */ }

// ---------- utilitaires ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let view = $('#view');
// v5.9 : dates calculées une fois puis gardées en mémoire (appelées des milliers de fois sur un gros chantier)
const _tISO = new Map(); let _tDay = '';
const todayISO = (offset = 0) => {
  const now = new Date(), k = now.getFullYear() * 400 + now.getMonth() * 32 + now.getDate();
  if (_tDay !== k) { _tDay = k; _tISO.clear(); }
  let v = _tISO.get(offset); if (v === undefined) { const d = new Date(now); d.setDate(d.getDate() + offset); v = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); _tISO.set(offset, v); }
  return v;
};
const _dFmt = new Map(), _dMemo = new Map();
const dateFR = d => {
  if (!d) return '—';
  const L = locale(), k = L + d; let v = _dMemo.get(k); if (v !== undefined) return v;
  let f = _dFmt.get(L); if (!f) { f = new Intl.DateTimeFormat(L, { day: '2-digit', month: '2-digit', year: 'numeric' }); _dFmt.set(L, f); }
  const dt = new Date(d + 'T12:00:00'); v = isNaN(dt) ? dt.toLocaleDateString(L) : f.format(dt); if (_dMemo.size > 5000) _dMemo.clear(); _dMemo.set(k, v); return v;
};
const isLate = a => a.status !== 'Closed' && a.dueDate && a.dueDate < todayISO();
const clamp01 = v => Math.min(1, Math.max(0, v));
const pendingSaves = new Set();
const debounce = (fn, ms = 400) => {
  // v5.1 : même en tapant sans s'arrêter, on enregistre au moins toutes les 1,5 s (rien de plus à perdre si l'app est coupée)
  let t, first = 0;
  const run = (...a) => { first = 0; pendingSaves.delete(d); return fn(...a); };
  const d = (...a) => { clearTimeout(t); pendingSaves.add(d); const now = Date.now(); first ||= now; if (now - first >= 1500) { run(...a); return; } t = setTimeout(() => run(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); return run(...a); };
  return d;
};
const PALETTE = ['#E65100', '#6D4C41', '#C62828', '#00897B', '#AD1457', '#1565C0', '#6A1B9A', '#2E7D32', '#F9A825', '#455A64', '#00ACC1', '#7CB342'];
const typeOf = s => COMPANY_TYPES[s?.type === 'sub' ? 'sub' : 'entreprise'];
const STATUS_COL = { Open: 'Ouvertes', 'In progress': 'En cours', 'To verify': 'À vérifier', Closed: 'Clôturées' };
const DUE_BY_PRIO = { High: 1, Medium: 7, Low: 14 };

let cleanups = [];
// v4.98 : une fiche ouverte par erreur et quittée sans rien y écrire ne laisse pas de brouillon vide derrière elle.
// On ne supprime que si rien n'a changé depuis la création, ni à l'écran ni dans la base, et seulement en revenant à une liste ou à l'accueil.
const FRESH = new Map();
const sigOf = d => JSON.stringify(d, (k, v) => (k === 'updatedAt' ? undefined : v));
const markFresh = d => { FRESH.set(d.id, null); return d; };
function ghost(store, doc) {
  if (!FRESH.has(doc.id)) return null;
  if (FRESH.get(doc.id) === null) FRESH.set(doc.id, sigOf(doc));
  const s0 = FRESH.get(doc.id); let base = s0;
  cleanups.push(() => {
    if (location.hash.includes(doc.id)) return; // la même fiche se redessine
    FRESH.delete(doc.id);
    if (/^#\/(action|obs|incident|rams|lift|permit|event|equip|chem)\//.test(location.hash)) return; // on part vers une fiche liée : on garde
    if (sigOf(doc) !== base) return;
    db.get(store, doc.id).then(cur => { if (cur && !cur.deleted && sigOf(cur) === s0) return db.remove(store, doc.id); }).catch(() => {});
  });
  // certains écrans complètent la fiche à l'ouverture (valeurs par défaut) : ils appellent ceci une fois affichés
  return () => { base = sigOf(doc); };
}
const onCleanup = f => cleanups.push(f);
// v5.1 : l'écran reste allumé pendant un audit (téléphone tenu à la main, yeux sur le chantier). Sans effet si le téléphone ne le permet pas.
function keepAwake() {
  if (!navigator.wakeLock) return;
  let lock = null;
  const ask = () => { if (!document.hidden) navigator.wakeLock.request('screen').then(l => { lock = l; }).catch(() => {}); };
  ask(); document.addEventListener('visibilitychange', ask);
  onCleanup(() => { document.removeEventListener('visibilitychange', ask); try { lock?.release(); } catch { /* déjà relâché */ } lock = null; });
}

function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('ok', /^(Observation enregistrée|Action enregistrée|Produit enregistré|Permis approuvé|RAMS approuvée|Plan de levage validé|Approuvée? ·|Validé ·|Projet créé|Accès appliqués)/.test(msg)); t.classList.add('show');
  if (t.classList.contains('ok')) { try { navigator.vibrate?.(35); } catch { /* pas de vibreur */ } } // confirmation sentie avec des gants (Android)
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function openSheet(html, onMount) {
  const root = $('#sheet-root');
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(bg);
  // v4.73 : la feuille se ferme avec Échap (PC) et quand on change d'écran (retour iPhone), pour ne pas rester ouverte sur une autre page
  const h0 = location.hash, onHash = () => { if (location.hash !== h0) close(); }, onKey = e => { if (e.key === 'Escape' && root.lastElementChild === bg) close(); };
  const close = () => { bg.remove(); window.removeEventListener('hashchange', onHash); document.removeEventListener('keydown', onKey); };
  window.addEventListener('hashchange', onHash); document.addEventListener('keydown', onKey);
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) close(); });
  onMount?.(bg.firstElementChild, close);
  return close;
}
function ask(title, text, buttons) {
  return new Promise(res => {
    const close = openSheet(`<h3>${esc(title)}</h3>${text ? `<p>${text}</p>` : ''}<div style="display:grid;gap:10px">${buttons.map((b, i) => `<button class="btn block ${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>`,
      el => el.addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) { close(); res(buttons[+b.dataset.i].value); } }));
    void close;
  });
}
/** demande un nombre (ex. distance en mètres) — renvoie null si annulé */
const promptNumber = (title, text) => new Promise(res => {
  let done = false; const fin = v => { if (!done) { done = true; res(v); } };
  openSheet(`<h3>${esc(title)}</h3><p class="muted small">${esc(text)}</p><input class="in" id="pn-v" type="number" inputmode="decimal" step="0.1" min="0" placeholder="ex. 85">
    <div class="btns" style="margin-top:10px"><button class="btn" data-close>Annuler</button><button class="btn primary" id="pn-ok">Enregistrer</button></div>`,
    (el, close) => { const i = el.querySelector('#pn-v'); setTimeout(() => i.focus(), 250); el.querySelector('#pn-ok').onclick = () => { const v = parseFloat(String(i.value).replace(',', '.')); if (!(v > 0)) { toast('Indiquez une distance en mètres'); return; } fin(v); close(); }; el.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => fin(null))); });
});
const confirmBox = (title, text, ok = 'Confirmer', cls = 'danger') => ask(title, text, [{ label: ok, value: true, cls }, { label: 'Annuler', value: false }]);

const NAV_TITLES = {}; // titre d'origine d'un module (menu) → clé du module, pour afficher le nom choisi sur le projet
function setTop({ title, sub = '', back = null, actions = [], onTitle = null }) {
  if (NAV_TITLES[title]) title = modName(NAV_TITLES[title], title);
  const t = $('#title');
  t.innerHTML = `<span>${esc(title)}${onTitle ? ic('chevron', 16).replace('class="ic"', 'class="ic title-chev"') : ''}</span>` + (sub ? `<small>${esc(sub)}</small>` : '');
  t.classList.toggle('clickable', !!onTitle);
  t.onclick = onTitle;
  const b = $('#back');
  b.hidden = !back;
  // logo de l'app à gauche du titre sur les écrans principaux (sans bouton retour)
  const tl = $('#top-logo'), th = $('#top-home'); if (th) th.hidden = !!back; if (tl && !back && tl.getAttribute('src') !== BRAND.logo) tl.src = BRAND.logo;
  b.onclick = () => { if (back === true) history.back(); else location.hash = back; };
  const ta = $('#top-actions');
  ta.innerHTML = '';
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.className = 'icon-btn' + (a.txt ? ' txt' : '');
    btn.innerHTML = a.icon ? ic(a.icon, 24) : esc(a.label); btn.setAttribute('aria-label', a.aria || a.label || a.icon);
    btn.onclick = a.onClick;
    ta.appendChild(btn);
  }
}
// v4.82 : sur PC, l'action principale de la liste (« Nouvelle action »…) passe dans le bandeau, en jaune
(() => {
  const top = document.getElementById('topbar'); if (!top) return;
  const b = document.createElement('button'); b.id = 'band-new'; b.type = 'button'; top.appendChild(b);
  let src = null;
  const sync = () => {
    const m = document.querySelector('#view > .mod-new, #view > .eq-top > .mod-new');
    if (m === src && b.classList.contains('on') === !!m) return;
    src = m; b.classList.toggle('on', !!m);
    if (m) { const c = m.cloneNode(true); c.querySelectorAll('svg, small, .lbl-s').forEach(x => x.remove()); const t = c.textContent.replace(/\s+/g, ' ').trim();
      b.innerHTML = ic('plus', 18) + `<span>${esc(t)}</span>`; b.setAttribute('aria-label', t); }
  };
  b.onclick = () => src?.click();
  let q = 0; new MutationObserver(() => { if (!q) q = requestAnimationFrame(() => { q = 0; sync(); }); }).observe(document.body, { childList: true, subtree: true });
})();
// logo du menu latéral (PC) → accueil, comme dans Oasis
document.querySelector('.side-brand')?.addEventListener('click', () => { location.hash = '#/'; });
document.querySelector('.side-brand')?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); location.hash = '#/'; } });
// v5.23.1 : tableaux PC — une colonne entièrement vide (que des « — ») ne s'affiche pas, la table respire et ne déborde plus
function hideEmptyCols(root = document) {
  root.querySelectorAll('.inc-table table.items-table, .ib-pc table.items-table').forEach(t => {
    const rows = [...t.tBodies[0]?.rows || []].filter(r => r.cells.length > 1); if (!rows.length) return;
    const heads = t.tHead?.rows[0]?.cells; if (!heads) return;
    for (let c = 0; c < heads.length; c++) {
      const empty = rows.every(r => { const td = r.cells[c]; return !td || !td.querySelector('img, input, select, svg:not(.ic)') && /^[\s—–-]*$/.test(td.textContent); });
      heads[c].hidden = empty; rows.forEach(r => { if (r.cells[c]) r.cells[c].hidden = empty; });
    }
  });
}
{ let q = 0; new MutationObserver(() => { if (q || innerWidth < 1024) return; q = requestAnimationFrame(() => { q = 0; hideEmptyCols(document.getElementById('view') || document); }); }).observe(document.body, { childList: true, subtree: true }); }
// v5.6 : écran vide utile — à quoi sert le module, et le bouton pour commencer (repris du bouton « Nouveau … » de l'écran)
const EMPTY = {
  audit: ['clipboard', 'Aucun audit pour l’instant', 'Un audit PRT note une entreprise sur le terrain, critère par critère.', 'Nouvel audit'],
  obs: ['eye', 'Aucune observation pour l’instant', 'Signalez ce que vous voyez sur le terrain : une bonne pratique, un acte ou une condition dangereuse.', 'Nouvelle observation'],
  act: ['action', 'Aucune action pour l’instant', 'Une action corrige un constat : qui fait quoi, et pour quand. Elle se crée aussi toute seule quand un critère d’audit est mal noté.', 'Nouvelle action'],
  inc: ['siren', 'Aucun incident déclaré', 'Accident, presque-accident ou dégât matériel : déclarez-le ici, même sans blessé.', 'Déclarer un incident'],
  perm: ['permit', 'Aucun permis pour l’instant', 'Un permis couvre un travail à risque. Il est demandé ici, puis approuvé avant de commencer.', 'Demander un permis'],
  rams: ['rams', 'Aucune RAMS pour l’instant', 'La RAMS décrit un travail, ses risques et les mesures prévues. Elle est approuvée avant de commencer.', 'Nouvelle RAMS'],
  ev: ['megaphone', 'Aucune communication pour l’instant', 'Toolbox, briefing ou accueil sécurité : gardez la trace du sujet et des participants.', 'Nouvelle communication'],
  chem: ['flask', 'Aucun produit pour l’instant', 'Listez les produits dangereux présents sur le chantier, avec leur fiche de données de sécurité.', 'Ajouter un produit'],
  met: ['chart', 'Aucune déclaration pour l’instant', 'Chaque mois, déclarez les heures travaillées et l’effectif du chantier.', 'Nouvelle déclaration mensuelle'],
  kb: ['book', 'Aucun article pour le moment', 'Consignes, procédures et définitions à lire par l’équipe.', 'Ajouter un article'],
  sub: ['building', 'Aucune entreprise pour l’instant', 'Ajoutez les sous-traitants du chantier pour suivre leurs audits, leurs actions et leurs documents.', 'Ajouter une entreprise'],
};
function emptyBig(k) { const [i, t, d, cta] = EMPTY[k]; return `<div class="empty-state card es-big"><span class="es-ic">${ic(i, 30)}</span><b>${t}</b><span>${d}</span><button type="button" class="btn primary" data-enew>${ic('plus', 18)} ${cta}</button></div>`; }
document.addEventListener('click', e => { if (e.target.closest('[data-enew]')) document.querySelector('#view .mod-new')?.click(); });
// v5.8 : barre du bas flottante, la pastille de l'onglet actif glisse d'un onglet à l'autre (téléphone)
let lensAt = null;
function tabLens() {
  const bar = document.getElementById('tabbar'); if (!bar || matchMedia('(min-width: 1024px)').matches) return;
  let pill = document.getElementById('tab-lens');
  if (!pill) { pill = document.createElement('i'); pill.id = 'tab-lens'; pill.setAttribute('aria-hidden', 'true'); bar.prepend(pill); }
  const a = bar.querySelector('a.on:not([hidden])');
  if (!a || !a.offsetWidth) { pill.classList.remove('on'); lensAt = null; return; }
  const x = a.offsetLeft, w = a.offsetWidth;
  pill.style.width = w + 'px';
  if (lensAt === null) { pill.style.transition = 'none'; pill.style.transform = `translateX(${x}px)`; void pill.offsetWidth; pill.style.transition = ''; }
  else if (lensAt !== x) { pill.classList.remove('move'); void pill.offsetWidth; pill.classList.add('move'); pill.style.transform = `translateX(${x}px)`; }
  pill.classList.add('on'); lensAt = x;
}
window.addEventListener('resize', () => { lensAt = null; tabLens(); });
// la pastille part dès le toucher, sans attendre que l'écran suivant soit prêt
document.getElementById('tabbar')?.addEventListener('pointerdown', e => { const a = e.target.closest('#tabbar a'); if (!a || matchMedia('(min-width: 1024px)').matches) return; document.querySelectorAll('#tabbar a').forEach(x => x.classList.toggle('on', x === a)); tabLens(); });
// v5.12 : menu de gauche replié en rail d'icônes sur ordinateur ; il s'ouvre au survol, une punaise le garde ouvert
(() => {
  const bar = document.getElementById('tabbar'), brand = bar?.querySelector('.side-brand'); if (!bar || !brand) return;
  const get = () => { try { return localStorage.getItem('atlas-side') === 'open'; } catch { return false; } };
  const pin = document.createElement('button'); pin.type = 'button'; pin.id = 'side-pin';
  pin.innerHTML = '<svg class="ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/></svg>';
  const fine = () => !(navigator.maxTouchPoints > 1); // écran tactile : pas de survol, le menu reste ouvert
  const apply = () => { const on = get() || !fine(); if (!fine()) { delete document.documentElement.dataset.side; return; } document.documentElement.dataset.side = on ? 'open' : 'rail'; pin.setAttribute('aria-pressed', String(on)); pin.setAttribute('aria-label', on ? 'Replier le menu' : 'Garder le menu ouvert'); pin.title = on ? 'Replier le menu' : 'Garder le menu ouvert'; };
  pin.addEventListener('click', e => { e.stopPropagation(); try { localStorage.setItem('atlas-side', get() ? 'rail' : 'open'); } catch { /* stockage refusé */ } apply(); });
  pin.addEventListener('keydown', e => e.stopPropagation());
  brand.append(pin); apply();
  // ouverture au survol avec un court délai (pas d'ouverture quand la souris ne fait que passer), fermeture douce
  let t; const open = v => { clearTimeout(t); t = setTimeout(() => bar.classList.toggle('peek', v), v ? 90 : 220); };
  bar.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') open(true); });
  bar.addEventListener('pointerleave', () => open(false));
  bar.addEventListener('focusin', e => { if (e.target.matches?.(':focus-visible')) { clearTimeout(t); bar.classList.add('peek'); } });
  bar.addEventListener('focusout', () => open(false));
  bar.addEventListener('click', e => { if (e.target.closest('a')) { clearTimeout(t); t = setTimeout(() => { if (!bar.matches(':hover')) bar.classList.remove('peek'); }, 400); } });
})();
const helpAction = { icon: 'help', aria: 'Barème', onClick: () => showScale() };
function showScale() {
  openSheet(`<h3>Barème de notation</h3>
    ${SCALE.map(s => `<div class="scale-row"><b>${s.v}</b><div>${esc(s.fr)}<div class="muted small">${esc(s.en)}</div></div></div>`).join('')}
    <div class="scale-row"><b style="font-size:16px">N/A</b><div>Non applicable — exclu du total et du maximum</div></div>
    <h3 style="margin-top:16px">Appréciation</h3>
    ${RATINGS.map(r => `<div class="row" style="margin:6px 0"><span class="badge ${TN[r.name]}" style="min-width:130px">${rName(r)}</span><span>${esc(RANGE_FR[r.name] || r.range)}</span></div>`).join('')}
    <p class="muted small">Un thème entièrement N/A est exclu de la moyenne globale. Overall = moyenne des thèmes notés + Bonus/100 − Pénalité/100, borné 0–100 %.</p>
    <button class="btn block primary" data-close>Fermer</button>`);
}

const TN = { Excellent: 'tn-ex', Good: 'tn-good', Satisfactory: 'tn-sat', Weak: 'tn-weak', Unacceptable: 'tn-bad' };
/** classe de ton doux (pastilles) selon le score — v4 */
const tnCls = pct => pct === null || pct === undefined ? 'tn-na' : (TN[rating(pct).name] || 'tn-na');
const badge = pct => `<span class="badge ${tnCls(pct)}">${pct === null ? 'N/A' : Math.round(pct * 100) + '%'}</span>`;
const rName = r => RATING_FR[r.name] || r.name; // libellé affiché dans l'app (le PDF anglais garde l'anglais)
const ratingChip = pct => `<span class="chip ${tnCls(pct)}">${rName(rating(pct))}</span>`;
/** Texte lisible sur une couleur d'entreprise : foncé sur les couleurs claires (jaune, orange clair…), blanc sinon */
const inkOn = hex => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim()); if (!m) return '#fff';
  const n = parseInt(m[1], 16), lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? '#111827' : '#fff';
};
/** couleur de note utilisée comme TEXTE sur fond clair : jaune et orange foncés pour rester lisibles */
const textTone = c => ({ '#FBC02D': '#8A6100', '#EF6C00': '#B45309' })[c] || c;
/** pose --on (couleur du texte) sur tout élément coloré par une entreprise (--c) */
function inkEl(el) {
  const c = el.style?.getPropertyValue('--c'); if (!c) return;
  const strong = inkStrong(c);
  el.style.setProperty('--on', strong ? '#fff' : inkOn(c));
  if (strong) el.style.setProperty('--cbg', strong); else el.style.removeProperty('--cbg');
}
function applyInk(root) {
  if (root.style) inkEl(root);
  root.querySelectorAll?.('[style*="--c"]').forEach(inkEl);
  // champs sans étiquette : nom lu par VoiceOver = texte d'exemple
  const FIELDS = 'input:not([type=hidden]):not([type=file]), select, textarea';
  [...(root.matches?.(FIELDS) ? [root] : []), ...(root.querySelectorAll?.(FIELDS) || [])].forEach(labelField);
}
/** champ sans étiquette : nom lu par VoiceOver = étiquette visible voisine ou texte d'exemple */
function labelField(el) {
  if (el.getAttribute('aria-label') || el.labels?.length || el.getAttribute('aria-labelledby')) return;
  const prev = el.previousElementSibling, near = prev && /^(LABEL|SPAN|B|SMALL|H3|H4|P)$/.test(prev.tagName) && prev.textContent.trim().length < 60 ? prev.textContent : '';
  const t = near || el.getAttribute('placeholder') || el.getAttribute('title') || (el.tagName === 'SELECT' ? el.options[0]?.textContent : '');
  if (t) el.setAttribute('aria-label', t.replace(/[…:*]+\s*$/, '').trim());
}
/** couleur intermédiaire (ni texte noir ni blanc à 4,5:1) → fond assombri pour un texte blanc lisible */
function inkStrong(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim()); if (!m) return null;
  let [r, g, b] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16));
  const lum = (r, g, b) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const L = lum(r, g, b);
  if (Math.max(1.05 / (L + 0.05), (L + 0.05) / (0.0137 + 0.05)) >= 4.5) return null;
  for (let k = 0; k < 20 && 1.05 / (lum(r, g, b) + 0.05) < 4.6; k++) { r *= 0.93; g *= 0.93; b *= 0.93; }
  return '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}
const subChip = s => s ? `<span class="chip sub" title="${esc(s.name || '')}" style="--sc:${esc(s.color || '#1A56A8')}">${esc(s.name || 'Sans nom')}</span>` : '';
/** v5.19 : la priorité se lit sans la couleur : double chevron haut = haute, chevron haut = moyenne, chevron bas = basse */
const PRIO_SVG = { High: '<path d="M6 12l6-6 6 6"/><path d="M6 19l6-6 6 6"/>', Medium: '<path d="M6 15l6-6 6 6"/>', Low: '<path d="M6 9l6 6 6-6"/>' };
const prioIc = p => `<svg class="prio-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PRIO_SVG[p] || PRIO_SVG.Medium}</svg>`;

/** Sauvegarde complète (JSON) : à garder hors du téléphone (mail, OneDrive…) */
async function backupNow() {
  toast('Préparation de la sauvegarde…');
  const json = await db.exportAll();
  await db.setMeta('lastBackup', new Date().toISOString());
  readySheet(new File([JSON.stringify(json)], `PRT-HSE-sauvegarde-${todayISO()}.json`, { type: 'application/json' }));
}
/** v4.88 : sauvegarde complète du serveur (admin) — fichier à garder hors de Supabase */
async function serverBackupNow() {
  if (!navigator.onLine) return toast('Pas de réseau : la sauvegarde du serveur a besoin d’une connexion.', 5000);
  const close = openSheet(`<h3>Sauvegarde du serveur…</h3><p class="muted" id="sb-p">Lecture des fiches…</p><div class="ai-wait"><i></i></div>`);
  try {
    const out = await cloud.serverBackup((i, n) => { const p = document.getElementById('sb-p'); if (p) p.textContent = `Photos : ${i} / ${n}`; });
    close();
    await db.setMeta('lastServerBackup', out.exportedAt);
    readySheet(new File([JSON.stringify(out)], `Atlas-sauvegarde-serveur-${todayISO()}.json`, { type: 'application/json' }));
    toast(`${out.counts.docs} fiches, ${out.counts.files} photos${out.counts.missing ? ` · ${out.counts.missing} photo(s) introuvable(s)` : ''}`, 6000);
  } catch (e) { close(); toast('Sauvegarde impossible : ' + (e?.message || 'erreur'), 6000); }
}
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; });
/** Bandeaux de l'accueil : installer l'app (sinon l'iPhone peut effacer les données), sauvegarder (mode sans compte) */
async function homeNotices(nAudits) {
  const out = [], now = Date.now();
  const snooze = await db.getMeta('noticeSnooze', {});
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (!isStandalone() && !(snooze.install > now) && (ios || installEvt)) out.push(`<div class="card notice" data-notice="install"><span class="notice-ic">${ic('download', 20)}</span>
    <span class="grow"><b>Installez l’app sur l’écran d’accueil</b><span class="muted small">${ios ? 'Touchez Partager ⬆︎ puis « Sur l’écran d’accueil ». ' : ''}Elle s’ouvre plus vite, en plein écran, et vos audits restent protégés.</span></span>
    ${installEvt ? '<button class="btn primary small-btn" data-inst>Installer</button>' : ''}<button class="notice-x" data-snooze="install" aria-label="Plus tard">${ic('x', 18)}</button></div>`);
  const rej = cloud.enabled ? await cloud.rejected() : [];
  if (rej.length) out.push(`<div class="card notice warn" data-notice="rejected"><span class="notice-ic">${ic('alert', 20)}</span>
    <span class="grow"><b>${rej.length} élément${rej.length > 1 ? 's' : ''} non envoyé${rej.length > 1 ? 's' : ''} : prévenez l’admin HSE</b><span class="muted small">Vos droits ont changé (projet, actions…). Ils restent sur ce téléphone : prévenez l’administrateur HSE.</span></span>
    <button class="notice-x" data-rej aria-label="Masquer">${ic('x', 18)}</button></div>`);
  if (cloud.enabled && cloud.isAdmin() && matchMedia('(min-width: 1024px)').matches && !(snooze.srvbackup > now)) {
    const last = await db.getMeta('lastServerBackup');
    const days = last ? Math.floor((now - new Date(last)) / 864e5) : null;
    if (days === null || days >= 7) out.push(`<div class="card notice warn" data-notice="srvbackup"><span class="notice-ic">${ic('download', 20)}</span>
      <span class="grow"><b>${days === null ? 'Aucune sauvegarde du serveur' : `Dernière sauvegarde du serveur il y a ${days} jours`}</b><span class="muted small">Téléchargez la sauvegarde et rangez-la sur OneDrive ou SharePoint (une fois par semaine).</span></span>
      <button class="btn primary small-btn" data-bksrv>Sauvegarder</button><button class="notice-x" data-snooze="srvbackup" aria-label="Plus tard">${ic('x', 18)}</button></div>`);
  }
  if (!cloud.enabled && nAudits) {
    const last = await db.getMeta('lastBackup');
    const days = last ? Math.floor((now - new Date(last)) / 864e5) : null;
    if ((days === null || days >= 7) && !(snooze.backup > now)) out.push(`<div class="card notice warn" data-notice="backup"><span class="notice-ic">${ic('alert', 20)}</span>
      <span class="grow"><b>${days === null ? 'Pas encore de sauvegarde' : `Dernière sauvegarde il y a ${days} jours`}</b><span class="muted small">Vos audits ne sont que dans ce téléphone. Une sauvegarde par semaine suffit.</span></span>
      <button class="btn primary small-btn" data-bk>Sauvegarder</button><button class="notice-x" data-snooze="backup" aria-label="Plus tard">${ic('x', 18)}</button></div>`);
  }
  return out.join('');
}
function bindNotices() {
  view.querySelectorAll('[data-snooze]').forEach(b => b.onclick = async () => {
    const sn = await db.getMeta('noticeSnooze', {}); sn[b.dataset.snooze] = Date.now() + (b.dataset.snooze === 'install' ? 7 : 3) * 864e5;
    await db.setMeta('noticeSnooze', sn); b.closest('.notice').remove();
  });
  view.querySelector('[data-rej]')?.addEventListener('click', async e => { await cloud.clearRejected(); e.target.closest('.notice')?.remove(); });
  view.querySelector('[data-bk]')?.addEventListener('click', async e => { await backupNow(); e.target.closest('.notice')?.remove(); });
  view.querySelector('[data-bksrv]')?.addEventListener('click', async e => { await serverBackupNow(); if (await db.getMeta('lastServerBackup')) e.target.closest('.notice')?.remove(); });
  view.querySelector('[data-inst]')?.addEventListener('click', async () => { if (!installEvt) return; installEvt.prompt(); const r = await installEvt.userChoice.catch(() => null); installEvt = null; if (r?.outcome === 'accepted') view.querySelector('[data-notice=install]')?.remove(); });
}
// v5.7 : taille du texte réglable par chacun sur son appareil (lisible à tout âge, avec ou sans lunettes) — tout l'écran grandit, boutons compris
const textSize = () => { try { const v = localStorage.getItem('atlas-text'); return ['1.15', '1.3'].includes(v) ? v : '1'; } catch { return '1'; } };
function applyTextSize() { const v = textSize(); document.documentElement.style.zoom = v === '1' ? '' : v; document.documentElement.dataset.text = v; }
applyTextSize();
async function getSettings() { return await db.getMeta('settings', { inspector: '', site: SEED_SITE, theme: 'auto' }); }
async function saveSettings(s) { await db.setMeta('settings', s); }
function applyTheme(t) {
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // v5.2 : « Plein soleil » = clair, fond blanc pur, texte noir, bordures marquées
  delete document.documentElement.dataset.sun; // mode « plein soleil » mis de côté pour l'instant (v5.4)
  document.querySelector('meta[name=theme-color]').content = '#0B2D5B';
}

// ---------- projets (chantiers) ----------
const DEFAULT_PROJECT = 'proj-sam2a';
let PROJECT = null; // projet courant
const pid = r => r?.projectId || DEFAULT_PROJECT;
const inProject = r => !PROJECT || pid(r) === PROJECT.id;
async function allowedProjects() {
  return (await db.all('projects')).filter(p => !p.archived && cloud.canProject(p.id)).sort((a, b) => a.name.localeCompare(b.name));
}
/** Barre de recherche automatique au-dessus de toute liste d'entreprises à choisir (dès 6 entreprises) */
function addPickSearch(g) {
  g.dataset.srch = '1';
  const items = () => g.querySelectorAll('.pick, .check-item');
  if (items().length < 6) return;
  const w = document.createElement('div');
  w.className = 'pick-search';
  w.innerHTML = `${ic('search', 18)}<input class="in" type="search" placeholder="Rechercher une entreprise…" autocomplete="off" enterkeyhint="search">`;
  g.before(w);
  const inp = w.querySelector('input');
  inp.addEventListener('input', () => {
    const q = hseKey(inp.value);
    // les entreprises déjà choisies restent visibles
    items().forEach(b => { b.hidden = !!q && !hseKey(b.textContent).includes(q) && !b.classList.contains('on') && !b.querySelector('input:checked'); });
  });
}
new MutationObserver(() => document.querySelectorAll('.pick-grid:not([data-srch]), .check-grid:not([data-srch])').forEach(addPickSearch))
  .observe(document.body, { childList: true, subtree: true });

/** Nom et logo de l'app (réglables par l'administrateur dans Réglages → Apparence) */
const BRAND = { name: 'Atlas', logo: 'icons/logo-hse.svg' };
async function applyBrand() {
  const cache = await db.getMeta('brand', null);
  const name = (PROJECT?.appName || cache?.name || '').trim() || 'Atlas';
  const logoId = PROJECT ? PROJECT.appLogoId : cache?.logoId;
  let logo = 'icons/logo-hse.svg';
  if (logoId && logoId === BRAND.logoId) logo = BRAND.logo; // déjà lu
  else if (logoId) { const b = await db.getBlob(logoId).catch(() => null); if (b) logo = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }
  if (name === BRAND.name && (logoId || null) === (BRAND.logoId || null) && BRAND.applied) return;
  BRAND.name = name; BRAND.logo = logo; BRAND.logoId = logoId || null; BRAND.applied = true;
  if (PROJECT && (cache?.name !== name || cache?.logoId !== (logoId || null))) await db.setMeta('brand', { name, logoId: logoId || null });
  document.title = name;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', name);
  // icône proposée lors de « Sur l'écran d'accueil » (les icônes déjà installées ne changent pas)
  document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href', logoId ? logo : 'icons/apple-touch-icon.png');
  const bi = document.getElementById('brand-img'), bn = document.getElementById('brand-name');
  if (bi) bi.src = logo; if (bn) bn.textContent = name;
  const tl = document.getElementById('top-logo'); if (tl) tl.src = logo;
}
async function loadProject() {
  const list = await allowedProjects();
  const id = await db.getMeta('project');
  PROJECT = list.find(p => p.id === id) || list[0] || null;
  if (PROJECT && PROJECT.id !== id) await db.setMeta('project', PROJECT.id);
  return PROJECT;
}
/** Enregistrements du projet courant uniquement */
const fixStep = x => { if (x && (x.step == null || isNaN(+x.step))) x.step = 0; else if (x) x.step = Math.min(3, Math.max(0, +x.step)); return x; };
async function pAll(store) {
  const l = (await db.all(store)).filter(inProject);
  if (store === 'permits' || store === 'rams') l.forEach(fixStep);
  const pre = { incidents: 'INC', permits: 'PTW', rams: 'RAMS' }[store];
  if (pre) l.forEach(x => { x.ref ||= `${pre}-${String(x.id).replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase()}`; }); // ancien dossier sans numéro : numéro stable tiré de l'identifiant
  // HSE : ses propres actions seulement (celles des autres, s'il a le droit, ne s'affichent que sur l'audit d'une entreprise)
  return store === 'actions' && cloud.enabled && !cloud.isAdmin() ? l.filter(a => isMine(a) || involved(a)) : l;
}
const isMine = r => !cloud.enabled || cloud.isAdmin() || !r.owner || r.owner === cloud.uid();
/** L'action m'a été confiée (à faire ou à vérifier), ou je l'ai eue avant */
const involved = a => cloud.enabled && !!cloud.uid() && (a.assignee === cloud.uid() || a.verifier === cloud.uid() || (a.participants || []).includes(cloud.uid()));
/** Actions encore ouvertes des autres HSE sur cette entreprise (droit « actions des autres ») */
async function teamOpenActions(subId) {
  if (!cloud.can('teamActions') || !subId) return [];
  return (await db.all('actions')).filter(a => inProject(a) && !isMine(a) && a.subId === subId && a.status !== 'Closed' && !a.deleted).sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
}
async function switchProject(id) {
  await db.setMeta('project', id); await loadProject();
  const plans = await pAll('plans');
  if (plans[0]) await db.setMeta('lastPlan', plans[0].id);
  toast('Projet : ' + PROJECT.name); location.hash = '#/'; render();
}
async function projectSheet() {
  const [list, insps] = await Promise.all([allowedProjects(), db.all('inspections')]);
  openSheet(`<h3>Changer de projet</h3>
    <div class="proj-list">${list.map(p => {
      const n = insps.filter(i => pid(i) === p.id).length;
      return `<button class="proj-item ${p.id === PROJECT?.id ? 'on' : ''}" data-p="${p.id}">
        <span class="mono" style="--c:${esc(p.color || '#0B2D5B')}">${esc(p.code && p.code.length <= 4 ? p.code.toUpperCase() : initialsOf(p.name || p.code || ''))}</span>
        <span class="grow"><b>${esc(p.name)}</b><span class="muted small">${esc(p.site || '')}${p.site ? ' · ' : ''}${n} audit${n > 1 ? 's' : ''}</span></span>
        ${p.id === PROJECT?.id ? ic('check') : ''}</button>`;
    }).join('')}</div>
    ${cloud.isAdmin() ? `<a class="btn block" href="#/projects" data-close style="margin-top:10px">${ic('edit')} Gérer les projets</a>` : ''}
    <button class="btn block" data-close style="margin-top:8px">Fermer</button>`,
  (el, close) => el.addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) { close(); if (b.dataset.p !== PROJECT?.id) switchProject(b.dataset.p); } }));
}

/** Installations existantes : tout est rattaché au projet par défaut */
async function migrateProjects() {
  if (await db.getMeta('projects-v1')) return;
  if (!(await db.get('projects', DEFAULT_PROJECT))) {
    const subs = (await db.all('subs')).filter(s => (s.name || '').trim());
    await db.put('projects', { id: DEFAULT_PROJECT, name: SEED_PROJECT?.name || 'Mon chantier', code: SEED_PROJECT?.code || 'CHANTIER', site: SEED_PROJECT?.site || '', color: '#0B2D5B', companyIds: subs.map(s => s.id), archived: false });
  }
  for (const store of ['plans', 'inspections', 'actions']) {
    for (const r of await db.all(store, { includeDeleted: true })) if (!r.projectId) await db.putRaw(store, { ...r, projectId: DEFAULT_PROJECT });
  }
  for (const sub of await db.all('subs')) {
    const seedSub = SEED_SUBS.find(x => x.name.toLowerCase() === (sub.name || '').toLowerCase());
    if (!sub.type) await db.put('subs', { ...sub, type: seedSub?.type || 'entreprise' });
  }
  await db.setMeta('projects-v1', true);
}

async function maps() {
  const [subs, plans] = await Promise.all([db.all('subs', { includeDeleted: true }), db.all('plans')]);
  const named = subs.filter(s => !s.deleted && (s.name || '').trim());
  const inProj = s => !PROJECT || !Array.isArray(PROJECT.companyIds) || PROJECT.companyIds.includes(s.id) || (s.projectIds || []).includes(PROJECT.id);
  const projPlans = plans.filter(inProject);
  return { subs: Object.fromEntries(subs.map(s => [s.id, s])), subList: named.filter(inProj), allSubs: named,
    plans: Object.fromEntries(plans.map(p => [p.id, p])), planList: projPlans };
}

async function nextRef(plan, sub, date) {
  const clean = (t, n) => (t || '').toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, n);
  const site = clean(PROJECT?.code || plan?.code || plan?.name, 10) || 'SITE';
  const ini = cloud.enabled ? '-' + clean((cloud.myName() || 'X').split(/[\s.@_-]+/).filter(Boolean).map(w => w[0]).join(''), 3) : '';
  const base = `PRT-${site}-${clean(sub?.name, 12) || 'SUB'}-${date || todayISO()}${ini}`;
  const all = await db.all('inspections', { includeDeleted: true });
  let ref = base, n = 1;
  while (all.some(i => i.ref === ref)) ref = `${base}-${++n}`;
  return ref;
}

async function createAction(insp, { critRef = '', observation = '', priority = 'Medium', subId, planId, pin } = {}) {
  let p = pin ?? null;
  if (!p && insp?.pin) {
    const n = (await db.byIndex('actions', 'inspectionId', insp.id)).length + 1;
    const ang = n * 2.4, r = 0.03;
    p = { x: clamp01(insp.pin.x + Math.cos(ang) * r), y: clamp01(insp.pin.y + Math.sin(ang) * r) };
  }
  const sid = subId !== undefined ? subId : (subIdsOf(insp).length === 1 ? subIdsOf(insp)[0] : null);
  const sub = sid ? await db.get('subs', sid) : null;
  return db.put('actions', {
    owner: insp?.owner || cloud.uid(), projectId: insp?.projectId || PROJECT?.id || DEFAULT_PROJECT,
    inspectionId: insp?.id || null, inspectionRef: insp?.ref || '', subId: sid || null, planId: planId ?? insp?.planId ?? null, pin: p,
    critRef, observation, priority, corrective: '', responsibility: sub?.contact || sub?.name || '',
    dueDate: todayISO(DUE_BY_PRIO[priority] ?? 7), status: 'Open', photos: [],
  });
}

// ---------- circuit commun : créer → assigner → traiter → vérifier → clôturer ----------
// Utilisé par les actions ; servira aussi aux incidents, permis et RAMS.
const teamOn = () => cloud.enabled && !!cloud.uid();
let DIR = {}; // annuaire des personnes actives (cache local, rechargé à chaque écran)
// v5.13 : absences avec remplaçant, et fonction propre à un projet (ex. conducteur sur SAM2, HSE sur SAM3)
let ABS = [];
async function loadAbs() { ABS = (await db.getMeta('absences', [])) || []; return ABS; }
const awayOf = (uid, day = todayISO()) => ABS.find(a => a.uid === uid && a.from <= day && day <= a.to) || null;
async function saveAbs(list) { ABS = list; if (cloud.enabled) await cloud.putAbsences(list); else await db.setMeta('absences', list); }
async function loadDir() {
  DIR = teamOn() ? await cloud.directory().catch(() => ({})) : {}; await loadAbs();
  const ov = PROJECT?.jobs || {};
  for (const [id, x] of Object.entries(DIR)) { if (!x) continue; x.baseJob = x.job; if (ov[id]) x.job = ov[id]; x.away = awayOf(id); }
  return DIR;
}
const personFull = (id, fb = '') => !id ? fb : (DIR[id]?.name || (id === cloud.uid() ? cloud.myName() : '') || fb || 'Personne inconnue');
const personName = id => !id ? '' : id === cloud.uid() ? 'moi' : personFull(id);
// ---------- v4.69 : « Voir comme » (admin) ----------
const VIEW_ROLES = [['site', 'Conducteur', {}], ['site', 'Magasinier', { store: true }], ['hse', 'HSE (advisor, inspecteur)', {}], ['hsem', 'HSE Manager', {}], ['cm', 'Construction Manager', {}], ['pm', 'Project Manager', {}], ['client_hse', 'HSE Manager client', {}], ['sub', 'Sous-traitant', {}]];
function viewAsSheet() {
  const cur = cloud.viewAs();
  openSheet(`<h3>Voir l’app comme…</h3><p class="muted small" style="margin-top:0">Aperçu de ce que voit une personne selon sa fonction. Vos vrais droits et vos données ne changent pas.</p>
    <div class="eq-list">${[['', 'Moi (admin)']].concat(VIEW_ROLES.map((r, i) => [String(i), r[1]])).map(([k, l]) => `<button type="button" class="eq-item ${(k === '' && !cur) || (cur && cur.k === k) ? 'on' : ''}" data-va="${k}"><span class="eq-box">${(k === '' && !cur) || (cur && cur.k === k) ? ic('check', 14) : ''}</span><span>${esc(l)}</span></button>`).join('')}</div>
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn block" data-close>Fermer</button></div>`, (el, close) => {
    el.addEventListener('click', e => { const b = e.target.closest('[data-va]'); if (!b) return; const k = b.dataset.va;
      if (k === '') cloud.setViewAs(null); else { const [job, label, extra] = VIEW_ROLES[+k]; cloud.setViewAs({ k, job, label, perms: { ...cloud.JOB_PERMS[job], ...extra } }); }
      close(); if (k === '') toast('Retour à votre vue'); render(); });
  });
}
function viewAsBar() {
  let bar = document.getElementById('viewas-bar'); const V = cloud.viewAs();
  if (!V) { bar?.remove(); document.body.classList.remove('has-viewas'); return; }
  if (!bar) { bar = document.createElement('button'); bar.type = 'button'; bar.id = 'viewas-bar'; bar.onclick = viewAsSheet; document.body.appendChild(bar); }
  document.body.classList.add('has-viewas');
  bar.innerHTML = `${ic('eye', 16)}<span>Aperçu : <b>${esc(V.label)}</b></span><span class="va-x">Changer · revenir</span>`;
}
document.addEventListener('click', e => { if (e.target.closest('#set-viewas')) { e.preventDefault(); viewAsSheet(); } });
/** v4.93 : fonctions du projet — noms, hiérarchie et droits réglables par projet (les 9 fonctions d'origine restent la base) */
let ROLE_NAMES = {}; // fonctions personnalisées de tous les projets (pour afficher leur nom partout)
const CORE_JOBS = Object.keys(cloud.JOBS);
// v5.10 : les fonctions ajoutées ensuite (chef d'équipe, ouvrier…) apparaissent aussi sur les projets aux fonctions déjà personnalisées
const NEW_JOBS = ['ctx', 'prev', 'css', 'firstaid', 'foreman', 'worker', 'crane', 'operator', 'rigger', 'store', 'visitor'];
const coreRole = id => ({ id, name: cloud.JOBS[id], perms: { ...cloud.JOB_PERMS[id] } });
const rolesOf = (proj = PROJECT) => Array.isArray(proj?.roles) && proj.roles.length
  ? [...proj.roles, ...NEW_JOBS.filter(id => !proj.roles.some(r => r.id === id) && !(proj.removedRoles || []).includes(id)).map(coreRole)]
  : CORE_JOBS.map(coreRole);
const jobsMap = (proj = PROJECT) => Object.fromEntries(rolesOf(proj).map(r => [r.id, r.name]));
const jobName = (id, proj = PROJECT) => !id ? '' : (rolesOf(proj).find(r => r.id === id)?.name || ROLE_NAMES[id] || cloud.JOBS[id] || '');
const jobPerms = (id, proj = PROJECT) => rolesOf(proj).find(r => r.id === id)?.perms || cloud.JOB_PERMS[id] || null;
/** Apparence du projet : couleur du bandeau et couleur d'accent, choisies dans une palette sûre (texte blanc toujours lisible) */
const LOOK_BANDS = [['#0B2D5B', 'Marine'], ['#1E3A8A', 'Bleu roi'], ['#0F4C5C', 'Pétrole'], ['#14532D', 'Forêt'], ['#4A1D5E', 'Aubergine'], ['#6B1D2A', 'Bordeaux'], ['#5B3A1E', 'Terre'], ['#1F2937', 'Graphite']];
const LOOK_ACCENTS = [['#E89B00', 'Ambre'], ['#E4572E', 'Corail'], ['#0FA3B1', 'Turquoise'], ['#2E9E5B', 'Vert'], ['#D6336C', 'Rose']];
function applyLook() {
  const st = document.documentElement.style, band = LOOK_BANDS.find(([c]) => c === PROJECT?.look?.band)?.[0], acc = LOOK_ACCENTS.find(([c]) => c === PROJECT?.look?.accent)?.[0];
  for (const v of ['--band', '--brand', '--c-navy']) band && band !== LOOK_BANDS[0][0] ? st.setProperty(v, band) : st.removeProperty(v);
  acc && acc !== LOOK_ACCENTS[0][0] ? st.setProperty('--ill-b', acc) : st.removeProperty('--ill-b');
}
/** v4.94 : circuits d'approbation du projet — chaque étape est une fonction du projet, « @lift » (lift director) ou « @client » */
const FLOW_DEF = { permit: ['cm', 'hsem', 'client_cm', 'client_hse'], rams: ['@client'], lift: ['@lift', '@client'] };
const FLOW_SHORT = { cm: 'CM', hsem: 'HSE M.', client_cm: 'CM client', client_hse: 'HSE client' };
const flowIds = (kind, proj = PROJECT) => { const f = proj?.flows?.[kind]; return Array.isArray(f) && f.length ? f : FLOW_DEF[kind]; };
const flowStep = (id, proj = PROJECT) => id === '@lift' ? { id, lift: true, l: 'Lift director', s: 'Lift director' } : id === '@client' ? { id, jobs: CLIENT_JOBS, l: 'Client', s: 'Client' }
  : { id, job: id, l: jobName(id, proj) || 'Fonction', s: (jobName(id, proj) === cloud.JOBS[id] && FLOW_SHORT[id]) || jobName(id, proj) || 'Fonction' };
const flowOf = (kind, proj = PROJECT) => flowIds(kind, proj).map(id => flowStep(id, proj));
const flowL = (kind, i) => { const f = flowOf(kind); return (f[i] || f[f.length - 1]).l; };
/** Nom d'un module sur ce projet (renommable par projet) */
// v5.2 : le nom de l'entreprise générale est un réglage du projet (plus rien d'écrit en dur dans le code)
const mainCo = (proj = PROJECT) => (proj?.mainCompany || '').trim() || 'Entreprise générale';
const ehsLeadL = () => ('EHS Lead ' + (PROJECT?.mainCompany || '').trim()).trim();
const modName = (k, def) => (PROJECT?.labels?.[k] || '').trim() || def;
const jobLabel = p => [jobName(p?.job) || '', p?.company || ''].filter(Boolean).join(' · ');
// ---------- hiérarchie d'approbation : niveau de la fonction (réglable par projet) + supérieur direct (N+1) ----------
const DEFAULT_LEVELS = { sub: 1, other: 1, site: 2, hse: 3, cm: 3, pm: 4, hsem: 5, client_cm: 6, client_hse: 7, worker: 1, crane: 1, operator: 1, rigger: 1, store: 1, firstaid: 1, visitor: 1, foreman: 2, ctx: 3, prev: 3, css: 4 };
const levelsOf = (proj = PROJECT) => ({ ...DEFAULT_LEVELS, ...(proj?.levels || {}) });
const levelOf = id => (DIR[id]?.job ? (levelsOf()[DIR[id].job] || 1) : 0) || 0;
/** Supérieurs d'une personne : son N+1, le N+1 de son N+1, etc. */
function managersOf(id) {
  const out = [], seen = new Set([id]);
  for (let cur = DIR[id]?.manager; cur && !seen.has(cur); cur = DIR[cur]?.manager) { seen.add(cur); out.push(cur); }
  return out;
}
/** x est-il au-dessus de y ? administrateur, N+1 (direct ou plus haut), ou fonction de niveau supérieur */
function isAbove(x, y) {
  if (!x || x === y) return false;
  if (!y) return true;
  return DIR[x]?.role === 'admin' || managersOf(y).includes(x) || levelOf(x) > levelOf(y);
}
const initialsOf = n => esc((n || '?').split(/[\s.@]+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase());

/** Mon rôle sur un élément du circuit */
function roleOn(a) {
  const u = cloud.uid();
  return { owner: !teamOn() || !a.owner || a.owner === u, assignee: teamOn() && a.assignee === u, verifier: teamOn() && a.verifier === u, admin: !cloud.enabled || cloud.isAdmin() };
}
/** Peut modifier et faire avancer : créateur (droit « actions »), personne assignée, admin */
const canWork = a => { const r = roleOn(a); return r.admin || r.assignee || (r.owner && cloud.can('actions')); };
/** Peut approuver ou refuser : le vérificateur (l'admin peut le remplacer) */
const canVerify = a => { const r = roleOn(a); return teamOn() && (r.verifier || r.admin); };
/** Mode équipe : clôture seulement après vérification (règle Oasis) — sauf si c'est le vérificateur lui-même qui termine */
const needsCheck = a => teamOn() && a.verifier !== cloud.uid();
const STEP_FR = { start: 'Mise en cours', submit: 'Envoyée pour vérification', approve: 'Approuvée et clôturée', refuse: 'Refusée', close: 'Clôturée', reopen: 'Rouverte' };
function logStep(a, what, extra = {}) { a.history = [...(a.history || []), { at: new Date().toISOString(), by: cloud.uid() || '', what, ...extra }]; }
/** Photos prises par quelqu'un d'autre que le créateur : rangées dans le dossier de cette personne */
function photoBy(a, ids) {
  if (teamOn() && a.owner && a.owner !== cloud.uid()) a.photoBy = { ...(a.photoBy || {}), ...Object.fromEntries(ids.map(i => [i, cloud.uid()])) };
  return ids;
}
/** Fait avancer une action d'une étape et l'enregistre */
async function actGo(a, op, { note = '', to = null } = {}) {
  if (op === 'start') { a.status = 'In progress'; logStep(a, 'start'); }
  if (op === 'finish') {
    a.refusal = null;
    if (needsCheck(a)) { a.status = 'To verify'; logStep(a, 'submit', { to: a.verifier }); }
    else { a.status = 'Closed'; a.closedAt = todayISO(); logStep(a, a.verifier === cloud.uid() && teamOn() ? 'approve' : 'close'); }
  }
  if (op === 'approve') { a.status = 'Closed'; a.closedAt = todayISO(); a.refusal = null; logStep(a, 'approve'); }
  if (op === 'refuse') { a.status = 'In progress'; a.refusal = { by: cloud.uid(), note, at: new Date().toISOString() }; logStep(a, 'refuse', { note }); }
  if (op === 'reopen') { a.status = 'Open'; a.closedAt = null; logStep(a, 'reopen'); }
  if (op === 'assign') {
    a.assignee = to || null; logStep(a, 'assigned', { to: to || null });
    // vérificateur par défaut : le créateur, s'il est au-dessus de la personne assignée
    const r = roleOn(a);
    if (to && !a.verifier && (r.owner || r.admin) && isAbove(a.owner || cloud.uid(), to)) { a.verifier = a.owner || cloud.uid(); logStep(a, 'verifier', { to: a.verifier }); }
  }
  if (op === 'verifier') { a.verifier = to || null; logStep(a, 'verifier', { to: to || null }); }
  await db.put('actions', a);
}
/** Étape suivante proposée sur une carte (ou null) */
function nextStep(a) {
  if (a.status === 'Closed') return null;
  if (a.status === 'To verify') return canVerify(a) ? { st: 'Closed', label: 'Approuver' } : null;
  if (!canWork(a)) return null;
  if (a.status === 'Open') return { st: 'In progress', label: 'En cours' };
  return needsCheck(a) ? { st: 'To verify', label: 'À vérifier' } : { st: 'Closed', label: 'Clôturer' };
}
/** Changer le statut (tableau, glisser-déposer) en respectant le circuit ; true si changé */
async function actMove(a, status, onDone) {
  if (a.status === status) return false;
  const wait = () => { toast(`En attente de vérification par ${personFull(a.verifier)}`); return false; };
  if (a.status === 'To verify') {
    if (!canVerify(a)) return wait();
    if (status === 'Closed') { await actGo(a, 'approve'); return true; }
    refuseSheet(a, onDone); return false;
  }
  if (!canWork(a)) { toast('Vous ne pouvez pas modifier cette action'); return false; }
  if (status === 'To verify' || status === 'Closed') { await actGo(a, 'finish'); return true; }
  if (a.status === 'Closed') await actGo(a, 'reopen');
  if (status === 'In progress') await actGo(a, 'start');
  return true;
}
function refuseSheet(a, onDone) {
  openSheet(`<h3>Refuser</h3><p class="muted">Dites ce qui manque : ${esc(personFull(a.assignee || a.owner, 'la personne'))} verra votre commentaire et reprendra l’action.</p>
    <label class="f" for="rf-note">Commentaire</label><textarea class="in" id="rf-note" rows="3" placeholder="ex. la barrière n’est pas encore fixée"></textarea>
    <div style="display:grid;gap:10px;margin-top:14px"><button class="btn danger block" id="rf-go">Refuser et renvoyer</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    setTimeout(() => el.querySelector('#rf-note')?.focus(), 250);
    el.querySelector('#rf-go').onclick = async () => {
      const note = el.querySelector('#rf-note').value.trim();
      if (!note) { toast('Ajoutez un commentaire'); return; }
      close(); await actGo(a, 'refuse', { note }); toast('Action renvoyée avec votre commentaire'); onDone?.();
    };
  });
}
/** Choisir une personne parmi les comptes de l'app qui ont accès au projet */
async function personSheet({ title, hint = '', current = null, noneLabel = '', above = undefined, exclude = null, only = null, onPick }) {
  if (navigator.onLine) await cloud.refreshDirectory().catch(() => {});
  await loadDir();
  const everyone = Object.entries(DIR).map(([id, p]) => ({ id, ...p }))
    .filter(p => p.id !== exclude && (p.role === 'admin' || !Array.isArray(p.projects) || !p.projects.length || p.projects.includes(PROJECT?.id)))
    .sort((a, b) => (above !== undefined ? levelOf(b.id) - levelOf(a.id) : 0) || (b.id === cloud.uid()) - (a.id === cloud.uid()) || natural(a.name || '', b.name || ''));
  // vérification / approbation : uniquement les personnes au-dessus (l'admin peut forcer avec les autres)
  const list = (above === undefined ? everyone : everyone.filter(p => isAbove(p.id, above))).filter(p => !only || only(p));
  const others = above !== undefined && cloud.isAdmin() ? everyone.filter(p => p.id !== above && !isAbove(p.id, above)) : [];
  if (above !== undefined) hint += `${hint ? '<br>' : ''}<span class="small">Seules les personnes au-dessus de <b>${esc(personFull(above, 'la personne'))}</b> (fonction ou supérieur direct) sont proposées.</span>`;
  const row = p => `<button type="button" class="person-row ${p.id === current ? 'on' : ''}" data-pid="${esc(p.id)}" data-q="${esc([p.name, jobName(p.job), p.company].join(' ').toLowerCase())}">
    <span class="p-av">${initialsOf(p.name)}</span><span class="grow"><b>${esc(p.name || '—')}${p.id === cloud.uid() ? ' <span class="muted">(moi)</span>' : ''}</b><small>${esc(jobLabel(p) || 'Fonction non renseignée')}</small>${p.away ? `<small class="p-away">${ic('clock', 13)} Absent jusqu’au ${esc(dateFR(p.away.to))}${p.away.sub ? ' · remplacé par ' + esc(personFull(p.away.sub)) : ''}</small>` : ''}</span>${p.id === current ? ic('check', 20) : ''}</button>`;
  openSheet(`<h3>${esc(title)}</h3>${hint ? `<p class="muted">${hint}</p>` : ''}
    ${list.length > 6 ? `<input class="in" type="search" id="ps-q" placeholder="Nom, fonction, entreprise…" autocomplete="off" style="margin-bottom:10px">` : ''}
    <div class="person-list">${list.map(row).join('') || `<div class="empty">${above !== undefined ? 'Personne au-dessus dans l’équipe.<br><span class="muted small">Réglez les fonctions et les supérieurs dans Équipe et accès.</span>' : 'Aucune personne disponible.<br><span class="muted small">La liste se charge avec une connexion internet.</span>'}</div>`}
      ${others.length ? `<div class="person-sep">Autres personnes · choix forcé par l’admin</div>${others.map(row).join('')}` : ''}</div>
    <div style="display:grid;gap:8px;margin-top:10px">${current && noneLabel ? `<button type="button" class="btn block" data-pid="">${esc(noneLabel)}</button>` : ''}<button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    el.querySelector('#ps-q')?.addEventListener('input', e => { const v = e.target.value.trim().toLowerCase(); el.querySelectorAll('.person-row').forEach(r => { r.hidden = !!v && !r.dataset.q.includes(v); }); });
    el.addEventListener('click', async e => {
      const b = e.target.closest('[data-pid]'); if (!b) return; close();
      const id = b.dataset.pid || null, aw = id ? awayOf(id) : null;
      if (aw && aw.sub && aw.sub !== exclude && DIR[aw.sub]) {
        const pick = await ask(`${personFull(id)} est absent jusqu’au ${dateFR(aw.to)}`, `Son remplaçant est <b>${esc(personFull(aw.sub))}</b>.`, [{ label: `Confier à ${personFull(aw.sub)}`, value: aw.sub, cls: 'primary' }, { label: `Confier quand même à ${personFull(id)}`, value: id }]);
        if (pick) onPick(pick); return;
      }
      onPick(id);
    });
  });
}
/** Mes listes (accueil façon Oasis) : à faire, à approuver, assignés par moi, en retard */
function myLists(acts) {
  const u = cloud.uid(), team = teamOn();
  const open = a => !a.deleted && a.status !== 'Closed';
  const todo = acts.filter(a => open(a) && a.status !== 'To verify' && (!team || (a.assignee ? a.assignee === u : (!a.owner || a.owner === u))));
  const approve = team ? acts.filter(a => open(a) && a.status === 'To verify' && (a.verifier === u || (!a.verifier && cloud.isAdmin()))) : [];
  const assigned = team ? acts.filter(a => open(a) && a.owner === u && ((a.assignee && a.assignee !== u) || (a.status === 'To verify' && a.verifier !== u))) : [];
  const byDue = (a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999');
  return { todo: todo.sort(byDue), approve: approve.sort(byDue), assigned: assigned.sort(byDue), late: todo.filter(isLate).sort(byDue) };
}

// ---------- photos (commun critères / actions) ----------
async function thumbsHTML(ids = []) {
  const urls = await Promise.all(ids.map(id => db.blobURL(id)));
  return urls.map((u, i) => u ? `<img src="${u}" data-photo="${ids[i]}" alt="photo">` : '').join('');
}
/** Visionneuse plein écran : double-tap pour zoomer ; Annoter / Supprimer selon les droits */
function photoViewer(id, onDelete, onReplace) {
  db.blobURL(id).then(u => {
    document.querySelector('.pviewer')?.remove();
    const el = document.createElement('div');
    el.className = 'pviewer';
    el.innerHTML = `<div class="pv-top"><button type="button" class="pv-x" aria-label="Fermer">${ic('x', 26)}</button></div>
      <div class="pv-scroll"><img src="${u}" alt="photo"></div>
      <div class="pv-bar">${onReplace ? `<button type="button" class="btn" data-ann>${ic('edit', 18)} Annoter</button>` : ''}${onDelete ? `<button type="button" class="btn danger" data-del>${ic('trash', 18)} Supprimer</button>` : ''}${onReplace || onDelete ? '' : '<button type="button" class="btn primary" data-x>Fermer</button>'}</div>
      <p class="pv-hint">Touchez deux fois la photo pour zoomer</p>`;
    document.body.appendChild(el);
    const close = () => { el.remove(); window.removeEventListener('hashchange', close); };
    window.addEventListener('hashchange', close);
    el.querySelector('.pv-x').onclick = close; el.querySelector('[data-x]')?.addEventListener('click', close);
    let lastTap = 0;
    el.querySelector('.pv-scroll').addEventListener('click', e => {
      const now = Date.now(); if (now - lastTap < 320) { const sc = el.querySelector('.pv-scroll'); const z = !sc.classList.contains('zoomed'); sc.classList.toggle('zoomed', z);
        if (z) { const r = sc.getBoundingClientRect(); sc.scrollLeft = (e.clientX - r.left) * 1.2; sc.scrollTop = (e.clientY - r.top) * 1.2; } }
      lastTap = now;
    });
    el.querySelector('[data-del]')?.addEventListener('click', async () => { if (await confirmBox('Supprimer la photo ?', '')) { close(); onDelete(); } });
    el.querySelector('[data-ann]')?.addEventListener('click', async () => { close(); const nid = await annotatePhoto(id); if (nid) { await onReplace(nid); toast('Photo annotée'); } });
  });
}

/** Annotation d'une photo (flèche, cercle, trait, texte). Renvoie l'id de la nouvelle photo, ou null. */
function annotatePhoto(id) {
  return new Promise(async resolve => {
    const url = await db.blobURL(id);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; }).catch(() => null);
    if (!img) { toast('Photo introuvable'); return resolve(null); }
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.round(img.naturalWidth * k), H = Math.round(img.naturalHeight * k);
    const COLORS = [['#E53935', 'Rouge'], ['#FFD600', 'Jaune'], ['#FFFFFF', 'Blanc']];
    const TOOLS = [['arrow', 'Flèche', '<path d="M5 19 19 5M9 5h10v10"/>'], ['circle', 'Cercle', '<circle cx="12" cy="12" r="8"/>'], ['free', 'Trait', '<path d="M4 16c3-6 6 2 9-4s5-4 7-2"/>'], ['text', 'Texte', '<path d="M5 6h14M12 6v13"/>']];
    let tool = 'arrow', color = COLORS[0][0];
    const shapes = []; let cur = null;
    const lw = Math.max(5, W / 160), fs = Math.max(26, W / 20);
    const el = document.createElement('div');
    el.className = 'annot';
    el.innerHTML = `<div class="an-top">
        <div class="an-tools">${TOOLS.map(([t, l, p]) => `<button type="button" data-tool="${t}" class="${t === tool ? 'on' : ''}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${p}</svg><span>${l}</span></button>`).join('')}</div>
        <div class="an-colors">${COLORS.map(([c, l]) => `<button type="button" data-col="${c}" class="${c === color ? 'on' : ''}" style="--sw:${c}" aria-label="${l}"></button>`).join('')}<button type="button" class="an-undo" data-undo aria-label="Annuler le dernier trait">${ic('back', 18)}<span>Retour</span></button></div>
      </div>
      <div class="an-stage"><canvas width="${W}" height="${H}"></canvas></div>
      <div class="an-bar"><button type="button" class="btn" data-cancel>Annuler</button><button type="button" class="btn primary" data-save>${ic('check', 18)} Enregistrer</button></div>`;
    document.body.appendChild(el);
    const cv = el.querySelector('canvas'), g = cv.getContext('2d');
    const arrow = (a, b, c) => {
      const ang = Math.atan2(b.y - a.y, b.x - a.x), h = lw * 4.2;
      g.strokeStyle = c; g.lineWidth = lw; g.lineCap = 'round';
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      g.beginPath(); g.moveTo(b.x, b.y); g.lineTo(b.x - h * Math.cos(ang - 0.45), b.y - h * Math.sin(ang - 0.45));
      g.lineTo(b.x - h * Math.cos(ang + 0.45), b.y - h * Math.sin(ang + 0.45)); g.closePath(); g.fillStyle = c; g.fill();
    };
    const drawShape = s => {
      g.save(); g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = lw * 1.2;
      if (s.type === 'arrow') arrow(s.a, s.b, s.color);
      if (s.type === 'circle') { g.strokeStyle = s.color; g.lineWidth = lw; g.beginPath(); g.ellipse((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2, Math.abs(s.b.x - s.a.x) / 2 || 1, Math.abs(s.b.y - s.a.y) / 2 || 1, 0, 0, Math.PI * 2); g.stroke(); }
      if (s.type === 'free') { g.strokeStyle = s.color; g.lineWidth = lw; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); s.pts.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); g.stroke(); }
      if (s.type === 'text') {
        g.shadowBlur = 0; g.font = `bold ${fs}px -apple-system, Segoe UI, Roboto, sans-serif`; const w = g.measureText(s.text).width, pad = fs * 0.3;
        g.fillStyle = 'rgba(0,0,0,.72)'; g.beginPath(); g.roundRect?.(s.a.x - pad, s.a.y - fs - pad * 0.6, w + pad * 2, fs + pad * 1.6, pad) ?? g.rect(s.a.x - pad, s.a.y - fs - pad * 0.6, w + pad * 2, fs + pad * 1.6); g.fill();
        g.fillStyle = s.color; g.fillText(s.text, s.a.x, s.a.y);
      }
      g.restore();
    };
    const render = () => { g.drawImage(img, 0, 0, W, H); shapes.forEach(drawShape); if (cur) drawShape(cur); };
    render();
    const pt = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height }; };
    cv.addEventListener('pointerdown', e => {
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      const p = pt(e);
      if (tool === 'text') {
        openSheet(`<h3>Texte sur la photo</h3><input class="in" id="ant" placeholder="ex. Garde-corps manquant" autocomplete="off"><div class="btns" style="margin-top:12px"><button class="btn" data-close>Annuler</button><button class="btn primary" id="anok">Ajouter</button></div>`,
          (sh, close) => { setTimeout(() => sh.querySelector('#ant').focus(), 50); sh.querySelector('#anok').onclick = () => { const t = sh.querySelector('#ant').value.trim(); if (t) { shapes.push({ type: 'text', a: p, text: t, color }); render(); } close(); }; });
        return;
      }
      cur = tool === 'free' ? { type: 'free', pts: [p], color } : { type: tool, a: p, b: p, color };
    });
    cv.addEventListener('pointermove', e => { if (!cur) return; const p = pt(e); if (cur.type === 'free') cur.pts.push(p); else cur.b = p; render(); });
    const up = () => { if (!cur) return; const s = cur; cur = null; const big = s.type === 'free' ? s.pts.length > 2 : Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > lw * 2; if (big) shapes.push(s); render(); };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    el.querySelector('.an-tools').onclick = e => { const b = e.target.closest('[data-tool]'); if (!b) return; tool = b.dataset.tool; el.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x === b)); };
    el.querySelector('.an-colors').onclick = e => {
      if (e.target.closest('[data-undo]')) { shapes.pop(); render(); return; }
      const b = e.target.closest('[data-col]'); if (!b) return; color = b.dataset.col; el.querySelectorAll('[data-col]').forEach(x => x.classList.toggle('on', x === b));
    };
    const done = v => { el.remove(); resolve(v); };
    el.querySelector('[data-cancel]').onclick = () => done(null);
    el.querySelector('[data-save]').onclick = async () => {
      if (!shapes.length) return done(null);
      render();
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.86));
      done(await db.putBlob(blob));
    };
  });
}
async function addPhotos(fileList) {
  const ids = [];
  for (const f of fileList) { const b = await compressImage(f); ids.push(await db.putBlob(b)); }
  return ids;
}

// =====================================================================
// ÉCRANS
// =====================================================================

/** « Reprendre l'audit » : le dernier audit ouvert sur ce téléphone depuis moins de 12 h, s'il n'est pas terminé */
async function resumeCard(subs) {
  const last = await db.getMeta('lastInsp').catch(() => null);
  if (!last?.id || Date.now() - last.at > 12 * 3600e3) return '';
  const i = await db.get('inspections', last.id);
  if (!i || i.deleted || isLocked(i)) return '';
  const { n, st } = auditState(i);
  if (st === 'done') return '';
  const zoneTxt = i.zone ? `Zone ${esc(i.zone)}` : '';
  const what = subIdsOf(i).length ? esc(auditLabel(i, subs)) : (zoneTxt || 'Audit de zone');
  const meta = [subIdsOf(i).length ? zoneTxt : '', `${n}/124`].filter(Boolean).join(' · ');
  const th = last.ref && THEMES.find(t => t.ref === last.ref);
  const pc = Math.round(n / 124 * 100);
  return `<a class="resume-card" href="#/insp/${i.id}${th ? '/t/' + th.ref : ''}"><span class="mini-ring" style="--p:${pc}" aria-hidden="true"><span>${pc}%</span></span><span><b>Reprendre l’audit en cours</b><small>${what} · ${meta}${th ? ` · thème ${th.ref.split('.')[0]}` : ''}</small></span>${ic('chevron', 20)}</a>`;
}
/** « Pouls du chantier » : score moyen 30 j, tendance, courbe des 8 dernières semaines */
/** Modules façon Oasis : « Que voulez-vous enregistrer ? » (ready = disponible aujourd'hui) */
const MODULES = [
  // une tuile ouvre directement la page du module (sélectionnée dans le menu de gauche sur PC), avec son bouton « nouveau » — même ordre que le menu de gauche
  { k: 'inspection', label: 'Inspection', hint: 'Audit PRT', icon: 'clipboard', c: '#0B2D5B', href: '#/audits', perm: 'audit' },
  { k: 'observation', label: 'Observation', hint: 'Signaler ce que je vois', icon: 'eye', c: '#1565C0', href: '#/observations', perm: 'obs' },
  { k: 'incident', label: 'Incident', hint: 'Accident, presque-accident', icon: 'siren', c: '#C62828', href: '#/incidents' , perm: 'incident' },
  { k: 'communication', label: 'Communication', hint: 'Toolbox, briefing', icon: 'megaphone', c: '#6A1B9A', href: '#/events' , perm: 'event' },
  { k: 'permit', label: 'Permis', hint: 'Travail à risque', icon: 'permit', c: '#B45309', href: '#/permits' , perm: 'permit' },
  { k: 'rams', label: 'RAMS', hint: 'Analyse de risques', icon: 'rams', c: '#37474F', href: '#/rams' , perm: 'permit' },
  { k: 'lifts', label: 'Levages', hint: 'Plans de levage et grues', icon: 'crane', c: '#1565C0', href: '#/lifts', perm: 'permit' },
  { k: 'equipment', label: 'Équipement QHSE', hint: 'Extincteurs, harnais…', icon: 'extinguisher', c: '#AD1457', href: '#/equipment' , perm: 'registers' },
  { k: 'hazard', label: 'Produits dangereux', hint: 'Produits chimiques', icon: 'flask', c: '#E65100', href: '#/chemicals' , perm: 'registers' },
  { k: 'action', label: 'Action', hint: 'À corriger', icon: 'action', c: '#2E7D32', href: '#/actions', perm: 'actions' },
  { k: 'subs', ill: 'subs', label: 'Sous-traitants', hint: 'Les entreprises', icon: 'users', c: '#00695C', href: '#/subs', perm: 'subs' },
];
/** v4.90 : modules actifs par projet (l'admin décoche ceux dont le chantier n'a pas besoin) */
const PROJECT_MODS = [...MODULES.map(m => [m.k, m.label]), ['kb', 'Base documentaire'], ['metrics', 'Indicateurs HSE']];
const modOff = k => !!PROJECT?.modulesOff?.includes(k);
const TAB_MOD = { audits: 'inspection', obs: 'observation', inc: 'incident', events: 'communication', perm: 'permit', rams: 'rams', lifts: 'lifts', equip: 'equipment', chem: 'hazard', subs: 'subs', actions: 'action', metrics: 'metrics', kb: 'kb' };
const TAB_PERM = { audits: 'audit', obs: 'obs', inc: 'incident', events: 'event', perm: 'permit', rams: 'permit', lifts: 'permit', equip: 'registers', chem: 'registers', actions: 'actions', subs: 'subs', metrics: 'metrics', stats: 'stats', kb: 'kb' };
const ROUTE_MOD = [[/^\/(audits|insp\/)/, 'inspection'], [/^\/(observations|obs\/)/, 'observation'], [/^\/(incidents|incident\/)/, 'incident'], [/^\/(events|event\/)/, 'communication'],
  [/^\/(permits|permit\/)/, 'permit'], [/^\/rams/, 'rams'], [/^\/(lifts|lift\/)/, 'lifts'], [/^\/(equipment|equip\/|eqreq|stock\/|scan)/, 'equipment'], [/^\/(chemicals|chem\/)/, 'hazard'],
  [/^\/(actions|action\/)/, 'action'], [/^\/(metrics|metric\/)/, 'metrics'], [/^\/kb/, 'kb']];
/** menu de gauche : on masque les modules désactivés pour le projet ou non ouverts pour le compte, et les titres de groupe vides */
function applyNavAccess() {
  document.querySelectorAll('#tabbar a[data-tab]').forEach(a => {
    const t = a.dataset.tab, m = TAB_MOD[t], perm = TAB_PERM[t];
    if (m && a.lastChild?.nodeType === 3) { a.dataset.l ||= a.lastChild.textContent.trim(); NAV_TITLES[a.dataset.l] = m; const want = modName(m, a.dataset.l); if (a.lastChild.textContent.trim() !== want && (PROJECT?.labels?.[m] || a.dataset.named)) { a.lastChild.textContent = want; a.dataset.named = PROJECT?.labels?.[m] ? '1' : ''; } }
    if (t === 'studio' && a.lastChild?.nodeType === 3) a.lastChild.textContent = cloud.isOwner() ? 'Espace créateur' : 'Configuration';
    a.hidden = t === 'studio' ? !cloud.isAdmin() : (m && modOff(m)) || (perm && cloud.enabled && cloud.level(perm) === 'false');
  });
  document.querySelectorAll('#tabbar .side-g').forEach(g => {
    let n = g.nextElementSibling, any = false;
    while (n && !n.classList.contains('side-g')) { if (n.matches('a[data-tab]') && !n.hidden) any = true; n = n.nextElementSibling; }
    g.hidden = !any;
  });
}
const modReady = m => !!(m.href || m.run) && (!m.perm || cloud.can(m.perm)) && !modOff(m.k);
/** v5.18 : modules ouverts le plus souvent sur ce téléphone (pour proposer les bons gestes en premier) */
const modUse = () => { try { return JSON.parse(localStorage.getItem('atlas-mod-use') || '{}'); } catch { return {}; } };
const modUsed = k => { try { const u = modUse(); u[k] = Math.min(999, (u[k] || 0) + 1); localStorage.setItem('atlas-mod-use', JSON.stringify(u)); } catch { /* */ } };
function registerGrid() {
  // v5.18 : sur téléphone, les 4 gestes les plus courants en grand, le reste replié derrière « Tous les modules »
  const mods = MODULES.filter(m => !modOff(m.k) && ((!cloud.enabled && !cloud.viewAs()) || modReady(m)));
  const phone = !matchMedia('(min-width: 1024px)').matches;
  // v5.18 : les 4 gestes en grand seulement pour les comptes de terrain ; HSE, admins et spécialistes gardent la grille complète
  const job = cloud.viewAs()?.job || cloud.profile?.job || '';
  const field = cloud.enabled && !(cloud.isAdmin() && !cloud.viewAs()) && ([...cloud.JOB_FAM.field, 'visitor', 'other'].includes(job) || !!cloud.profile?.perms?.ownSub) && !['store', 'crane'].includes(job);
  const use = modUse(), QUICK = ['observation', 'incident', 'permit', 'action', 'equipment', 'communication', 'lifts', 'inspection'];
  const ranked = [...mods].sort((a, b) => (use[b.k] || 0) - (use[a.k] || 0) || ((QUICK.indexOf(a.k) + 1 || 99) - (QUICK.indexOf(b.k) + 1 || 99)));
  const quick = phone && field ? ranked.slice(0, 4) : [];
  let open = !quick.length; try { open = open || localStorage.getItem('atlas-home-mods') === '1'; } catch { /* */ }
  return `<div class="section-head"><span>Que voulez-vous enregistrer ?</span></div>
    ${quick.length ? `<div class="quick-list">${quick.map(m => `<button type="button" class="quick-row" data-mod="${m.k}" style="--mc:${m.c}"><span class="quick-ic">${ic(MOD_IC[m.k] || 'file', 24)}</span><span class="grow"><b>${esc(modName(m.k, m.label))}</b>${m.hint ? `<small>${esc(m.hint)}</small>` : ''}</span>${ic('chevron', 18)}</button>`).join('')}
      <button type="button" class="quick-all" id="quick-all" aria-expanded="${open}" aria-controls="reg-grid">${ic('grid', 20)}<span class="grow">Tous les modules</span><span class="quick-chev">${ic('chevron', 18)}</span></button></div>` : ''}
    <div class="reg-grid" id="reg-grid" ${open ? '' : 'hidden'}>${MODULES.filter(m => !modOff(m.k) && ((!cloud.enabled && !cloud.viewAs()) || modReady(m))).map(m => `<button type="button" class="reg-tile ${modReady(m) ? '' : 'soon'}" data-mod="${m.k}" style="--mc:${m.c}">
      <span class="reg-ic">${illus(m.ill || m.k, 46)}</span><span class="reg-ic2">${ic(MOD_IC[m.k] || 'file', 22)}</span><span class="reg-txt"><span class="reg-l">${esc(modName(m.k, m.label))}</span>${m.hint ? `<span class="reg-h">${esc(m.hint)}</span>` : ''}</span>${modReady(m) ? '' : '<small class="reg-soon">Bientôt</small>'}</button>`).join('')}
      ${(!cloud.enabled || cloud.isAdmin() || cloud.canEdit('audit')) && !modOff('metrics') && cloud.can('metrics') ? `<a class="reg-tile reg-extra" href="#/metrics" style="--mc:#0B7285"><span class="reg-ic2">${ic('chart', 22)}</span><span class="reg-txt"><span class="reg-l">Indicateurs HSE</span><span class="reg-h">Heures du mois</span></span></a>` : ''}
      ${modOff('kb') || !cloud.can('kb') ? '' : `<a class="reg-tile reg-extra" href="#/kb" style="--mc:#6A1B9A"><span class="reg-ic2">${ic('file', 22)}</span><span class="reg-txt"><span class="reg-l">Base documentaire</span><span class="reg-h">Consignes à lire</span></span></a>`}</div>
    <div class="reg-links pc-block"><a href="#/kb">${ic('file', 20)}<span>Base documentaire</span>${ic('chevron', 16)}</a><a href="#/metrics">${ic('chart', 20)}<span>Indicateurs HSE</span>${ic('chevron', 16)}</a></div>`;
}
// v4.50 : petit guide de démarrage (une seule fois, puis dans Réglages)
function guideSheet() {
  const steps = [
    ['home', '#0B2D5B', 'Accueil', 'Le premier onglet : touchez une tuile pour signaler, déclarer ou demander. La tuile « Observation » sert à signaler tout ce que vous voyez sur le chantier.'],
    ['check', '#2E7D32', 'À faire', 'Ce qui vous attend : actions à traiter, éléments à vérifier ou à approuver. La pastille rouge indique combien.'],
    ['map', '#AD1457', 'Plan', 'Le chantier vu d’en haut : chaque observation, incident ou équipement y est placé.'],
    ['grid', '#6A1B9A', 'Suivi', 'Toutes les listes : retrouver, filtrer et exporter ce qui a été enregistré.'],
  ];
  openSheet(`<h3>Bienvenue dans ${esc(BRAND.name)}</h3><p class="muted" style="margin-top:-4px">4 onglets en bas de l’écran, c’est tout :</p>
    <div class="guide">${steps.map(([icn, c, t, d]) => `<div class="guide-row"><span class="help-ic" style="--mc:${c}">${ic(icn, 22)}</span><span><b data-i18n-ctx="tab">${t}</b><small>${d}</small></span></div>`).join('')}</div>
    <p class="muted small" style="margin:10px 2px">Une question ? Le bouton ${ic('lifebuoy', 14)} en haut de l’accueil écrit directement au responsable HSE.</p>
    <button class="btn primary block" data-close>J’ai compris</button>`, () => {});
  try { localStorage.setItem('guideSeen', '1'); } catch { /* stockage indisponible */ }
}
function bindRegisterGrid() {
  try { if (!localStorage.getItem('guideSeen') && (!cloud.enabled || cloud.session)) setTimeout(guideSheet, 700); } catch { /* ignore */ }
  $('#h-signal')?.addEventListener('click', () => createObservation({}));
  $('#quick-all')?.addEventListener('click', e => { const b = e.currentTarget, g = $('#reg-grid'), on = g.hidden; g.hidden = !on; b.setAttribute('aria-expanded', String(on)); try { localStorage.setItem('atlas-home-mods', on ? '1' : '0'); } catch { /* */ } if (on) g.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' }); });
  view.querySelectorAll('[data-mod]').forEach(b => b.onclick = () => {
    const m = MODULES.find(x => x.k === b.dataset.mod);
    if (!modReady(m)) { toast(`« ${m.label} » arrive bientôt dans l’app`); return; }
    modUsed(m.k);
    const phone = matchMedia('(max-width: 1023px)').matches;
    const NEW = { observation: () => newObservationSheet(), inspection: () => { location.hash = cloud.can('audit') ? '#/start' : '#/audits'; }, incident: () => newIncident(), action: () => newActionSheet(),
      communication: () => newEvent(), permit: () => newPermit(), rams: () => newRams(), equipment: () => newEquip(), hazard: () => newRegItem('chemical') };
    if (phone && NEW[m.k]) NEW[m.k](); else if (m.run) m.run(); else location.hash = m.href;
  });
}
/** Accueil téléphone : l'essentiel en un coup d'œil (3 chiffres touchables) */
function glance(acts, avgPct) {
  const L = myLists(acts);
  const sc = avgPct === null ? null : Math.round(avgPct * 100);
  const third = teamOn()
    ? `<a href="#/" data-jump="approve" class="${L.approve.length ? 'is-due' : ''}"><b>${L.approve.length}</b><span>À approuver</span></a>`
    : `<a href="#/stats"><b style="${sc === null ? '' : `color:${rating(avgPct).color}`}">${sc === null ? '—' : sc + '<small>%</small>'}</b><span>Score 30 j</span></a>`;
  return `<div class="glance">
    <a href="#/" data-jump="todo"><b>${L.todo.length}</b><span>À faire</span></a>
    <a href="#/" data-jump="late" class="${L.late.length ? 'is-late' : 'is-ok'}"><b>${L.late.length}</b><span>En retard</span></a>
    ${third}</div>`;
}
/** Accueil — « Mes éléments à faire, vérifier ou suivre » (façon Oasis) : cartes sur téléphone, tableau sur PC */
let itemsTab = 'todo';
const actId = a => 'ACT-' + String(a.id).replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase();
function itemsTable(list, subs, prof) {
  const who = a => esc(prof[a.owner]?.name || personFull(a.owner, a.owner === cloud.uid() ? (cloud.myName() || 'Moi') : '—'));
  const resp = a => teamOn() && a.assignee ? esc(personFull(a.assignee)) : esc(a.responsibility || '');
  // v5.19 : une colonne entièrement vide n'est pas affichée
  const anySub = list.some(a => subs[a.subId]), anyResp = list.some(a => (teamOn() && a.assignee) || a.responsibility);
  const projName = a => esc(PROJECT && (a.projectId || DEFAULT_PROJECT) === PROJECT.id ? (PROJECT.code || PROJECT.name) : '—');
  return `<div class="card items-table-wrap"><table class="items-table"><thead><tr><th>ID</th><th>Ce qui doit être fait</th><th>Priorité</th><th>Date cible</th>${anySub ? '<th>Entreprise</th>' : ''}${anyResp ? `<th>${teamOn() ? 'Assignée à' : 'Responsable'}</th>` : ''}${teamOn() ? '<th>Vérificateur</th>' : ''}<th>Initiateur</th><th>Projet</th><th>Enregistrement lié</th></tr></thead><tbody>
    ${list.map(a => `<tr data-href="#/action/${a.id}" tabindex="0"><td><a href="#/action/${a.id}">${actId(a)}</a>${a.status === 'To verify' ? '<br><span class="tv-tag">À vérifier</span>' : ''}</td>
      <td class="it-what"><b>${esc(a.corrective || a.observation || 'À compléter')}</b>${a.corrective && a.observation ? `<small>${esc(a.observation)}</small>` : ''}</td>
      <td><span class="prio-txt p-${a.priority}">${prioIc(a.priority)}<span>${PRIO_FR[a.priority] || a.priority}</span></span></td>
      <td class="it-due">${a.dueDate ? dateFR(a.dueDate) : ''}${isLate(a) ? `<br>${dueChip(a)}` : ''}</td>
      ${anySub ? `<td>${subs[a.subId] ? subChip(subs[a.subId]) : ''}</td>` : ''}
      ${anyResp ? `<td>${resp(a)}</td>` : ''}${teamOn() ? `<td>${a.verifier ? esc(personFull(a.verifier)) : '<span class="muted">Admin HSE</span>'}</td>` : ''}<td>${who(a)}</td><td>${projName(a)}</td>
      <td>${a.inspectionId ? `<a href="#/insp/${a.inspectionId}">${esc(a.inspectionRef || 'Audit')}</a>` : a.obsId ? `<a href="#/obs/${a.obsId}">Observation</a>` : a.incidentId ? `<a href="#/incident/${a.incidentId}">${esc(a.incidentRef || 'Incident')}</a>` : ''}</td></tr>`).join('')
      || `<tr><td colspan="10" class="it-empty">Aucun élément</td></tr>`}</tbody></table></div>`;
}
function myItems(acts, subs, prof = {}) {
  const L = myLists(acts);
  const tabs = teamOn()
    ? [['todo', 'Mes éléments à faire', 'À faire', L.todo], ['approve', 'À approuver par moi', 'À approuver', L.approve], ['assigned', 'Assignés par moi', 'Assignés par moi', L.assigned], ['late', 'En retard', 'En retard', L.late]]
    : [['todo', 'Mes actions à faire', 'À faire', L.todo], ['late', 'Actions en retard', 'En retard', L.late]];
  const cur = tabs.find(t => t[0] === itemsTab) || tabs[0];
  const empty = { todo: 'Rien à faire pour l’instant', late: 'Aucun élément en retard', approve: 'Rien à approuver', assigned: 'Vous n’avez rien assigné à quelqu’un d’autre' }[cur[0]];
  const more = k => `#/actions${k === 'late' ? '?late=1' : k === 'todo' ? '' : '?mine=' + k}`;
  const pcTabs = tabs.filter(t => teamOn() ? t[0] !== 'late' : true);
  return `<div id="my-items"><h2 class="items-title">Mes éléments</h2>
    <div class="seg items-seg ${tabs.length > 2 ? 'four' : ''}" role="tablist">${tabs.map(([k, , l, list]) => `<button type="button" role="tab" aria-selected="${k === cur[0]}" class="${k === cur[0] ? 'on' : ''} ${k === 'late' && list.length ? 'is-late' : ''} ${k === 'approve' && list.length ? 'is-due' : ''}" data-items="${k}">${l}<b>${list.length}</b></button>`).join('')}</div>
    <div class="items-cards">${cur[3].slice(0, 6).map(a => actionCard(a, subs)).join('') || `<div class="empty">${empty}</div>`}
    ${cur[3].length > 6 ? `<a class="btn block" href="${more(cur[0])}">Voir les ${cur[3].length}</a>` : ''}</div>
    <div class="items-pc ${pcTabs.length > 2 ? 'three' : ''}">${pcTabs.map(([k, title, , list]) => `<div class="items-col"><div class="section-head items-head ${(k === 'late' || k === 'approve') && list.length ? 'late' : ''}"><span>${title.toUpperCase()}</span><span class="row" style="gap:12px"><span class="muted small">${list.length}</span><a class="small" href="${more(k)}">Tout voir</a></span></div>${itemsTable(list.slice(0, 8), subs, prof)}</div>`).join('')}</div></div>`;
}
function bindItems(acts, subs, prof) {
  view.querySelectorAll('[data-items]').forEach(b => b.onclick = () => {
    itemsTab = b.dataset.items;
    view.querySelector('#my-items').outerHTML = myItems(acts, subs, prof);
    bindItems(acts, subs, prof);
  });
  view.querySelectorAll('.items-table tr[data-href]').forEach(tr => {
    tr.onclick = e => { if (!e.target.closest('a')) location.hash = tr.dataset.href; };
    tr.onkeydown = e => { if (e.key === 'Enter') location.hash = tr.dataset.href; };
  });
}
/** Nouvelle action libre (hors audit) : on choisit l'entreprise concernée, ou aucune */
async function newActionSheet() {
  const { subList } = await maps();
  const active = subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name));
  openSheet(`<h3>Nouvelle action</h3><p class="muted">Quelle entreprise est concernée ?</p>
    <div class="sub-pick">${active.map(s => `<button data-s="${s.id}"><span class="dot" style="background:${esc(s.color)};width:26px;height:26px"></span>${esc(s.name)}</button>`).join('')}
    <button data-s=""><span class="dot" style="background:var(--muted);width:26px;height:26px"></span>Aucune entreprise</button></div>
    <button class="btn block" data-close style="margin-top:10px">Annuler</button>`,
    (el, close) => el.addEventListener('click', async e => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      close();
      const a = markFresh(await createAction(null, { subId: b.dataset.s || null }));
      location.hash = '#/action/' + a.id;
    }));
}
/** Email prêt à envoyer vers le contact du projet (Aide ou Amélioration) */
/** Adresse du contact HSE (Ahmed) : celle du projet, sinon celle réglée sur un autre projet */
async function helpTo() {
  const own = (PROJECT?.helpEmail || '').trim();
  if (own) return own;
  return ((await db.all('projects')).find(p => !p.archived && (p.helpEmail || '').trim())?.helpEmail || '').trim();
}
/** Aide = email direct au contact HSE ; « idée » = proposition d'amélioration */
async function helpMail(kind) {
  const to = await helpTo();
  if (!to) { helpSheet(); return; }
  const who = cloud.enabled ? (cloud.myName() || '') : '';
  const ctx = `\n\n—\n${BRAND.name} v${APP_VERSION} · ${PROJECT?.name || ''}${who ? ' · ' + who : ''}`;
  const [subject, body] = kind === 'idea'
    ? [`${BRAND.name} — idée d’amélioration`, 'Bonjour,\n\nÉcran concerné :\nMon idée :\nPourquoi ce serait utile :\n' + ctx]
    : [`${BRAND.name} — demande d’aide`, 'Bonjour,\n\nMon problème :\n' + ctx];
  location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
/** v4.95 : nouveautés affichées dans l'Aide (les 3 dernières versions, en mots simples) */
const CHANGELOG = [
  ['5.23', 'Décembre 2026', ['À faire sur téléphone : une seule liste rangée par urgence, avec des filtres par sujet.', 'Accueil sur téléphone : le nombre de choses à faire et les plus urgentes en premier, bouton « Signaler une observation » sous le pouce.', 'Barre du bas plus nette : onglet actif marqué d’un trait ambre.', 'Accueil sur PC : les raccourcis de création reviennent tout en haut de la page, avec leur icône illustrée.', 'Accueil sur téléphone : le gros bouton jaune « Signaler une observation » est retiré (doublon de la tuile Observation, il cachait le contenu) ; lignes « À faire » plus nettes.']],
  ['5.21', 'Décembre 2026', ['Plan : la photo est légèrement adoucie pour que les pastilles ressortent.', 'Équipement : « Demandes » rejoint les onglets, au lieu d’un bouton isolé.', 'Incident grave : carte cerclée de rouge, comme les actions en retard.', 'Fiche d’incident : « Annuler » devient discret, « Valider » reste le seul bouton principal.', 'Titres en français : Plans de levage, Base documentaire, Indicateurs HSE.', 'Nouveau permis : le nom français en premier.', 'RAMS : barre « Encore N champs » et bouton d’envoi sous le pouce, comme le permis.', 'Accueil sur PC : raccourcis de création avec pastille de couleur par module et une ligne d’explication.']],
  ['5.20', 'Décembre 2026', ['Tableau des actions sur PC : les colonnes vides ne s’affichent plus.', 'Accueil : toutes les tuiles ont la même hauteur.', 'Plan sur téléphone : un fondu au bord montre que les filtres défilent.']],
  ['5.19', 'Décembre 2026', ['Nouveau style : cartes plus nettes posées sur le fond, et le bandeau bleu marine qui passe sous une feuille arrondie sur téléphone.', 'Retard beaucoup plus visible (pastille rouge pleine avec horloge, carte cerclée) ; la priorité se lit par un chevron et un mot, pas seulement par la couleur.', 'Un seul style d’onglets dans toute l’app ; un seul bouton principal sur la fiche action.', 'Accueil sur PC : les chiffres du jour et les éléments à traiter d’abord, les raccourcis de création ensuite, plus discrets.', 'Plan sur PC : chaque ligne de la liste commence par ce qui a été constaté.', 'Nettoyage : plus de « — » ni de « Action libre » sur les cartes.']],
  ['5.18', 'Décembre 2026', ['Accueil sur téléphone pour les comptes de terrain (ouvrier, chef d’équipe, visiteur, sous-traitant) : les 4 gestes qu’ils utilisent le plus en grand, le reste derrière « Tous les modules ». Le HSE, les admins et les spécialistes gardent la grille complète.', 'Observation en trois gestes : 1 photo, 2 type, 3 lieu ; la description et l’entreprise deviennent facultatives. Le bouton final devient « Envoyer ».', 'Bandeau de levage : « Zone » n’est plus écrit deux fois.']],
  ['5.17', 'Décembre 2026', ['Code à 4 chiffres pour rouvrir l’app sur téléphone, en plus de Face ID (le code sert aussi si Face ID ne reconnaît pas). Gardé seulement sur le téléphone ; 5 erreurs = reconnexion avec le mot de passe.', 'Comptes sans e-mail : mot de passe plus simple (8 caractères avec un chiffre et une lettre).', 'Après la connexion sur téléphone, l’app propose une fois de choisir un code.']],
  ['5.16', 'Décembre 2026', ['Accès en lot : depuis le personnel d’une entreprise, l’admin crée les accès de plusieurs personnes d’un coup et imprime une planche A4 de cartes QR (nom, identifiant, mode d’emploi en français, anglais et néerlandais) à remettre à l’accueil sécurité.', 'Une personne qui a créé son compte n’est plus comptée deux fois dans l’équipe du chantier.', 'Bouton « Vérifier les mises à jour » dans Réglages.', 'Nouveau sous-titre sur l’écran de connexion.']],
  ['5.15', 'Décembre 2026', ['Accès sans e-mail : l’admin crée la personne, l’app lui donne un identifiant (ex. jan.peeters.4821) et affiche un QR code. La personne le scanne avec son téléphone et choisit seulement son mot de passe.', 'Connexion avec e-mail ou identifiant.', 'Personnel des entreprises : import d’une liste Excel (noms, fonctions, badges, accueil sécurité, dates de validité des formations), avec un modèle à remplir et un aperçu avant d’importer. Rien n’est effacé, pas de doublon.']],
  ['5.14', 'Décembre 2026', ['Admin de chantier : un créateur peut nommer un admin limité à certains chantiers. Il y gère l’équipe, les accès, les absences, les réglages et les validations, sans voir les autres chantiers.', 'Alerte quand un chantier n’a pas d’admin, ou quand son admin est absent.']],
  ['5.13', 'Décembre 2026', ['Absences : notez qui est absent et qui le remplace ; ses approbations et actions en attente peuvent lui être transférées en un geste.', 'Départ d’une personne : avant de bloquer son compte, l’application liste ce qu’elle avait en cours et propose de le confier à quelqu’un.', 'Une même personne peut avoir une fonction différente selon le chantier.', 'Astreinte de la semaine : nom et téléphone affichés dans l’écran Aide.', 'Historique des réglages du chantier avec retour en arrière, dossier complet du chantier en Excel, clôture guidée avec durée de conservation des données.', 'Personnel des entreprises : chantiers où chacun travaille et date de l’accueil sécurité.', 'Alerte s’il n’y a qu’un seul créateur.']],
  ['5.12', 'Décembre 2026', ['Sur ordinateur, le menu de gauche se replie en icônes et s’ouvre au survol : plus de place pour le contenu. Le bouton en haut du menu le garde ouvert']],
  ['5.11', 'Décembre 2026', ['Plus rien ne dépasse sous la barre du bas', 'Mode sombre : accueil plus net, priorités aux mêmes couleurs qu’en clair']],
  ['5.10', 'Décembre 2026', ['Équipe du projet rangée par famille : direction, sécurité, terrain, client et extérieurs', 'Nouvelles fonctions : chef d’équipe, ouvrier, grutier, opérateur d’engins, élingueur, magasinier, secouriste, conducteur de travaux, conseiller en prévention, coordinateur sécurité-santé, visiteur', 'Le terrain se compte en chiffres, personnel des entreprises sans compte compris']],
  ['5.9', 'Décembre 2026', ['Défilement plus fluide sur iPhone', 'Plan rapide même avec des milliers d’éléments', 'Cinq langues de plus pour le terrain : espagnol, italien, bulgare, ukrainien et arabe (écran de droite à gauche)']],
  ['5.8', 'Décembre 2026', ['Barre du bas flottante : la pastille glisse d’un onglet à l’autre', 'Quatre nouvelles langues pour les écrans du terrain : portugais, polonais, roumain et turc (le reste s’affiche en anglais)']],
  ['5.7', 'Décembre 2026', ['Taille du texte au choix dans Réglages : normale, grande ou très grande', 'Prête pour les gros chantiers : actions, équipements et communications s’affichent par 50, même avec des milliers de fiches', 'Équipe : recherche par nom, fonction ou entreprise, affichage par 50', 'Sur ordinateur, le bouton « Nouveau » du bandeau passe en blanc']],
  ['5.6', 'Décembre 2026', ['Listes plus lisibles sur téléphone : le bouton « Nouveau » flotte en bas à droite, les filtres tiennent sur une ligne', 'Écrans vides utiles : chaque module explique à quoi il sert et propose de commencer', 'Sous-traitants : chiffres clés en tête et outils rangés', 'Sur ordinateur : fond clair partout, bandeau du haut moins haut, menu de gauche complet', 'Réglages : un seul profil, deux colonnes sur grand écran', 'Textes un peu plus grands : plus aucun texte sous 12 points']],
  ['5.5', 'Décembre 2026', ['Espace créateur repensé : chiffres clés, ce qui demande une action, état de l’app', 'Réglages rangés par rubrique, avec votre profil en tête', 'Menu de gauche plus lisible sur ordinateur']],
  ['5.4', 'Décembre 2026', ['Double authentification : code à 6 chiffres, obligatoire sur ordinateur', 'Verrou Face ID à l’ouverture de l’app sur téléphone (Réglages)', 'Mot de passe oublié : un créateur peut aussi dépanner un administrateur', 'Retirer la double authentification d’une personne qui a perdu son téléphone']],
  ['5.2', 'Décembre 2026', ['Permis et levage : le bouton d’envoi reste sous le pouce', 'Longues listes affichées par 50, avec un bouton pour voir la suite', 'Le nom de l’entreprise générale se règle dans la configuration du projet']],
  ['5.1', 'Décembre 2026', ['L’écran reste allumé pendant un audit', 'Texte enregistré au moins toutes les 1,5 seconde, même en tapant sans pause', 'Filtres du plan plus faciles à toucher']],
  ['5.0', 'Décembre 2026', ['Android : petite vibration quand une fiche est enregistrée, et raccourcis en appuyant longtemps sur l’icône', 'Réglages : rubrique « Informations légales » (confidentialité, mentions légales, conditions, licences)', 'Confidentialité : le suivi des pannes et l’assistant IA y sont maintenant décrits', 'Produit dangereux : bouton « Enregistrer » sous le pouce, plus de fiche vide après une tuile touchée par erreur']],
  ['4.99', 'Décembre 2026', ['Incident : le bouton « Déclarer » reste sous le pouce', 'Anglais et néerlandais : accueil, aide et messages récents traduits']],
  ['4.98', 'Décembre 2026', ['Une fiche ouverte par erreur ne laisse plus de brouillon vide', 'Action corrective : bouton « Enregistrer » sous le pouce', 'Textes plus lisibles en plein soleil (barre du bas, étiquettes)', 'L’onglet du bas s’appelle « Accueil »']],
  ['4.97', 'Décembre 2026', ['Ouverture un peu plus rapide au premier lancement', 'Observation : bouton « Terminé » toujours sous le pouce', 'Bouton d’accueil plus facile à toucher en haut de l’écran']],
  ['4.96', 'Décembre 2026', ['Un levage prévu aujourd’hui ou demain s’affiche sur l’accueil de toute l’équipe', 'Rappel le matin aux personnes concernées par le levage']],
  ['4.95', 'Décembre 2026', ['Onglet Aide : urgence, guides pas à pas, nouveautés', 'Proposer une idée ou signaler un problème, avec suivi de la réponse']],
  ['4.94', 'Décembre 2026', ['Circuits de validation réglables par projet', 'Accès réglables pour Sous-traitants, Metrics, Pilotage et Knowledge base']],
  ['4.93', 'Décembre 2026', ['Fonctions, hiérarchie, couleurs et noms des modules propres à chaque projet', 'Aperçu de l’app comme une autre fonction']],
];
const FB_ST = { new: ['Reçu', '#5B6B7F'], kept: ['Retenu', '#1E4E9C'], doing: ['En cours', '#B45309'], done: ['Livré', '#1F8A4C'], no: ['Écarté', '#6B7280'] };
const fbChip = st => `<span class="fb-st" style="--c:${(FB_ST[st] || FB_ST.new)[1]}">${(FB_ST[st] || FB_ST.new)[0]}</span>`;
let lastScreen = '';
/** Guides pas à pas, montrés seulement à ceux qui ont le droit de faire l'action */
function helpGuides() {
  const me = DIR[cloud.uid()] || {}, can = p => !cloud.enabled || cloud.canEdit(p), off = k => modOff(k);
  const approver = teamOn() && ['permit', 'rams', 'lift'].some(k => flowIds(k).some(id => id === me.job || (id === '@client' && CLIENT_JOBS.includes(me.job)) || (id === '@lift' && (PROJECT?.liftDirectors || []).includes(cloud.uid()))));
  return [
    [can('obs') && !off('observation'), 'eye', `Signaler ce que je vois (${modName('observation', 'Observation')})`, ['Sur l’accueil, touchez la tuile.', 'Choisissez le type : acte dangereux, condition dangereuse ou bonne pratique.', 'Prenez une photo et touchez la zone sur le plan.', 'Envoyez : la fiche part au HSE du chantier.']],
    [can('permit') && !off('permit'), 'permit', 'Demander un permis de travail', ['Ouvrez Permis puis « Nouveau ».', 'Choisissez le type de permis et la RAMS approuvée qui couvre le travail.', 'Indiquez la zone, les dates et les personnes.', 'Envoyez pour approbation : vous voyez à chaque instant chez qui il se trouve.']],
    [approver, 'check', 'Approuver ou refuser une demande', ['Les demandes qui vous attendent sont sur l’accueil, dans « À faire ».', 'Ouvrez la fiche et relisez-la.', 'Touchez Approuver, ou Refuser en écrivant la raison.', 'La personne voit tout de suite votre réponse.']],
    [can('incident') && !off('incident'), 'siren', 'Déclarer un incident', ['Mettez d’abord les personnes en sécurité et prévenez les secours si besoin.', 'Ouvrez Incident puis « Nouveau ».', 'Décrivez ce qui s’est passé, où et quand. Une photo aide beaucoup.', 'Envoyez : le HSE valide et lance l’enquête.']],
    [can('actions') && !off('action'), 'action', 'Traiter une action qu’on m’a donnée', ['Vos actions sont dans « À faire », les plus urgentes en premier.', 'Ouvrez l’action, corrigez sur le terrain, prenez une photo.', 'Passez-la à « Fait » : la personne qui vérifie est prévenue.']],
    [true, 'download', 'Installer l’app sur mon téléphone', ['iPhone : ouvrez le lien dans Safari, touchez Partager puis « Sur l’écran d’accueil ».', 'Android : ouvrez le lien dans Chrome, puis « Installer l’application ».', 'L’icône apparaît comme une vraie app.']],
    [true, 'check', 'Travailler sans réseau', ['Tout ce que vous saisissez est gardé sur le téléphone.', 'Dès que le réseau revient, l’envoi se fait tout seul.', 'Le petit compteur « en attente d’envoi » vous dit ce qui reste à partir.']],
  ].filter(g => g[0]);
}
/** Formulaire « idée ou problème » : part chez les créateurs de l'app, avec la version et l'écran d'où l'on vient */
function feedbackSheet(done) {
  openSheet(`<h3>Aidez-nous à améliorer l’app</h3>
    <div class="seg type-seg" id="fb-type"><button type="button" class="on" data-t="idea">Une idée<small>ce qui serait utile</small></button><button type="button" data-t="bug">Un problème<small>quelque chose ne marche pas</small></button></div>
    <label class="f" for="fb-text">Dites-le avec vos mots</label>
    <textarea class="in" id="fb-text" rows="4" maxlength="800" placeholder="ex. Sur la fiche permis, j’aimerais voir le nom du sous-traitant en haut."></textarea>
    <p class="muted small" style="margin:8px 0 0">Nous joignons la version de l’app et l’écran où vous étiez, rien d’autre.</p>
    <div style="display:grid;gap:10px;margin-top:14px"><button class="btn primary block" id="fb-ok">Envoyer</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
    let type = 'idea';
    el.querySelector('#fb-type').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; type = b.dataset.t; el.querySelectorAll('#fb-type button').forEach(x => x.classList.toggle('on', x === b)); };
    el.querySelector('#fb-ok').onclick = async () => {
      const text = el.querySelector('#fb-text').value.trim();
      if (text.length < 8) { toast('Écrivez au moins une phrase'); return; }
      await db.put('feedback', { type, text, status: 'new', projectId: PROJECT?.id || null, owner: cloud.uid() || null, authorName: cloud.enabled ? cloud.myName() : '', at: new Date().toISOString(),
        ctx: { v: APP_VERSION, screen: lastScreen || '/', device: matchMedia('(min-width: 1024px)').matches ? 'PC' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android' : 'Téléphone' } });
      close(); toast('Merci : votre message est parti chez les créateurs de l’app', 3500); done?.();
    };
  });
}
/** v4.95 : onglet Aide — urgence du chantier, guides, contact HSE, idées et problèmes, nouveautés */
async function vHelp() {
  view.className = 'v-help';
  setTop({ title: 'Aide', sub: PROJECT?.name || '', back: '#/' });
  const em = (PROJECT?.emergency || []).filter(x => x && x.n), mine = (await db.all('feedback')).filter(f => !f.deleted && (!cloud.enabled || f.owner === cloud.uid())).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  const to = await helpTo(), guides = helpGuides();
  view.innerHTML = `
    <section class="card sos"><div class="sos-h">${ic('siren', 22)}<b>En cas d’urgence</b></div>
      <div class="sos-n"><a class="sos-call main" href="tel:112"><b>112</b><span>Secours</span></a>${PROJECT?.onCallPhone ? `<a class="sos-call oncall" href="tel:${esc(String(PROJECT.onCallPhone).replace(/[^+\d]/g, ''))}"><b>${esc(PROJECT.onCallPhone)}</b><span>Astreinte${PROJECT.onCallName ? ' · ' + esc(PROJECT.onCallName) : ''}</span></a>` : ''}${em.map(x => `<a class="sos-call" href="tel:${esc(String(x.n).replace(/[^+\d]/g, ''))}"><b>${esc(x.n)}</b><span>${esc(x.l || 'Chantier')}</span></a>`).join('')}</div>
      ${PROJECT?.assembly ? `<p class="sos-p">${ic('pin', 16)} Point de rassemblement : <b>${esc(PROJECT.assembly)}</b></p>` : ''}
      ${!em.length && !PROJECT?.assembly && cloud.isAdmin() ? `<p class="sos-p muted">Ajoutez les numéros du chantier et le point de rassemblement dans <a href="#/project/${esc(PROJECT?.id || '')}">la configuration du projet</a>.</p>` : ''}</section>
    <div class="section-head"><span>Comment faire</span></div>
    <div class="card guides">${guides.map(([, icon, t, steps]) => `<details><summary><span class="set-ic">${ic(icon, 18)}</span><b>${esc(t)}</b>${ic('chevron', 18)}</summary><ol>${steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></details>`).join('')}</div>
    <div class="section-head"><span>Une question sur le chantier</span></div>
    <button type="button" class="st-tool" id="h-mail"><span class="set-ic">${ic('mail', 20)}</span><span class="grow"><b>Écrire au HSE du chantier</b><small>${to ? esc(to) : 'Aucun contact HSE réglé pour ce projet'}</small></span>${ic('chevron', 18)}</button>
    <div class="section-head"><span>Améliorer l’app</span></div>
    <button type="button" class="st-tool" id="h-fb"><span class="set-ic">${ic('bulb', 20)}</span><span class="grow"><b>Proposer une idée ou signaler un problème</b><small>Lu par les créateurs de l’app. Vous verrez leur réponse ici.</small></span>${ic('chevron', 18)}</button>
    ${mine.length ? `<div class="card fb-mine">${mine.slice(0, 6).map(f => `<div class="fb-row"><div class="fb-top">${fbChip(f.status)}<small>${dateFR((f.at || '').slice(0, 10))}</small></div><p>${esc(f.text)}</p>${f.reply ? `<p class="fb-reply"><b>Réponse :</b> ${esc(f.reply)}</p>` : ''}</div>`).join('')}</div>` : ''}
    <div class="section-head"><span>Nouveautés</span><span class="muted small">Version ${APP_VERSION}</span></div>
    <div class="card news">${CHANGELOG.slice(0, 3).map(([v, d, lines]) => `<div class="nw"><b>Version ${v}</b><small>${d}</small><ul>${lines.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('')}</div>`;
  $('#h-mail').onclick = () => helpMail('help');
  $('#h-fb').onclick = () => feedbackSheet(() => render());
}
/** v4.95 : boîte des retours (créateurs) — chaque idée ou problème reçoit un statut et une réponse que l'auteur voit dans son Aide */
async function vFeedback(q) {
  if (!cloud.isOwner()) return vNotFound();
  view.className = 'v-studio';
  setTop({ title: 'Retours et idées', sub: 'Amélioration continue', back: '#/studio' });
  await loadDir();
  const all = (await db.all('feedback')).filter(f => !f.deleted).sort((a, b) => (b.at || '').localeCompare(a.at || '')), cur = q?.get?.('s') || 'open';
  const sets = { open: f => ['new', 'kept', 'doing'].includes(f.status || 'new'), done: f => f.status === 'done', no: f => f.status === 'no' };
  const list = all.filter(sets[cur] || sets.open), n = k => all.filter(sets[k]).length;
  view.innerHTML = `
    <div class="st-lead"><p>Chaque remarque de l’équipe arrive ici. Donnez-lui un statut et une réponse courte : la personne la voit dans son onglet Aide. Ce qui est « Livré » part chez tout le monde à la prochaine version.</p></div>
    <div class="seg fb-tabs" role="tablist">${[['open', 'À traiter'], ['done', 'Livré'], ['no', 'Écarté']].map(([k, l]) => `<a role="tab" class="${cur === k ? 'on' : ''}" href="#/feedback?s=${k}">${l} <small>${n(k)}</small></a>`).join('')}</div>
    ${list.map(f => `<article class="card fb-card" data-fb="${esc(f.id)}">
      <div class="fb-top"><span class="fb-type ${f.type === 'bug' ? 'bug' : ''}">${ic(f.type === 'bug' ? 'alert' : 'bulb', 16)} ${f.type === 'bug' ? 'Problème' : 'Idée'}</span>
        <small>${esc([personFull(f.owner, f.authorName || 'Quelqu’un'), dateFR((f.at || '').slice(0, 10)), f.ctx?.v ? 'v' + f.ctx.v : '', f.ctx?.device, f.ctx?.screen].filter(Boolean).join(' · '))}</small></div>
      <p class="fb-text">${esc(f.text)}</p>
      <div class="fb-sts" role="radiogroup" aria-label="Statut">${Object.entries(FB_ST).map(([k, [l, c]]) => `<button type="button" role="radio" aria-checked="${(f.status || 'new') === k}" class="${(f.status || 'new') === k ? 'on' : ''}" data-st="${k}" style="--c:${c}">${l}</button>`).join('')}</div>
      <label class="f" for="rp-${esc(f.id)}">Réponse à la personne</label>
      <textarea class="in" id="rp-${esc(f.id)}" rows="2" maxlength="400" data-rp placeholder="ex. Bonne idée, ce sera dans la prochaine version.">${esc(f.reply || '')}</textarea>
    </article>`).join('') || `<div class="card empty-state">${ic('check', 28)}<b>${cur === 'open' ? 'Aucun retour à traiter' : 'Rien ici pour le moment'}</b><span class="muted">Les idées et les problèmes signalés depuis l’onglet Aide arrivent ici.</span></div>`}`;
  const of = el => all.find(f => f.id === el.closest('[data-fb]')?.dataset.fb);
  view.addEventListener('click', async e => { const b = e.target.closest('[data-st]'); if (!b) return; const f = of(b); if (!f) return;
    f.status = b.dataset.st; f.handledBy = cloud.uid() || null; f.handledAt = new Date().toISOString(); await db.put('feedback', f);
    b.parentElement.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); }); toast(`Statut : ${FB_ST[f.status][0]}`); });
  const saveReply = debounce(async el => { const f = of(el); if (!f) return; f.reply = el.value.trim(); await db.put('feedback', f); }, 600);
  view.addEventListener('input', e => { if (e.target.matches('[data-rp]')) saveReply(e.target); });
}
/** Aide : contacter l'admin HSE, proposer une amélioration, barème */
async function helpSheet() {
  const to = await helpTo();
  const who = cloud.enabled ? (cloud.myName() || '') : '';
  const mail = (subject, body) => `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const ctx = `\n\n—\n${BRAND.name} v${APP_VERSION} · ${PROJECT?.name || ''}${who ? ' · ' + who : ''}`;
  openSheet(`<h3>Aide</h3>
    ${to ? `<a class="help-row" href="${mail(`${BRAND.name} — demande d’aide`, 'Bonjour,\n\nMon problème :\n' + ctx)}">
      <span class="help-ic" style="--mc:#1565C0">${ic('mail', 22)}</span><span class="grow"><b>Contacter l’admin HSE</b><small>Un problème, une question : un email s’ouvre, prêt à envoyer.</small></span>${ic('chevron', 18)}</a>
    <a class="help-row" href="${mail(`${BRAND.name} — idée d’amélioration`, 'Bonjour,\n\nÉcran concerné :\nMon idée :\nPourquoi ce serait utile :\n' + ctx)}">
      <span class="help-ic" style="--mc:#B45309">${ic('bulb', 22)}</span><span class="grow"><b>Proposer une amélioration</b><small>Une idée pour rendre l’app plus pratique sur chantier.</small></span>${ic('chevron', 18)}</a>`
    : `<p class="muted">L’adresse du contact HSE n’est pas encore réglée.${cloud.isAdmin() ? '' : ' Demandez à l’administrateur HSE de l’ajouter.'}</p>${cloud.isAdmin() && PROJECT ? `<a class="btn primary block" href="#/project/${esc(PROJECT.id)}" data-close>${ic('mail')} Régler l’adresse du contact</a>` : ''}`}
    <button type="button" class="help-row" data-scale><span class="help-ic" style="--mc:#0B2D5B">${ic('help', 22)}</span><span class="grow"><b>Barème de notation</b><small>Ce que signifient les notes 0 à 5 et N/A.</small></span>${ic('chevron', 18)}</button>
    <p class="muted small" style="text-align:center;margin:12px 0 4px">${esc(BRAND.name)} · version ${APP_VERSION}</p>
    <button class="btn block" data-close>Fermer</button>`, (el, close) => {
    el.querySelector('[data-scale]').onclick = () => { close(); setTimeout(showScale, 250); };
  });
}
/** Pastille rouge sur l'onglet Actions : mes actions en retard */
async function lateBadge() {
  const me = cloud.enabled ? cloud.uid() : null;
  const n = (await db.all('actions')).filter(a => !a.deleted && isLate(a) && (!me || cloud.isAdmin() || (a.assignee ? a.assignee === me : (!a.owner || a.owner === me)))).length;
  document.querySelectorAll('#tabbar a[data-tab="actions"]').forEach(t => {
    let b = t.querySelector('.tab-badge');
    if (!n) { b?.remove(); t.removeAttribute('aria-label'); return; }
    if (!b) { b = document.createElement('i'); b.className = 'tab-badge'; b.setAttribute('aria-hidden', 'true'); t.appendChild(b); }
    b.textContent = n > 99 ? '99+' : n;
    t.setAttribute('aria-label', `Actions, ${n} en retard`);
  });
}
/** Admin : qui a audité cette semaine, et qui n'a rien envoyé depuis plus de 7 jours */
async function teamWeekCard() {
  const prof = await db.getMeta('profiles', {});
  const people = Object.entries(prof).filter(([, p]) => p.active !== false && (p.audit || p.role === 'admin'));
  if (!people.length) return '';
  const all = (await db.all('inspections')).filter(i => !i.deleted);
  const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const monday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = todayISO();
  const rows = people.map(([id, p]) => {
    const mine = all.filter(i => i.owner === id);
    const last = mine.reduce((m, i) => (i.date > m ? i.date : m), '');
    const days = last ? Math.round((new Date(today) - new Date(last)) / 864e5) : null;
    if (p.role === 'admin' && !mine.length) return null;   // un admin qui n'audite pas n'est pas « inactif »
    return { id, name: p.name || p.email, week: mine.filter(i => i.date >= monday).length, days, idle: days === null || days > 7 };
  }).filter(Boolean).sort((a, b) => b.week - a.week || (a.days ?? 1e9) - (b.days ?? 1e9));
  const ini = n => esc((n || '?').split(/[\s.@]+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase());
  const when = r => r.days === null ? 'aucun audit envoyé' : r.days === 0 ? 'dernier audit aujourd’hui' : r.days === 1 ? 'dernier audit hier' : `rien depuis ${r.days} jours`;
  if (!rows.length) return '';
  const nIdle = rows.filter(r => r.idle).length;
  return `<div class="section-head"><span>Équipe cette semaine</span>${nIdle ? `<span class="tw-warn">${nIdle} sans audit depuis 7 j</span>` : '<span class="muted small">tout le monde est actif</span>'}</div>
    <div class="card team-week" id="team-week">${rows.map(r => `<a class="tw-row" href="#/member/${esc(r.id)}">
      <span class="tw-av">${ini(r.name)}</span>
      <span class="grow"><b class="ellip">${esc(r.name)}</b><small class="${r.idle ? 'tw-idle' : 'muted'}">${when(r)}</small></span>
      <span class="tw-n"><b>${r.week}</b><small>audit${r.week > 1 ? 's' : ''}</small></span>${ic('chevron', 18)}</a>`).join('')}</div>`;
}
/** Bandeau des chiffres du chantier (pleine largeur) : score PRT, audits, actions, incidents, permis */
async function kpiStrip(month, avgPct, nLate, nOpen) {
  const inc = (await pAll('incidents')).filter(i => !i.deleted && !['closed', 'cancelled'].includes(i.stage)).length;
  const per = (await pAll('permits')).filter(p => !p.deleted && p.status === 'pending').length;
  const sc = avgPct === null ? null : Math.round(avgPct * 100);
  const K = [...(sc === null ? [] : [[cloud.isAdmin() ? '#/stats' : '#/audits', sc + ' %', 'Score PRT · 30 j', rating(avgPct).color]]),
    ['#/audits', month.length, 'Audits · 30 j'], ['#/actions', nOpen, 'Actions ouvertes'], ['#/actions?late=1', nLate, 'En retard', nLate ? '#C62828' : ''],
    ['#/incidents', inc, 'Incidents ouverts', inc ? '#C62828' : ''], ['#/permits', per, 'Permis à approuver']];
  return `<div class="section-head"><span>Le chantier en chiffres</span></div>
    <div class="kpi-strip">${K.map(([h, v, l, c]) => `<a href="${h}"><b style="${c ? 'color:' + c : ''}">${esc(String(v))}</b><span>${esc(l)}</span></a>`).join('')}</div>`;
}
function pulseCard(insps, month, avgPct, nLate, nOpen) {
  const DAY = 864e5, now = Date.now();
  const pctOf = i => overallScore(i.scores, i.bonus, i.penalty).pct;
  const avg = l => { const v = l.map(pctOf).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const from = d => new Date(now - d * DAY).toISOString().slice(0, 10);
  const prev = avg(insps.filter(i => i.date >= from(60) && i.date < from(30)));
  const delta = avgPct !== null && prev !== null ? Math.round((avgPct - prev) * 100) : null;
  const weeks = Array.from({ length: 8 }, (_, k) => avg(insps.filter(i => i.date >= from((8 - k) * 7) && i.date < from((7 - k) * 7))));
  const vals = weeks.filter(v => v !== null), mid = vals.length ? (Math.min(...vals) + Math.max(...vals)) / 2 : 0.75;
  const span = Math.max(0.12, vals.length ? Math.max(...vals) - Math.min(...vals) : 0) * 1.25;
  const pts = weeks.map((v, k) => v === null ? null : [k * (116 / 7) + 2, 24 - ((v - mid) / span) * 36]).filter(Boolean);
  const line = pts.map(p => p.map(n => n.toFixed(1)).join(',')).join(' ');
  const last = pts[pts.length - 1];
  const spark = pts.length > 1 ? `<svg class="pl-spark" viewBox="0 0 120 44" aria-hidden="true"><defs><linearGradient id="plg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFC20E" stop-opacity=".32"/><stop offset="1" stop-color="#FFC20E" stop-opacity="0"/></linearGradient></defs><polygon points="${pts[0][0].toFixed(1)},44 ${line} ${last[0].toFixed(1)},44" fill="url(#plg)"/><polyline points="${line}" class="pl-line"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.5" class="pl-dot"/></svg>` : '';
  const trend = delta === null ? '' : `<span class="pl-trend ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}">${delta === 0 ? 'Stable' : `${delta > 0 ? '▲ +' : '▼ '}${delta} pt${Math.abs(delta) > 1 ? 's' : ''}`}</span>`;
  return `<section class="pulse">
    <a class="pl-main" href="${cloud.isAdmin() ? '#/stats' : '#/audits'}">
      <span class="pl-top"><span>Score moyen du chantier · 30 jours</span>${trend}</span>
      <span class="pl-row"><b>${avgPct === null ? '—' : Math.round(avgPct * 100)}${avgPct === null ? '' : '<small> %</small>'}</b>${spark}</span>
    </a>
    <div class="pl-foot"><a href="#/audits"><b>${month.length}</b> audit${month.length > 1 ? 's' : ''}</a><a href="#/actions"><b>${nOpen}</b> action${nOpen > 1 ? 's' : ''} ouverte${nOpen > 1 ? 's' : ''}</a><a href="#/actions?late=1" class="${nLate ? 'late' : 'ok'}">${nLate ? `<b>${nLate}</b> en retard` : 'Rien en retard'}</a></div>
  </section>`;
}
/** prénom de la personne connectée (ou de l'inspecteur réglé), pour lui parler simplement */
async function firstName() {
  const raw = cloud.enabled ? cloud.myName() : (await getSettings()).inspector;
  const w = String(raw || '').split('@')[0].split(/[\s._-]+/).filter(Boolean)[0] || '';
  return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '';
}
async function vHome() {
  setTimeout(homePush, 300);

  const [{ subs, subList }, insps, acts, incsH, permsH] = await Promise.all([maps(), pAll('inspections'), pAll('actions'), pAll('incidents'), pAll('permits')]);
  const late = acts.filter(isLate).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const today = new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  // bandeau de tête (écran large) : projet, photo du chantier, chiffres clés
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const month = insps.filter(i => i.date >= since);
  const pcts = month.map(i => overallScore(i.scores, i.bonus, i.penalty).pct).filter(x => x !== null);
  const avgPct = pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;
  const openActs = acts.filter(a => a.status !== 'Closed').length;
  const notices = await homeNotices(insps.length);
  const resume = cloud.can('audit') ? await resumeCard(subs) : '';
  const fn = await firstName();
  const hello = new Date().getHours() >= 18 ? 'Bonsoir' : 'Bonjour';
  // v4.82 : sur PC le bandeau porte la salutation (le projet se change dans le menu de gauche)
  const pcW = matchMedia('(min-width: 1024px)').matches, today1 = today.charAt(0).toUpperCase() + today.slice(1);
  setTop(pcW ? { title: hello + (fn ? ' ' + fn : ''), sub: [today1, PROJECT?.name].filter(Boolean).join(' · '), actions: [{ icon: 'search', aria: 'Rechercher dans toute l’app', onClick: () => globalSearch() }, { icon: 'lifebuoy', aria: 'Aide', onClick: () => { location.hash = '#/help'; } }, { icon: 'me', aria: 'Mon compte et réglages', onClick: () => location.hash = '#/settings' }]  }
    : { title: PROJECT?.name || BRAND.name, sub: PROJECT?.site || 'Changer de projet', onTitle: projectSheet, actions: [{ icon: 'search', aria: 'Rechercher dans toute l’app', onClick: () => globalSearch() }, { icon: 'lifebuoy', aria: 'Aide', onClick: () => { location.hash = '#/help'; } }, { icon: 'me', aria: 'Mon compte et réglages', onClick: () => location.hash = '#/settings' }]  });
  const nActive = subList.filter(s => !s.archived).length;
  const teamAdmin = cloud.enabled && cloud.isAdmin();
  const prof = cloud.enabled ? await db.getMeta('profiles', {}) : {};
  const teamCard = teamAdmin ? await teamWeekCard() : '';
  const eqSt = (await pAll('equipment')).filter(e => !e.deleted && !e.bulk).map(eqNorm).map(eqState), eqDue = eqSt.filter(x => x === 'due' || x === 'overdue').length, eqLateN = eqSt.filter(x => x === 'overdue').length;
  view.classList.add('v-home');
  view.innerHTML = `
    ${cloud.enabled ? '<button class="sync-pill" id="sync-now" hidden></button>' : ''}
    <div class="greet-row"><section class="greet"><small>${esc(today.charAt(0).toUpperCase() + today.slice(1))}</small><h1>${hello}${fn ? ' ' + esc(fn) : ''}</h1></section></div>
    ${(() => { const incO = incsH.filter(i => !i.deleted && !['closed', 'cancelled', 'draft'].includes(i.stage)), grave = incO.filter(i => ['Major', 'Serious'].includes(i.severity)).length, permP = permsH.filter(p => !p.deleted && p.status === 'pending').length;
      const k = (href, n, l, warn) => `<a class="hk ${warn && n ? 'warn' : ''}" href="${href}"><b>${n}</b><span>${l}</span></a>`;
      return `<nav class="home-kpi" aria-label="Chantier en bref">${modOff('incident') ? '' : k('#/incidents', incO.length, grave ? `incident${incO.length > 1 ? 's' : ''} · ${grave} grave${grave > 1 ? 's' : ''}` : `incident${incO.length > 1 ? 's' : ''} ouvert${incO.length > 1 ? 's' : ''}`, grave)}${modOff('action') ? '' : k('#/actions', late.length, `action${late.length > 1 ? 's' : ''} en retard`, true)}${modOff('permit') ? '' : k('#/permits', permP, 'permis à approuver', false)}${eqDue && !modOff('equipment') ? `<a class="hk pc-block ${eqLateN ? 'warn' : ''}" href="#/equipment"><b>${eqDue}</b><span>équipement${eqDue > 1 ? 's' : ''} à contrôler${eqLateN ? ` · ${eqLateN} en retard` : ''}</span></a>` : ''}</nav>`; })()}
    <a class="lift-banner" id="lift-banner" href="#/map?view=lift" hidden></a>
    <a class="todo-banner" id="todo-banner" href="#/todo" hidden></a>
    ${notices}
    <section class="home-hero">
      <div class="hero-id">
        <img class="hero-logo" id="hero-logo" src="icons/icon-192.png" alt="">
        <div><span class="hero-kicker">${esc(today)}</span><h2>${esc(PROJECT?.name || 'Inspections HSE')}</h2><span class="hero-site">${esc([PROJECT?.site, 'Inspections HSE des entreprises'].filter(Boolean).join(' · '))}</span></div>
      </div>
      <div class="hero-kpis">
        <a href="#/audits"><b>${month.length}</b><span>audits · 30 jours</span></a>
        <a href="#/stats"><b style="color:${avgPct === null ? '#fff' : rating(avgPct).color}">${avgPct === null ? '—' : Math.round(avgPct * 100) + ' %'}</b><span>score moyen</span></a>
        <a href="#/actions"><b>${openActs}</b><span>actions ouvertes</span></a>
        <a href="#/actions?late=1" class="${late.length ? 'warn' : ''}"><b>${late.length}</b><span>en retard</span></a>
      </div>
      ${cloud.can('audit') ? `<a class="hero-cta" href="#/start">${ic('plus')} Nouvel audit</a>` : ''}
    </section>
    ${resume}
    ${registerGrid()}
    ${await homeInbox(acts, subs, prof)}
    <div id="home-push"></div>
    ${teamCard}
    ${cloud.can('audit') && !subList.some(s => !s.archived) ? noCompanyCard() : ''}`;
  // v4.96 : « un levage est prévu » — visible de tous sur l'accueil, aujourd'hui et demain
  if (!modOff('lifts')) pAll('lifts').then(all => {
    const el = document.getElementById('lift-banner'); if (!el) return;
    const d0 = todayISO(), d1 = new Date(Date.now() + 864e5).toLocaleDateString('sv-SE'), ok = l => !l.deleted && l.status === 'approved';
    const now = all.filter(l => ok(l) && liftActive(l, d0)), next = all.filter(l => ok(l) && l.startDate === d1);
    if (!now.length && !next.length) return;
    const list = now.length ? now : next, zones = [...new Set(list.map(l => l.zone).filter(Boolean))].slice(0, 3), mine = list.some(l => l.owner === cloud.uid() || (l.participants || []).includes(cloud.uid()) || (PROJECT?.liftDirectors || []).includes(cloud.uid()));
    el.classList.toggle('soon', !now.length);
    el.innerHTML = `<span class="lb-ic">${ic('crane', 20)}</span><span class="grow"><b>${list.length > 1 ? `${list.length} levages ` : 'Levage '}${now.length ? 'aujourd’hui' : 'demain'}</b><small>${esc([zones.length ? 'Zone ' + zones.map(z => String(z).replace(/^zone\s+/i, '')).join(', ') : '', mine ? 'vous êtes concerné' : 'restez hors de la zone de levage'].filter(Boolean).join(' · '))}</small></span>${ic('chevron', 18)}`;
    el.hidden = false;
  }).catch(() => {});
  // v4.94 : à l'ouverture de l'app seulement, les tuiles arrivent l'une après l'autre
  try { if (!sessionStorage.getItem('intro')) { sessionStorage.setItem('intro', '1'); view.classList.add('intro'); } } catch { /* stockage indisponible */ }
  if (teamAdmin && navigator.onLine) cloud.team().then(async () => {
    const html = await teamWeekCard(), box = view.querySelector('#team-week');
    if (!view.isConnected) return;
    if (box) box.previousElementSibling.outerHTML = '', box.outerHTML = html;
    else if (html) view.querySelector('.home-cols')?.insertAdjacentHTML('beforebegin', html);
  }).catch(() => {});
  // photo du chantier (plan) en fond du bandeau, logo du projet s'il existe
  (async () => {
    const plan = (await maps()).planList[0];
    const hero = view.querySelector('.home-hero');
    if (plan?.blobId && hero) hero.style.setProperty('--hero-img', `url("${await db.blobURL(plan.blobId)}")`);
    { const hl = $('#hero-logo'); if (hl) hl.src = BRAND.logo; }
  })();
  bindRegisterGrid(); setTodoBadge();
  $('#h-new')?.addEventListener('click', () => { const g = view.querySelector('.reg-grid'); g?.scrollIntoView({ behavior: 'smooth', block: 'center' }); g?.querySelector('button, a')?.focus({ preventScroll: true }); });
  view.querySelector('[data-help]')?.addEventListener('click', () => helpMail('help'));
  view.querySelector('[data-idea]')?.addEventListener('click', () => helpMail('idea'));
  bindItems(acts, subs, prof);
  view.querySelectorAll('[data-jump]').forEach(l => l.onclick = e => {
    e.preventDefault(); itemsTab = l.dataset.jump;
    view.querySelector('#my-items').outerHTML = myItems(acts, subs, prof); bindItems(acts, subs, prof);
    view.querySelector('#my-items').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  if ($('#kit-in')) $('#kit-in').onchange = e => restoreFile(e.target.files[0], true);
  bindNotices();
  $('#pick-comp')?.addEventListener('click', pickProjectCompanies);
  drawSync();
  $('#sync-now')?.addEventListener('click', () => cloud.sync());
}

/** Projet encore sans entreprise : on explique et on propose de les choisir tout de suite */
function noCompanyCard() {
  // app vierge sur le téléphone d'un nouvel HSE : le kit reçu est le chemin le plus simple → bouton principal
  const kit = !cloud.enabled;
  return `<div class="card empty-proj"><b>${kit ? 'Bienvenue dans Atlas' : `Aucune entreprise dans ${esc(PROJECT?.name || 'ce projet')}`}</b>
    ${kit ? `<p class="muted small">Vous avez reçu un fichier « kit de démarrage » (.json) ? Importez-le : projet, plan et entreprises seront prêts.</p>
    <label class="btn primary block">${ic('upload')} Importer le kit de démarrage<input type="file" accept="application/json,.json" class="hidden-input" id="kit-in"></label>` : ''}
    <p class="muted small" style="margin:${kit ? '14px' : '0'} 0 8px">${cloud.isAdmin() ? (kit ? 'Sinon, choisissez vous-même les entreprises qui travaillent sur ce projet.' : 'Choisissez dans l’annuaire les entreprises qui travaillent sur ce projet.') : 'L’administrateur HSE doit d’abord ajouter les entreprises de ce projet.'}</p>
    ${cloud.isAdmin() ? `<button class="btn ${kit ? '' : 'primary '}block" id="pick-comp">${ic('plus')} Ajouter des entreprises</button>` : ''}</div>`;
}
async function pickProjectCompanies() {
  const { allSubs } = await maps();
  const chosen = new Set(PROJECT.companyIds || []);
  const list = allSubs.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name));
  openSheet(`<h3>Entreprises de ${esc(PROJECT.name)}</h3>
    ${list.length ? `<div class="check-grid">${list.map(s => `<label class="check-item" style="--c:${esc(s.color)}"><input type="checkbox" data-comp="${s.id}" ${chosen.has(s.id) ? 'checked' : ''}><span class="mono">${esc(abbr(s.name))}</span><b>${esc(s.name)}</b></label>`).join('')}</div>` : '<p class="muted">L’annuaire est vide.</p>'}
    <div class="btns" style="margin-top:12px"><button class="btn" id="pc-new">${ic('plus')} Nouvelle entreprise</button><button class="btn primary" id="pc-ok">Valider</button></div>`,
  (el, close) => {
    el.addEventListener('change', e => { const c = e.target.dataset.comp; if (c) e.target.checked ? chosen.add(c) : chosen.delete(c); });
    el.querySelector('#pc-new').onclick = () => { close(); newSub(); };
    el.querySelector('#pc-ok').onclick = async () => {
      const p = await db.get('projects', PROJECT.id); p.companyIds = [...chosen]; await db.put('projects', p);
      close(); toast(`${chosen.size} entreprise${chosen.size > 1 ? 's' : ''} dans ${p.name}`); render();
    };
  });
}
function subGrid(subList, insps = [], acts = []) {
  const active = subList.filter(s => !s.archived).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const today = todayISO();
  return `<div class="sub-grid">${active.map(s => {
    const mine = insps.filter(i => hasSub(i, s.id)).sort((a, b) => b.date.localeCompare(a.date));
    const last = mine[0];
    const pct = last ? overallScore(last.scores, last.bonus, last.penalty).pct : null;
    const open = acts.filter(a => a.subId === s.id && a.status !== 'Closed').length;
    const late = acts.filter(a => a.subId === s.id && isLate(a)).length;
    const isToday = last?.date === today;
    const meta = isToday ? 'Audit en cours'
      : late ? `${late} action${late > 1 ? 's' : ''} en retard`
      : last ? `Dernier audit le ${dateFR(last.date).slice(0, 5)}${open ? ` · ${open} action${open > 1 ? 's' : ''}` : ''}`
      : 'Aucun audit';
    const pill = isToday ? '<span class="st-pill st-tag s-wip">En cours</span>' : last && pct !== null ? `<span class="st-pill ${tnCls(pct)}">${pct === null ? '—' : Math.round(pct * 100) + ' %'}</span>` : '';
    return `<button type="button" class="sub-tile" data-start="${s.id}" style="--c:${esc(s.color)}">
      <span class="mono">${esc(abbr(s.name))}</span>
      <span class="st-main"><b>${esc(s.name)}</b><small class="${late && !isToday ? 'late' : ''}">${s.type === 'sub' ? COMPANY_TYPES.sub.label + ' · ' : ''}${meta}</small></span>
      ${pill}${ic('chevron', 18).replace('class="ic"', 'class="ic st-chev"')}
    </button>`;
  }).join('')}</div>`;
}
function bindSubGrid() {
  view.querySelectorAll('[data-start]').forEach(b => b.onclick = () => startInspection(b.dataset.start));
}
// ---------- audits : 0, 1 ou plusieurs entreprises ----------
const subIdsOf = i => Array.isArray(i?.subIds) ? i.subIds : (i?.subId ? [i.subId] : []);
const hasSub = (i, id) => subIdsOf(i).includes(id);
/** Libellé d'un audit : « Entreprise A », « A + B », « A + 3 autres » ou « Audit de zone » */
function auditLabel(i, subs) {
  if (i.title) return i.title;
  const n = subIdsOf(i).map(id => subs[id]?.name).filter(Boolean);
  if (!n.length) return i.zone ? `Zone · ${i.zone}` : 'Audit de zone';
  return n.length <= 2 ? n.join(' + ') : `${n[0]} + ${n.length - 1} autres`;
}
// une entreprise supprimée ou sans nom ne compte pas : l'audit redevient un audit de zone (pastille « ZON »)
const namedSubs = (i, subs) => subIdsOf(i).filter(id => subs[id]?.name);
const auditColor = (i, subs) => { const ids = namedSubs(i, subs); return ids.length === 1 ? (subs[ids[0]].color || '#9E9E9E') : '#0B2D5B'; };
const auditAbbr = (i, subs) => { const ids = namedSubs(i, subs); return ids.length === 1 ? abbr(subs[ids[0]].name) : ids.length ? '×' + ids.length : 'ZON'; };

// ---------- démarrage d'un audit ----------
/** Dernier audit noté de la même entreprise (avant celui-ci) — sert de repère, jamais recopié */
async function lastAudit(insp) {
  if (subIdsOf(insp).length !== 1) return null;
  const key = i => i.date + (i.createdAt || '');
  return (await pAll('inspections')).filter(i => i.id !== insp.id && subIdsOf(i).length === 1 && hasSub(i, insp.subId) && key(i) < key(insp)
    && Object.values(i.scores || {}).some(x => typeof x?.v === 'number')).sort((a, b) => key(b).localeCompare(key(a)))[0] || null;
}
async function startInspection(subId) {
  // même entreprise déjà auditée seule aujourd'hui → on reprend cet audit (pas de doublon)
  const today = (await pAll('inspections')).find(i => i.date === todayISO() && subIdsOf(i).length === 1 && hasSub(i, subId));
  if (today) { location.hash = '#/insp/' + today.id; return; }
  location.hash = '#/start/' + subId;
}
async function createInspection(subIds, pin, zone = '', visitId = null, area = null, title = '') {
  const st = await getSettings();
  const plans = await pAll('plans');
  const last = await db.getMeta('lastPlan');
  const plan = plans.find(p => p.id === last) || plans[0] || null;
  const subs = (await Promise.all(subIds.map(id => db.get('subs', id)))).filter(Boolean);
  const date = todayISO();
  const ref = await nextRef(plan, subs.length === 1 ? subs[0] : { name: subs.length ? 'MULTI' : 'ZONE' }, date);
  return db.put('inspections', { ...(title ? { title } : {}), owner: cloud.uid(), visitId, subIds, subId: subIds[0] || null, planId: plan?.id || null, pin: pin || null, zone, area: area || null, inspectors: cloud.enabled ? cloud.myName() : st.inspector, date, site: PROJECT?.site ? `${PROJECT.name} — ${PROJECT.site}` : (PROJECT?.name || st.site), projectId: PROJECT?.id || DEFAULT_PROJECT, ref, scores: {}, bonus: 0, penalty: 0 });
}
/** Nouvel audit : zone sur le plan (facultative) + entreprises concernées (0, 1 ou plusieurs) */
async function vStart(subId) {
  const { subs, plans, planList, subList } = await maps();
  if (subId && !subs[subId]) return vNotFound();
  const chosen = new Set(subId ? [subId] : []);
  setTop({ title: 'Nouvel audit', sub: `${PROJECT?.name || ''} · ${dateFR(todayISO())}`, back: '#/' });
  const plan = plans[await db.getMeta('lastPlan')] || planList[0];
  const active = subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name));
  const za = { pin: null, area: null, zone: '' };
  view.innerHTML = `
    <div class="step-head"><span class="step-n">1</span><b>Où ?</b><span class="muted small">Touchez une zone, un point, ou tracez la zone (facultatif)</span></div>
    <div id="spick" class="pv start-map2"></div>
    ${plan ? '<div class="plan-tools" id="s-tools"></div>' : ''}
    <input class="in" id="s-zone" autocomplete="off" placeholder="Nom de la zone (ex. Bâtiment A, niveau 2…)" style="margin-top:8px">
    <div class="step-head"><span class="step-n">2</span><b>Quelle(s) entreprise(s) ?</b><span class="muted small" id="s-count"></span></div>
    <div class="pick-grid">${active.map(s => `<button type="button" class="pick ${chosen.has(s.id) ? 'on' : ''}" data-s="${s.id}" style="--c:${esc(s.color)}"><span class="mono xs">${esc(abbr(s.name))}</span><span class="grow">${esc(s.name)}</span>${ic('check', 16)}</button>`).join('')}</div>
    <p class="muted small" id="s-note" style="margin:8px 2px 0"></p>
    <label class="f" for="s-title">Nom de l’audit <span class="muted small">(facultatif)</span></label>
    <input class="in" id="s-title" autocomplete="off" maxlength="80" placeholder="ex. Audit levage — semaine 49">
    <button class="btn primary big" id="go" style="margin-top:14px">Commencer l’audit</button>`;
  const refresh = () => {
    const n = chosen.size;
    $('#s-count').textContent = n ? `${n} sélectionnée${n > 1 ? 's' : ''}` : 'aucune = audit de zone';
    $('#go').textContent = n === 0 ? 'Commencer l’audit de zone' : n === 1 ? `Commencer l’audit ${subs[[...chosen][0]].name}` : `Créer ${n} audits séparés`;
    $('#s-note').textContent = n > 1 ? `Un audit et un score par entreprise. Vous passez de l’un à l’autre en un tap.` : 'Aucune entreprise cochée = audit de la zone ou du chantier en général.';
    pv?.setPins(za.pin && !za.area ? [{ id: 'p', ...za.pin, color: n === 1 ? subs[[...chosen][0]].color : '#0B2D5B', label: n === 1 ? abbr(subs[[...chosen][0]].name) : n ? '×' + n : 'ZON', ghost: true }] : []);
  };
  zonePicker($('#s-zone'), plan);
  let pv = null;
  if (plan) {
    const kit = zoneKit({ plan, state: za, nameInput: $('#s-zone'), toolsEl: $('#s-tools'), onChange: refresh });
    pv = createPlanViewer($('#spick'), {
      imageURL: await db.blobURL(plan.blobId), pins: [], cover: 2.4, ...kit.viewerOpts,
      onTap: (x, y) => { kit.point(x, y); navigator.vibrate?.(15); },
    });
    kit.bind(pv);
    onCleanup(() => pv.destroy());
  } else $('#spick').outerHTML = '<div class="card muted small">Aucun plan pour ce projet (Réglages → Projets et plans).</div>';
  view.querySelector('.pick-grid').onclick = e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    chosen.has(b.dataset.s) ? chosen.delete(b.dataset.s) : chosen.add(b.dataset.s);
    b.classList.toggle('on', chosen.has(b.dataset.s)); refresh();
  };
  refresh();
  $('#go').onclick = async () => {
    $('#go').disabled = true;
    const title = $('#s-title').value.trim();
    const ids = [...chosen], zone = $('#s-zone').value.trim(), pin = za.pin, area = za.area ? { ...za.area, name: zone || za.area.name } : null;
    if (ids.length <= 1) { const insp = await createInspection(ids, pin, zone, null, area, title); location.replace('#/insp/' + insp.id); return; }
    // plusieurs entreprises → une tournée de N audits séparés (même zone, même date)
    const visitId = db.uid(); let first = null;
    for (const [k, id] of ids.entries()) {
      const p2 = pin ? { x: clamp01(pin.x + (k ? Math.cos(k * 2.1) * 0.025 : 0)), y: clamp01(pin.y + (k ? Math.sin(k * 2.1) * 0.025 : 0)) } : null;
      const insp = await createInspection([id], p2, zone, visitId, area, title); first ||= insp;
    }
    toast(`${ids.length} audits créés`);
    location.replace('#/insp/' + first.id); // « retour » ne recrée pas d'audit
  };
}
/**
 * Zone d'un audit sur le plan : toucher une zone du plan, toucher un point, ou tracer un rectangle.
 * state = { pin, area, zone } (area = { name, pts, zoneId? }) ; onChange() après chaque changement.
 * l'admin HSE peut ajouter la zone tracée aux zones du plan ; les autres HSE la gardent pour leur audit.
 */
function zoneKit({ plan, state, nameInput, toolsEl, onChange, color = () => '#F5C400' }) {
  let pv = null;
  // mode : '' (normal) · 'choose' (rectangle ou forme libre ?) · 'rect' · 'poly' · 'edit'
  let mode = '', nPts = 0, dead = false;
  const zones = () => (plan?.zones || []).filter(z => z.pts?.length > 2);
  // affichage : pendant le tracé ou la modification, rien d'autre ; une zone choisie = elle seule ; sinon les zones du plan, discrètes
  const areas = () => mode && mode !== 'choose' ? []
    : state.area?.pts ? [{ id: 'sel', pts: state.area.pts, kind: 'sel', label: state.area.name || state.zone || 'Zone' }]
    : zones().map(z => ({ id: z.id, pts: z.pts, kind: 'zone', label: z.name }));
  const draw = () => { pv?.setAreas(areas()); drawTools(); };
  const select = (z, focus = false) => {
    state.area = { zoneId: z.id, name: z.name, pts: z.pts }; state.zone = z.name; state.pin = centroid(z.pts);
    if (nameInput) nameInput.value = z.name;
    draw(); onChange?.('area'); if (focus) pv?.focusArea(z.pts); navigator.vibrate?.(15);
  };
  const B = (zt, icon, label, cls = '') => `<button type="button" class="btn ${cls}" data-zt="${zt}">${ic(icon, 18)} ${label}</button>`;
  const drawTools = () => {
    if (!toolsEl) return;
    toolsEl.classList.add('ztools');
    toolsEl.innerHTML =
      mode === 'choose' ? `${B('rect', 'fit', 'Rectangle')}${B('poly', 'edit', 'Forme libre')}${B('cancel', 'x', 'Annuler')}`
      : mode === 'rect' ? `<p class="zhint">Glissez le doigt sur le plan pour tracer le rectangle.</p>${B('cancel', 'x', 'Annuler')}`
      : mode === 'poly' ? `<p class="zhint">Touchez les coins de la zone un par un (${nPts} posé${nPts > 1 ? 's' : ''}). Touchez le 1er coin ou « Terminer » pour fermer.</p>
          ${B('undo', 'back', 'Retour', nPts ? '' : 'disabled')}${B('finish', 'check', 'Terminer', nPts >= 3 ? 'primary' : 'disabled')}${B('cancel', 'x', 'Annuler')}`
      : mode === 'edit' ? `<p class="zhint">Glissez un coin pour le déplacer, un point jaune pour ajouter un coin, ou l’intérieur pour déplacer toute la zone.</p>${B('done', 'check', 'Terminer', 'primary')}`
      : `${B('draw', 'edit', state.area ? 'Nouvelle zone' : 'Tracer une zone')}${state.area ? B('edit', 'fit', 'Modifier la forme') : ''}${state.area || state.pin ? B('clear', 'x', 'Effacer') : ''}`;
    toolsEl.querySelectorAll('.btn.disabled').forEach(b => { b.disabled = true; });
  };
  const setMode = m => {
    mode = m; nPts = 0;
    pv?.setDrawMode(m === 'rect' || m === 'poly', drawn, m === 'poly' ? 'poly' : 'rect', n => { nPts = n; drawTools(); });
    if (m !== 'edit') pv?.setEditArea(null);
    draw();
  };
  const drawn = pts => {
    setMode('');
    const admin = cloud.isAdmin();
    openSheet(`<h3>Nouvelle zone</h3>
      <label class="f" style="margin-top:0">Nom de la zone</label><input class="in" id="zn" value="${esc(nameInput?.value || state.zone || '')}" placeholder="ex. Bâtiment A nord, Zone 3…" autocomplete="off">
      ${admin && plan ? `<label class="row check-line" style="margin-top:12px"><input type="checkbox" id="zsave"><span>Garder cette zone sur le plan pour les prochains audits</span></label>` : ''}
      <div class="btns" style="margin-top:14px"><button class="btn" data-close>Annuler</button><button class="btn primary" id="zok">Valider</button></div>`,
    (el, close) => {
      setTimeout(() => el.querySelector('#zn').focus(), 50);
      el.querySelector('#zok').onclick = async () => {
        const name = el.querySelector('#zn').value.trim();
        let zoneId = null;
        if (admin && plan && el.querySelector('#zsave')?.checked && name) {
          zoneId = db.uid(); plan.zones = [...(plan.zones || []), { id: zoneId, name, pts }];
          await db.put('plans', plan); toast('Zone gardée sur le plan');
        }
        state.area = { zoneId, name, pts }; state.zone = name; state.pin = centroid(pts);
        if (nameInput) nameInput.value = name;
        close(); draw(); onChange?.('area');
      };
    });
  };
  toolsEl?.addEventListener('click', e => {
    const t = !dead && e.target.closest('[data-zt]:not([disabled])')?.dataset.zt; if (!t) return;
    if (t === 'draw') return setMode('choose');
    if (t === 'rect') { setMode('rect'); return toast('Glissez le doigt sur le plan', 2000); }
    if (t === 'poly') { setMode('poly'); return toast('Touchez les coins de la zone', 2000); }
    if (t === 'undo') return pv?.undoPoly();
    if (t === 'finish') return pv?.finishPoly();
    if (t === 'cancel') return setMode('');
    if (t === 'edit' && state.area?.pts) {
      setMode('edit');
      pv?.setEditArea(state.area.pts, pts => {
        // une zone du plan modifiée pour cet audit devient une zone propre à l'audit (la zone du plan ne change pas)
        state.area = { zoneId: null, name: state.area.name, pts }; state.pin = centroid(pts); onChange?.('area');
      });
      return;
    }
    if (t === 'done') { pv?.setEditArea(null); setMode(''); return; }
    if (t === 'clear') { state.area = null; state.pin = null; draw(); onChange?.('clear'); }
  });
  // nom tapé ou choisi dans la liste = zone du plan du même nom → elle s'allume sur le plan
  nameInput?.addEventListener('change', () => {
    if (dead) return;
    const v = zoneKey(nameInput.value || ''); state.zone = nameInput.value.trim();
    const z = zones().find(x => zoneKey(x.name) === v);
    if (z && state.area?.zoneId !== z.id) select(z, true);
    else if (state.area && !state.area.zoneId) { state.area.name = state.zone; draw(); onChange?.('name'); }
  });
  return {
    viewerOpts: { areas: areas(), onZoneTap: a => { if (mode) return; const z = zones().find(x => x.id === a.id); if (z) select(z); } },
    bind(v) { pv = v; draw(); if (state.area?.pts) setTimeout(() => pv.focusArea(state.area.pts), 120); },
    point(x, y) { if (mode) return; state.pin = { x, y }; state.area = null; draw(); onChange?.('pin'); },
    refresh: draw,
    dispose() { dead = true; },
  };
}
/** Ajouter une ou plusieurs entreprises à la tournée (même zone, même plan) : un audit séparé par entreprise */
async function addCompaniesToVisit(insp, siblings, subs) {
  const { subList } = await maps();
  const already = new Set(siblings.flatMap(subIdsOf).concat(subIdsOf(insp)));
  const list = subList.filter(s => !s.archived && !already.has(s.id)).sort((a, b) => a.name.localeCompare(b.name));
  if (!list.length) return toast('Toutes les entreprises du projet sont déjà dans cet audit de zone');
  const chosen = new Set();
  openSheet(`<h3>Entreprises dans ${esc(insp.zone || 'cette zone')}</h3><p class="muted small" style="margin-top:-4px">Un audit et un score par entreprise.</p>
    <div class="pick-grid">${list.map(s => `<button type="button" class="pick" data-s="${s.id}" style="--c:${esc(s.color)}"><span class="mono xs">${esc(abbr(s.name))}</span><span class="grow">${esc(s.name)}</span>${ic('check', 16)}</button>`).join('')}</div>
    <button class="btn primary big" id="va-go" style="margin-top:14px" disabled>Choisissez au moins une entreprise</button>`,
  (el, close) => {
    const go = el.querySelector('#va-go');
    el.querySelector('.pick-grid').onclick = e => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      chosen.has(b.dataset.s) ? chosen.delete(b.dataset.s) : chosen.add(b.dataset.s); b.classList.toggle('on', chosen.has(b.dataset.s));
      go.disabled = !chosen.size; go.textContent = chosen.size ? `Auditer ${chosen.size === 1 ? subs[[...chosen][0]].name : chosen.size + ' entreprises'}` : 'Choisissez au moins une entreprise';
    };
    go.onclick = async () => {
      go.disabled = true;
      if (!insp.visitId) { insp.visitId = db.uid(); await db.put('inspections', insp); }
      const base = insp.pin, n0 = siblings.length || 1; let first = null;
      for (const [k, sid] of [...chosen].entries()) {
        const a = (n0 + k) * 2.1, p2 = base ? { x: clamp01(base.x + Math.cos(a) * 0.025), y: clamp01(base.y + Math.sin(a) * 0.025) } : null;
        const ni = await createInspection([sid], p2, insp.zone || '', insp.visitId, insp.area ? { ...insp.area } : null);
        if (insp.planId && ni.planId !== insp.planId) { ni.planId = insp.planId; await db.put('inspections', ni); }
        first ||= ni;
      }
      close(); toast(chosen.size > 1 ? `${chosen.size} entreprises ajoutées` : 'Entreprise ajoutée');
      location.hash = '#/insp/' + first.id;
    };
  });
}
// ---------- bonnes pratiques (reconnaissance positive, en lien avec le bonus BE SAFE) ----------
/** Ajouter / modifier une bonne pratique. critRef facultatif. Renvoie l'audit mis à jour, ou null. */
function goodSheet(insp, { critRef = '', good = null, readOnly = false } = {}) {
  return new Promise(resolve => {
    const g = good ? { ...good, photos: [...(good.photos || [])] } : { id: db.uid(), critRef, text: critRef ? (insp.scores?.[critRef]?.c || '') : '', photos: [], createdAt: new Date().toISOString() };
    const crit = g.critRef ? criterionOfRef(g.critRef) : null;
    openSheet(`<h3>${ic('check', 20)} Bonne pratique</h3>
      ${crit ? `<p class="muted small" style="margin-top:-6px">${esc(g.critRef)} · ${esc(crit.name)}</p>` : ''}
      <label class="f" style="margin-top:0">Ce qui a été observé</label>
      <textarea class="in" id="gtext" rows="3" placeholder="ex. Zone de levage parfaitement balisée, signaleur présent" ${readOnly ? 'disabled' : ''}>${esc(g.text)}</textarea>
      <div class="thumbs" id="gthumbs"></div>
      ${readOnly ? '' : `<div class="btns" style="margin-top:10px"><label class="btn" style="margin:0">${ic('camera')} Photo<input type="file" accept="image/*" class="hidden-input" id="gphoto"></label>
        ${good ? `<button class="btn danger" id="gdel">${ic('trash', 18)} Supprimer</button>` : '<span></span>'}</div>
      <button class="btn primary big good-btn" id="gok" style="margin-top:4px">Enregistrer la bonne pratique</button>`}`,
    (el, close) => {
      const draw = async () => { el.querySelector('#gthumbs').innerHTML = await thumbsHTML(g.photos); };
      draw();
      el.querySelector('#gphoto')?.addEventListener('change', async e => { g.photos.push(...await addPhotos(e.target.files)); e.target.value = ''; draw(); });
      el.querySelector('#gthumbs').addEventListener('click', e => { const ph = e.target.closest('[data-photo]'); if (ph) photoViewer(ph.dataset.photo); });
      el.querySelector('#gdel')?.addEventListener('click', async () => {
        if (!await confirmBox('Supprimer cette bonne pratique ?', '')) return;
        insp.goods = (insp.goods || []).filter(x => x.id !== g.id); await db.put('inspections', insp); close(); resolve(insp);
      });
      el.querySelector('#gok')?.addEventListener('click', async () => {
        g.text = el.querySelector('#gtext').value.trim();
        if (!g.text && !g.photos.length) return toast('Décrivez ce qui a été observé');
        insp.goods = [...(insp.goods || []).filter(x => x.id !== g.id), g];
        await db.put('inspections', insp); close(); navigator.vibrate?.(15); toast('Bonne pratique enregistrée'); resolve(insp);
      });
    });
  });
}
function goodCard(g) {
  const crit = g.critRef ? criterionOfRef(g.critRef) : null;
  return `<button type="button" class="card good-card" data-good="${g.id}"><span class="good-ic">${ic('check', 18)}</span>
    <span class="grow"><b>${esc(g.text || 'Bonne pratique')}</b>${crit ? `<span class="muted small">${esc(g.critRef)} · ${esc(crit.name)}</span>` : ''}</span>
    ${(g.photos || []).length ? `<span class="good-ph">${ic('camera', 16)} ${g.photos.length}</span>` : ''}</button>`;
}

// ---------- signature du responsable de l'entreprise en fin d'audit ----------
function signatureSheet(insp, subs) {
  return new Promise(resolve => {
    const sub = subIdsOf(insp).length === 1 ? subs[insp.subId] : null;
    openSheet(`<h3>Signature</h3><p class="muted small" style="margin-top:-6px">Le responsable ${sub ? 'de ' + esc(sub.name) + ' ' : ''}confirme avoir pris connaissance des constats et des actions.</p>
      <div class="btns" style="margin:0"><div><label class="f" style="margin-top:0">Nom</label><input class="in" id="sgn" value="${esc(insp.signature?.name || '')}" autocomplete="name"></div>
      <div><label class="f" style="margin-top:0">Fonction</label><input class="in" id="sgr" value="${esc(insp.signature?.role || 'Chef d’équipe')}"></div></div>
      <label class="f">Signez dans le cadre</label>
      <canvas class="sig-pad" id="sgc"></canvas>
      <div class="btns" style="margin-top:10px"><button class="btn" id="sgx">Effacer</button><button class="btn primary" id="sgok">Valider la signature</button></div>`,
    (el, close) => {
      const cv = el.querySelector('#sgc'), r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = r.width * dpr; cv.height = r.height * dpr;
      const g = cv.getContext('2d'); g.scale(dpr, dpr); g.lineWidth = 2.6; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0A1322';
      let drawing = false, inked = false, last = null;
      const pt = e => { const b = cv.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
      cv.addEventListener('pointerdown', e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); drawing = true; last = pt(e); });
      cv.addEventListener('pointermove', e => { if (!drawing) return; const p = pt(e); g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(p.x, p.y); g.stroke(); last = p; inked = true; });
      const up = () => { drawing = false; }; cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      el.querySelector('#sgx').onclick = () => { g.clearRect(0, 0, cv.width, cv.height); inked = false; };
      el.querySelector('#sgok').onclick = async () => {
        const name = el.querySelector('#sgn').value.trim();
        if (!name) return toast('Indiquez le nom du signataire');
        if (!inked) return toast('Signez dans le cadre');
        // fond blanc pour le PDF
        const out = document.createElement('canvas'); out.width = cv.width; out.height = cv.height;
        const o = out.getContext('2d'); o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height); o.drawImage(cv, 0, 0);
        const blob = await new Promise(rs => out.toBlob(rs, 'image/jpeg', 0.9));
        const old = insp.signature?.blobId;
        insp.signature = { name, role: el.querySelector('#sgr').value.trim(), date: new Date().toISOString(), blobId: await db.putBlob(blob) };
        await db.put('inspections', insp); if (old) db.deleteBlob(old).catch(() => {});
        close(); toast('Signature enregistrée'); resolve(insp);
      };
    });
  });
}
/** Abréviation affichée dans les épingles : 3 premières lettres */
const abbr = name => (name || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
/** Audit à plusieurs entreprises : à laquelle rattacher l'action ? */
function chooseCompany(insp, subs) {
  const ids = subIdsOf(insp);
  if (ids.length <= 1) return Promise.resolve(ids[0] || null);
  return ask('Action pour quelle entreprise ?', '', [...ids.map(id => ({ label: subs[id]?.name || '?', value: id, cls: 'primary' })), { label: 'Toutes / générale', value: '' }]).then(v => v === undefined ? null : (v || null));
}

/** État d'un audit : brouillon (rien noté), en cours, terminé (complet, signé ou transmis) */
function auditState(i) {
  const o = overallScore(i.scores, i.bonus, i.penalty), n = o.themes.reduce((a, t) => a + t.done, 0);
  const st = i.signature || n >= 124 ? 'done' : n ? 'wip' : 'draft';
  return { o, n, st };
}
const ST_TAG = { draft: 'Brouillon', wip: 'En cours', done: 'Terminé' };
const stTag = (st, n) => `<span class="st-tag s-${st}">${st === 'done' ? ic('check', 12) + ' ' : ''}${ST_TAG[st]}${st === 'wip' ? ` · ${n}/124` : ''}</span>`;
/** Une ligne d'audit, même format partout (pastille · nom · état · score) */
function auditRow(i, subs, { meta = true } = {}) {
  const { o, n, st } = auditState(i);
  const who = cloud.enabled && cloud.isAdmin() && i.owner !== cloud.uid() && i.inspectors ? ` · ${esc(i.inspectors)}` : '';
  return `<a class="vg-row" href="#/insp/${i.id}" style="--c:${esc(auditColor(i, subs))}"><span class="mono">${esc(auditAbbr(i, subs))}</span>
    <span class="grow"><b>${esc(auditLabel(i, subs))}</b><small>${stTag(st, n)}${isLocked(i) ? ' <span class="st-tag s-lock">Transmis</span>' : ''}${meta ? ` ${dateFR(i.date)}${i.zone && namedSubs(i, subs).length ? ' · ' + esc(i.zone) : ''}${who}` : ''}</small></span>${o.pct === null ? '<span class="badge none">—</span>' : badge(o.pct)}</a>`;
}
function inspCard(i, subs) { return `<div class="card visit-group single" style="--c:${esc(auditColor(i, subs))}">${auditRow(i, subs)}</div>`; }
// ---------- choix de la zone : liste propre, triée, regroupée par secteur ----------
const ZONE_GROUPS = [['DCH', /^dch/i], ['FSA', /^fsa/i], ['MYD', /^myd/i], ['EYD', /^eyd/i], ['Utilités (UTI)', /^(uti|utilit|zone 17)/i], ['Toitures', /^roof/i], ['SB', /^sb\d/i], ['Tranchées', /trench/i], ['Axes / D', /^(axis|d\d)/i]];
const zoneKey = z => z.toLowerCase().replace(/^(on the |the )/, '').replace(/^roof of (the )?/, 'roof ').replace(/\s+/g, ' ').trim();
const natural = (a, b) => a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' });
async function zoneOptions() {
  const used = (await pAll('inspections')).sort((a, b) => (b.date + (b.updatedAt || '')).localeCompare(a.date + (a.updatedAt || ''))).map(i => (i.zone || '').trim()).filter(Boolean);
  const all = new Map();
  [...used, ...(PROJECT?.zoneNames || []), ...((await db.getMeta('locations')) || SEED_LOCATIONS)].forEach(z => { z = String(z).trim(); if (!z || /^\d+(\.\d+)?$/.test(z)) return; const k = zoneKey(z); if (!all.has(k)) all.set(k, z.charAt(0).toUpperCase() + z.slice(1)); });
  const recent = [...new Map(used.map(z => [zoneKey(z), z])).values()].slice(0, 6);
  return { list: [...all.values()].sort(natural), recent };
}
async function zonePicker(input, plan = null) {
  if (!input) return;
  const { list, recent } = await zoneOptions();
  const planZones = [...new Set((plan?.zones || []).map(z => z.name).filter(Boolean))].sort(natural);
  const panel = document.createElement('div'); panel.className = 'zone-panel'; panel.hidden = true;
  input.after(panel);
  const chip = z => `<button type="button" data-z="${esc(z)}">${esc(z)}</button>`;
  const draw = () => {
    const q = zoneKey(input.value);
    if (q) {
      const hits = [...new Set([...planZones, ...list])].filter(z => zoneKey(z).includes(q)).slice(0, 40);
      panel.innerHTML = hits.length ? `<div class="zp-chips">${hits.map(chip).join('')}</div>` : `<p class="muted small">Nouvelle zone : « ${esc(input.value.trim())} »</p>`;
      return;
    }
    const groups = ZONE_GROUPS.map(([label, re]) => [label, list.filter(z => re.test(z))]);
    const placed = new Set(groups.flatMap(([, l]) => l));
    groups.push(['Autres', list.filter(z => !placed.has(z))]);
    panel.innerHTML = (planZones.length ? `<div class="zp-group"><b>Zones du plan</b><div class="zp-chips">${planZones.map(chip).join('')}</div></div>` : '') + (recent.length ? `<div class="zp-group"><b>Récentes</b><div class="zp-chips">${recent.map(chip).join('')}</div></div>` : '') +
      groups.filter(([, l]) => l.length).map(([label, l]) => `<div class="zp-group"><b>${esc(label)}</b><div class="zp-chips">${l.map(chip).join('')}</div></div>`).join('');
  };
  const open = () => { draw(); panel.hidden = false; };
  input.addEventListener('focus', open);
  input.addEventListener('input', () => { if (!panel.hidden) draw(); else open(); });
  input.addEventListener('blur', () => setTimeout(() => { panel.hidden = true; }, 150));
  input.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Enter') { panel.hidden = true; if (e.key === 'Enter') input.blur(); } });
  panel.addEventListener('pointerdown', e => e.preventDefault()); // garde le clavier ouvert pendant le choix
  panel.addEventListener('click', e => {
    const b = e.target.closest('[data-z]'); if (!b) return;
    input.value = b.dataset.z; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    panel.hidden = true; input.blur(); navigator.vibrate?.(10);
  });
}
/** Liste d'audits : ceux d'une même tournée (lancés ensemble) sont regroupés ; la zone en est le titre */
function inspList(list, subs) {
  const byVisit = {};
  list.forEach(i => { if (i.visitId) (byVisit[i.visitId] ||= []).push(i); });
  const done = new Set();
  return list.map(i => {
    const grp = i.visitId && byVisit[i.visitId].length > 1 ? byVisit[i.visitId] : null;
    if (!grp) return inspCard(i, subs);
    if (done.has(i.visitId)) return '';
    done.add(i.visitId);
    const zAudit = grp.find(x => !namedSubs(x, subs).length);
    const comps = grp.filter(x => x !== zAudit).sort((a, b) => auditLabel(a, subs).localeCompare(auditLabel(b, subs)));
    const zone = grp.find(x => x.zone)?.zone;
    const nC = new Set(comps.flatMap(x => namedSubs(x, subs))).size;
    const who = cloud.enabled && cloud.isAdmin() && i.owner !== cloud.uid() && i.inspectors ? ' · ' + esc(i.inspectors) : '';
    const zs = zAudit ? auditState(zAudit) : null;
    const head = `${ic('pin', 18)}<span class="grow"><b>${esc(zone || 'Audit de zone')}</b><small>${dateFR(i.date)} · ${nC} entreprise${nC > 1 ? 's' : ''}${who}${zs ? ' · ' + { draft: 'zone non notée', wip: 'zone en cours', done: 'zone terminée' }[zs.st] : ''}</small></span>${zs ? (zs.o.pct === null ? '<span class="badge none">—</span>' : badge(zs.o.pct)) : ''}`;
    return `<div class="card visit-group">${zAudit ? `<a class="vg-head" href="#/insp/${zAudit.id}">${head}</a>` : `<div class="vg-head">${head}</div>`}${comps.map(x => auditRow(x, subs, { meta: false })).join('')}</div>`;
  }).join('');
}
const daysTo = d => Math.round((new Date(d + 'T12:00:00') - new Date(todayISO() + 'T12:00:00')) / 864e5);
function dueChip(a) {
  if (a.status === 'Closed') return `<span class="due ok">${ic('check', 15)} Clôturée</span>`;
  if (!a.dueDate) return '';
  const n = daysTo(a.dueDate);
  if (n < 0) return `<span class="due late">${ic('clock', 13)} ${-n} j de retard</span>`;
  if (n === 0) return `<span class="due soon">Aujourd’hui</span>`;
  if (n === 1) return `<span class="due soon">Demain</span>`;
  return `<span class="due">Dans ${n} j</span>`;
}
function actionCard(a, subs) {
  const team = teamOn();
  const who = !team ? '' : a.status === 'To verify'
    ? `<span class="act-who tv">${ic('shield', 14)} À vérifier par ${esc(personName(a.verifier) || 'l’admin')}</span>`
    : a.assignee && a.assignee !== cloud.uid() ? `<span class="act-who">${ic('user', 14)} ${esc(personName(a.assignee))}</span>` : '';
  return `<a class="card link act-card prio-${a.priority}" href="#/action/${a.id}">
    <div class="row">${subChip(subs[a.subId])}<span class="prio-txt p-${a.priority}">${prioIc(a.priority)}<span>${PRIO_FR[a.priority] || a.priority}</span></span><span class="grow"></span>${dueChip(a)}</div>
    <div class="act-title">${esc(a.observation || a.corrective || 'Observation à compléter')}</div>
    ${a.refusal && a.status !== 'Closed' && a.status !== 'To verify' ? `<div class="act-refused">${ic('alert', 14)} Refusée : ${esc(a.refusal.note || '')}</div>` : ''}
    <div class="muted small act-meta"><span class="ellip">${esc([a.zone ? 'Zone ' + String(a.zone).replace(/^zone\s+/i, '') : '', actionRef(a) || (a.obsId ? 'Depuis une observation' : a.incidentId ? 'Incident ' + (a.incidentRef || '') : '')].filter(Boolean).join(' · '))}${a.status === 'In progress' ? `${a.zone || actionRef(a) || a.obsId || a.incidentId ? ' · ' : ''}<b>En cours</b>` : ''}</span>${who}</div></a>`;
}

// ---------- formulaire inspection (création + modification) ----------
async function inspForm(state, { live }) {
  const { subList, plans, planList } = await maps();
  const subsActive = subList.filter(s => !s.archived || subIdsOf(state).includes(s.id));
  state.subIds = [...subIdsOf(state)];
  if (!state.planId && planList.length) state.planId = planList[0].id;
  view.innerHTML = `
    <label class="f" for="f-title" style="margin-top:4px">Nom de l’audit <span class="muted small">(facultatif)</span></label>
    <input class="in" id="f-title" autocomplete="off" maxlength="80" placeholder="ex. Audit levage — semaine 49" value="${esc(state.title || '')}">
    <label class="f">Zone — touchez une zone, un point, ou tracez la zone</label>
    <div id="pick" class="pv plan-box"></div>
    <div class="plan-tools" id="f-tools"></div>
    <input class="in" id="f-zone" autocomplete="off" placeholder="Zone (ex. Bâtiment A, niveau 2…)" value="${esc(state.zone || '')}" style="margin-top:8px">
    <label class="f">Entreprise auditée</label>
    <div class="pick-grid" id="f-subs">${subsActive.map(s => `<button type="button" class="pick ${subIdsOf(state).includes(s.id) ? 'on' : ''}" data-s="${s.id}" style="--c:${esc(s.color)}"><span class="mono xs">${esc(abbr(s.name))}</span><span class="grow">${esc(s.name)}</span>${ic('check', 16)}</button>`).join('')}</div>
    ${planList.length > 1 ? `<label class="f">Plan</label><select class="in" id="f-plan">${planList.map(p => `<option value="${p.id}" ${p.id === state.planId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : ''}
    <label class="f">Inspecteur(s)</label><input class="in" id="f-insp" list="hse-list" value="${esc(state.inspectors || '')}" autocomplete="off">
    <div class="btns" style="margin:0"><div><label class="f">Date</label><input class="in" type="date" id="f-date" value="${esc(state.date)}"></div>
    <div><label class="f">Projet / chantier</label><input class="in" id="f-site" value="${esc(state.site || '')}"></div></div>
    <div id="form-foot" style="margin-top:16px"></div>`;
  view.querySelectorAll('[data-logo]').forEach(async im => { { const u = await db.blobURL(im.dataset.logo); if (u) im.src = u; } });

  let pv = null, kit = null;
  const mountPlan = async () => {
    pv?.destroy(); kit?.dispose();
    const plan = plans[state.planId];
    const box = $('#pick');
    if (!plan) { box.innerHTML = '<div class="empty">Aucun plan</div>'; $('#f-tools').innerHTML = ''; return; }
    const sub = () => state.subIds.length === 1 ? subList.find(s => s.id === state.subIds[0]) : null;
    const pinsNow = () => state.pin && !state.area ? [{ id: 'p', ...state.pin, color: sub()?.color || '#0B2D5B', label: '', ghost: true }] : [];
    const tools = $('#f-tools').cloneNode(false); $('#f-tools').replaceWith(tools);
    kit = zoneKit({ plan, state, nameInput: $('#f-zone'), toolsEl: tools, onChange: k => { pv?.setPins(pinsNow()); live?.(k === 'name' ? 'zone' : 'pin'); } });
    pv = createPlanViewer(box, {
      imageURL: await db.blobURL(plan.blobId), pins: pinsNow(), cover: 2.4, ...kit.viewerOpts,
      focus: state.area ? null : state.pin || null,
      onTap: (x, y) => kit.point(x, y),
    });
    kit.bind(pv);
    onCleanup(() => pv?.destroy());
  };
  await mountPlan();
  zonePicker($('#f-zone'), plans[state.planId]);

  $('#f-subs').onclick = e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    // une seule entreprise par audit (toucher à nouveau = audit de zone)
    state.subIds = state.subIds[0] === b.dataset.s ? [] : [b.dataset.s]; state.subId = state.subIds[0] || null;
    $('#f-subs').querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', state.subIds.includes(x.dataset.s))); live?.('sub');
  };
  if ($('#f-plan')) $('#f-plan').onchange = e => { state.planId = e.target.value; state.pin = null; state.area = null; mountPlan(); live?.('plan'); };
  const bind = (sel, key) => { $(sel).addEventListener('input', e => { state[key] = e.target.value; live?.(key); }); };
  bind('#f-title', 'title'); bind('#f-zone', 'zone'); bind('#f-insp', 'inspectors'); bind('#f-date', 'date'); bind('#f-site', 'site');
  return { plans };
}

/** Module Inspection : une entreprise en un geste, ou un audit de zone / plusieurs entreprises */
async function vNew(q) {
  if (q.get('sub')) { await startInspection(q.get('sub')); return; }
  if (!cloud.can('audit')) return vNotFound();
  setTop({ title: 'Nouvelle inspection', sub: PROJECT?.name || '', back: '#/' });
  const { subList } = await maps();
  const [insps, acts] = await Promise.all([pAll('inspections'), pAll('actions')]);
  const has = subList.some(s => !s.archived);
  view.innerHTML = `<a class="btn primary big new-audit new-zone" href="#/start">${ic('pin')}<span>Audit de zone ou plusieurs entreprises<small>choisir l’endroit sur le plan, puis les entreprises</small></span></a>
    <div class="section-head"><span>Ou choisissez l’entreprise</span>${has ? `<span class="muted small">${subList.filter(s => !s.archived).length} entreprises</span>` : ''}</div>
    ${has ? subGrid(subList, insps, acts) : noCompanyCard()}`;
  bindSubGrid();
  if ($('#kit-in')) $('#kit-in').onchange = e => restoreFile(e.target.files[0], true);
}

async function vInspEdit(id) {
  const insp = await db.get('inspections', id);
  setTop({ title: 'Détails', back: '#/insp/' + id });
  const save = debounce(async () => { await db.put('inspections', insp); }, 300);
  // les actions de l'audit encore sans emplacement reprennent la zone posée sur le plan
  const pinActions = debounce(async () => {
    const acts = (await db.byIndex('actions', 'inspectionId', id)).filter(a => !a.pin && insp.pin);
    for (const [k, a] of acts.entries()) {
      const ang = (k + 1) * 2.4;
      await db.put('actions', { ...a, planId: insp.planId, pin: { x: clamp01(insp.pin.x + Math.cos(ang) * 0.03), y: clamp01(insp.pin.y + Math.sin(ang) * 0.03) } });
    }
  }, 300);
  onCleanup(() => pinActions.flush());
  await inspForm(insp, { live: k => { save(); if (k === 'pin') pinActions(); } });
  onCleanup(() => save.flush());
  $('#form-foot').innerHTML = `<p class="muted small">Référence : <b>${esc(insp.ref)}</b> · enregistrement automatique</p>
    <button class="btn danger block" id="del">Supprimer l’inspection</button>`;
  $('#del').onclick = async () => {
    if (await confirmDeleteInspection(id, '')) location.replace('#/');
  };
}

async function deleteInspection(id) {
  const insp = await db.get('inspections', id);
  const acts = await db.byIndex('actions', 'inspectionId', id);
  const photos = [...Object.values(insp?.scores || {}).flatMap(s => s?.photos || []), ...(insp?.goods || []).flatMap(g => g.photos || []), insp?.signature?.blobId, ...acts.flatMap(a => [...(a.photos || []), ...(a.photosAfter || [])])].filter(Boolean);
  for (const a of acts) await db.remove('actions', a.id);
  await db.remove('inspections', id);
  for (const p of photos) await db.deleteBlob(p).catch(() => {});
}
async function confirmDeleteInspection(id, name) {
  const n = (await db.byIndex('actions', 'inspectionId', id)).length;
  if (!await confirmBox(`Supprimer l’audit ${name || ''} ?`, n ? `L’audit et ses ${n} action${n > 1 ? 's' : ''} seront supprimés définitivement.` : 'L’audit sera supprimé définitivement.', 'Supprimer')) return false;
  await deleteInspection(id); toast('Audit supprimé'); return true;
}

/** HSE sans le droit « voir le détail » : un audit passé n'affiche que ses chiffres */
const isLocked = insp => cloud.enabled && !cloud.isAdmin() && !cloud.can('details') && insp.date !== todayISO();
function lockedView(insp, sub, acts) {
  const o = overallScore(insp.scores, insp.bonus, insp.penalty);
  const done = o.themes.reduce((a, t) => a + t.done, 0);
  view.innerHTML = `
    <div class="card locked-card">
      <span class="ic-round">${ic('check')}</span>
      <b>Audit transmis à l’administrateur HSE</b>
      <p class="muted small">Le détail est consultable par l’administrateur. Voici le résumé de votre audit.</p>
    </div>
    <div class="kpi-row">
      <div><b>${o.pct === null ? '—' : Math.round(o.pct * 100) + '%'}</b><span>Score</span></div>
      <div><b>${done}</b><span>Critères notés</span></div>
      <div><b>${acts.length}</b><span>Actions</span></div>
    </div>
    <div class="card"><div class="muted small">Entreprise</div><b>${esc(sub?.name || '')}</b>
      <div class="muted small" style="margin-top:8px">Date · zone</div><b>${dateFR(insp.date)}${insp.zone ? ' · ' + esc(insp.zone) : ''}</b></div>`;
}

async function vInsp(id) {
  const insp = await db.get('inspections', id);
  if (!insp || insp.deleted) return vNotFound();
  keepAwake();
  db.setMeta('lastInsp', { id, at: Date.now() }).catch(() => {});
  const { subs, plans } = await maps();
  const sub = { name: auditLabel(insp, subs), color: auditColor(insp, subs) };
  const acts = await db.byIndex('actions', 'inspectionId', id);
  if (isLocked(insp)) { setTop({ title: sub?.name || 'Audit', sub: `${insp.title ? auditLabel({ ...insp, title: '' }, subs) + ' · ' : ''}Audit du ${dateFR(insp.date)}`, back: '#/' }); return lockedView(insp, sub, acts); }
  setTop({ title: sub?.name || 'Audit', sub: `${insp.title ? auditLabel({ ...insp, title: '' }, subs) + ' · ' : ''}Audit du ${dateFR(insp.date)}`, back: '#/', actions: [
    { icon: 'trash', aria: 'Supprimer l’audit', onClick: async () => { if (await confirmDeleteInspection(id, sub?.name)) location.replace('#/'); } },
    { icon: 'edit', aria: 'Modifier', onClick: () => location.hash = `#/insp/${id}/edit` }] });
  const siblings = insp.visitId ? (await pAll('inspections')).filter(i => i.visitId === insp.visitId).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')) : [];
  const visitBar = siblings.length > 1 ? `<div class="visit-bar"><span class="muted small">Audit de zone · ${siblings.length} audits</span><div class="visit-chips">${siblings.map(v => {
    const vo = overallScore(v.scores, v.bonus, v.penalty), vs = subs[v.subId];
    const vz = !namedSubs(v, subs).length;
    return `<a href="#/insp/${v.id}" class="vchip ${v.id === id ? 'on' : ''}" style="--c:${esc(vz ? '#0B2D5B' : (vs?.color || '#9E9E9E'))}"><span class="mono xs">${vz ? 'ZON' : esc(abbr(vs?.name))}</span>${esc(vz ? (v.zone || 'Zone') : (vs?.name || ''))}<em>${vo.pct === null ? '—' : Math.round(vo.pct * 100) + '%'}</em></a>`;
  }).join('')}${cloud.can('audit') ? `<button type="button" class="vchip vadd" id="v-add">${ic('plus', 16)} Entreprise</button>` : ''}</div></div>` : '';
  const isZone = subIdsOf(insp).length === 0;
  // audit de zone (seul) : on peut y ajouter les entreprises rencontrées
  const zoneAdd = isZone && siblings.length <= 1 && cloud.can('audit') ? `<button type="button" class="card link row zone-add" id="v-add">
      <span class="ic-round">${ic('plus')}</span><span class="grow"><b>Auditer une entreprise dans cette zone</b><span class="muted small">Une ou plusieurs — un audit et un score par entreprise, regroupés avec cette zone</span></span>${ic('chevron')}</button>` : '';
  const teamActs = subIdsOf(insp).length === 1 ? await teamOpenActions(insp.subId) : [];
  const prev = await lastAudit(insp);
  const prevPct = prev ? overallScore(prev.scores, prev.bonus, prev.penalty).pct : null;
  const draw = () => {
    const o = overallScore(insp.scores, insp.bonus, insp.penalty);
    const done = o.themes.reduce((a, t) => a + t.done, 0);
    const next = o.themes.find(t => t.done < t.total);
    view.innerHTML = visitBar + zoneAdd + `
      <div class="card score-card">
        <div><div class="score-big" style="--sc:${o.pct === null ? 'var(--muted)' : o.rating.color};--sct:${o.pct === null ? 'var(--muted)' : textTone(o.rating.color)}">${o.pct === null ? '—' : Math.round(o.pct * 100) + '<small>%</small>'}</div>
          ${o.pct === null ? '<span class="muted small">Pas encore noté</span>' : ratingChip(o.pct)}</div>
        <div class="score-meta"><b>${done} / 124</b><span>critères</span>
          <span class="muted small">${esc(insp.inspectors || '')}</span></div>
      </div>
      ${prev ? `<a class="prev-line" href="#/insp/${prev.id}/sum">${ic('clock', 16)}<span>Dernier audit le ${dateFR(prev.date)} : <b>${prevPct === null ? '—' : Math.round(prevPct * 100) + ' %'}</b> — anciennes notes affichées sous chaque critère</span></a>` : ''}
      ${next ? `<a class="btn primary big" href="#/insp/${id}/t/${next.theme.ref}" style="margin-bottom:10px">${done ? 'Continuer' : 'Commencer'} : ${esc(next.theme.ref.replace('.0', ''))}. ${esc(next.theme.name)}</a>` : `<a class="btn primary big" href="#/insp/${id}/sum" style="margin-bottom:10px">${ic('check')} Audit complet — voir le résumé</a>`}
      <a class="card link row loc-row" href="${insp.pin ? `#/map?plan=${insp.planId}&insp=${id}` : `#/insp/${id}/edit`}">
        <span class="ic-round">${ic('pin')}</span>
        <span class="grow"><b>${insp.pin ? (insp.zone ? esc(insp.zone) : 'Zone localisée') : 'Localiser sur le plan'}</b><div class="muted small">${insp.pin ? 'Voir sur le plan' : 'Facultatif'}</div></span>${ic('chevron')}</a>
      <div class="toolbar three">
        <a href="#/insp/${id}/sum">${ic('file')}<span>Résumé</span></a>
        ${cloud.can('export') ? `<button id="exp">${ic('share')}<span>Exporter</span></button>` : ''}
        <a href="#/actions?insp=${id}">${ic('list')}<span>Actions${acts.length ? ` (${acts.length})` : ''}</span></a>
      </div>
      <div class="section-head"><span>Thèmes</span><span class="muted small">${o.countedThemes}/19 notés</span></div>
      ${o.themes.map(t => {
        const allNA = t.na === t.total;
        return `<div class="theme-row ${t.done === t.total ? 'complete' : ''}">
          <a class="grow row" href="#/insp/${id}/t/${t.theme.ref}">
            <span class="num">${t.theme.ref.replace('.0', '')}</span>
            <span class="grow"><b>${esc(t.theme.name)}</b><span class="muted small">${allNA ? 'Non applicable' : `${t.done} / ${t.total}`}</span></span>
            ${allNA ? '<span class="badge none">N/A</span>' : t.done ? badge(t.pct) : '<span class="badge none">—</span>'}${ic('chevron', 18)}</a></div>`;
      }).join('')}
      <div class="section-head"><span>Bonnes pratiques</span><span class="muted small">${(insp.goods || []).length || ''}</span></div>
      ${(insp.goods || []).map(goodCard).join('')}
      <button class="btn block good-add" id="g-add">${ic('plus', 18)} Ajouter une bonne pratique</button>
      ${subIdsOf(insp).length === 1 ? `<div class="section-head"><span>Fin d’audit</span></div>
      <div class="card sig-card">${insp.signature ? `<div class="row"><img class="sig-img" data-sigimg="${insp.signature.blobId}" alt="signature"><span class="grow"><b>${esc(insp.signature.name)}</b><span class="muted small">${esc(insp.signature.role || '')} · signé le ${dateFR(insp.signature.date.slice(0, 10))}</span></span></div>
        <button class="btn block" id="sig" style="margin-top:10px">Refaire la signature</button>` : `<b>Faire signer le responsable de ${esc(subs[insp.subId]?.name || 'l’entreprise')}</b><span class="muted small">Facultatif — la signature apparaît dans le rapport PDF.</span>
        <button class="btn block" id="sig" style="margin-top:10px">${ic('edit', 18)} Signer sur l’écran</button>`}</div>` : ''}`;
    if ($('#exp')) $('#exp').onclick = () => exportSheet([insp]);
    $('#v-add')?.addEventListener('click', () => addCompaniesToVisit(insp, siblings, subs));
    $('#g-add')?.addEventListener('click', async () => { if (await goodSheet(insp)) draw(); });
    view.querySelectorAll('[data-good]').forEach(b => b.onclick = async () => { if (await goodSheet(insp, { good: (insp.goods || []).find(g => g.id === b.dataset.good) })) draw(); });
    $('#sig')?.addEventListener('click', async () => { if (await signatureSheet(insp, subs)) draw(); });
    view.querySelectorAll('[data-sigimg]').forEach(async im => { { const u = await db.blobURL(im.dataset.sigimg); if (u) im.src = u; } });
    // actions encore ouvertes chez cette entreprise, signalées par d'autres HSE : à vérifier sur place
    const themesHead = [...view.querySelectorAll('.section-head')].find(h => /Thèmes/.test(h.textContent));
    if (teamActs.length) (themesHead || view).insertAdjacentHTML(themesHead ? 'beforebegin' : 'beforeend', `<div class="section-head"><span>À vérifier · signalé par l’équipe</span><span class="muted small">${teamActs.length}</span></div>
      <p class="muted small" style="margin:-4px 2px 8px">Actions encore ouvertes chez ${esc(subs[insp.subId]?.name || '')}, relevées par d’autres HSE.</p>
      ${teamActs.slice(0, 6).map(a => actionCard(a, subs)).join('')}`);
  };
  draw();
  view.addEventListener('click', async e => {
    const b = e.target.closest('[data-na]'); if (!b) return;
    const th = THEMES.find(t => t.ref === b.dataset.na);
    insp.scores ||= {};
    const allNA = th.criteria.every(c => insp.scores[c.ref]?.v === NA);
    if (!allNA && th.criteria.some(c => typeof insp.scores[c.ref]?.v === 'number') &&
      !await confirmBox(`Marquer « ${th.name} » N/A ?`, 'Les notes déjà saisies dans ce thème seront remplacées.', 'Tout en N/A', 'primary')) return;
    for (const c of th.criteria) { insp.scores[c.ref] = { ...(insp.scores[c.ref] || {}), v: allNA ? null : NA }; }
    await db.put('inspections', insp); draw();
  });
}

async function vTheme(id, ref) {
  const insp = await db.get('inspections', id);
  if (!insp) return vNotFound();
  if (isLocked(insp)) { location.replace('#/insp/' + id); return; }
  keepAwake();
  db.setMeta('lastInsp', { id, ref, at: Date.now() }).catch(() => {});
  const th = THEMES.find(t => t.ref === ref);
  const idx = THEMES.indexOf(th);
  insp.scores ||= {};
  setTop({ title: th.name, sub: `Thème ${idx + 1} / ${THEMES.length}`, back: '#/insp/' + id, actions: [helpAction] });
  const acts = await db.byIndex('actions', 'inspectionId', id);
  const save = debounce(() => db.put('inspections', insp), 350);
  onCleanup(() => save.flush());
  const sc = ref => (insp.scores[ref] ||= { v: null, c: '', photos: [] });
  // repère : la note donnée au même critère lors du dernier audit de cette entreprise (rien n'est recopié)
  const prev = await lastAudit(insp);
  const PV = { 0: '#C62828', 1: '#C62828', 2: '#EF6C00', 3: '#FBC02D', 4: '#43A047', 5: '#1B5E20' };
  const prevNote = c => {
    const p = prev?.scores?.[c.ref]; if (!p || p.v === null || p.v === undefined) return '';
    const v = p.v === NA ? 'N/A' : p.v;
    return `<div class="prev-note"><span>Dernier audit ${dateFR(prev.date).slice(0, 5)}</span><b class="pvn" style="--pv:${PV[p.v] || '#9E9E9E'};color:${p.v === 2 || p.v === 3 || p.v === NA ? '#111' : '#fff'}">${v}</b>${p.c ? `<em>${esc(p.c)}</em>` : ''}</div>`;
  };

  view.innerHTML = `
    <div class="card row sticky-score" id="tscore"></div>
    ${th.criteria.map(c => {
      const s = insp.scores[c.ref] || {};
      const n = acts.filter(a => a.critRef === c.ref).length;
      return `<div class="card crit" data-ref="${c.ref}">
        <h3><small>${c.ref}</small>${esc(c.name)}</h3>
        ${prevNote(c)}
        <div class="scores">${[0, 1, 2, 3, 4, 5, NA].map(v => `<button type="button" data-v="${v}" class="${v === NA ? 'na' : ''} ${s.v === v ? 'on' : ''}">${v === NA ? 'N/A' : v}</button>`).join('')}</div>
        <div class="crit-tools3">
          <button type="button" class="tbtn ${s.c ? 'on' : ''}" data-cbtn>${ic('edit', 17)}<span>Constat</span></button>
          <label class="tbtn">${ic('camera', 17)}<span>Photo</span><input type="file" accept="image/*" class="hidden-input" data-photo-in multiple></label>
          ${cloud.can('actions') ? `<button type="button" class="tbtn ${n ? 'on' : ''}" data-act>${ic('plus', 17)}<span>Action${n ? ` (${n})` : ''}</span></button>` : ''}</div>
        <textarea class="in crit-c" placeholder="Constat / commentaire" data-c ${s.c || (typeof s.v === 'number' && s.v <= 2) ? '' : 'hidden'}>${esc(s.c || '')}</textarea>
        <div class="thumbs" data-thumbs></div><div class="good-slot" data-gs></div></div>`;
    }).join('')}
    <p class="muted small swipe-hint">Glissez à gauche ou à droite pour changer de thème</p>
    <div class="btns">
      ${idx > 0 ? `<a class="btn" href="#/insp/${id}/t/${THEMES[idx - 1].ref}">‹ ${THEMES[idx - 1].ref.replace('.0', '')}</a>` : '<span></span>'}
      ${idx < THEMES.length - 1 ? `<a class="btn primary" href="#/insp/${id}/t/${THEMES[idx + 1].ref}">${THEMES[idx + 1].ref.replace('.0', '')} ›</a>` : `<a class="btn primary" href="#/insp/${id}/sum">Résumé ›</a>`}
    </div>`;

  const drawScore = () => {
    const t = themeScore(th, insp.scores);
    const allNA = th.criteria.every(c => insp.scores[c.ref]?.v === NA);
    $('#tscore').innerHTML = `<div class="grow"><b>Score du thème</b><div class="muted small">${t.done}/${t.total} traités${t.max ? ` · ${t.sum}/${t.max} pts` : ''}</div></div>
      <button type="button" class="na-btn ${allNA ? 'on' : ''}" id="th-na" aria-label="Thème non applicable" title="Tout le thème non applicable">N/A</button>
      ${t.done === 0 || allNA ? '<span class="badge none">—</span>' : badge(t.pct)}`;
  };
  const drawThumbs = async card => { card.querySelector('[data-thumbs]').innerHTML = await thumbsHTML(insp.scores[card.dataset.ref]?.photos); };
  // note 5 : proposer de la noter comme bonne pratique (reconnaissance positive)
  const drawGood = card => {
    const ref = card.dataset.ref, g = (insp.goods || []).find(x => x.critRef === ref), v = insp.scores[ref]?.v;
    card.querySelector('[data-gs]').innerHTML = g ? `<button type="button" class="good-chip" data-goodedit>${ic('check', 16)} Bonne pratique : ${esc(g.text || 'voir')}</button>`
      : v === 5 ? `<button type="button" class="good-link sm" data-goodnew>${ic('plus', 15)} Bonne pratique</button>` : '';
  };
  drawScore();
  view.querySelectorAll('.crit').forEach(c => { drawThumbs(c); drawGood(c); });

  // tout le thème N/A d'un toucher (ex. Plongée), sans revenir à l'écran de l'audit
  view.addEventListener('click', async e => {
    if (!e.target.closest('#th-na')) return;
    const allNA = th.criteria.every(c => insp.scores[c.ref]?.v === NA);
    if (!allNA && th.criteria.some(c => typeof insp.scores[c.ref]?.v === 'number') &&
      !await confirmBox(`Marquer « ${th.name} » N/A ?`, 'Les notes déjà saisies dans ce thème seront remplacées.', 'Tout en N/A', 'primary')) return;
    for (const c of th.criteria) sc(c.ref).v = allNA ? null : NA;
    await db.put('inspections', insp); toast(allNA ? 'Thème réactivé' : 'Thème entier en N/A'); render();
  });
  view.addEventListener('click', async e => {
    const card = e.target.closest('.crit'); if (!card) return;
    const cref = card.dataset.ref;
    const vb = e.target.closest('[data-v]');
    if (vb) {
      const v = vb.dataset.v === NA ? NA : Number(vb.dataset.v);
      const s = sc(cref);
      s.v = s.v === v ? null : v;
      card.querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b === vb && s.v !== null));
      navigator.vibrate?.(15);
      save.flush(); drawScore(); drawGood(card);
      // note 0 à 2 : la case « constat » s'ouvre d'elle-même
      if (typeof s.v === 'number' && s.v <= 2) card.querySelector('[data-c]').hidden = false;
      // passage automatique au critère suivant
      if (s.v !== null && !(typeof s.v === 'number' && s.v <= 2)) {
        const next = card.nextElementSibling;
        if (next?.classList.contains('crit')) setTimeout(() => next.scrollIntoView({ behavior: 'smooth', block: 'center' }), 180);
      }
      if (typeof s.v === 'number' && s.v <= 2 && cloud.can('actions')) {
        const existing = (await db.byIndex('actions', 'inspectionId', id)).filter(a => a.critRef === cref);
        if (!existing.length) {
          const go = await ask(`Note ${s.v} — action corrective ?`, `${esc(cref)} ${esc(criterionOfRef(cref).name)}`, [
            { label: 'Créer l’action corrective', value: true, cls: 'primary' }, { label: 'Plus tard', value: false }]);
          if (go) { const a = await createAction(insp, { subId: await chooseCompany(insp, (await maps()).subs), critRef: cref, observation: s.c || '', priority: s.v <= 1 ? 'High' : 'Medium' }); location.hash = '#/action/' + a.id; }
        }
      }
      return;
    }
    if (e.target.closest('[data-cbtn]')) { const t = card.querySelector('[data-c]'); t.hidden = false; t.focus(); return; }
    if (e.target.closest('[data-goodnew], [data-goodedit]')) {
      save.flush();
      await goodSheet(insp, { critRef: cref, good: (insp.goods || []).find(x => x.critRef === cref) || null });
      drawGood(card); return;
    }
    if (e.target.closest('[data-act]')) {
      const s = sc(cref);
      const a = await createAction(insp, { subId: await chooseCompany(insp, (await maps()).subs), critRef: cref, observation: s.c || '', priority: typeof s.v === 'number' && s.v <= 1 ? 'High' : 'Medium' });
      location.hash = '#/action/' + a.id; return;
    }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, async () => {
      const s = sc(cref); s.photos = s.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); drawThumbs(card);
    }, async nid => {
      const s = sc(cref), old = ph.dataset.photo; s.photos = s.photos.map(p => p === old ? nid : p); save.flush(); drawThumbs(card); db.deleteBlob(old).catch(() => {});
    });
  });
  // glisser à gauche / à droite : thème suivant / précédent
  let sw = null;
  view.addEventListener('touchstart', e => { if (e.touches.length === 1 && !e.target.closest('textarea, input')) sw = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() }; }, { passive: true });
  view.addEventListener('touchend', e => {
    if (!sw) return; const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y; const quick = Date.now() - sw.t < 600; sw = null;
    if (!quick || Math.abs(dx) < 90 || Math.abs(dy) > 50) return;
    const to = dx < 0 ? THEMES[idx + 1] : THEMES[idx - 1];
    if (to) location.hash = `#/insp/${id}/t/${to.ref}`; else if (dx < 0) location.hash = `#/insp/${id}/sum`;
  }, { passive: true });
  // reprise : on se place sur le 1er critère pas encore noté
  const firstTodo = [...view.querySelectorAll('.crit')].find(c => { const v = insp.scores[c.dataset.ref]?.v; return v === null || v === undefined; });
  if (firstTodo && firstTodo !== view.querySelector('.crit')) setTimeout(() => firstTodo.scrollIntoView({ block: 'center' }), 60);
  view.addEventListener('input', e => {
    if (!e.target.matches('[data-c]')) return;
    sc(e.target.closest('.crit').dataset.ref).c = e.target.value; save();
    e.target.closest('.crit').querySelector('[data-cbtn]')?.classList.toggle('on', !!e.target.value.trim());
  });
  view.addEventListener('change', async e => {
    if (!e.target.matches('[data-photo-in]')) return;
    const card = e.target.closest('.crit');
    toast('Compression des photos…');
    const ids = await addPhotos(e.target.files);
    const s = sc(card.dataset.ref); s.photos = [...(s.photos || []), ...ids];
    save.flush(); drawThumbs(card); e.target.value = ''; toast(ids.length > 1 ? `${ids.length} photos ajoutées — touchez-en une pour l’annoter` : 'Photo ajoutée — touchez-la pour l’annoter', 3000);
  });
}

/** Les 3 constats les plus graves (notes 0 à 2), puis l'évolution et les actions : ce qu'un directeur veut voir en 10 secondes */
function keyPointsHTML(insp, o, ctx) {
  if (o.pct === null) return '';
  const risks = THEMES.flatMap(th => th.criteria.map(c => ({ th, c, sc: insp.scores?.[c.ref] }))).filter(x => typeof x.sc?.v === 'number' && x.sc.v <= 2).sort((a, b) => a.sc.v - b.sc.v).slice(0, 3);
  const d = ctx.prevPct === null ? null : Math.round((o.pct - ctx.prevPct) * 100);
  return `<div class="card kp">
    <div class="kp-stats">
      <div><b class="${d === null ? '' : d >= 0 ? 'up' : 'down'}">${d === null ? '—' : `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)} pts`}</b><span>${ctx.prev ? 'vs dernier audit' : '1er audit'}</span></div>
      <div><b>${ctx.open.length}</b><span>action${ctx.open.length > 1 ? 's' : ''}</span></div>
      <div><b class="${ctx.late.length ? 'down' : ''}">${ctx.late.length}</b><span>en retard</span></div>
    </div>
    ${risks.length ? `<ol class="kp-risks">${risks.map(x => `<li><a href="#/insp/${insp.id}/t/${x.th.ref}"><span class="kp-v v${x.sc.v}">${x.sc.v}</span><span class="ellip">${esc(x.c.name)}</span></a></li>`).join('')}</ol>` : ''}
  </div>`;
}
async function vSummary(id) {
  const insp = await db.get('inspections', id);
  if (!insp) return vNotFound();
  if (isLocked(insp)) { location.replace('#/insp/' + id); return; }
  const { subs } = await maps();
  setTop({ title: 'Résumé', sub: auditLabel(insp, subs), back: '#/insp/' + id, actions: [helpAction] });
  const fnName = await firstName(); let firstDraw = true;
  // v4.59 : « points clés » pour la direction — évolution vs audit précédent de la même entreprise, actions liées
  const sid = (insp.subIds || [insp.subId]).filter(Boolean);
  const prev = (await db.all('inspections')).filter(x => !x.deleted && x.id !== insp.id && x.date && x.date < insp.date && (x.subIds || [x.subId]).some(v => sid.includes(v))).sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const linked = (await db.all('actions')).filter(a => !a.deleted && a.inspectionId === insp.id);
  const ctx = { prev, prevPct: prev ? overallScore(prev.scores || {}, prev.bonus, prev.penalty).pct : null, open: linked.filter(a => a.status !== 'Closed'), late: linked.filter(a => a.status !== 'Closed' && a.dueDate && a.dueDate < todayISO()) };
  const save = debounce(() => db.put('inspections', insp), 300);
  onCleanup(() => save.flush());
  view.innerHTML = `
    <div id="sum-out"></div>
    ${cloud.can('export') ? `<button class="btn primary block" id="exp" style="margin:12px 0">${ic('share')} Exporter (Excel / PDF)</button>` : ''}
    <div class="section-head"><span>Informations</span></div>
    <div class="card">
      <div class="ref-line"><span class="muted small">Référence</span><b>${esc(insp.ref)}</b></div>
      <label class="f">Projet / chantier</label><input class="in" data-k="site" value="${esc(insp.site || '')}">
      <label class="f">Date de l’audit</label><input class="in" type="date" data-k="date" value="${esc(insp.date)}">
      <label class="f">Inspecteur(s)</label><input class="in" data-k="inspectors" list="hse-list" value="${esc(insp.inspectors || '')}" autocomplete="off">
      <div class="btns" style="margin-bottom:0"><div><label class="f">Bonus BE SAFE</label><input class="in" type="number" inputmode="decimal" step="0.5" data-k="bonus" value="${Number(insp.bonus) || 0}"></div>
      <div><label class="f">Pénalité LSR</label><input class="in" type="number" inputmode="decimal" step="0.5" data-k="penalty" value="${Number(insp.penalty) || 0}"></div></div>
    </div>`;
  const draw = () => {
    const o = overallScore(insp.scores, insp.bonus, insp.penalty);
    const pc = o.pct === null ? 0 : Math.round(o.pct * 1000) / 10;
    const ringC = o.pct === null ? 'var(--line-2)' : ({ Excellent: '#1B5E20', Good: '#2E7D32', Satisfactory: '#A87900', Weak: '#C25A00', Unacceptable: '#C62828' })[o.rating.name];
    const done = auditState(insp).st === 'done';
    $('#sum-out').innerHTML = `
      <div class="sum-hero">
        <div class="score-ring ${firstDraw && o.pct !== null ? 'fill' : ''}" style="--p:${pc};--rc:${ringC}" role="img" aria-label="Score global ${fmtPct(o.pct)}"><div><b>${o.pct === null ? '—' : String(pc).replace('.', ',')}${o.pct === null ? '' : '<small> %</small>'}</b><span>score global</span></div></div>
        <div class="sum-id"><span class="chip ${tnCls(o.pct)}">${o.pct === null ? 'Pas encore noté' : rName(o.rating)}</span><b>${esc(auditLabel(insp, subs))}</b><span class="muted">${[insp.zone ? esc(insp.zone) : '', dateFR(insp.date), `${o.countedThemes} / 19 thèmes notés`].filter(Boolean).join('<br>')}</span></div>
      </div>
      ${done && fnName ? `<div class="sum-thanks">${ic('check', 18)} Audit complet, merci ${esc(fnName)}.</div>` : ''}
      ${keyPointsHTML(insp, o, ctx)}
      <div class="sum-list">${o.themes.map(t => {
        const w = t.pct === null ? 0 : Math.round(t.pct * 100), r = rating(t.pct);
        return `<a class="sum-row" href="#/insp/${id}/t/${t.theme.ref}">
          <span class="sum-n">${t.theme.ref.replace('.0', '')}</span>
          <span class="sum-main"><b>${esc(t.theme.name)}</b>
            <span class="sum-bar">${t.pct === null ? '' : `<i style="width:${w}%;background:${r.color}"></i>`}</span></span>
          ${t.pct === null ? `<span class="sum-na">${t.total && t.done === t.total ? 'N/A' : '—'}</span>` : `<span class="badge ${tnCls(t.pct)}">${w}%</span>`}</a>`;
      }).join('')}</div>`;
  };
  draw(); firstDraw = false;
  const big = view.querySelector('.score-ring.fill b');
  if (big && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const target = parseFloat(big.firstChild.textContent.replace(',', '.')), t0 = performance.now(), D = 1100;
    const ease = t => 1 - Math.pow(1 - t, 4);
    const step = now => { const t = Math.min(1, (now - t0) / D); big.firstChild.textContent = String(Math.round(target * ease(t) * 10) / 10).replace('.', ','); if (t < 1 && big.isConnected) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  view.addEventListener('input', e => {
    const k = e.target.dataset.k; if (!k) return;
    insp[k] = (k === 'bonus' || k === 'penalty') ? (parseFloat(e.target.value.replace(',', '.')) || 0) : e.target.value;
    save(); draw();
  });
  if ($('#exp')) $('#exp').onclick = () => exportSheet([insp]);
}


// ---------- export ----------
function exportSheet(insps, opts = {}) {
  const name = insps.length === 1 ? insps[0].ref : `PRT-export-${todayISO()}`;
  openSheet(`<h3>Exporter ${insps.length === 1 ? esc(insps[0].ref) : insps.length + ' inspections'}</h3>
    <div style="display:grid;gap:10px">
      <button class="btn block primary" data-x="xlsx">${insps.length === 1 ? 'Excel — fichier PRT d’origine rempli' : 'Excel (.xlsx) — 4 feuilles PRT'}</button>
      ${insps.length === 1 ? '<button class="btn block primary" data-x="pdf">Rapport PDF — personnaliser puis générer</button>' : ''}
      <button class="btn block" data-close>Annuler</button></div>`,
    (el, close) => el.addEventListener('click', async e => {
      const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
      if (x === 'pdf') { close(); location.hash = `#/insp/${insps[0].id}/report`; return; }
      el.innerHTML = '<h3>Génération en cours…</h3><p class="muted">Quelques secondes, surtout avec des photos.</p>';
      try {
        const blob = x === 'xlsx' ? await buildXLSX(insps, opts) : await buildPDF(insps[0]);
        close(); readySheet(new File([blob], `${name}.${x}`, { type: blob.type }));
      } catch (err) { console.error(err); close(); toast('Erreur export : ' + err.message, 4000); }
    }));
}
/** Export « données brutes » pour Power BI : des tableaux plats, une ligne = un enregistrement,
 *  1re ligne = en-têtes, dates en vraies dates, scores en nombres (0–1), identifiants pour relier les feuilles. */
// ---------- tableaux PC : clic sur une ligne = ouvrir ; clic sur un titre = trier (tous les tableaux .inc-table) ----------
document.addEventListener('click', e => {
  const th = e.target.closest('.inc-table .items-table th'); if (th) {
    const tb = th.closest('table'), body = tb.tBodies[0], idx = [...th.parentNode.children].indexOf(th), d = th.dataset.dir === '1' ? -1 : 1;
    tb.querySelectorAll('th').forEach(x => { if (x !== th) { delete x.dataset.dir; x.classList.remove('on'); } }); th.dataset.dir = d; th.classList.add('on');
    const key = tr => { const t = (tr.children[idx]?.innerText || '').trim(), m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? m[3] + m[2] + m[1] : t.toLowerCase(); };
    [...body.rows].filter(r => r.children.length > 1).sort((a, b) => key(a).localeCompare(key(b), 'fr', { numeric: true }) * d).forEach(r => body.appendChild(r));
    return;
  }
  const tr = e.target.closest('.inc-table tr[data-href], .dash-rank tr[data-href]'); if (tr && !e.target.closest('a, button, select, input')) location.hash = tr.dataset.href;
});
// ---------- barre de liste commune : période (comme Oasis), recherche, export Excel de ce qui est affiché ----------
const LT = { f: {}, last: {}, more: {} };
// v5.2 : les longues listes s'affichent par paquets de 50 (rapide même avec des centaines de fiches) ; un bouton affiche la suite
const LT_STEP = 50;
function ltCut(key, list, host) {
  const n = LT.more[key] || LT_STEP;
  queueMicrotask(() => {
    const h = view.querySelector(host); if (!h) return; h.querySelector(':scope > .lt-more')?.remove();
    const rest = list.length - n; if (rest <= 0) return;
    h.insertAdjacentHTML('beforeend', `<button type="button" class="btn block lt-more" data-ltmore="${key}">Afficher ${Math.min(LT_STEP, rest)} de plus<span class="muted small"> · ${n} sur ${list.length}</span></button>`);
  });
  return list.slice(0, n);
}
function ltOK(key, d) {
  const f = LT.f[key] || {}, p = f.p || ''; if (!p) return true; if (!d) return false; d = d.slice(0, 10);
  const t = todayISO(), now = new Date();
  if (p === 'today') return d === t;
  if (/^\d+$/.test(p)) return d >= todayISO(-+p);
  if (p === 'week') { const m = new Date(now); m.setDate(now.getDate() - ((now.getDay() + 6) % 7)); return d >= m.toISOString().slice(0, 10); }
  if (p === 'month') return d.slice(0, 7) === t.slice(0, 7);
  if (p === 'year') return d.slice(0, 4) === t.slice(0, 4);
  if (p === 'y') return !f.y || d.slice(0, 4) === f.y;
  if (p === 'range') return (!f.a || d >= f.a) && (!f.b || d <= f.b);
  return true;
}
const ltNorm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** filtre une liste par période et recherche, et la garde pour l'export */
function lt(key, arr, dateOf, textOf) {
  const q = ltNorm(LT.f[key]?.q).trim();
  const out = arr.filter(x => ltOK(key, dateOf(x)) && (!q || ltNorm(textOf(x)).includes(q)));
  LT.last[key] = out; const n = view.querySelector(`[data-lt="${key}"] .lt-n`); if (n) n.textContent = out.length; return out;
}
function ltBar(key, opt = {}) {
  const f = LT.f[key] ||= {}, y = new Date().getFullYear();
  if (opt.tog === false) (LT.noTog ||= {})[key] = 1; const tog = !LT.noTog?.[key];
  return `<div class="lt-wrap${tog ? ' lt-g' : ''}${tog && f.open ? ' open' : ''}" data-lt="${key}"><label class="lt-s">${ic('search', 18)}<input class="lt-q" type="search" placeholder="Rechercher" value="${esc(f.q || '')}" aria-label="Rechercher" enterkeyhint="search"></label>
    ${tog ? `<button type="button" class="btn lt-tog" aria-expanded="${!!f.open}">${ic('filter', 18)}<span>Filtres</span><span class="eq-n lt-fn" hidden></span></button>` : ''}
    <div class="lt-bar"><span class="lt-pw ${f.p ? 'set' : ''}">${ic('clock', 16)}<select class="lt-p" aria-label="Période">${LT_P.map(([v, l]) => `<option value="${v}" ${(f.p || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${ic('chevron', 14)}</span>
    <button type="button" class="lt-x" title="Exporter la liste affichée (Excel)">${ic('download', 16)}<span>Exporter</span><small class="lt-n"></small></button></div>
    ${f.p === 'y' ? `<div class="lt-more"><select class="in lt-y">${[0, 1, 2, 3, 4].map(k => `<option ${f.y === String(y - k) ? 'selected' : ''}>${y - k}</option>`).join('')}</select></div>` : ''}
    ${f.p === 'range' ? `<div class="lt-more"><input class="in lt-a" type="date" value="${esc(f.a || '')}" aria-label="Début"><span class="muted">au</span><input class="in lt-b" type="date" value="${esc(f.b || '')}" aria-label="Fin"></div>` : ''}${tog ? '<div class="lt-extra"></div>' : ''}</div>`;
}
/** sheet = nom de la feuille de l'export (Incidents, Permis, …) */
function ltBind(key, draw, sheet) {
  const f = LT.f[key] ||= {}; let keep = null;
  LT.more[key] = LT_STEP;
  view.addEventListener('click', e => { const b = e.target.closest('[data-ltmore]'); if (b && b.dataset.ltmore === key) { LT.more[key] = (LT.more[key] || LT_STEP) + LT_STEP; draw(); } });
  const bind = () => {
    const w = view.querySelector(`[data-lt="${key}"]`); if (!w) return;
    // v4.79 : les filtres propres au module (entreprise, type…) rejoignent la barre ; sur téléphone tout est replié derrière « Filtres »
    const ex = w.querySelector('.lt-extra');
    if (ex) {
      (keep || [...view.querySelectorAll(':scope > select.in')]).forEach(el => ex.append(el)); keep = null;
      const cnt = () => { const n = (f.p ? 1 : 0) + [...ex.querySelectorAll('select')].filter(x => x.value).length, b = w.querySelector('.lt-fn'); if (b) { b.textContent = n; b.hidden = !n; } };
      cnt(); w.addEventListener('change', () => setTimeout(cnt, 30));
      w.querySelector('.lt-tog').onclick = () => { f.open = !f.open; w.classList.toggle('open', f.open); w.querySelector('.lt-tog').setAttribute('aria-expanded', String(f.open)); };
    }
    w.querySelector('.lt-p').onchange = e => { f.p = e.target.value; if (f.p === 'y' && !f.y) f.y = String(new Date().getFullYear()); keep = ex ? [...ex.children] : null; w.outerHTML = ltBar(key); bind(); draw(); };
    w.querySelector('.lt-q').oninput = debounce(e => { f.q = e.target.value; LT.more[key] = LT_STEP; draw(); }, 200);
    w.querySelector('.lt-x').addEventListener('click', async () => {
      const l = LT.last[key] || []; if (!l.length) return toast('Rien à exporter avec ces filtres');
      try { toast('Préparation du fichier Excel…'); await exportPowerBI({ only: sheet, ids: new Set(l.map(x => x.id)) }); } catch (err) { toast('Export impossible : ' + (err?.message || err), 5000); }
    });
    w.querySelectorAll('.lt-y, .lt-a, .lt-b').forEach(el => el.onchange = () => { if (el.classList.contains('lt-y')) f.y = el.value; if (el.classList.contains('lt-a')) f.a = el.value; if (el.classList.contains('lt-b')) f.b = el.value; draw(); });
  };
  bind();
}
async function exportPowerBI(opts = {}) {
  const XLSX = await lib('xlsx');
  const admin = cloud.isAdmin();
  const projects = await db.all('projects'), plans = await db.all('plans'), subsL = await db.all('subs');
  const subs = Object.fromEntries(subsL.map(x => [x.id, x]));
  const sel = r => !opts.ids || opts.ids.has(r.id);
  const insps = (admin ? await db.all('inspections') : await pAll('inspections')).filter(i => !i.deleted && (opts.only ? opts.only === 'Audits' && sel(i) : true)).sort((a, b) => a.date.localeCompare(b.date));
  const acts = (admin ? await db.all('actions') : await pAll('actions')).filter(a => !a.deleted);
  if (!insps.length && !opts.only) return toast('Aucun audit à exporter');
  const D = iso => iso ? new Date(iso + 'T12:00:00') : null;
  const r3 = v => v === null || v === undefined ? null : Math.round(v * 1000) / 1000;
  const week = iso => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + 3 - (d.getDay() + 6) % 7); const y = new Date(d.getFullYear(), 0, 4); return 1 + Math.round(((d - y) / 864e5 - 3 + (y.getDay() + 6) % 7) / 7); };
  const projName = i => projects.find(p => p.id === pid(i))?.name || '';
  const who = i => i.inspectors || '';
  const crName = ref => criterionOfRef(ref)?.name || ref;
  // 1) Audits : tout l'audit sur une seule ligne (+ une colonne par thème)
  // visite lisible : « 19/11 · Zone B · n°1 » (audits faits ensemble lors d'un même passage)
  const visitLbl = {}, visitN = {};
  for (const i of insps) {
    if (!i.visitId || visitLbl[i.visitId]) continue;
    const base = `${i.date.slice(8, 10)}/${i.date.slice(5, 7)} · ${i.zone || 'Sans zone'}`;
    visitN[base] = (visitN[base] || 0) + 1; visitLbl[i.visitId] = `${base} · n°${visitN[base]}`;
  }
  const auditRows = [];
  for (const i of insps) {
    const o = overallScore(i.scores, i.bonus, i.penalty), st = auditState(i), ids = namedSubs(i, subs);
    const ia = acts.filter(a => a.inspectionId === i.id);
    const row = {
      audit_id: i.id, date: D(i.date), annee: +i.date.slice(0, 4), mois: i.date.slice(0, 7), semaine: week(i.date),
      projet: projName(i), plan: plans.find(p => p.id === i.planId)?.name || '', zone: i.zone || '',
      visite: visitLbl[i.visitId] || '', type_audit: ids.length ? 'Entreprise' : 'Zone',
      entreprise: ids.map(id => subs[id].name).join(', '), type_entreprise: ids.length === 1 ? typeOf(subs[ids[0]]).label : '',
      hse: who(i), statut: ST_TAG[st.st], criteres_notes: st.n, criteres_total: 124,
      score_global: r3(o.pct), bonus: +i.bonus || 0, penalite: +i.penalty || 0,
      infractions: Object.entries(i.scores || {}).filter(([r, x]) => criterionOfRef(r) && typeof x?.v === 'number' && x.v <= 2).length,
      photos: Object.values(i.scores || {}).reduce((t, x) => t + (x?.photos || []).length, 0),
      actions: ia.length, actions_ouvertes: ia.filter(a => a.status !== 'Closed').length, actions_en_retard: ia.filter(isLate).length,
      bonnes_pratiques: (i.goods || []).length, signe: i.signature ? 'Oui' : 'Non', signataire: i.signature?.name || '', reference: i.ref || '',
    };
    for (const t of o.themes) row[`T${String(parseInt(t.theme.ref, 10)).padStart(2, '0')} ${t.theme.name}`] = t.done ? r3(t.pct) : null;
    auditRows.push(row);
  }
  // 2) Critères : une ligne par critère noté (pour les infractions, les thèmes, les tendances)
  const critRows = [];
  for (const i of insps) {
    const ids = namedSubs(i, subs);
    for (const [ref, x] of Object.entries(i.scores || {})) {
      const c = criterionOfRef(ref); if (!c || x?.v === null || x?.v === undefined) continue;
      const th = themeOfRef(ref), na = x.v === NA;
      critRows.push({ audit_id: i.id, date: D(i.date), projet: projName(i), zone: i.zone || '', entreprise: ids.map(id => subs[id].name).join(', '), hse: who(i),
        theme_ref: th.ref, theme: th.name, critere_ref: ref, critere: crName(ref), note: na ? null : x.v, na: na ? 'Oui' : 'Non',
        infraction: !na && x.v <= 2 ? 1 : 0, regle_vitale: /LSR/.test(th.name) ? 'Oui' : 'Non', commentaire: x.c || '', photos: (x.photos || []).length });
    }
  }
  // 3) Actions : une ligne par action corrective
  const actRows = acts.filter(sel).map(a => {
    const i = insps.find(x => x.id === a.inspectionId);
    const late = isLate(a), due = a.dueDate ? D(a.dueDate) : null;
    return { action_id: a.id, audit_id: a.inspectionId || '', date_audit: i ? D(i.date) : null, projet: i ? projName(i) : (projects.find(p => p.id === a.projectId)?.name || ''),
      zone: i?.zone || '', entreprise: subs[a.subId]?.name || '', hse: i ? who(i) : '', critere_ref: a.critRef || '', critere: a.critRef ? crName(a.critRef) : '',
      constat: a.observation || '', action_corrective: a.corrective || '', responsable: a.responsibility || '', priorite: a.priority || '', statut: a.status || '',
      statut_fr: STATUS_FR[a.status || 'Open'] || '', cree_par: a.owner ? personFull(a.owner, '') : '', assignee_a: a.assignee ? personFull(a.assignee, '') : '', verificateur: a.verifier ? personFull(a.verifier, '') : '',
      refusee: (a.history || []).some(h => h.what === 'refuse') ? 'Oui' : 'Non',
      echeance: due, cloturee_le: a.closedAt ? D(a.closedAt) : null, en_retard: late ? 'Oui' : 'Non',
      jours_de_retard: late && due ? Math.max(0, Math.round((Date.now() - due) / 864e5)) : 0, photos_avant: (a.photos || []).length, photos_apres: (a.photosAfter || []).length };
  });
  // 4) Observations : une ligne par observation (séparées des audits)
  const obsRows = (admin ? await db.all('observations') : await pAll('observations')).filter(o => !o.deleted && sel(o)).map(o => {
    const th = o.themeRef && THEMES.find(t => t.ref === o.themeRef), sc = th && o.rate ? themeScore(th, o.scores || {}) : null;
    return { observation_id: o.id, date: D(o.date), projet: projects.find(p => p.id === o.projectId)?.name || '', type: OBS_TYPES[o.type]?.l || '', entreprise: subs[o.subId]?.name || '',
      zone: o.zone || '', theme: o.themeRef ? themeLabel(o.themeRef) : 'Observation générale', score_theme: sc && sc.pct !== null ? r3(sc.pct) : null,
      description: o.description || '', mesure_immediate: o.immediate || '', par: personFull(o.owner, o.inspectors || ''), photos: (o.photos || []).length,
      actions_liees: acts.filter(a => a.obsId === o.id).length };
  });
  const wb = XLSX.utils.book_new();
  const add = (rows, name, widths) => {
    if (opts.only && name !== opts.only) return;
    const ws = XLSX.utils.json_to_sheet(rows, { cellDates: true, dateNF: 'dd/mm/yyyy' });
    const keys = Object.keys(rows[0] || {}); ws['!cols'] = keys.map(k => ({ wch: widths?.[k] || Math.min(40, Math.max(10, k.length + 2)) }));
    if (rows.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: keys.length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  if (auditRows.length || !opts.only) add(auditRows, 'Audits', { visite: 26, entreprise: 22, hse: 18, projet: 14, zone: 16, reference: 26 });
  if (!opts.only) add(critRows, 'Criteres', { theme: 30, critere: 40, commentaire: 40, entreprise: 22 });
  if (actRows.length) add(actRows, 'Actions', { constat: 40, action_corrective: 40, critere: 34, entreprise: 22 });
  if (obsRows.length) add(obsRows, 'Observations', { description: 40, mesure_immediate: 34, theme: 30, entreprise: 22 });
  const incRows = (admin ? await db.all('incidents') : await pAll('incidents')).filter(x => !x.deleted && x.stage !== 'draft' && sel(x)).map(x => ({
    incident_id: x.ref || x.id, date: D(x.date), heure: x.time || '', projet: projects.find(p => p.id === x.projectId)?.name || '', etape: STAGES[x.stage]?.l || x.stage, etape_fr: STAGES[x.stage]?.fr || '',
    type: (x.types || []).join(', '), sous_type: Object.values(x.subtypes || {}).filter(Boolean).join(', '), activite: x.activity || '', gravite_reelle: x.severity || '', gravite_potentielle: x.potential || '',
    description: x.title || '', ce_qui_s_est_passe: x.what || '', mesure_immediate: x.immediate || '', zone: x.zone || '', entreprise: subs[x.subId]?.name || '',
    employe_par: x.injury?.employer || '', classification: x.injury?.classification || '', jours_perdus: x.injury?.daysLost ?? null, jours_adaptes: x.injury?.restrictedDays ?? null,
    mecanisme: x.injury?.mechanism || '', partie_du_corps: x.injury?.bodyPart || '', lie_au_travail: x.injury?.workRelated === 'yes' ? 'Work Related' : x.injury?.workRelated === 'no' ? 'Non' : '',
    point_chaud: x.hotWork === true ? 'Oui' : x.hotWork === false ? 'Non' : '', temoins: (x.witnessList || []).length, enquete: x.validation?.result === 'rca' ? 'RCA' : x.validation?.at ? 'Simple' : '',
    lsr: x.investigation?.lsr || '', declare_par: personFull(x.owner, x.reporterName || ''), qhse: (x.qhse || []).map(p => personFull(p, '')).join(', '), responsable: personFull(x.manager, ''),
    actions_liees: acts.filter(a => a.incidentId === x.id).length, cloture_le: x.closedAt ? D(x.closedAt.slice(0, 10)) : null }));
  const permRows = (admin ? await db.all('permits') : await pAll('permits')).filter(x => !x.deleted && x.status !== 'draft' && sel(x)).map(x => ({
    permis: x.ref, type: PERMIT_TYPES[x.type]?.l || x.type, statut: PSTATUS[x.status]?.fr || x.status, etape: x.status === 'pending' ? x.step + 1 : null, en_attente_de: x.status === 'pending' ? personFull(x.approver, '') : '',
    entreprise: subs[x.subId]?.name || x.company || '', titulaire: x.holderName || '', zone: x.zone || '', debut: D(x.startDate), heure_debut: x.startTime || '', fin: D(x.endDate), heure_fin: x.endTime || '',
    description: x.description || '', coshh: (x.chems || []).length, rams: x.ramsId || '', refus: x.refusal?.note || '', refuse_par: x.refusal ? personFull(x.refusal.by, '') : '', approuve_le: x.approvedAt ? D(x.approvedAt.slice(0, 10)) : null }));
  const evRows = (admin ? await db.all('events') : await pAll('events')).filter(x => !x.deleted && sel(x)).map(evNorm).map(x => ({ date: D(x.date), heure: x.time || '', statut: x.mode === 'plan' ? 'Planifié' : 'Enregistré', type: EVENT_TYPES[x.type]?.en || x.type, sujet: x.title || '',
    anime_par: x.presenter || '', duree: x.durationH || '', participants: x.headcount || (x.attendees || []).length || 0, externes: x.externals ?? null, declare_par: x.reportedBy || '', signatures: (x.attendees || []).length, entreprises: (x.subIds || []).map(id => subs[id]?.name).filter(Boolean).join(', '), zone: x.zone || '', certifiante: x.certifying === true ? 'Oui' : x.certifying === false ? 'Non' : '', certificat: x.certName || '', organisme: x.certBody || '', validite: x.certYears || '', valable_jusqu_au: evCertUntil(x) ? D(evCertUntil(x)) : null, invites: (x.invitees || []).length }));
  const meRows = (await pAll('metrics')).filter(x => !x.deleted).map(x => ({ metric_id: metRef(x), annee: +x.year || null, mois: +x.month || null, etape: MET_ST[x.status]?.fr || '', perimetre: x.scope === 'office' ? 'Bureau' : 'Chantier', bureau: x.office || '', pays: x.country || '',
    declare_par: x.reporterName || '', activites: x.active === false ? 'Non' : 'Oui', ...Object.fromEntries(MET_CATS.flatMap(([k]) => [[`heures_${k}`, x.hours?.[k]?.h ?? null], [`personnes_${k}`, x.hours?.[k]?.n ?? null]])), heures_total: metHours(x), revue_mensuelle: x.perfReview === true ? 'Oui' : x.perfReview === false ? 'Non' : '' }));
  if (meRows.length) add(meRows, 'Indicateurs HSE', { metric_id: 14 });
  const eqRows = (await pAll('equipment')).filter(x => !x.deleted && !x.bulk && sel(x)).map(eqNorm).map(x => ({ equipement_id: eqRef(x), statut: EQ_ST[eqState(x)].fr, magasin: eqStocked(x) ? eqStockFR(x) : '', operateur: x.operator || '', feux_verts: x.gates ? ['g1', 'g2', 'g3'].filter(g => ['ok', 'na'].includes(x.gates[g]?.st)).length + '/3' : '', type: EQ_CATS[x.cat]?.l || '', precision: x.sub || x.subOther || '', nom: x.name || '', fabricant: x.manufacturer || '', modele: x.model || '', numero_serie: x.serial || '',
    proprietaire: EQ_OWN[x.ownership] || '', entreprise: subs[x.subId]?.name || '', zone: x.zone || '', exigences: eqReqs(x).map(r => EQ_REQ[r][0]).join(', '), dernier_controle: D(eqLast(x)), prochain_controle: D(eqNext(x)),
    ...Object.fromEntries(Object.keys(EQ_REQ).flatMap(r => [[`dernier_${r}`, D(x.last?.[r])], [`prochain_${r}`, D(x.next?.[r])]])), arrivee: D(x.arrival), responsable: x.responsible || '', utilise_par: x.usedBy || '' }));
  if (eqRows.length) add(eqRows, 'Equipements', { type: 24, precision: 28 });
  const chRows = (await pAll('chemicals')).filter(x => !x.deleted && sel(x)).map(x => ({ produit: x.name || '', stage: chStage(x), fabricant: x.manufacturer || '', fournisseur: x.supplier || '', type: x.ptype || '',
    classification: (x.classes || []).join(', '), phrases_h: x.hphr || '', phrases_p: x.pphr || '', phrases_euh: x.euh || '', cas: x.cas || '', ufi: x.ufi || '', isocyanates: x.iso === true ? 'Oui' : x.iso === false ? 'Non' : '',
    hors_ue: x.nonEU === true ? 'Oui' : x.nonEU === false ? 'Non' : '', date_fds: D(x.sdsDate), region: x.region || '', entreprise: subs[x.subId]?.name || '', zone: x.zone || '' }))
  if (chRows.length) add(chRows, 'Produits dangereux', { produit: 30, classification: 40, fabricant: 22 });
  if (evRows.length) add(evRows, 'Communication', { sujet: 40, entreprises: 30 });
  if (permRows.length) add(permRows, 'Permis', { description: 40, refus: 30, type: 24, entreprise: 20 });
  const ramsRows = (admin ? await db.all('rams') : await pAll('rams')).filter(x => !x.deleted && sel(x)).map(x => ({
    rams: x.ref || '', nom: x.name || '', statut: RSTATUS[ramsState(x)]?.fr || '', entreprise: subs[x.subId]?.name || mainCo(), type_document: x.docType || '', debut: D(x.startDate), valable_jusqu_au: D(x.validUntil),
    permis_requis: (x.permits || []).map(k => PERMIT_TYPES[k]?.l || k).join(', '), hra: (x.hra || []).join(', '), risques: (x.risks || []).length,
    risque_residuel_max: Math.max(0, ...(x.risks || []).map(k => kinneyR(k.p1, k.e1, k.s1))), signatures: (x.signatures || []).length }));
  if (ramsRows.length) add(ramsRows, 'RAMS', { nom: 34, permis_requis: 30, hra: 34 });
  if (incRows.length) add(incRows, 'Incidents', { description: 40, ce_qui_s_est_passe: 44, mesure_immediate: 34, type: 20, sous_type: 24, activite: 26 });
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array', cellDates: true, compression: true });
  readySheet(new File([out], `AuditHSE-${opts.only ? opts.only.replace(/\s+/g, '-') : 'donnees'}-${todayISO()}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}
function readySheet(file) {
  // Le partage iOS doit être déclenché par un tap : d'où cette 2e étape
  openSheet(`<h3>Fichier prêt</h3><p><b>${esc(file.name)}</b> · ${(file.size / 1024).toFixed(0)} Ko</p>
    <div style="display:grid;gap:10px">
      ${canShareFile(file) ? '<button class="btn block primary" data-s>Partager (Mail, WhatsApp, Teams…)</button>' : ''}
      <button class="btn block" data-d>Télécharger / Enregistrer</button><button class="btn block" data-close>Fermer</button></div>`,
    (el, close) => {
      el.querySelector('[data-s]')?.addEventListener('click', async () => { await shareFile(file); close(); });
      el.querySelector('[data-d]').addEventListener('click', () => { download(file, file.name); close(); });
    });
}

// ---------- actions ----------
const actionFilters = { sub: '', view: 'todo', insp: '', mode: innerWidth < 1024 ? 'list' : 'grid', sort: { k: 'due', d: 1 }, sel: new Set() }; // téléphone : liste à onglets ; PC : tableau façon Smartsheet
const isPC = () => matchMedia('(min-width: 1024px)').matches;
// tableau PC : 150 lignes affichées d'abord (reste fluide avec des centaines d'actions), puis par paquets de 200
document.addEventListener('click', e => { if (e.target.closest('[data-more-acts]')) { actionFilters.max = (actionFilters.max || 150) + 200; render(); } });
async function vActions(q) {
  const editable = cloud.can('actions') || teamOn();
  const mine = q.get('mine') || ''; // depuis l'accueil : « à approuver » ou « assignés par moi »
  const setHeader = () => setTop({ title: 'Actions', sub: PROJECT?.name || '', back: q.get('insp') ? '#/insp/' + q.get('insp') : null,
    actions: [{ icon: actionFilters.mode === 'board' ? 'list' : 'board', aria: actionFilters.mode === 'board' ? (isPC() ? 'Vue tableau' : 'Vue liste') : 'Vue colonnes', onClick: () => { if (isPC()) { actionFilters.mode = actionFilters.mode === 'board' ? 'grid' : 'board'; setHeader(); draw(); return; } actionFilters.mode = actionFilters.mode === 'board' ? 'list' : 'board'; draw(); setHeader(); } }] });
  setHeader();
  if (q.has('late')) { actionFilters.view = 'late'; actionFilters.mode = 'list'; setHeader(); }
  actionFilters.insp = q.get('insp') || '';
  const { subs, subList } = await maps();
  const all = await pAll('actions');
  const mineSet = mine ? new Set((myLists(all)[mine] || []).map(a => a.id)) : null;
  if (mine) { actionFilters.mode = 'list'; actionFilters.view = 'todo'; setHeader(); }
  const match = a => (!actionFilters.sub || a.subId === actionFilters.sub) && (!actionFilters.insp || a.inspectionId === actionFilters.insp) && (!mineSet || mineSet.has(a.id));
  const views = { todo: a => a.status !== 'Closed', late: isLate, done: a => a.status === 'Closed' };
  const sorter = (a, b) => (a.dueDate || '9').localeCompare(b.dueDate || '9') || PRIOS.indexOf(a.priority) - PRIOS.indexOf(b.priority);

  const kcard = a => {
    const s = subs[a.subId], next = nextStep(a);
    return `<div class="kcard prio-${a.priority}" data-id="${a.id}">
      <a class="kcard-main" href="#/action/${a.id}">
        <span class="row" style="gap:6px"><span class="mono xs" style="--c:${esc(s?.color || '#9E9E9E')}">${esc(abbr(s?.name))}</span><span class="prio-txt p-${a.priority}">${PRIO_FR[a.priority] || ''}</span><span class="grow"></span>${dueChip(a)}</span>
        <b>${esc(a.observation || 'Observation à compléter')}</b>
        <span class="muted small ellip">${esc(actionRef(a) || (a.obsId ? 'Depuis une observation' : a.incidentId ? 'Incident ' + (a.incidentRef || '') : (a.zone ? 'Zone ' + a.zone : '')))}</span></a>
      ${teamOn() && (a.assignee || a.verifier) ? `<span class="kwho">${a.assignee ? `${ic('user', 13)} ${esc(personName(a.assignee))}` : ''}${a.verifier ? `<span>${ic('shield', 13)} ${esc(personName(a.verifier))}</span>` : ''}</span>` : ''}
      ${editable && next ? `<button class="knext" data-next="${a.id}" aria-label="Passer à ${next.label}">${next.label} ${ic('chevron', 16)}</button>` : ''}
    </div>`;
  };

  const draw = () => {
    const f = actionFilters;
    const pool = lt('act', all.filter(a => !a.deleted && match(a)), a => a.dueDate || a.createdAt, a => [actionRef(a), a.observation, a.corrective, a.zone, subs[a.subId]?.name, personName(a.assignee)].join(' '));
    if (f.mode === 'board') {
      $('#abody').innerHTML = `
        ${editable ? `<p class="muted small board-hint">${matchMedia('(pointer: fine)').matches ? 'Glissez une carte vers une autre colonne pour changer son statut' : 'Appui long sur une carte puis glisser vers une autre colonne'} — ou bouton en bas de carte.</p>` : ''}
        <div class="kanban ${teamOn() ? 'k4' : ''}" id="kanban">${STATUSES.filter(st => teamOn() || st !== 'To verify').map(st => {
          const items = pool.filter(a => (a.status || 'Open') === st).sort(sorter);
          return `<section class="kcol" data-st="${st}"><header><i class="kdot st-${st.replace(' ', '')}"></i>${STATUS_COL[st]}<em>${items.length}</em></header>
            <div class="kbody">${items.map(kcard).join('') || '<div class="kempty">Aucune action</div>'}</div></section>`;
        }).join('')}</div>`;
      if (editable) enableBoardDrag($('#kanban'), moveAction);
    } else if (f.mode === 'grid' && isPC()) {
      const tabs = [['todo', 'À faire'], ['late', 'En retard'], ['done', 'Clôturées'], ['all', 'Toutes']];
      const vf = f.view === 'all' ? () => true : views[f.view] || views.todo;
      const S = { ref: a => actionRef(a) || '', obs: a => a.observation || '', sub: a => subs[a.subId]?.name || '', zone: a => a.zone || '', prio: a => PRIOS.indexOf(a.priority), due: a => a.dueDate || '9999',
        who: a => personName(a.assignee), ver: a => personName(a.verifier), st: a => STATUSES.indexOf(a.status || 'Open') };
      const list = pool.filter(vf)
        .sort((x, y) => { const g = S[f.sort.k] || S.due, a = g(x), b = g(y); return (a < b ? -1 : a > b ? 1 : 0) * f.sort.d || sorter(x, y); });
      f.sel = new Set([...f.sel].filter(id => list.some(a => a.id === id)));
      const anyRef = list.some(a => actionRef(a)), anySubC = list.some(a => subs[a.subId]); // v5.20 : pas de colonne entièrement vide
      const team = teamOn(), th = (k, l) => `<th data-sort="${k}" class="${f.sort.k === k ? 'on' : ''}">${l}${f.sort.k === k ? (f.sort.d > 0 ? ' ↑' : ' ↓') : ''}</th>`;
      const canW = a => editable && canWork(a) && a.status !== 'Closed', canV = a => (roleOn(a).owner || roleOn(a).admin) && canWork(a) && !['Closed', 'To verify'].includes(a.status);
      $('#abody').innerHTML = `
        <div class="seg obs-filter">${tabs.map(([k, l]) => `<button data-view="${k}" class="${f.view === k ? 'on' : ''}">${l}<b>${pool.filter(k === 'all' ? () => true : views[k]).length}</b></button>`).join('')}</div>
        <div class="dg-bulk" ${f.sel.size ? '' : 'hidden'}><b>${f.sel.size} sélectionnée${f.sel.size > 1 ? 's' : ''}</b>${team ? '<button type="button" class="btn" data-bulk="assignee">Assigner à…</button>' : ''}<button type="button" class="btn" data-bulk="due">Échéance…</button><button type="button" class="btn" data-bulk="prio">Priorité…</button><button type="button" class="link" data-bulk="none">Désélectionner</button></div>
        <div class="card dg-wrap"><table class="dg"><thead><tr><th class="dg-c"><input type="checkbox" data-all ${list.length && list.every(a => f.sel.has(a.id)) ? 'checked' : ''} aria-label="Tout sélectionner"></th>
          ${anyRef ? th('ref', 'N°') : ''}${th('obs', 'Constat')}${anySubC ? th('sub', 'Entreprise') : ''}${th('zone', 'Zone')}${th('prio', 'Priorité')}${th('due', 'Échéance')}${team ? th('who', 'Assignée à') + th('ver', 'Vérificateur') : ''}${th('st', 'Statut')}</tr></thead>
        <tbody>${list.slice(0, f.max || 150).map(a => `<tr class="${f.sel.has(a.id) ? 'sel' : ''} ${isLate(a) ? 'late' : ''}" data-row="${a.id}">
          <td class="dg-c"><input type="checkbox" data-pick-row="${a.id}" ${f.sel.has(a.id) ? 'checked' : ''} aria-label="Sélectionner"></td>
          ${anyRef ? `<td class="mono-s"><a href="#/action/${a.id}">${esc(actionRef(a) || '')}</a></td>` : ''}
          <td class="dg-txt"><a href="#/action/${a.id}">${esc(a.observation || 'À compléter')}</a></td>
          ${anySubC ? `<td>${subs[a.subId] ? subChip(subs[a.subId]) : ''}</td>` : ''}<td>${esc(a.zone || '')}</td>
          <td>${canW(a) ? `<select class="dg-in p-${a.priority}" data-e="priority" data-id="${a.id}">${PRIOS.map(p => `<option value="${p}" ${a.priority === p ? 'selected' : ''}>${PRIO_FR[p]}</option>`).join('')}</select>` : `<span class="prio-txt p-${a.priority}">${PRIO_FR[a.priority] || '—'}</span>`}</td>
          <td>${canW(a) ? `<input type="date" class="dg-in ${isLate(a) ? 'late' : ''}" data-e="dueDate" data-id="${a.id}" value="${esc(a.dueDate || '')}">` : `<span class="${isLate(a) ? 'late' : ''}">${a.dueDate ? dateFR(a.dueDate) : '—'}</span>`}</td>
          ${team ? `<td>${canW(a) && a.status !== 'To verify' ? `<button type="button" class="dg-who" data-who-g="assignee" data-id="${a.id}">${a.assignee ? esc(personName(a.assignee)) : '<span class="muted">Choisir</span>'}</button>` : esc(personName(a.assignee) || '—')}</td>
            <td>${canV(a) ? `<button type="button" class="dg-who" data-who-g="verifier" data-id="${a.id}">${a.verifier ? esc(personName(a.verifier)) : '<span class="muted">Choisir</span>'}</button>` : esc(personName(a.verifier) || '—')}</td>` : ''}
          <td>${editable && canWork(a) || canVerify(a) ? `<select class="dg-in st-${(a.status || 'Open').replace(' ', '')}" data-e="status" data-id="${a.id}">${STATUSES.filter(st => team || st !== 'To verify').map(st => `<option value="${st}" ${a.status === st ? 'selected' : ''}>${STATUS_FR[st]}</option>`).join('')}</select>` : `<span class="st-chip st-${(a.status || 'Open').replace(' ', '')}">${STATUS_FR[a.status || 'Open']}</span>`}</td></tr>`).join('')
          || `<tr><td colspan="10" class="empty">Aucune action avec ces filtres.</td></tr>`}</tbody></table></div>${list.length > (f.max || 150) ? `<button type="button" class="btn block" data-more-acts style="margin-top:10px">Afficher ${Math.min(200, list.length - (f.max || 150))} actions de plus (${list.length - (f.max || 150)} restantes)</button>` : ''}`;
    } else {
      const list = pool.filter(views[f.view]).sort(sorter);
      $('#abody').innerHTML = `
        <div class="seg obs-filter">${[['todo', 'À faire'], ['late', 'En retard'], ['done', 'Clôturées']].map(([k, l]) => `<button data-view="${k}" class="${f.view === k ? 'on' : ''}">${l}<b>${pool.filter(views[k]).length}</b></button>`).join('')}</div>
        ${mine ? `<div class="card small row">${mine === 'approve' ? 'Actions à approuver par moi' : 'Actions assignées par moi'}<span class="grow"></span><a href="#/actions">Tout afficher</a></div>` : ''}
        ${ltCut('act', list, '#abody').map(a => actionCard(a, subs)).join('') || (!pool.length ? emptyBig('act')
          : `<div class="empty">${{ todo: 'Rien à faire, tout est traité', late: 'Aucune action en retard', done: 'Aucune action clôturée pour l’instant.' }[f.view]}</div>`)}`;
    }
  };
  const moveAction = async (id, status) => {
    const a = all.find(x => x.id === id); if (!a || a.status === status) return;
    const was = a.status;
    if (!await actMove(a, status, draw)) { draw(); return; }
    navigator.vibrate?.(20);
    if ((a.status === 'Closed' || a.status === 'To verify') && was !== 'To verify' && !(a.photosAfter || []).length) afterPhotoSheet(async files => { a.photosAfter = photoBy(a, await addPhotos(files)); await db.put('actions', a); toast('Photo après correction ajoutée'); });
    toast(a.status === 'To verify' ? `Envoyée à ${personFull(a.verifier)} pour vérification` : `Action : ${STATUS_FR[a.status]}`); draw();
  };
  if (actionFilters.mode === 'list' && isPC() && !mine) actionFilters.mode = 'grid';
  if (actionFilters.mode === 'grid' && !isPC()) actionFilters.mode = 'list';
  view.innerHTML = `
    ${cloud.can('actions') ? `<button class="btn primary big mod-new" id="a-new">${ic('plus')} Nouvelle action</button>` : ''}${ltBar('act')}
    <select class="in" id="f-sub" style="margin-bottom:10px"><option value="">Toutes les entreprises</option>${subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${actionFilters.sub === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    ${actionFilters.insp ? `<div class="card small row">Actions d’un audit<span class="grow"></span><a href="#/actions">Tout afficher</a></div>` : ''}
    <div id="abody"></div>`;
  draw(); ltBind('act', draw, 'Actions');
  const A = id => all.find(x => x.id === id), f = actionFilters;
  const bulk = async (fn) => { let n = 0; for (const id of f.sel) { const a = A(id); if (a && canWork(a) && a.status !== 'Closed') { await fn(a); n++; } } toast(`${n} action${n > 1 ? 's' : ''} mise${n > 1 ? 's' : ''} à jour`); draw(); };
  view.addEventListener('change', async e => {
    const t = e.target;
    if (t.matches('[data-all]')) { [...view.querySelectorAll('[data-pick-row]')].map(c => ({ id: c.dataset.pickRow })).forEach(a => t.checked ? f.sel.add(a.id) : f.sel.delete(a.id)); draw(); return; }
    if (t.matches('[data-pick-row]')) { t.checked ? f.sel.add(t.dataset.pickRow) : f.sel.delete(t.dataset.pickRow); draw(); return; }
    if (t.matches('[data-e]')) {
      const a = A(t.dataset.id); if (!a) return;
      if (t.dataset.e === 'status') return moveAction(a.id, t.value);
      a[t.dataset.e] = t.value || null; await db.put('actions', a); toast(t.dataset.e === 'dueDate' ? 'Échéance enregistrée' : 'Priorité enregistrée'); draw();
    }
  });
  view.addEventListener('click', e => {
    const so = e.target.closest('th[data-sort]'); if (so) { f.sort = { k: so.dataset.sort, d: f.sort.k === so.dataset.sort ? -f.sort.d : 1 }; draw(); return; }
    const wg = e.target.closest('[data-who-g]');
    if (wg) { const a = A(wg.dataset.id), k = wg.dataset.whoG; return personSheet(k === 'assignee'
      ? { title: 'Assigner l’action à…', current: a.assignee, noneLabel: 'Ne plus assigner', onPick: async id => { await actGo(a, 'assign', { to: id }); toast(id ? `Assignée à ${personFull(id)}` : 'Assignation retirée'); draw(); } }
      : { title: 'Qui vérifie l’action ?', current: a.verifier, above: a.assignee || a.owner || cloud.uid(), onPick: async id => { if (!id) return; await actGo(a, 'verifier', { to: id }); toast(`Vérificateur : ${personFull(id)}`); draw(); } }); }
    const bk = e.target.closest('[data-bulk]');
    if (bk) {
      const k = bk.dataset.bulk;
      if (k === 'none') { f.sel.clear(); draw(); return; }
      if (k === 'assignee') return personSheet({ title: `Assigner ${f.sel.size} action${f.sel.size > 1 ? 's' : ''} à…`, onPick: id => id && bulk(a => actGo(a, 'assign', { to: id })) });
      if (k === 'prio') return openSheet(`<h3>Priorité de ${f.sel.size} action${f.sel.size > 1 ? 's' : ''}</h3><div class="seg">${PRIOS.map(p => `<button type="button" data-bp="${p}">${PRIO_FR[p]}</button>`).join('')}</div><button class="btn block" data-close style="margin-top:12px">Annuler</button>`,
        (el, close) => el.addEventListener('click', ev => { const b = ev.target.closest('[data-bp]'); if (b) { close(); bulk(async a => { a.priority = b.dataset.bp; await db.put('actions', a); }); } }));
      if (k === 'due') return openSheet(`<h3>Échéance de ${f.sel.size} action${f.sel.size > 1 ? 's' : ''}</h3><input class="in" type="date" id="bd" value="${todayISO(7)}"><div class="btns"><button class="btn primary" id="bd-ok">Appliquer</button><button class="btn" data-close>Annuler</button></div>`,
        (el, close) => { el.querySelector('#bd-ok').onclick = () => { const v = el.querySelector('#bd').value; if (!v) return; close(); bulk(async a => { a.dueDate = v; await db.put('actions', a); }); }; });
    }
    const v = e.target.closest('[data-view]'); if (v) { actionFilters.view = v.dataset.view; draw(); return; }
    const n = e.target.closest('[data-next]');
    if (n) { const a = all.find(x => x.id === n.dataset.next); const nx = nextStep(a); if (nx) moveAction(a.id, nx.st); }
  });
  $('#f-sub').onchange = e => { actionFilters.sub = e.target.value; draw(); };
  $('#a-new')?.addEventListener('click', () => newActionSheet());
}

/** Glisser-déposer des cartes entre colonnes : appui long (doigt) ou clic maintenu (souris) */
let boardDragOff = null;
function enableBoardDrag(board, onDrop) {
  let timer = null, drag = null, start = null, scrollTimer = null;
  const colAt = (x, y) => document.elementFromPoint(x, y)?.closest('.kcol');
  // retire toute carte fantôme restante et force Safari à redessiner l'en-tête (sinon une trace peut rester affichée)
  const sweep = () => {
    document.querySelectorAll('.kghost').forEach(g => g.remove());
    board.querySelectorAll('.kdragging, .kover').forEach(c => c.classList.remove('kdragging', 'kover'));
    const tb = document.getElementById('topbar'); if (tb) { tb.style.transform = 'translateZ(0)'; requestAnimationFrame(() => { tb.style.transform = ''; }); }
  };
  const begin = (card, x, y) => {
    if (drag) return;
    sweep();
    const r = card.getBoundingClientRect();
    const ghost = card.cloneNode(true);
    ghost.className = 'kcard kghost ' + [...card.classList].filter(c => c.startsWith('prio-')).join(' ');
    Object.assign(ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
    document.body.appendChild(ghost);
    card.classList.add('kdragging');
    drag = { card, ghost, dx: x - r.left, dy: y - r.top, from: card.closest('.kcol') };
    navigator.vibrate?.(25);
  };
  const move = (x, y) => {
    drag.ghost.style.left = x - drag.dx + 'px'; drag.ghost.style.top = y - drag.dy + 'px';
    drag.ghost.style.display = 'none'; const col = colAt(x, y); drag.ghost.style.display = '';
    board.querySelectorAll('.kcol').forEach(c => c.classList.toggle('kover', c === col && c !== drag.from));
    // défilement horizontal automatique près des bords
    clearInterval(scrollTimer);
    const w = window.innerWidth;
    if (x < 36 || x > w - 36) scrollTimer = setInterval(() => { board.scrollLeft += x < 36 ? -14 : 14; }, 16);
  };
  const end = (x, y) => {
    clearInterval(scrollTimer);
    drag.ghost.style.display = 'none';
    const col = colAt(x, y);
    const id = drag.card.dataset.id; drag = null; sweep();
    if (col && col.dataset.st) onDrop(id, col.dataset.st);
  };
  const cancel = () => { clearTimeout(timer); timer = null; };
  // --- doigt (iPhone) : appui long 300 ms, puis glisser
  board.addEventListener('touchstart', e => {
    const card = e.target.closest('.kcard'); if (!card || e.target.closest('.knext') || e.touches.length > 1) return;
    const t = e.touches[0]; start = { x: t.clientX, y: t.clientY };
    timer = setTimeout(() => { timer = null; begin(card, start.x, start.y); }, 300);
  }, { passive: true });
  const tMove = e => {
    const t = e.touches[0];
    if (drag) { e.preventDefault(); move(t.clientX, t.clientY); return; }
    if (timer && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 8) cancel(); // c'est un défilement
  };
  // fin du geste écoutée sur toute la page : si la carte a été redessinée pendant le glisser,
  // iOS n'envoie plus l'événement au tableau et la carte fantôme restait bloquée à l'écran
  const tEnd = e => { cancel(); if (drag) { e.preventDefault(); const t = e.changedTouches[0]; end(t.clientX, t.clientY); } };
  const tCancel = () => { cancel(); clearInterval(scrollTimer); drag = null; sweep(); };
  // nouveau toucher alors qu'un glisser est encore « ouvert » (fin manquée) : on nettoie
  const tStartAny = e => { if (drag && e.touches.length === 1) tCancel(); };
  boardDragOff?.(); // tableau redessiné : on retire les écouteurs du précédent (et tout glisser en cours)
  document.addEventListener('touchmove', tMove, { passive: false });
  document.addEventListener('touchend', tEnd, { passive: false });
  document.addEventListener('touchcancel', tCancel);
  document.addEventListener('touchstart', tStartAny, { capture: true, passive: true });
  const off = () => { tCancel(); document.removeEventListener('touchmove', tMove); document.removeEventListener('touchend', tEnd); document.removeEventListener('touchcancel', tCancel); document.removeEventListener('touchstart', tStartAny, { capture: true }); if (boardDragOff === off) boardDragOff = null; };
  boardDragOff = off; onCleanup(off);
  // l'app passe en arrière-plan ou le doigt se lève hors du tableau : on nettoie
  const lost = () => { cancel(); clearInterval(scrollTimer); if (drag) { drag = null; sweep(); } };
  window.addEventListener('pagehide', lost); document.addEventListener('visibilitychange', lost);
  onCleanup(() => { lost(); window.removeEventListener('pagehide', lost); document.removeEventListener('visibilitychange', lost); });
  board.addEventListener('contextmenu', e => { if (e.target.closest('.kcard')) e.preventDefault(); });
  // --- souris (ordinateur)
  board.addEventListener('mousedown', e => {
    const card = e.target.closest('.kcard'); if (!card || e.button !== 0 || e.target.closest('.knext')) return;
    start = { x: e.clientX, y: e.clientY };
    const onMove = ev => { if (!drag && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) begin(card, start.x, start.y); if (drag) { ev.preventDefault(); move(ev.clientX, ev.clientY); } };
    const onUp = ev => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); if (drag) { end(ev.clientX, ev.clientY); suppressClick = true; setTimeout(() => { suppressClick = false; }, 50); } };
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  });
  let suppressClick = false;
  board.addEventListener('click', e => { if (suppressClick) { e.preventDefault(); e.stopPropagation(); } }, true);
  board.addEventListener('dragstart', e => e.preventDefault());
}

/** Envoie une action à l'entreprise (WhatsApp, mail, Teams…) avec la photo du constat */
/** Photos du constat préparées à l'avance : sur iPhone, le partage doit partir dès le tap */
async function actionFiles(a) {
  const files = [];
  for (const id of (a.photos || []).slice(0, 3)) { const b = await db.getBlob(id); if (b) files.push(new File([b], `constat-${files.length + 1}.jpg`, { type: 'image/jpeg' })); }
  return files;
}
async function shareAction(a, subs, files = []) {
  const s = subs[a.subId];
  const lines = [
    `Action corrective HSE — ${s?.name || 'Chantier'}${PROJECT ? ' · ' + PROJECT.name : ''}`,
    `Priorité : ${PRIO_FR[a.priority] || a.priority} · Échéance : ${dateFR(a.dueDate)}`,
    '', a.observation ? `Constat : ${a.observation}` : '', `Action demandée : ${a.corrective || 'à définir'}`,
    a.critRef ? `Réf. PRT : ${a.critRef} ${CRIT_FR[a.critRef] || criterionOfRef(a.critRef)?.name || ''}` : (a.reference ? `Réf. : ${a.reference}` : ''), '', 'Merci de confirmer la correction (photo) au service HSE.',
  ].filter((l, i, arr) => l !== '' || arr[i - 1] !== '').join('\n');
  try {
    if (navigator.share) {
      // certaines apps (WhatsApp) ignorent le texte quand il y a une photo : il est aussi copié, prêt à coller
      if (files.length && navigator.canShare?.({ files, text: lines })) { navigator.clipboard?.writeText(lines).catch(() => {}); await navigator.share({ text: lines, files }); }
      else await navigator.share({ text: lines });
      return;
    }
  } catch (e) { if (e.name === 'AbortError') return; }
  const phone = (s?.phone || '').replace(/[^\d]/g, '');
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(lines)}`, '_blank');
}
/** Clôture : proposer la photo « après correction » (le bouton est un vrai champ fichier, compatible iPhone) */
function afterPhotoSheet(onFiles) {
  openSheet(`<h3>Action clôturée</h3><p class="muted">Ajoutez une photo après correction : elle apparaîtra dans le rapport à côté du constat.</p>
    <div style="display:grid;gap:10px"><label class="btn primary block">${ic('camera')} Photo après correction<input type="file" accept="image/*" class="hidden-input" id="aft-in"></label>
    <button class="btn block" data-close>Plus tard</button></div>`,
  (el, close) => el.querySelector('#aft-in').onchange = e => { close(); onFiles(e.target.files); });
}

/** Étapes de l'action : Ouverte → En cours → (À vérifier) → Clôturée */
function actStepper(a) {
  const steps = ['Open', 'In progress', ...(teamOn() ? ['To verify'] : []), 'Closed'];
  const cur = Math.max(0, steps.indexOf(a.status || 'Open'));
  return `<ol class="stepper" aria-label="Statut : ${STATUS_FR[a.status] || ''}">${steps.map((st, i) => `<li class="${i < cur || a.status === 'Closed' ? 'done' : i === cur ? 'cur' : ''}"><i>${i < cur || a.status === 'Closed' ? ic('check', 12) : ''}</i><span>${STATUS_FR[st]}</span></li>`).join('')}</ol>`;
}
function whoRow(kind, a, editable) {
  const id = a[kind], p = DIR[id];
  const [label, none] = { assignee: ['Assignée à', 'Personne (le créateur)'], verifier: ['Vérificateur', 'À choisir'] }[kind];
  const inner = `<span class="p-av ${id ? '' : 'none'}">${id ? initialsOf(personFull(id)) : ic(kind === 'verifier' ? 'shield' : 'user', 18)}</span>
    <span class="grow"><small>${label}</small><b>${id ? esc(personFull(id)) + (id === cloud.uid() ? ' <span class="muted">(moi)</span>' : '') : `<span class="muted">${none}</span>`}</b>${p && jobLabel(p) ? `<small>${esc(jobLabel(p))}</small>` : ''}</span>`;
  return editable ? `<button type="button" class="who-row" data-who="${kind}">${inner}<span class="who-edit">${id ? 'Changer' : 'Choisir'}</span></button>` : `<div class="who-row">${inner}</div>`;
}
function flowButtons(a) {
  if (a.status === 'Closed') return canWork(a) ? `<button class="btn block" data-go="reopen">Rouvrir l’action</button>` : '';
  if (a.status === 'To verify') return canVerify(a)
    ? `<div class="flow-2"><button class="btn danger" data-go="refuse">${ic('x', 18)} Refuser</button><button class="btn primary" data-go="approve">${ic('check', 18)} Approuver</button></div>`
    : `<p class="flow-wait">${ic('clock', 18)}<span>En attente de vérification par <b>${esc(personFull(a.verifier, 'l’administrateur'))}</b></span></p>`;
  if (!canWork(a)) return a.assignee ? `<p class="flow-wait">${ic('clock', 18)}<span>À traiter par <b>${esc(personFull(a.assignee))}</b></span></p>` : '';
  const check = needsCheck(a);
  return `<div class="flow-2 ${a.status === 'Open' ? '' : 'one'}">${a.status === 'Open' ? `<button class="btn" data-go="finish">${ic('check', 18)} ${check ? 'Terminé' : 'Clôturer'}</button><button class="btn primary" data-go="start">Commencer</button>` : ''}
    <button class="btn ${a.observation || a.corrective ? 'primary' : ''}" data-go="finish" ${a.status === 'Open' ? 'hidden' : ''}>${ic('check', 18)} ${check ? 'Terminé' : 'Clôturer'}</button></div>
    ${check ? `<p class="muted small flow-hint">${a.verifier ? `${esc(personFull(a.verifier))} recevra l’action pour la vérifier.` : 'Pas encore de vérificateur : l’administrateur HSE la vérifiera.'}</p>` : ''}`;
}
const dtFR = iso => { try { return new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' ·'); } catch { return ''; } };
function historyHTML(a) {
  const rows = (a.history || []).map(h => {
    const by = h.by ? personFull(h.by) : '';
    const what = h.what === 'assigned' ? (h.to ? `Assignée à <b>${esc(personFull(h.to))}</b>` : 'Assignation retirée')
      : h.what === 'verifier' ? (h.to ? `Vérificateur : <b>${esc(personFull(h.to))}</b>` : 'Vérification retirée')
      : h.what === 'submit' ? `Envoyée à <b>${esc(personFull(h.to))}</b> pour vérification`
      : `<b>${STEP_FR[h.what] || esc(h.what)}</b>`;
    return `<li class="h-${esc(h.what)}"><span>${what}${by ? ` <span class="muted">par ${esc(by)}</span>` : ''}${h.note ? `<q>${esc(h.note)}</q>` : ''}</span><small>${dtFR(h.at)}</small></li>`;
  }).reverse();
  rows.push(`<li><span><b>Créée</b>${teamOn() && a.owner ? ` <span class="muted">par ${esc(personFull(a.owner))}</span>` : ''}</span><small>${a.createdAt ? dtFR(a.createdAt) : ''}</small></li>`);
  return `<ol class="history">${rows.join('')}</ol>`;
}
async function vAction(id) {
  const a = await db.get('actions', id);
  if (!a || a.deleted) return vNotFound();
  ghost('actions', a);
  const { subs, subList, plans, planList } = await maps();
  const insp = a.inspectionId ? await db.get('inspections', a.inspectionId) : null;
  setTop({ title: 'Action corrective', sub: PRIO_FR[a.priority] ? 'Priorité ' + PRIO_FR[a.priority].toLowerCase() : '', back: true });
  await loadDir();
  const save = debounce(() => db.put('actions', a), 300);
  const work = canWork(a), team = teamOn();
  onCleanup(() => save.flush());
  const crit = a.critRef ? criterionOfRef(a.critRef) : null;
  view.innerHTML = `
    <div class="card act-head prio-${a.priority}">
      <div class="row wrap">${subChip(subs[a.subId])}${dueChip(a)}</div>
      <div class="act-head-title">${esc(a.observation || 'Observation à compléter')}</div>
      <div class="muted small">${crit ? `<a href="#/insp/${a.inspectionId}/t/${themeOfRef(a.critRef).ref}">${esc(actionRef(a))}</a>` : a.obsId ? `<a href="#/obs/${a.obsId}">Depuis une observation</a>` : a.incidentId ? `<a href="#/incident/${a.incidentId}">Depuis l’incident ${esc(a.incidentRef || '')}</a>` : (a.zone ? esc('Zone ' + a.zone) : '')}${insp ? ` · <a href="#/insp/${insp.id}">audit du ${dateFR(insp.date)}</a>` : ''}</div>
      ${actStepper(a)}
      ${a.refusal && a.status !== 'Closed' && a.status !== 'To verify' ? `<div class="flow-refused">${ic('alert', 18)}<span><b>Refusée par ${esc(personFull(a.refusal.by))}</b><small>${esc(a.refusal.note || '')}</small></span></div>` : ''}
      ${team ? `<div class="who-box">${whoRow('assignee', a, work && a.status !== 'Closed' && a.status !== 'To verify')}${whoRow('verifier', a, (roleOn(a).owner || roleOn(a).admin) && work && a.status !== 'Closed' && a.status !== 'To verify')}</div>` : ''}
      <div class="flow-btns">${flowButtons(a)}</div>
      <button class="btn block send-btn" id="a-send">${ic('share')} Envoyer à l’entreprise</button>
    </div>

    <div class="section-head"><span>Constat</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Observation</label><textarea class="in" data-k="observation" placeholder="Ce qui a été constaté">${esc(a.observation)}</textarea>
      <label class="f">Priorité</label><div class="seg prio-seg" data-seg="priority">${PRIOS.map(p => `<button type="button" data-val="${p}" data-p="${p}" class="${a.priority === p ? 'on' : ''}">${PRIO_FR[p]}</button>`).join('')}</div>
      <label class="f">Photos</label>
      <label class="btn block">${ic('camera')} Ajouter une photo<input type="file" accept="image/*" class="hidden-input" id="a-photo" multiple></label>
      <div class="thumbs" id="a-thumbs"></div>
      ${crit ? '' : `<label class="f">Critère PRT concerné</label><select class="in" data-k="critRef"><option value="">—</option>${THEMES.map(t => `<optgroup label="${esc(t.ref + ' ' + t.name)}">${t.criteria.map(c => `<option value="${c.ref}" ${a.critRef === c.ref ? 'selected' : ''}>${c.ref} ${esc(c.name)}</option>`).join('')}</optgroup>`).join('')}</select>`}
    </div>

    <div class="section-head"><span>Suivi</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Action corrective demandée</label><textarea class="in" data-k="corrective" placeholder="Ce que l’entreprise doit faire">${esc(a.corrective)}</textarea>
      <label class="f">Responsable</label><input class="in" data-k="responsibility" value="${esc(a.responsibility)}">
      <div class="btns" style="margin-bottom:0">
        <div><label class="f">Échéance</label><input class="in" type="date" data-k="dueDate" value="${esc(a.dueDate || '')}"></div>
        <div><label class="f">Entreprise</label><select class="in" data-k="subId"><option value="" ${!a.subId ? 'selected' : ''}>Générale</option>${subList.map(s => `<option value="${s.id}" ${s.id === a.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
      </div>
    </div>

    <div id="after-sec" ${a.status === 'Closed' || (a.photosAfter || []).length ? '' : 'hidden'}><div class="section-head"><span>Après correction</span><span class="muted small">${(a.photosAfter || []).length || ''}</span></div>
    <div class="card">
      <label class="btn block">${ic('camera')} Photo après correction<input type="file" accept="image/*" class="hidden-input" id="a-after"></label>
      <div class="thumbs" id="a-after-thumbs"></div>
    </div></div>

    <div class="section-head"><span>Emplacement</span><span class="muted small">${a.planId ? esc(plans[a.planId]?.name || '') : ''}</span></div>
    ${a.planId && plans[a.planId] ? `<div id="a-plan" class="pv plan-box" style="height:38vh"></div>
      <div class="plan-legend"><span><i class="lg-zone"></i>Zone auditée${insp?.zone ? ' · ' + esc(insp.zone) : ''}</span><span><i class="lg-act">!</i>Cette action</span></div>
      <button class="btn block" id="mv" style="margin-top:8px">${a.pin ? 'Déplacer l’épingle' : 'Placer l’épingle'}</button>` : `<div class="card">${placeHTML('ac', a, planList?.[0] || null, { edit: work, ph: 'ex. FSA, niveau +1' })}</div>`}
    <div class="section-head"><span>Historique</span></div>
    <div class="card">${historyHTML(a)}</div>
    ${roleOn(a).owner || roleOn(a).admin ? `<button class="btn danger block" id="del" style="margin-top:20px">${ic('trash')} Supprimer l’action</button>` : ''}
    <p class="muted small" style="text-align:center">Enregistrement automatique</p>
    ${work && a.status === 'Open' ? `<div class="done-bar"><button class="btn block" id="a-done">${ic('check', 20)} Enregistrer</button></div>` : ''}`;

  if (!work) view.insertAdjacentHTML('afterbegin', `<div class="card muted small ro-note">${ic(canVerify(a) && a.status === 'To verify' ? 'shield' : 'check', 16)} ${canVerify(a) && a.status === 'To verify' ? 'Vous êtes vérificateur : approuvez ou refusez ci-dessous.' : roleOn(a).verifier ? `Vous vérifierez cette action quand ${esc(personFull(a.assignee || a.owner, 'la personne'))} l’aura terminée.` : 'Action d’une autre personne — consultation seule.'}</div>`);
  if (!work) { // lecture seule (droits, ou action d'une autre personne)
    view.querySelectorAll('input, textarea, select, .seg button').forEach(el => { el.disabled = true; });
    view.querySelectorAll('[data-who]').forEach(el => el.replaceWith(Object.assign(document.createElement('div'), { className: 'who-row', innerHTML: el.innerHTML })));
    ['#del', '#mv'].forEach(sel => view.querySelector(sel)?.remove());
    view.querySelectorAll('label.btn').forEach(el => el.remove());
  }
  const drawThumbs = async () => { $('#a-thumbs').innerHTML = await thumbsHTML(a.photos); $('#a-after-thumbs').innerHTML = await thumbsHTML(a.photosAfter); };
  drawThumbs();
  const addAfter = async files => { const as = $('#after-sec'); if (as) as.hidden = false; toast('Compression…'); a.photosAfter = [...(a.photosAfter || []), ...photoBy(a, await addPhotos(files))]; save.flush(); drawThumbs(); toast('Photo après correction ajoutée'); };
  let shareFiles = [];
  const sharePh = (await getSettings()).sharePhotos !== false;
  if (sharePh) actionFiles(a).then(f => { shareFiles = f; });
  $('#a-send').onclick = () => shareAction(a, subs, shareFiles);
  view.addEventListener('input', e => {
    const k = e.target.dataset.k; if (!k) return;
    a[k] = e.target.value; save();
  });
  view.addEventListener('change', async e => {
    if (e.target.dataset.k === 'subId') { a.subId = e.target.value; save.flush(); render(); return; }
    if (e.target.id === 'a-after') { await addAfter(e.target.files); e.target.value = ''; return; }
    if (e.target.id !== 'a-photo') return;
    toast('Compression…'); a.photos = [...(a.photos || []), ...photoBy(a, await addPhotos(e.target.files))]; save.flush(); drawThumbs(); e.target.value = '';
    if (sharePh) actionFiles(a).then(f => { shareFiles = f; });
  });
  view.addEventListener('click', async e => {
    // circuit : commencer, terminer, approuver, refuser, rouvrir
    const go = e.target.closest('[data-go]');
    if (go) {
      save.flush();
      const op = go.dataset.go;
      if (op === 'refuse') { refuseSheet(a, () => render()); return; }
      if (op === 'reopen' && !await confirmBox('Rouvrir l’action ?', 'Elle repassera dans les actions à faire.', 'Rouvrir', 'primary')) return;
      if (op === 'finish' && teamOn() && !a.verifier && (roleOn(a).owner || roleOn(a).admin)) {
        // clôture seulement après vérification : on choisit d'abord qui vérifie
        personSheet({ title: 'Qui vérifie l’action ?', hint: 'L’action ne sera clôturée qu’après sa vérification.', above: a.assignee || a.owner || cloud.uid(),
          onPick: async vid => { if (!vid) return; await actGo(a, 'verifier', { to: vid }); await actGo(a, 'finish'); toast(`Envoyée à ${personFull(vid)} pour vérification`); render(); } });
        return;
      }
      await actGo(a, op); navigator.vibrate?.(20);
      toast(a.status === 'To verify' ? `Envoyée à ${personFull(a.verifier)} pour vérification` : op === 'approve' ? 'Action approuvée et clôturée' : `Action : ${STATUS_FR[a.status]}`);
      await render();
      // preuve de la correction : photo « après » proposée en terminant
      if (op === 'finish' && !(a.photosAfter || []).length) afterPhotoSheet(async files => {
        const x = await db.get('actions', a.id); toast('Compression…');
        x.photosAfter = [...(x.photosAfter || []), ...photoBy(x, await addPhotos(files))]; await db.put('actions', x); toast('Photo après correction ajoutée'); render();
      });
      return;
    }
    // personne assignée / vérificateur
    const who = e.target.closest('[data-who]');
    if (who) {
      save.flush();
      const k = who.dataset.who;
      personSheet(k === 'assignee'
        ? { title: 'Assigner l’action à…', hint: 'Cette personne la verra dans « À faire » et devra la traiter.', current: a.assignee, noneLabel: 'Ne plus assigner', onPick: async id => { await actGo(a, 'assign', { to: id }); toast(id ? `Assignée à ${personFull(id)}` : 'Assignation retirée'); render(); } }
        : { title: 'Qui vérifie l’action ?', hint: 'Une fois l’action terminée, cette personne l’approuve ou la refuse avec un commentaire. Pas de clôture sans vérification.', current: a.verifier, above: a.assignee || a.owner || cloud.uid(), onPick: async id => { if (!id) return; await actGo(a, 'verifier', { to: id }); toast(`Vérificateur : ${personFull(id)}`); render(); } });
      return;
    }
    const sb = e.target.closest('[data-seg] [data-val]');
    if (sb && !sb.disabled) {
      const key = sb.closest('[data-seg]').dataset.seg;
      a[key] = sb.dataset.val;
      sb.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === sb));
      save.flush();
      const head = view.querySelector('.act-head');
      head.className = 'card act-head prio-' + a.priority;
      const due = head.querySelector('.due'); if (due) due.outerHTML = dueChip(a);
      return;
    }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, readOnly ? null : async () => { a.photos = (a.photos || []).filter(p => p !== ph.dataset.photo); a.photosAfter = (a.photosAfter || []).filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); drawThumbs(); }, readOnly ? null : async nid => {
      const old = ph.dataset.photo; a.photos = (a.photos || []).map(p => p === old ? nid : p); a.photosAfter = (a.photosAfter || []).map(p => p === old ? nid : p);
      save.flush(); drawThumbs(); if (sharePh) actionFiles(a).then(f => { shareFiles = f; }); db.deleteBlob(old).catch(() => {});
    });
  });
  const readOnly = !work;
  // après suppression : retour à la liste des actions (history.back() ne faisait rien quand l'action
  // avait été ouverte directement, l'écran restait sur l'action supprimée)
  // v4.98 : bouton « Enregistrer » à portée de pouce (l'enregistrement reste automatique)
  $('#a-done')?.addEventListener('click', async () => {
    if (!(a.observation || '').trim()) { toast('Décrivez d’abord ce qui a été constaté'); window.scrollTo({ top: 0, behavior: 'smooth' }); view.querySelector('textarea')?.focus(); return; }
    await save.flush(); toast('Action enregistrée'); location.hash = '#/actions';
  });
  if ($('#del')) $('#del').onclick = async () => { if (await confirmBox('Supprimer cette action ?', 'Elle disparaîtra de la liste et des rapports.', 'Supprimer')) { await db.remove('actions', id); toast('Action supprimée'); location.replace('#/actions'); } };

  if (!(a.planId && plans[a.planId])) await bindPlace('ac', a, planList?.[0] || null, { edit: work, color: '#2E7D32', label: 'A', onChange: fl => fl ? save.flush() : save() });
  if (a.planId && plans[a.planId]) {
    let moving = false;
    const color = subs[a.subId]?.color;
    const sameP = insp && insp.planId === a.planId;
    const iz = insp && !subIdsOf(insp).length;
    const hasArea = sameP && insp.area?.pts?.length > 2;
    const pins = () => [...(sameP && insp.pin && !hasArea ? [{ id: 'i', ...insp.pin, color: iz ? '#0B2D5B' : (subs[insp.subId]?.color || color), label: iz ? 'ZON' : abbr(subs[insp.subId]?.name) }] : []), ...(a.pin ? [{ id: 'a', ...a.pin, label: '!', kind: 'action', ghost: moving }] : [])];
    const pv = createPlanViewer($('#a-plan'), {
      imageURL: await db.blobURL(plans[a.planId].blobId), pins: pins(), focus: a.pin || insp?.pin,
      areas: hasArea ? [{ id: 'ia', pts: insp.area.pts, kind: 'area', color: '#1A56A8' }] : [], // le nom est dans la légende : rien ne passe sous l'épingle
      onTap: (x, y) => { if (!moving) return; a.pin = { x, y }; moving = false; $('#mv').textContent = 'Déplacer l’épingle'; $('#mv').classList.remove('primary'); pv.setPins(pins()); save.flush(); toast('Épingle déplacée'); },
    });
    onCleanup(() => pv.destroy());
    if (hasArea) setTimeout(() => pv.focusArea([...insp.area.pts, ...(a.pin ? [a.pin] : [])]), 200);
    if ($('#mv')) $('#mv').onclick = e => { moving = !moving; e.target.textContent = moving ? 'Tapez l’emplacement sur le plan…' : (a.pin ? 'Déplacer l’épingle' : 'Placer l’épingle'); e.target.classList.toggle('primary', moving); pv.setPins(pins()); };
  }
}

// v4.51 : champs obligatoires manquants → encadrés en rouge avec un message, et l'écran descend jusqu'au premier
/** Champs obligatoires visibles d'un écran : [{ el, empty }] (étiquette avec « * ») */
function reqFields(root = view) {
  const out = [];
  root.querySelectorAll('label.f').forEach(lb => {
    if (!lb.querySelector('.req') || lb.closest('[hidden]')) return;
    let el = lb.nextElementSibling; while (el && !el.matches('input, select, textarea, .chips-wrap, .seg, .who-box, .pchips, .inc-types')) { if (el.matches('label.f')) { el = null; break; } el = el.nextElementSibling; }
    if (!el) return;
    out.push({ el, empty: el.matches('input, select, textarea') ? !String(el.value || '').trim() : !el.querySelector('.on, [aria-checked="true"], .who-row .p-av:not(.none)') });
  });
  return out;
}
function flagRequired(root = view) {
  root.querySelectorAll('.is-missing').forEach(el => el.classList.remove('is-missing')); root.querySelectorAll('.miss-msg').forEach(el => el.remove());
  let first = null;
  reqFields(root).filter(f => f.empty).forEach(({ el }) => {
    el.classList.add('is-missing'); el.insertAdjacentHTML('afterend', '<p class="miss-msg">À compléter</p>');
    const clear = () => { el.classList.remove('is-missing'); el.nextElementSibling?.classList.contains('miss-msg') && el.nextElementSibling.remove(); };
    el.addEventListener('input', clear, { once: true }); el.addEventListener('change', clear, { once: true }); el.addEventListener('click', clear, { once: true });
    first ||= el;
  });
  first?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  return !!first;
}
/** v4.57 : barre « Encore N champs à remplir » collée sous l'en-tête (fiches longues) — touchez-la pour aller au premier champ manquant */
function reqProgress(root = view) {
  root.querySelector('.req-prog')?.remove();
  const bar = document.createElement('button'); bar.type = 'button'; bar.className = 'req-prog';
  const draw = () => {
    const f = reqFields(root); if (!f.length) { bar.hidden = true; return; }
    const left = f.filter(x => x.empty).length, pct = Math.round((f.length - left) / f.length * 100);
    bar.hidden = false; bar.classList.toggle('done', !left);
    bar.innerHTML = `<span class="rp-t">${left ? `Encore <b>${left}</b> champ${left > 1 ? 's' : ''} obligatoire${left > 1 ? 's' : ''}` : `${ic('check', 16)} Tout est rempli`}</span><span class="rp-n">${f.length - left}/${f.length}</span><span class="rp-bar"><i style="width:${pct}%"></i></span>`;
    bar.setAttribute('aria-label', left ? `${left} champs obligatoires à remplir, touchez pour y aller` : 'Tous les champs obligatoires sont remplis');
  };
  bar.addEventListener('click', () => { if (reqFields(root).some(x => x.empty)) flagRequired(root); });
  let t = 0; const soon = () => { clearTimeout(t); t = setTimeout(draw, 120); };
  root.addEventListener('input', soon); root.addEventListener('change', soon); root.addEventListener('click', soon);
  const anchor = root.querySelector('.inc-tabs') || root.firstElementChild; anchor?.insertAdjacentElement('afterend', bar);
  draw(); return bar;
}
const themeLabel = ref => { const t = THEMES.find(x => x.ref === ref); return t ? `${parseInt(ref, 10)}. ${THEME_FR[ref] || t.name}` : ''; };
async function newObservationSheet(at = {}) {
  if (cloud.enabled && !cloud.canEdit('audit')) return createObservation(at); // compte simple : pas de choix PRT, on va droit au but
  const mine = (await pAll('observations')).filter(isMine).length;
  const row = (k, icon, c, title, sub) => `<button type="button" class="obs-choice" data-o="${k}"><span class="help-ic" style="--mc:${c}">${ic(icon, 24)}</span><span class="grow"><b>${title}</b><small>${sub}</small></span>${ic('chevron', 18)}</button>`;
  openSheet(`<h3>Nouvelle observation</h3>${at.zone ? `<p class="muted">Zone ${esc(at.zone)}</p>` : ''}
    <div class="obs-choices">
      ${row('general', 'eye', '#1565C0', 'Observation générale', 'Un danger ou une bonne pratique, avec photo')}
      ${row('theme', 'clipboard', '#6A1B9A', 'Sur un thème PRT', 'Décrite, et si vous voulez notée critère par critère')}
      ${cloud.can('audit') ? row('audit', 'shield', '#0B2D5B', 'Audit complet', 'Les 13 thèmes PRT d’une entreprise') : ''}
    </div>
    <div style="display:grid;gap:8px;margin-top:12px">${mine ? `<a class="btn block" href="#/observations" data-close>${cloud.isAdmin() && cloud.enabled ? 'Toutes les observations' : 'Mes observations'} (${mine})</a>` : ''}<button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => el.addEventListener('click', e => {
    const b = e.target.closest('[data-o]'); if (!b) return;
    close();
    if (b.dataset.o === 'audit') { location.hash = '#/start'; return; }
    if (b.dataset.o === 'theme') { setTimeout(() => themeChoiceSheet(at), 200); return; }
    createObservation(at);
  }));
}
function themeChoiceSheet(at) {
  openSheet(`<h3>Quel thème ?</h3>
    <div class="theme-pick">${THEMES.map(t => `<button type="button" data-t="${t.ref}"><span class="tp-n">${parseInt(t.ref, 10)}</span><span class="grow">${esc(THEME_FR[t.ref] || t.name)}</span>${ic('chevron', 16)}</button>`).join('')}</div>
    <button class="btn block" data-close style="margin-top:10px">Annuler</button>`,
  (el, close) => el.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; close(); createObservation({ ...at, themeRef: b.dataset.t }); }));
}
async function createObservation({ planId = null, pin = null, zone = '', themeRef = null, subId = null } = {}) {
  const o = await db.put('observations', {
    owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, date: todayISO(), type: null, themeRef, subId, planId, pin, zone,
    description: '', immediate: '', photos: [], scores: {}, rate: false, inspectors: cloud.enabled ? cloud.myName() : (await getSettings()).inspector || '',
  });
  markFresh(o); location.hash = '#/obs/' + o.id;
}
function obsCard(o, subs) {
  const T = OBS_TYPES[o.type], th = o.themeRef && THEMES.find(t => t.ref === o.themeRef);
  const sc = th && o.rate ? themeScore(th, o.scores).pct : null;
  return `<a class="card link obs-card" href="#/obs/${o.id}" style="--oc:${T?.c || '#9AA6B8'}">
    <div class="row"><span class="obs-tag">${T ? ic(T.icon, 14) + ' ' + T.l : 'Type à choisir'}</span><span class="grow"></span><span class="muted small">${dateFR(o.date)}</span></div>
    <div class="act-title">${esc(o.description || 'Description à compléter')}</div>
    <div class="muted small act-meta"><span class="ellip">${esc([o.themeRef ? themeLabel(o.themeRef) : 'Observation générale', o.zone ? 'Zone ' + o.zone : ''].filter(Boolean).join(' · '))}</span>${o.subId && subs[o.subId] ? subChip(subs[o.subId]) : ''}${sc !== null ? badge(sc) : ''}</div></a>`;
}
const obsF = { type: '', sub: '' };
async function vObservations() {
  setTop({ title: 'Observations', sub: PROJECT?.name || '' });
  const { subs, subList } = await maps();
  const all = (await pAll('observations')).sort((a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || '')));
  const draw = () => {
    const pool = all.filter(o => !obsF.sub || o.subId === obsF.sub);
    const list = lt('obs', pool.filter(o => !obsF.type || o.type === obsF.type), o => o.date, o => [o.description, o.zone, o.ref].join(' '));
    $('#obody').innerHTML = `<div class="seg obs-filter">${[['', 'Toutes'], ...Object.entries(OBS_TYPES).map(([k, t]) => [k, t.l])].map(([k, l]) => `<button type="button" data-ot="${k}" class="${obsF.type === k ? 'on' : ''}" ${k ? `style="--oc:${OBS_TYPES[k].c}"` : ''}>${l}<b>${k ? pool.filter(o => o.type === k).length : pool.length}</b></button>`).join('')}</div>
      ${list.length ? `<div class="inc-cards">${ltCut('obs', list, '#obody').map(o => obsCard(o, subs)).join('')}</div>
      <div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Date</th><th>Type</th><th>Entreprise</th><th>Zone</th><th>Description</th><th>Mesure immédiate</th><th>Par</th></tr></thead><tbody>
      ${ltCut('obs', list, '#obody').map(o => `<tr data-href="#/obs/${o.id}" tabindex="0"><td class="it-due">${dateFR(o.date)}</td><td><span class="st-chip" style="--sc:${OBS_TYPES[o.type]?.c || '#607D8B'}">${esc(OBS_TYPES[o.type]?.l || 'Observation')}</span></td><td>${subs[o.subId] ? subChip(subs[o.subId]) : '—'}</td><td>${esc(o.zone || '—')}</td><td class="it-what"><b>${esc(o.description || '—')}</b></td><td class="it-what">${esc(o.immediate || '—')}</td><td>${esc(personFull(o.owner, o.inspectors || '—'))}</td></tr>`).join('')}</tbody></table></div>`
      : (all.length ? '<div class="empty">Aucune observation pour ce filtre.</div>' : emptyBig('obs'))}`;
  };
  view.innerHTML = `<button class="btn primary big mod-new" id="o-new">${ic('plus')} Nouvelle observation</button>${ltBar('obs')}
    <select class="in" id="o-sub" style="margin:12px 0 10px"><option value="">Toutes les entreprises</option>${subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${obsF.sub === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    <div id="obody"></div>`;
  draw(); ltBind('obs', draw, 'Observations');
  $('#o-new').onclick = () => newObservationSheet();
  $('#o-sub').onchange = e => { obsF.sub = e.target.value; draw(); };
  view.addEventListener('click', e => { const b = e.target.closest('[data-ot]'); if (b) { obsF.type = b.dataset.ot; draw(); } });
}
async function vObs(id) {
  const o = await db.get('observations', id);
  if (!o || o.deleted) return vNotFound();
  ghost('observations', o);
  const { subs, subList, plans, planList } = await maps();
  const theme = o.themeRef ? THEMES.find(t => t.ref === o.themeRef) : null;
  setTop({ title: 'Observation', sub: theme ? themeLabel(o.themeRef) : 'Observation générale', back: true });
  const save = debounce(() => db.put('observations', o), 300);
  onCleanup(() => save.flush());
  const edit = isMine(o);
  const acts = (await pAll('actions')).filter(a => a.obsId === o.id);
  const planId = o.planId && plans[o.planId] ? o.planId : planList[0]?.id || null;
  const tScore = () => theme ? themeScore(theme, o.scores || {}) : null;
  view.innerHTML = `
    <p class="muted small obs-by">${dateFR(o.date)}${o.owner || o.inspectors ? ' · ' + esc(personFull(o.owner, o.inspectors || '')) : ''}</p>
    <!-- v5.18 : observation en trois gestes : photo, type, lieu ; le reste est facultatif -->
    <div class="section-head"><span>${edit ? '1 · ' : ''}Photo</span></div>
    <div class="card obs-photo">
      <label class="btn block obs-cam">${ic('camera', 22)} ${(o.photos || []).length ? 'Ajouter une photo' : 'Prendre une photo'}<input type="file" accept="image/*" class="hidden-input" id="o-photo" multiple></label>
      <div class="thumbs" id="o-thumbs"></div>
      ${edit ? `<button type="button" class="btn block ai-btn" id="o-ai" ${(o.photos || []).length ? '' : 'hidden'}>${ic('bulb', 18)} Analyser la photo avec l’IA</button>` : ''}
    </div>
    <div class="section-head"><span>${edit ? '2 · ' : ''}Qu’avez-vous vu ?</span></div>
    <div class="card obs-head ${o.type ? 'typed' : ''}" style="--oc:${OBS_TYPES[o.type]?.c || 'transparent'}">
      <div class="obs-types">${Object.entries(OBS_TYPES).map(([k, t]) => `<button type="button" data-type="${k}" class="${o.type === k ? 'on' : ''}" style="--oc:${t.c}">${ic(t.icon, 18)}<span>${t.l}</span></button>`).join('')}</div>
      ${!o.type ? '<p class="obs-need">Choisissez le type</p>' : ''}
    </div>
    <div class="section-head"><span>${edit ? '3 · ' : ''}Où ?</span><span class="muted small">${planId ? esc(plans[planId]?.name || '') : ''}</span></div>
    <div class="card">
      ${placeHTML('o', o, plans[planId], { edit })}
    </div>
    <div class="section-head"><span>Un mot de plus <span class="muted small">(facultatif)</span></span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Description</label><textarea class="in" data-k="description" placeholder="ex. garde-corps manquant au niveau +2">${esc(o.description)}</textarea>
      <label class="f">Entreprise concernée <span class="muted small">(si vous la connaissez)</span></label>
      <select class="in" data-k="subId"><option value="">Aucune · observation générale</option>${subList.filter(s => !s.archived || s.id === o.subId).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === o.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      <details class="more" ${o.immediate ? 'open' : ''}><summary>Plus de détails <span class="muted small">(facultatif)</span></summary>
        <label class="f">Mesure immédiate prise</label><textarea class="in" data-k="immediate" placeholder="ex. travaux arrêtés, zone balisée, rappel fait au chef d’équipe">${esc(o.immediate)}</textarea>
      </details>
    </div>
    ${theme ? `<div class="section-head"><span>${esc(themeLabel(o.themeRef))}</span><span id="o-tscore">${o.rate ? badge(tScore().pct) : ''}</span></div>
    <div class="card">
      <label class="perm-row" style="padding:0"><span class="grow"><b>Noter les critères</b><small>Facultatif · notes 0 à 5 comme dans un audit, sans compter dans le score PRT des audits</small></span><input type="checkbox" class="switch" id="o-rate" ${o.rate ? 'checked' : ''}></label>
      <div id="o-crits" ${o.rate ? '' : 'hidden'}>${theme.criteria.map(c => { const v = o.scores?.[c.ref]?.v; return `<div class="o-crit" data-ref="${c.ref}"><div class="o-cname"><b>${c.ref} ${esc(c.name)}</b>${CRIT_FR[c.ref] ? `<small>${esc(CRIT_FR[c.ref])}</small>` : ''}</div>
        <div class="scores">${[0, 1, 2, 3, 4, 5, NA].map(x => `<button type="button" data-v="${x}" class="${x === NA ? 'na' : ''} ${v === x ? 'on' : ''}">${x === NA ? 'N/A' : x}</button>`).join('')}</div></div>`; }).join('')}</div>
    </div>` : ''}
    <div class="section-head"><span>Suivi</span><span class="muted small">${acts.length || ''}</span></div>
    ${acts.map(a => actionCard(a, subs)).join('')}
    ${edit && o.type !== 'good' ? `<button class="btn block" id="o-act">${ic('plus')} Créer une action corrective</button>` : ''}
    ${o.type === 'good' && !acts.length ? '<div class="card muted small">Bonne pratique : rien à suivre. Pensez à la partager avec l’entreprise.</div>' : ''}
    ${edit ? `<button class="btn danger block" id="o-del" style="margin-top:20px">${ic('trash')} Supprimer l’observation</button>` : ''}
    <p class="muted small" style="text-align:center">Enregistrement automatique</p>
    ${edit ? `<div class="done-bar"><button class="btn primary block" id="o-done">${ic('send', 20)} ${cloud.enabled ? 'Envoyer' : 'Enregistrer'}</button></div>` : ''}`;
  if (!edit) {
    view.insertAdjacentHTML('afterbegin', `<div class="card muted small ro-note">${ic('eye', 16)} Observation d’une autre personne — consultation seule.</div>`);
    view.querySelectorAll('input, textarea, select, .obs-types button, .scores button').forEach(el => { el.disabled = true; });
    view.querySelectorAll('label.btn, #o-mv').forEach(el => el.remove());
  }
  const drawThumbs = async () => { $('#o-thumbs').innerHTML = await thumbsHTML(o.photos); const b = $('#o-ai'); if (b) b.hidden = !(o.photos || []).length; };
  // v4.87 : photo → proposition d'observation par l'IA (type, constat, mesure immédiate, action) — la personne relit puis applique
  const aiObs = async () => {
    if (!aiReady()) return;
    const pid = (o.photos || []).slice(-1)[0], blob = pid && await db.getBlob(pid); if (!blob) return toast('Ajoutez d’abord une photo');
    save.flush();
    const wait = aiWait('Analyse de la photo…', 'L’IA regarde la photo : 5 à 20 secondes.');
    const res = await aiCall('obs', { image: await blobB64(blob), mime: blob.type || 'image/jpeg' }); wait();
    if (!res?.ok) return toast(AI_ERR[res?.error] || 'L’IA n’a pas pu analyser la photo. Décrivez-la à la main.', 6000);
    const p = res.obs, T = OBS_TYPES[p.type];
    const rows = [['Constat', p.description], ['Mesure immédiate', p.immediate], ['Action corrective', p.action ? `${p.action} · priorité ${(PRIO_FR[p.priority] || '').toLowerCase()}` : '']].filter(r => r[1]);
    openSheet(`<h3>Proposition de l’IA</h3>
      <div class="ai-obs"><span class="obs-tag" style="--oc:${T.c}">${ic(T.icon, 14)} ${T.l}</span>${p.hazard ? `<span class="muted small">${esc(p.hazard)}</span>` : ''}</div>
      <div class="ai-rows">${rows.map(([l, v]) => `<div class="kv kv-long"><span>${l}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <p class="muted small">L’IA peut se tromper : relisez et corrigez avant d’enregistrer.</p>
      <div class="flow-2"><button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" id="ai-ok">${ic('check', 18)} Appliquer</button></div>`, (el, close) => {
      el.querySelector('#ai-ok').onclick = () => {
        view.querySelector(`[data-type="${p.type}"]`)?.click();
        const d = view.querySelector('[data-k="description"]'); if (d && p.description && !o.description?.trim()) { d.value = p.description; o.description = p.description; }
        const im = view.querySelector('[data-k="immediate"]'); if (im && p.immediate && !o.immediate?.trim()) { im.value = p.immediate; o.immediate = p.immediate; im.closest('details')?.setAttribute('open', ''); }
        o.ai = { at: new Date().toISOString(), by: cloud.uid(), action: p.action, priority: p.priority, hazard: p.hazard };
        save.flush(); close(); toast(p.action ? 'Observation remplie : relisez puis créez l’action corrective' : 'Observation remplie : relisez-la');
      };
    });
  };
  drawThumbs();
  view.addEventListener('input', e => { const k = e.target.dataset.k; if (!k || k === 'subId') return; o[k] = e.target.value; save(); });
  view.addEventListener('change', async e => {
    if (e.target.dataset.k === 'subId') { o.subId = e.target.value || null; save.flush(); return; }
    if (e.target.id === 'o-rate') { o.rate = e.target.checked; $('#o-crits').hidden = !o.rate; $('#o-tscore').innerHTML = o.rate ? badge(tScore().pct) : ''; save.flush(); return; }
    if (e.target.id !== 'o-photo') return;
    toast('Compression…'); o.photos = [...(o.photos || []), ...await addPhotos(e.target.files)]; save.flush(); drawThumbs(); e.target.value = '';
  });
  view.addEventListener('click', async e => {
    if (e.target.closest('#o-ai')) return aiObs();
    const t = e.target.closest('[data-type]');
    if (t && !t.disabled) {
      o.type = t.dataset.type; save.flush(); navigator.vibrate?.(10);
      view.querySelectorAll('[data-type]').forEach(b => b.classList.toggle('on', b === t));
      const head = view.querySelector('.obs-head'); head.style.setProperty('--oc', OBS_TYPES[o.type].c); head.classList.add('typed'); head.querySelector('.obs-need')?.remove();
      return;
    }
    const sb = e.target.closest('.o-crit [data-v]');
    if (sb && !sb.disabled) {
      const ref = sb.closest('.o-crit').dataset.ref, v = sb.dataset.v === NA ? NA : +sb.dataset.v;
      const cur = o.scores?.[ref]?.v;
      o.scores = { ...(o.scores || {}), [ref]: { ...(o.scores?.[ref] || {}), v: cur === v ? null : v } };
      sb.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === sb && cur !== v));
      $('#o-tscore').innerHTML = badge(tScore().pct); save.flush(); navigator.vibrate?.(8);
      return;
    }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, !edit ? null : async () => { o.photos = o.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); drawThumbs(); },
      !edit ? null : async nid => { const old = ph.dataset.photo; o.photos = o.photos.map(p => p === old ? nid : p); save.flush(); drawThumbs(); db.deleteBlob(old).catch(() => {}); });
  });
  $('#o-act')?.addEventListener('click', async () => {
    save.flush();
    const a = await createAction(null, { subId: o.subId || null, planId: o.pin ? planId : null, pin: o.pin || null, observation: o.description || '', priority: o.ai?.priority || (o.type === 'act' ? 'High' : 'Medium') });
    a.obsId = o.id; a.zone = o.zone || ''; if (o.ai?.action && !a.corrective) a.corrective = o.ai.action; await db.put('actions', a);
    location.hash = '#/action/' + a.id;
  });
  // v4.97 : bouton « Terminé » à portée de pouce (l'enregistrement reste automatique)
  $('#o-done')?.addEventListener('click', async () => {
    if (!o.type) { toast('Choisissez d’abord le type d’observation'); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    await save.flush(); toast(cloud.enabled ? 'Observation envoyée au HSE' : 'Observation enregistrée'); location.hash = '#/observations';
  });
  $('#o-del')?.addEventListener('click', async () => {
    if (!await confirmBox('Supprimer cette observation ?', acts.length ? 'Les actions créées depuis cette observation sont conservées.' : '', 'Supprimer')) return;
    await db.remove('observations', id); toast('Observation supprimée'); location.replace('#/observations');
  });
  await bindPlace('o', o, plans[planId], { edit, color: OBS_TYPES[o.type]?.c || '#607D8B', label: OBS_TYPES[o.type]?.ab || 'OBS', onChange: fl => fl ? save.flush() : save() });
}

const STAGES = { draft: { l: 'Brouillon', c: '#9AA6B8' }, validate: { l: 'Validate', fr: 'À valider', c: '#5EEAD4', fg: '#06302B' }, investigation: { l: 'Investigation', fr: 'Enquête', c: '#3E9AAE', fg: '#fff' }, review: { l: 'Investigation', fr: 'Enquête terminée · à clôturer', c: '#3E9AAE', fg: '#fff' }, closed: { l: 'Closed', fr: 'Clôturé', c: '#0B2D5B', fg: '#fff' }, cancelled: { l: 'Cancelled', fr: 'Annulé', c: '#B26BC4', fg: '#fff' } };
const sevChip = s => s && SEV[s] ? `<span class="sev-chip" style="--sc:${SEV[s].c};--sf:${SEV[s].fg}">${esc(SEV[s].fr || s)}</span>` : '<span class="muted">—</span>';
const CH_ST_FR = { 'SDS to be reviewed': 'FDS à vérifier', 'Under HSE Assessment': 'Évaluation HSE en cours', Validated: 'Validé', 'Rejected For Use': 'Refusé' }, chStFR = x => CH_ST_FR[chStage(x)] || chStage(x);
const CH_PPE = ['Gants de protection', 'Lunettes de protection', 'Écran facial', 'Masque respiratoire', 'Vêtements de protection', 'Chaussures de sécurité'], CH_DANGER = { faible: '#2E7D32', moyen: '#C98A00', 'élevé': '#C62828' };
const blobB64 = b => new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = ko; fr.readAsDataURL(b); });
const aiReady = () => { if (PROJECT?.aiOff) { toast('L’assistant IA est désactivé sur ce projet.', 4500); return false; } if (!cloud.enabled) { toast('L’IA fonctionne en mode équipe (connexion nécessaire).', 5000); return false; } if (!navigator.onLine) { toast('Pas de réseau : l’IA a besoin d’une connexion.', 5000); return false; } return true; };
const aiWait = (t, d) => openSheet(`<h3>${t}</h3><p class="muted">${d}</p><div class="ai-wait"><i></i></div>`);
async function aiCall(task, payload) { try { return await cloud.ai(task, payload); } catch (err) { return { ok: false, error: err?.name === 'AbortError' ? 'busy' : 'service' }; } }
const AI_ERR = { not_configured: 'L’IA n’est pas encore activée : la clé du service d’IA doit être ajoutée dans Supabase.', not_site: 'La photo ne montre pas une situation de chantier.', not_lift: 'Ce document ne ressemble pas à un plan de levage.', image: 'Photo refusée : réessayez avec une autre photo.', quota: 'Limite du jour atteinte pour l’IA. Réessayez demain.', not_sds: 'Ce document ne ressemble pas à une fiche de données de sécurité.', file: 'Fichier refusé : il faut un PDF de moins de 8 Mo.', busy: 'Le service d’IA est occupé. Réessayez dans une minute.', auth: 'Reconnectez-vous puis réessayez.' };
const stageChip = st => `<span class="stage-chip" style="--sc:${STAGES[st]?.c || '#999'};--sf:${STAGES[st]?.fg || '#fff'}">${esc(STAGES[st]?.fr || STAGES[st]?.l || st)}</span>`;
const incTypes = i => (i.types || []).map(t => INC_TYPE_FR[t] || t).join(', ');
const incOpen = i => !['closed', 'cancelled', 'draft'].includes(i.stage);
const incGrave = i => incOpen(i) && ['Major', 'Serious'].includes(i.severity);
/** Personnes qui voient l'incident / qui peuvent faire l'enquête */
const incEditors = i => [...new Set([i.leader, ...(i.team || []), ...(i.qhse || [])].filter(Boolean))];
const incParticipants = i => [...new Set([i.owner, i.manager, i.opsManager, ...(i.info || []), ...(i.involved || []), ...incEditors(i)].filter(Boolean))];
const canInvestigate = i => cloud.isAdmin() || (teamOn() && incEditors(i).includes(cloud.uid())) || (!teamOn());
const canValidateInc = () => !cloud.enabled || cloud.isAdmin();
async function nextIncRef() {
  const d = new Date(), ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const all = await db.all('incidents', { includeDeleted: true });
  let ref, n = 0;
  do { ref = `INC-${ymd}-${Array.from(crypto.getRandomValues(new Uint8Array(3)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('')}`; n++; } while (all.some(x => x.ref === ref) && n < 20);
  return ref;
}
async function incidentSheet() {
  const all = (await pAll('incidents')).filter(i => i.stage !== 'draft' || isMine(i));
  openSheet(`<h3>Incident</h3>
    <div class="obs-choices">
      <button type="button" class="obs-choice" data-i="new"><span class="help-ic" style="--mc:#C62828">${ic('siren', 24)}</span><span class="grow"><b>Déclarer un incident</b><small>Blessure, presque accident, environnement, dégâts…</small></span>${ic('chevron', 18)}</button>
    </div>
    <div style="display:grid;gap:8px;margin-top:12px">${all.length ? `<a class="btn block" href="#/incidents" data-close>Tous les incidents (${all.length})</a>` : ''}<button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => el.querySelector('[data-i]').onclick = () => { close(); newIncident(); });
}
async function newIncident(at = {}) {
  await loadDir();
  const qhse = Object.entries(DIR).filter(([, p]) => p.job === 'hsem' && (!Array.isArray(p.projects) || !p.projects.length || p.projects.includes(PROJECT?.id))).map(([id]) => id);
  const now = new Date();
  const i = await db.put('incidents', {
    ref: await nextIncRef(), owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, stage: 'draft', reportedAt: now.toISOString(),
    date: todayISO(), time: now.toTimeString().slice(0, 5), title: '', what: '', immediate: '', types: [], activity: '', severity: null, potential: null, subtypes: {},
    hotWork: null, witnesses: null, firstReporter: '', qhse, manager: null, info: [], subId: at.subId || null, zone: at.zone || '', planId: at.planId || null, pin: at.pin || null,
    photos: [], injury: {}, investigation: {}, witnessList: [], team: [], involved: [], reporterName: cloud.enabled ? cloud.myName() : (await getSettings()).inspector || '',
  });
  markFresh(i); location.hash = '#/incident/' + i.id;
}
/** Choisir plusieurs personnes (QHSE responsables, équipe d'enquête, pour info…) */
async function peopleSheet({ title, hint = '', current = [], onDone }) {
  if (navigator.onLine) await cloud.refreshDirectory().catch(() => {});
  await loadDir();
  const sel = new Set(current || []);
  const list = Object.entries(DIR).map(([id, p]) => ({ id, ...p }))
    .filter(p => p.role === 'admin' || !Array.isArray(p.projects) || !p.projects.length || p.projects.includes(PROJECT?.id))
    .sort((a, b) => natural(a.name || '', b.name || ''));
  openSheet(`<h3>${esc(title)}</h3>${hint ? `<p class="muted">${hint}</p>` : ''}
    ${list.length > 6 ? `<input class="in" type="search" id="pp-q" placeholder="Nom, fonction, entreprise…" autocomplete="off" style="margin-bottom:10px">` : ''}
    <div class="person-list">${list.map(p => `<button type="button" class="person-row ${sel.has(p.id) ? 'on' : ''}" data-pid="${esc(p.id)}" data-q="${esc([p.name, jobName(p.job), p.company].join(' ').toLowerCase())}">
      <span class="p-av">${initialsOf(p.name)}</span><span class="grow"><b>${esc(p.name || '—')}${p.id === cloud.uid() ? ' <span class="muted">(moi)</span>' : ''}</b><small>${esc(jobLabel(p) || 'Fonction non renseignée')}</small></span><span class="pp-check">${ic('check', 18)}</span></button>`).join('') || '<div class="empty">Aucune personne disponible.</div>'}</div>
    <div style="display:grid;gap:8px;margin-top:10px"><button class="btn primary block" id="pp-ok">Valider</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    el.querySelector('#pp-q')?.addEventListener('input', e => { const v = e.target.value.trim().toLowerCase(); el.querySelectorAll('.person-row').forEach(r => { r.hidden = !!v && !r.dataset.q.includes(v); }); });
    el.querySelectorAll('.person-row').forEach(r => r.onclick = () => { const id = r.dataset.pid; sel.has(id) ? sel.delete(id) : sel.add(id); r.classList.toggle('on', sel.has(id)); navigator.vibrate?.(8); });
    el.querySelector('#pp-ok').onclick = () => { close(); onDone([...sel]); };
  });
}
const peopleRow = (key, label, ids, editable, multi = true) => {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  const inner = `<span class="grow"><small>${label}</small>${list.length ? `<span class="pp-avs">${list.map(id => `<span class="pp-pill"><span class="p-av sm">${initialsOf(personFull(id))}</span>${esc(personFull(id))}</span>`).join('')}</span>` : '<b class="muted">—</b>'}</span>`;
  return editable ? `<button type="button" class="who-row" data-people="${key}" data-multi="${multi ? 1 : ''}">${inner}<span class="who-edit">${list.length ? 'Changer' : 'Choisir'}</span></button>` : `<div class="who-row">${inner}</div>`;
};
function incStepper(i) {
  const steps = ['validate', 'investigation', 'closed'];
  const cur = i.stage === 'review' ? 1 : i.stage === 'draft' ? -1 : steps.indexOf(i.stage);
  if (i.stage === 'cancelled') return `<div class="inc-cancel">${ic('x', 16)} Incident annulé${i.cancelNote ? ' : ' + esc(i.cancelNote) : ''}</div>`;
  return `<ol class="stepper">${steps.map((st, k) => `<li class="${k < cur || i.stage === 'closed' ? 'done' : k === cur ? 'cur' : ''}"><i>${k < cur || i.stage === 'closed' ? ic('check', 12) : ''}</i><span>${['À valider', 'Enquête', 'Clôturé'][k]}</span></li>`).join('')}</ol>`;
}
const incTab = { id: null, tab: 'decl' };
async function vIncident(id) {
  const i = await db.get('incidents', id);
  if (!i || i.deleted) return vNotFound();
  ghost('incidents', i);
  i.ref ||= 'INC-' + String(i.id).replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase();
  await loadDir();
  const { subs, subList, plans, planList } = await maps();
  const admin = canValidateInc(), owner = isMine(i);
  const declEdit = (i.stage === 'draft' && owner) || (i.stage === 'validate' && (owner || admin)) || admin;
  const invEdit = ['investigation', 'review'].includes(i.stage) && canInvestigate(i);
  if (incTab.id !== id) { incTab.id = id; incTab.tab = i.stage === 'investigation' || i.stage === 'review' ? 'inv' : 'decl'; }
  setTop({ title: i.ref || 'Incident', sub: i.stage === 'draft' ? 'Nouvelle déclaration' : (STAGES[i.stage]?.fr || ''), back: '#/incidents', actions: i.stage !== 'draft' ? [{ icon: 'download', aria: 'Rapport PDF', onClick: () => incidentPDF(i) }] : [] });
  const save = debounce(() => db.put('incidents', i), 300);
  onCleanup(() => save.flush());
  const acts = (await pAll('actions')).filter(a => a.incidentId === i.id);
  const planId = i.planId && plans[i.planId] ? i.planId : planList[0]?.id || null;
  const yn = (k, v) => `<div class="seg yn" data-yn="${k}"><button type="button" data-v="1" class="${v === true ? 'on' : ''}">Oui</button><button type="button" data-v="0" class="${v === false ? 'on' : ''}">Non</button></div>`;
  const sel = (k, list, v, ph = '— Choisir —', fr = null) => `<select class="in" data-k="${k}"><option value="">${ph}</option>${list.map(x => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(fr ? `${fr[x] || x}` : x)}</option>`).join('')}</select>`;
  const req = '<span class="req">*</span>';
  const tabs = i.stage === 'draft' ? [] : [['decl', 'Déclaration'], ['val', 'Validation'], ['inv', 'Enquête'], ['wit', `Témoins${(i.witnessList || []).length ? ' · ' + i.witnessList.length : ''}`], ['act', `Actions${acts.length ? ' · ' + acts.length : ''}`]];
  const grave = incGrave(i);
  // ---- bloc de tête : étape, gravité, boutons du circuit
  const head = `<div class="card inc-head ${grave ? 'grave' : ''}">
    <div class="row wrap" style="gap:8px">${i.stage === 'draft' ? '<span class="stage-chip draft">Brouillon</span>' : stageChip(i.stage)}${i.severity ? sevChip(i.severity) : ''}<span class="grow"></span><span class="muted small">${dateFR(i.date)}${i.time ? ' · ' + esc(i.time) : ''}</span></div>
    <div class="act-head-title">${esc(i.title || 'Nouvel incident')}</div>
    <div class="muted small">${esc([incTypes(i), i.zone ? 'Zone ' + i.zone : '', subs[i.subId]?.name].filter(Boolean).join(' · ') || 'À compléter')}</div>
    ${i.stage !== 'draft' ? incStepper(i) : ''}
    ${grave ? `<div class="flow-refused">${ic('siren', 18)}<span><b>Incident ${SEV[i.severity].m}</b><small>Signalé aux personnes concernées dans l’app.</small></span></div>` : ''}
    ${i.refusal && i.stage === 'investigation' ? `<div class="flow-refused">${ic('alert', 18)}<span><b>Enquête renvoyée par ${esc(personFull(i.refusal.by))}</b><small>${esc(i.refusal.note || '')}</small></span></div>` : ''}
    <div class="flow-btns">${incButtons(i, admin)}</div></div>`;
  // ---- déclaration (formulaire Oasis)
  const decl = `
    <div class="section-head"><span>Ce qui s’est passé</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Description courte ${req}</label>
      <input class="in" data-k="title" value="${esc(i.title)}" placeholder="ex. Ouvrier glissé en ouvrant une caisse au cutter, coupure à la main droite">
      <div class="btns" style="margin-bottom:0"><div><label class="f">Date de l’incident ${req}</label><input class="in" type="date" data-k="date" value="${esc(i.date || '')}"></div><div><label class="f">Heure ${req}</label><input class="in" type="time" data-k="time" value="${esc(i.time || '')}"></div></div>
      <label class="f">Que s’est-il passé ? ${req}</label><textarea class="in" data-k="what" rows="4" placeholder="Description détaillée : ce qui a mené à l’incident et ce qui a suivi juste après">${esc(i.what)}</textarea>
      <label class="f">Mesure immédiate prise ${req}</label><textarea class="in" data-k="immediate" placeholder="Ce qui a été fait tout de suite pour éviter une nouvelle exposition au même risque">${esc(i.immediate)}</textarea>
      <label class="f">Photos et documents</label>
      <label class="btn block">${ic('camera')} Ajouter une photo<input type="file" accept="image/*" class="hidden-input" id="i-photo" multiple></label>
      <div class="thumbs" id="i-thumbs"></div>
    </div>
    <div class="section-head"><span>Classement</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Type d’incident ${req} <span class="muted small">· limiter au type principal</span></label>
      <div class="chips-wrap inc-types">${INC_TYPES.map(t => `<button type="button" class="pchip ${(i.types || []).includes(t) ? 'on' : ''}" data-itype="${t}">${esc(INC_TYPE_FR[t])}</button>`).join('')}</div>
      <label class="f">Gravité réelle ${req}</label>
      <div class="sev-seg" data-sevk="severity">${SEVERITIES.map(s => `<button type="button" data-v="${s}" class="${i.severity === s ? 'on' : ''}" style="--sc:${SEV[s].c};--sf:${SEV[s].fg}">${SEV[s].fr}</button>`).join('')}</div>
      <label class="f">Type d’activité</label>${sel('activity', INC_ACTIVITIES, i.activity)}
      <label class="f">Entreprise sous-traitante</label><select class="in" data-k="subId"><option value="">Aucune</option>${subList.filter(s => !s.archived || s.id === i.subId).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === i.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      <div class="btns" style="margin-bottom:0"><div><label class="f">Travail par point chaud ?</label>${yn('hotWork', i.hotWork)}</div><div><label class="f">Des témoins ? ${req}</label>${yn('witnesses', i.witnesses)}</div></div>
      <label class="f">Qui a signalé l’incident sur place ?</label><input class="in" data-k="firstReporter" value="${esc(i.firstReporter || '')}" placeholder="Nom de la personne">
    </div>
    <div class="section-head"><span>Lieu</span><span class="muted small">${planId ? esc(plans[planId]?.name || '') : ''}</span></div>
    <div class="card">
      ${placeHTML('i', i, plans[planId], { edit: declEdit, ph: 'ex. B3, UTI 13', h: 30 })}
    </div>
    <div class="section-head"><span>Personnes</span></div>
    <div class="card who-box" style="padding:0">
      ${teamOn() ? `${peopleRow('qhse', 'QHSE responsable *', i.qhse, declEdit)}${peopleRow('manager', 'Responsable (Project / Site Manager) *', i.manager, declEdit, false)}${peopleRow('info', 'Pour info · voient l’incident dans l’app', i.info, declEdit)}` : ''}
      <div class="who-row"><span class="grow"><small>Déclaré par</small><b>${esc(personFull(i.owner, i.reporterName || '—'))}</b><small>${i.reportedAt ? 'le ' + dtFR(i.reportedAt) : ''}</small></span></div>
    </div>
    ${i.stage === 'draft' ? `<p class="muted small" style="text-align:center">L’incident sera envoyé pour validation à l’administrateur HSE.</p>
      <div class="done-bar"><button class="btn primary block" id="i-submit">${ic('check', 20)} Déclarer l’incident</button></div>` : ''}`;
  // ---- validation
  const v = i.validation || {};
  const val = `<div class="section-head"><span>Validation</span>${v.at ? `<span class="muted small">${dtFR(v.at)}</span>` : ''}</div>
    <div class="card">${i.stage === 'validate' ? `<p class="muted" style="margin-top:0">${admin ? 'Validez l’incident et choisissez le type d’enquête à mener.' : 'En attente de validation par l’administrateur HSE.'}</p>` : ''}
      ${v.at || i.stage === 'cancelled' ? `<div class="kv"><span>Résultat</span><b>${i.stage === 'cancelled' ? 'Annulé' : v.result === 'rca' ? 'Analyse des causes (RCA)' : 'Enquête simple'}</b></div>
      <div class="kv"><span>Gravité potentielle</span>${sevChip(i.potential)}</div>
      <div class="kv"><span>Sous-types</span><b>${esc(Object.entries(i.subtypes || {}).filter(([, x]) => x).map(([t, x]) => `${INC_TYPE_FR[t] || t} : ${x}`).join(' · ') || '—')}</b></div>
      <div class="kv"><span>Validé par</span><b>${esc(personFull(v.by, '—'))}</b></div>${v.note ? `<div class="kv"><span>Commentaire</span><b>${esc(v.note)}</b></div>` : ''}` : ''}
    </div>`;
  // ---- enquête
  const inj = i.injury || {}, inv = i.investigation || {};
  const injury = (i.types || []).some(t => t === 'Injury' || t === 'Illness');
  const enq = `<div class="section-head"><span>Enquête</span><span class="muted small">${v.result === 'rca' ? 'RCA' : v.at ? 'simple' : ''}</span></div>
    <div class="card who-box" style="padding:0">${teamOn() ? `${peopleRow('leader', 'Responsable d’enquête', i.leader, admin, false)}${peopleRow('team', 'Équipe d’enquête', i.team, admin || invEdit)}${peopleRow('involved', 'Personnes impliquées', i.involved, admin || invEdit)}${peopleRow('opsManager', 'Operations manager', i.opsManager, admin || invEdit, false)}` : ''}</div>
    <div class="card">
      ${i.stage === 'validate' || i.stage === 'draft' ? '<p class="muted" style="margin:0">L’enquête commence après la validation.</p>' : `
      <p class="muted small" style="margin-top:0">Selon la gravité : enquête simple ou analyse complète des causes (RCA). Pour une RCA, remplissez d’abord l’enquête simple, puis joignez le rapport complet.</p>
      <label class="f">Causes immédiates <span class="muted small">(actes et conditions dangereuses)</span></label><textarea class="in" data-inv="immediateCauses" ${invEdit ? '' : 'disabled'}>${esc(inv.immediateCauses || '')}</textarea>
      <label class="f">Causes profondes</label><textarea class="in" data-inv="rootCauses" ${invEdit ? '' : 'disabled'}>${esc(inv.rootCauses || '')}</textarea>
      <label class="f">Leçons à retenir</label><textarea class="in" data-inv="lessons" ${invEdit ? '' : 'disabled'}>${esc(inv.lessons || '')}</textarea>
      <label class="f">Règle vitale (LSR) non respectée ?</label><input class="in" data-inv="lsr" value="${esc(inv.lsr || '')}" placeholder="ex. LSR 3 — ligne de tir" ${invEdit ? '' : 'disabled'}>
      ${v.result === 'rca' ? `<label class="f">Rapport RCA complet <span class="muted small">(lien SharePoint)</span></label><input class="in" type="url" data-inv="rcaLink" value="${esc(inv.rcaLink || '')}" placeholder="https://…" ${invEdit ? '' : 'disabled'}>${inv.rcaLink && /^https:\/\//.test(inv.rcaLink) ? `<a class="small" href="${esc(inv.rcaLink)}" target="_blank" rel="noopener">Ouvrir le rapport</a>` : ''}` : ''}`}
    </div>
    ${injury ? `<div class="section-head"><span>Personne blessée</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Nom de la personne blessée</label><input class="in" data-inj="name" value="${esc(inj.name || '')}" ${invEdit || declEdit ? '' : 'disabled'}>
      <div class="btns" style="margin-bottom:0"><div><label class="f">Employée par</label><select class="in" data-inj="employer" ${invEdit || declEdit ? '' : 'disabled'}><option value="">—</option>${INJ_EMPLOYER.map(x => `<option ${inj.employer === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
      <div><label class="f">Lié au travail ?</label><select class="in" data-inj="workRelated" ${invEdit || declEdit ? '' : 'disabled'}><option value="">—</option><option value="yes" ${inj.workRelated === 'yes' ? 'selected' : ''}>Work Related</option><option value="no" ${inj.workRelated === 'no' ? 'selected' : ''}>Non lié au travail</option></select></div></div>
      <label class="f">Classification</label><select class="in" data-inj="classification" ${invEdit ? '' : 'disabled'}><option value="">—</option>${INJ_CLASS.map(x => `<option ${inj.classification === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <div class="btns" style="margin-bottom:0"><div><label class="f">Jours perdus</label><input class="in" type="number" min="0" inputmode="numeric" data-inj="daysLost" value="${esc(inj.daysLost ?? '')}" ${invEdit ? '' : 'disabled'}></div><div><label class="f">Jours de travail adapté</label><input class="in" type="number" min="0" inputmode="numeric" data-inj="restrictedDays" value="${esc(inj.restrictedDays ?? '')}" ${invEdit ? '' : 'disabled'}></div></div>
      <label class="f">Mécanisme</label><select class="in" data-inj="mechanism" ${invEdit ? '' : 'disabled'}><option value="">—</option>${INJ_MECHANISM.map(x => `<option ${inj.mechanism === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <label class="f">Partie du corps</label><select class="in" data-inj="bodyPart" ${invEdit ? '' : 'disabled'}><option value="">—</option>${INJ_BODY.map(x => `<option ${inj.bodyPart === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
    </div>` : ''}`;
  // ---- témoins
  const wit = `<div class="section-head"><span>Témoins</span><span class="muted small">${(i.witnessList || []).length || ''}</span></div>
    ${(i.witnessList || []).map((w, k) => `<div class="card wit-card"><div class="row"><span class="p-av">${initialsOf(w.name)}</span><span class="grow"><b>${esc(w.name)}</b><small class="muted">${esc([w.company, w.at ? dtFR(w.at) : ''].filter(Boolean).join(' · '))}</small></span>${invEdit ? `<button class="icon-btn" data-wdel="${k}" aria-label="Retirer">${ic('trash', 18)}</button>` : ''}</div>${w.statement ? `<p class="wit-st">${esc(w.statement)}</p>` : ''}</div>`).join('') || `<div class="card muted small">${i.witnesses === false ? 'Pas de témoin déclaré.' : 'Aucune déclaration de témoin pour l’instant.'}</div>`}
    ${invEdit ? `<button class="btn block" id="i-wit">${ic('plus')} Ajouter une déclaration de témoin</button>` : ''}`;
  // ---- actions
  const act = `<div class="section-head"><span>Actions correctives</span><span class="muted small">${acts.length || ''}</span></div>
    ${acts.map(a => actionCard(a, subs)).join('') || '<div class="card muted small">Aucune action pour l’instant. Ajoutez les actions correctives selon les conclusions de l’enquête.</div>'}
    ${invEdit || admin ? `<button class="btn block" id="i-act">${ic('plus')} Créer une action corrective</button>` : ''}`;
  const bodyOf = t => ({ decl, val, inv: enq, wit, act }[t] || decl);
  view.innerHTML = `${head}
    ${tabs.length ? `<div class="inc-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" class="${incTab.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>` : ''}
    <div id="i-body">${i.stage === 'draft' ? decl : bodyOf(incTab.tab)}</div>
    ${i.stage === 'draft' && owner ? `<button class="btn danger block" id="i-del" style="margin-top:16px">${ic('trash')} Supprimer le brouillon</button>` : ''}`;
  const bind = async () => {
    const body = $('#i-body');
    if (!declEdit) body.querySelectorAll('[data-k], .inc-types button, .sev-seg button, .yn button').forEach(el => { el.disabled = true; });
    if (!declEdit) body.querySelectorAll('label.btn, #i-mv').forEach(el => el.remove());
    if ($('#i-thumbs')) $('#i-thumbs').innerHTML = await thumbsHTML(i.photos);
    if ($('#i-zq') || $('#i-plan') || $('#i-zone')) await bindPlace('i', i, plans[planId], { edit: declEdit, color: '#C62828', label: '!', onChange: fl => fl ? save.flush() : save() });
  };
  await bind();
  if (i.stage === 'draft' && declEdit) reqProgress($('#i-body'));
  view.addEventListener('input', e => {
    const k = e.target.dataset.k, iv = e.target.dataset.inv, ij = e.target.dataset.inj;
    if (k && k !== 'subId' && k !== 'activity') { i[k] = e.target.value; save(); }
    if (iv) { i.investigation = { ...(i.investigation || {}), [iv]: e.target.value }; save(); }
    if (ij && e.target.tagName !== 'SELECT') { i.injury = { ...(i.injury || {}), [ij]: e.target.type === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value }; save(); }
  });
  view.addEventListener('change', async e => {
    const k = e.target.dataset.k, ij = e.target.dataset.inj;
    if (k === 'subId' || k === 'activity') { i[k] = e.target.value || null; save.flush(); return; }
    if (ij && e.target.tagName === 'SELECT') { i.injury = { ...(i.injury || {}), [ij]: e.target.value }; save.flush(); return; }
    if (e.target.id === 'i-photo') { toast('Compression…'); i.photos = [...(i.photos || []), ...photoBy(i, await addPhotos(e.target.files))]; save.flush(); $('#i-thumbs').innerHTML = await thumbsHTML(i.photos); e.target.value = ''; }
  });
  view.addEventListener('click', async e => {
    const tb = e.target.closest('[data-tab]');
    if (tb) { save.flush(); incTab.tab = tb.dataset.tab; view.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b === tb)); $('#i-body').innerHTML = bodyOf(incTab.tab); await bind(); return; }
    const it = e.target.closest('[data-itype]');
    if (it && !it.disabled) { const t = it.dataset.itype, s2 = new Set(i.types || []); s2.has(t) ? s2.delete(t) : s2.add(t); i.types = INC_TYPES.filter(x => s2.has(x)); it.classList.toggle('on', s2.has(t)); save.flush(); return; }
    const sv = e.target.closest('[data-sevk] [data-v]');
    if (sv && !sv.disabled) { i.severity = sv.dataset.v; sv.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === sv)); save.flush(); return; }
    const y = e.target.closest('[data-yn] [data-v]');
    if (y && !y.disabled) { const k = y.closest('[data-yn]').dataset.yn; i[k] = y.dataset.v === '1'; y.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === y)); save.flush(); return; }
    const pp = e.target.closest('[data-people]');
    if (pp) {
      save.flush();
      const k = pp.dataset.people, multi = !!pp.dataset.multi;
      const titles = { qhse: 'QHSE responsable', manager: 'Responsable (Project / Site Manager)', info: 'Pour info', leader: 'Responsable d’enquête', team: 'Équipe d’enquête', involved: 'Personnes impliquées', opsManager: 'Operations manager' };
      const done = async val => { i[k] = val; await db.put('incidents', i); render(); };
      if (multi) peopleSheet({ title: titles[k], current: i[k] || [], onDone: done });
      else personSheet({ title: titles[k], current: i[k], noneLabel: 'Personne', onPick: id => done(id || null) });
      return;
    }
    const wd = e.target.closest('[data-wdel]');
    if (wd && await confirmBox('Retirer cette déclaration ?', '', 'Retirer')) { i.witnessList = i.witnessList.filter((_, k) => k !== +wd.dataset.wdel); await db.put('incidents', i); render(); return; }
    const go = e.target.closest('[data-igo]');
    if (go) { save.flush(); return incGo(i, go.dataset.igo); }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, !declEdit ? null : async () => { i.photos = i.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); $('#i-thumbs').innerHTML = await thumbsHTML(i.photos); }, null);
    if (e.target.closest('#i-wit')) return witnessSheet(i);
    if (e.target.closest('#i-act')) {
      const a = await createAction(null, { subId: i.subId || null, planId: i.pin ? planId : null, pin: i.pin || null, observation: i.title || '', priority: ['Major', 'Serious'].includes(i.severity) ? 'High' : 'Medium' });
      a.incidentId = i.id; a.incidentRef = i.ref; a.zone = i.zone || ''; await db.put('actions', a); location.hash = '#/action/' + a.id; return;
    }
    if (e.target.closest('#i-submit')) return incGo(i, 'submit');
    if (e.target.closest('#i-del') && await confirmBox('Supprimer ce brouillon ?', '', 'Supprimer')) { await db.remove('incidents', i.id); location.replace('#/incidents'); }
  });
}
function incButtons(i, admin) {
  if (i.stage === 'draft') return '';
  if (i.stage === 'validate') return admin
    ? `<div class="flow-2"><button class="btn ghost flow-cancel" data-igo="cancel">${ic('x', 18)} Annuler</button><button class="btn primary" data-igo="validate">${ic('check', 18)} Valider</button></div>`
    : `<p class="flow-wait">${ic('clock', 18)}<span>En attente de validation par <b>l’administrateur HSE</b></span></p>`;
  if (i.stage === 'investigation') return canInvestigate(i)
    ? `<div class="flow-2 one"><button class="btn primary" data-igo="finish">${ic('check', 18)} Enquête terminée</button></div><p class="muted small flow-hint">L’administrateur HSE clôturera l’incident ou le renverra avec un commentaire.</p>`
    : `<p class="flow-wait">${ic('clock', 18)}<span>Enquête en cours${i.leader ? ` · <b>${esc(personFull(i.leader))}</b>` : ''}</span></p>`;
  if (i.stage === 'review') return admin
    ? `<div class="flow-2"><button class="btn danger" data-igo="back">${ic('x', 18)} Renvoyer</button><button class="btn primary" data-igo="close">${ic('check', 18)} Clôturer</button></div>`
    : `<p class="flow-wait">${ic('clock', 18)}<span>Enquête terminée · en attente de clôture par <b>l’administrateur HSE</b></span></p>`;
  return admin ? `<button class="btn block" data-igo="reopen">Rouvrir l’incident</button>` : '';
}
/** Faire avancer un incident (déclarer, valider, annuler, terminer l'enquête, clôturer, renvoyer, rouvrir) */
async function incGo(i, op) {
  if (op === 'submit') {
    const miss = [!i.title && 'description courte', !i.date && 'date', !i.time && 'heure', !i.what && 'ce qui s’est passé', !i.immediate && 'mesure immédiate', !(i.types || []).length && 'type', !i.severity && 'gravité réelle', i.witnesses === null && 'témoins oui/non',
      teamOn() && !(i.qhse || []).length && 'QHSE responsable', teamOn() && !i.manager && 'responsable'].filter(Boolean);
    if (miss.length) { flagRequired(); toast('À compléter : ' + miss.join(', '), 4500); return; }
    i.stage = 'validate'; i.reportedAt = new Date().toISOString(); logStep(i, 'declared'); await db.put('incidents', i);
    toast('Incident déclaré · envoyé pour validation'); render(); return;
  }
  if (op === 'validate') return validateSheet(i);
  if (op === 'cancel' || op === 'back') {
    const cancel = op === 'cancel';
    openSheet(`<h3>${cancel ? 'Annuler l’incident' : 'Renvoyer l’enquête'}</h3><p class="muted">${cancel ? 'Ex. doublon, ce n’est pas un incident.' : 'Dites ce qui manque : le responsable d’enquête verra votre commentaire.'}</p>
      <textarea class="in" id="ig-note" rows="3"></textarea>
      <div style="display:grid;gap:10px;margin-top:12px"><button class="btn danger block" id="ig-go">${cancel ? 'Annuler l’incident' : 'Renvoyer'}</button><button class="btn block" data-close>Retour</button></div>`,
    (el, close) => el.querySelector('#ig-go').onclick = async () => {
      const note = el.querySelector('#ig-note').value.trim(); if (!note) { toast('Ajoutez un commentaire'); return; }
      close();
      if (cancel) { i.stage = 'cancelled'; i.cancelNote = note; logStep(i, 'cancelled', { note }); }
      else { i.stage = 'investigation'; i.refusal = { by: cloud.uid(), note, at: new Date().toISOString() }; logStep(i, 'refuse', { note }); }
      await db.put('incidents', i); toast(cancel ? 'Incident annulé' : 'Enquête renvoyée'); render();
    });
    return;
  }
  if (op === 'finish') {
    if (!(i.investigation?.immediateCauses || i.investigation?.rootCauses)) { incTab.tab = 'inv'; toast('Remplissez au moins les causes de l’incident', 3500); render(); return; }
    i.stage = 'review'; i.refusal = null; logStep(i, 'investigated');
  }
  if (op === 'close') { i.stage = 'closed'; i.closedAt = new Date().toISOString(); logStep(i, 'closed'); }
  if (op === 'reopen') { if (!await confirmBox('Rouvrir l’incident ?', 'Il repassera à l’étape Enquête.', 'Rouvrir', 'primary')) return; i.stage = 'investigation'; i.closedAt = null; logStep(i, 'reopen'); }
  await db.put('incidents', i); navigator.vibrate?.(20);
  toast({ finish: 'Enquête terminée · envoyée pour clôture', close: 'Incident clôturé', reopen: 'Incident rouvert' }[op] || 'Enregistré'); render();
}
async function validateSheet(i) {
  const st = { result: i.validation?.result || 'basic', potential: i.potential || i.severity || null, subtypes: { ...(i.subtypes || {}) }, leader: i.leader || null };
  const draw = el => {
    el.innerHTML = `<h3>Valider l’incident</h3>
      <label class="f" style="margin-top:0">Type d’enquête</label>
      <div class="seg type-seg" id="v-res"><button type="button" data-r="basic" class="${st.result === 'basic' ? 'on' : ''}">Enquête simple<small>formulaire d’enquête</small></button><button type="button" data-r="rca" class="${st.result === 'rca' ? 'on' : ''}">Analyse des causes<small>RCA complète</small></button></div>
      <label class="f">Gravité potentielle</label>
      <div class="sev-seg" id="v-pot">${SEVERITIES.map(s => `<button type="button" data-v="${s}" class="${st.potential === s ? 'on' : ''}" style="--sc:${SEV[s].c};--sf:${SEV[s].fg}">${SEV[s].fr}</button>`).join('')}</div>
      ${(i.types || []).filter(t => INC_SUBTYPES[t] || i.subtypes?.[t]).map(t => `<label class="f">Sous-type · ${esc(INC_TYPE_FR[t] || t)}</label><select class="in" data-st="${esc(t)}"><option value="">—</option>${(INC_SUBTYPES[t] || []).map(x => `<option ${st.subtypes[t] === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`).join('')}
      ${teamOn() ? `<label class="f">Responsable d’enquête</label><div class="who-box" style="margin-top:0"><button type="button" class="who-row" id="v-lead"><span class="p-av ${st.leader ? '' : 'none'}">${st.leader ? initialsOf(personFull(st.leader)) : ic('user', 18)}</span><span class="grow"><b>${st.leader ? esc(personFull(st.leader)) : '<span class="muted">À choisir</span>'}</b><small>${st.leader ? esc(jobLabel(DIR[st.leader])) : 'Mène l’enquête et ajoute les actions'}</small></span><span class="who-edit">${st.leader ? 'Changer' : 'Choisir'}</span></button></div>` : ''}
      <label class="f">Commentaire</label><textarea class="in" id="v-note" rows="2">${esc(i.validation?.note || '')}</textarea>
      <div style="display:grid;gap:10px;margin-top:14px"><button class="btn primary block" id="v-ok">${ic('check')} Valider et lancer l’enquête</button><button class="btn block" data-close>Annuler</button></div>`;
  };
  openSheet('<div id="v-wrap"></div>', (el, close) => {
    const wrap = el.querySelector('#v-wrap'); draw(wrap);
    wrap.addEventListener('change', e => { const t = e.target.dataset.st; if (t) st.subtypes[t] = e.target.value; });
    wrap.addEventListener('click', e => {
      const r = e.target.closest('[data-r]'); if (r) { st.result = r.dataset.r; wrap.querySelectorAll('[data-r]').forEach(b => b.classList.toggle('on', b === r)); return; }
      const p = e.target.closest('#v-pot [data-v]'); if (p) { st.potential = p.dataset.v; wrap.querySelectorAll('#v-pot button').forEach(b => b.classList.toggle('on', b === p)); return; }
      if (e.target.closest('#v-lead')) { const note = wrap.querySelector('#v-note').value; close(); personSheet({ title: 'Responsable d’enquête', current: st.leader, onPick: id => { st.leader = id; i.validation = { ...(i.validation || {}), note }; validateSheetWith(i, st); } }); return; }
      if (e.target.closest('#v-ok')) {
        if (!st.potential) { toast('Choisissez la gravité potentielle'); return; }
        const note = wrap.querySelector('#v-note').value.trim();
        close(); confirmValidation(i, st, note);
      }
    });
  });
}
// réouvre la feuille de validation avec l'état choisi (après le choix du responsable d'enquête)
function validateSheetWith(i, st) { validateSheet(Object.assign(i, { leader: st.leader, potential: st.potential, subtypes: st.subtypes, validation: { ...(i.validation || {}), result: st.result } })); }
async function confirmValidation(i, st, note) {
  i.potential = st.potential; i.subtypes = st.subtypes; i.leader = st.leader || i.leader || null;
  i.validation = { result: st.result, by: cloud.uid(), at: new Date().toISOString(), note };
  i.stage = 'investigation'; logStep(i, 'validated', { note });
  await db.put('incidents', i); incTab.tab = 'inv'; toast('Incident validé · enquête lancée'); render();
}
function witnessSheet(i) {
  openSheet(`<h3>Déclaration de témoin</h3>
    <label class="f" style="margin-top:0">Nom du témoin</label><input class="in" id="w-name" autocomplete="off">
    <label class="f">Entreprise</label><input class="in" id="w-comp" list="comp-list2" autocomplete="off"><datalist id="comp-list2">${[mainCo(), ...Object.values(DIR).map(p => p.company)].filter((x, k, a) => x && a.indexOf(x) === k).map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <label class="f">Ce qu’il a vu</label><textarea class="in" id="w-st" rows="4"></textarea>
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="w-ok">Enregistrer</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => el.querySelector('#w-ok').onclick = async () => {
    const name = el.querySelector('#w-name').value.trim(); if (!name) { toast('Nom du témoin'); return; }
    i.witnessList = [...(i.witnessList || []), { name, company: el.querySelector('#w-comp').value.trim(), statement: el.querySelector('#w-st').value.trim(), at: new Date().toISOString(), by: cloud.uid() }];
    close(); await db.put('incidents', i); toast('Déclaration ajoutée'); render();
  });
}
// ---- liste des incidents : cartes sur téléphone, tableau façon Oasis sur PC
const incF = { stage: 'open' };
function incCard(i, subs) {
  return `<a class="card link inc-card ${incGrave(i) ? 'grave' : ''}" href="#/incident/${i.id}">
    <div class="row" style="gap:8px">${i.stage === 'draft' ? '<span class="stage-chip draft">Brouillon</span>' : stageChip(i.stage)}${i.severity ? sevChip(i.severity) : ''}<span class="grow"></span><span class="muted small">${dateFR(i.date)}</span></div>
    <div class="act-title">${esc(i.title || 'Incident à compléter')}</div>
    <div class="muted small act-meta"><span class="ellip">${esc([i.ref, incTypes(i), i.zone ? 'Zone ' + i.zone : ''].filter(Boolean).join(' · '))}</span>${subs[i.subId] ? subChip(subs[i.subId]) : ''}</div></a>`;
}
async function vIncidents() {
  setTop({ title: 'Incidents', sub: PROJECT?.name || '' });
  const { subs } = await maps();
  const all = (await pAll('incidents')).filter(i => i.stage !== 'draft' || isMine(i)).sort((a, b) => ((b.date || '') + (b.time || '')).localeCompare((a.date || '') + (a.time || '')));
  const F = { open: ['En cours', i => incOpen(i) || i.stage === 'draft'], closed: ['Clôturés', i => i.stage === 'closed'], cancelled: ['Annulés', i => i.stage === 'cancelled'], all: ['Tous', () => true] };
  const subOf = i => Object.values(i.subtypes || {}).filter(Boolean).join(', ');
  const draw = () => {
    const list = lt('inc', all.filter(F[incF.stage][1]), i => i.date, i => [i.ref, i.title, i.zone].join(' '));
    $('#ibody').innerHTML = `<div class="seg obs-filter">${Object.entries(F).map(([k, [l, f]]) => `<button type="button" data-is="${k}" class="${incF.stage === k ? 'on' : ''}">${l}<b>${all.filter(f).length}</b></button>`).join('')}</div>
      <div class="inc-cards">${ltCut('inc', list, '#ibody').map(i => incCard(i, subs)).join('') || (all.length ? '<div class="empty">Aucun incident pour ce filtre.</div>' : emptyBig('inc'))}</div>
      <div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Incident ID</th><th>Date et heure</th><th>Étape</th><th>Type</th><th>Sous-type</th><th>Employé par</th><th>Classification</th><th>Jours perdus</th><th>Description</th><th>Gravité potentielle</th><th>Gravité réelle</th><th>Signalé par</th><th>Entreprise</th></tr></thead><tbody>
      ${ltCut('inc', list, '#ibody').map(i => `<tr data-href="#/incident/${i.id}" tabindex="0"><td><a href="#/incident/${i.id}">${esc(i.ref || '—')}</a></td><td class="it-due">${dateFR(i.date)}<br><span class="muted">${esc(i.time || '')}</span></td><td>${i.stage === 'draft' ? '<span class="stage-chip draft">Brouillon</span>' : stageChip(i.stage)}</td>
        <td>${esc(incTypes(i) || '—')}</td><td>${esc(subOf(i) || '—')}</td><td>${esc(i.injury?.employer || '—')}</td><td>${esc(i.injury?.classification || '—')}</td><td>${i.injury?.daysLost ?? '—'}</td>
        <td class="it-what"><b>${esc(i.title || '—')}</b></td><td>${sevChip(i.potential)}</td><td>${sevChip(i.severity)}</td><td>${esc(personFull(i.owner, i.reporterName || '—'))}</td><td>${subs[i.subId] ? subChip(subs[i.subId]) : '<span class="muted">—</span>'}</td></tr>`).join('') || '<tr><td colspan="13" class="it-empty">Aucun incident</td></tr>'}</tbody></table></div>`;
    view.querySelectorAll('.inc-table tr[data-href]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('a')) location.hash = tr.dataset.href; }; });
  };
  view.innerHTML = `<button class="btn primary big mod-new" id="i-new">${ic('siren')} Déclarer un incident</button>${ltBar('inc')}<div id="ibody" style="margin-top:12px"></div>`;
  draw(); ltBind('inc', draw, 'Incidents');
  $('#i-new').onclick = () => newIncident();
  view.addEventListener('click', e => { const b = e.target.closest('[data-is]'); if (b) { incF.stage = b.dataset.is; draw(); } });
}
/** Accueil : incidents graves ouverts + incidents qui m'attendent (valider, enquêter, clôturer) */
async function homeIncidents(subs) {
  const all = (await pAll('incidents')).filter(i => !i.deleted && i.stage !== 'draft');
  const u = cloud.uid(), admin = canValidateInc();
  const mine = all.filter(i => (admin && (i.stage === 'validate' || i.stage === 'review')) || (i.stage === 'investigation' && teamOn() && incEditors(i).includes(u)));
  const grave = all.filter(incGrave).filter(i => !mine.includes(i));
  if (!mine.length && !grave.length) return '';
  const label = i => i.stage === 'validate' ? 'À valider' : i.stage === 'review' ? 'À clôturer' : 'Enquête à mener';
  return `<div class="section-head"><span>Incidents</span><a class="small" href="#/incidents">Tout voir</a></div>
    <div class="inc-alerts">${[...mine, ...grave].slice(0, 5).map(i => `<a class="inc-alert ${incGrave(i) ? 'grave' : ''}" href="#/incident/${i.id}"><span class="ia-ic">${ic('siren', 20)}</span>
      <span class="grow"><b class="ellip">${esc(i.title || i.ref)}</b><small>${esc([mine.includes(i) ? label(i) : 'Incident ' + (SEV[i.severity]?.m || ''), dateFR(i.date), subs[i.subId]?.name].filter(Boolean).join(' · '))}</small></span>${sevChip(i.severity)}</a>`).join('')}</div>`;
}

/** Rapport PDF d'un incident (même habillage que le rapport d'audit) */
async function incidentPDF(i) {
  toast('Préparation du PDF…');
  const { jsPDF } = await lib('pdf');
  const { subs } = await maps();
  const acts = (await db.all('actions')).filter(a => a.incidentId === i.id && !a.deleted);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 14, CW = W - 2 * M, BR = [11, 45, 91], INK = [15, 27, 45], MU = [85, 97, 112];
  const header = () => { doc.setFillColor(...BR); doc.rect(0, 0, W, 14, 'F'); doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); doc.text('Rapport d’incident', M, 9.2);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.text(`${i.ref || ''}  ·  ${PROJECT?.name || ''}`, W - M, 9.2, { align: 'right' }); doc.setTextColor(...INK); };
  const T = { theme: 'grid', margin: { left: M, right: M, top: 22 }, styles: { fontSize: 8.5, cellPadding: 2, textColor: INK, lineColor: [210, 216, 224], lineWidth: 0.2 }, headStyles: { fillColor: BR, textColor: 255, fontStyle: 'bold' }, didDrawPage: header };
  const kv = rows => ({ ...T, body: rows.filter(r => r[1] !== undefined), columnStyles: { 0: { cellWidth: 52, textColor: MU }, 1: { fontStyle: 'bold' } }, theme: 'plain', styles: { ...T.styles, lineWidth: 0 } });
  let y = 24;
  const section = t => { if (y > 255) { doc.addPage(); y = 24; } doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(...BR); doc.text(t, M, y); doc.setDrawColor(...BR); doc.setLineWidth(0.5); doc.line(M, y + 2, W - M, y + 2); doc.setTextColor(...INK); y += 6; };
  const after = () => { y = doc.lastAutoTable.finalY + 8; };
  header();
  doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.text(doc.splitTextToSize(i.title || 'Incident', CW), M, y + 4); y += 8 + 7 * (doc.splitTextToSize(i.title || '', CW).length - 1);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...MU);
  doc.text(`${STAGES[i.stage]?.fr || i.stage} · gravité réelle : ${SEV[i.severity]?.fr || '—'}${i.potential ? ' · potentielle : ' + SEV[i.potential].fr : ''}`, M, y + 2); doc.setTextColor(...INK); y += 8;
  section('Déclaration');
  doc.autoTable({ ...kv([['Date et heure', `${dateFR(i.date)} ${i.time || ''}`], ['Déclaré le', i.reportedAt ? dtFR(i.reportedAt) : '—'], ['Déclaré par', personFull(i.owner, i.reporterName || '—')], ['Type', incTypes(i) || '—'],
    ['Sous-type', Object.values(i.subtypes || {}).filter(Boolean).join(', ') || '—'], ['Activité', i.activity || '—'], ['Zone', i.zone || '—'], ['Entreprise', subs[i.subId]?.name || '—'],
    ['Point chaud', i.hotWork === true ? 'Oui' : i.hotWork === false ? 'Non' : '—'], ['Témoins', i.witnesses === true ? 'Oui' : i.witnesses === false ? 'Non' : '—'], ['Signalé sur place par', i.firstReporter || '—'],
    ['QHSE responsable', (i.qhse || []).map(x => personFull(x)).join(', ') || '—'], ['Responsable', personFull(i.manager, '—')]]), startY: y }); after();
  section('Ce qui s’est passé');
  doc.autoTable({ ...T, startY: y, head: [['Description', 'Mesure immédiate prise']], body: [[i.what || '—', i.immediate || '—']] }); after();
  if (i.validation?.at) { section('Validation'); doc.autoTable({ ...kv([['Résultat', i.validation.result === 'rca' ? 'Analyse des causes (RCA)' : 'Enquête simple'], ['Validé par', personFull(i.validation.by, '—')], ['Le', dtFR(i.validation.at)], ['Responsable d’enquête', personFull(i.leader, '—')], ['Commentaire', i.validation.note || '—']]), startY: y }); after(); }
  const inv = i.investigation || {};
  if (inv.immediateCauses || inv.rootCauses || inv.lessons) { section('Enquête'); doc.autoTable({ ...kv([['Causes immédiates', inv.immediateCauses || '—'], ['Causes profondes', inv.rootCauses || '—'], ['Leçons à retenir', inv.lessons || '—'], ['LSR non respectée', inv.lsr || '—'], ...(inv.rcaLink ? [['Rapport RCA', inv.rcaLink]] : [])]), startY: y }); after(); }
  const inj = i.injury || {};
  if ((i.types || []).some(t => t === 'Injury' || t === 'Illness')) { section('Personne blessée'); doc.autoTable({ ...kv([['Nom', inj.name || '—'], ['Employée par', inj.employer || '—'], ['Classification', inj.classification || '—'], ['Jours perdus / adaptés', `${inj.daysLost ?? '—'} / ${inj.restrictedDays ?? '—'}`], ['Mécanisme', inj.mechanism || '—'], ['Partie du corps', inj.bodyPart || '—']]), startY: y }); after(); }
  if ((i.witnessList || []).length) { section('Témoins'); doc.autoTable({ ...T, startY: y, head: [['Témoin', 'Entreprise', 'Déclaration']], body: i.witnessList.map(w => [w.name, w.company || '', w.statement || '']), columnStyles: { 2: { cellWidth: 100 } } }); after(); }
  if (acts.length) { section('Actions correctives'); doc.autoTable({ ...T, startY: y, head: [['Action', 'Assignée à', 'Échéance', 'Statut']], body: acts.map(a => [a.corrective || a.observation || '—', a.assignee ? personFull(a.assignee) : (a.responsibility || '—'), dateFR(a.dueDate), STATUS_FR[a.status] || a.status]) }); after(); }
  // photos (4 au plus)
  const ph = [];
  for (const id of (i.photos || []).slice(0, 4)) { const b = await db.getBlob(id).catch(() => null); if (b) ph.push(await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); })); }
  if (ph.length) { if (y > 200) { doc.addPage(); header(); y = 24; } section('Photos'); const w = (CW - 6) / 2, h = w * 0.75; ph.forEach((u, k) => { const x = M + (k % 2) * (w + 6), yy = y + Math.floor(k / 2) * (h + 6); if (yy + h > 285) return; try { doc.addImage(u, 'JPEG', x, yy, w, h, undefined, 'FAST'); } catch { /* image illisible */ } }); }
  const n = doc.getNumberOfPages();
  for (let k = 1; k <= n; k++) { doc.setPage(k); doc.setFontSize(7.5); doc.setTextColor(...MU); doc.text(`${BRAND.name} · ${i.ref || ''}`, M, 290); doc.text(`Page ${k} / ${n}`, W - M, 290, { align: 'right' }); }
  const file = new File([doc.output('blob')], `${i.ref || 'incident'}.pdf`, { type: 'application/pdf' });
  readySheet(file);
}

const PSTATUS = { draft: { fr: 'Brouillon', c: '#9AA6B8', fg: '#fff' }, pending: { fr: 'En approbation', c: '#F5B400', fg: '#1A1A1A' }, approved: { fr: 'Approuvé', c: '#2E7D32', fg: '#fff' }, refused: { fr: 'Refusé', c: '#C62828', fg: '#fff' }, closed: { fr: 'Clôturé', c: '#0B2D5B', fg: '#fff' }, cancelled: { fr: 'Annulé', c: '#B26BC4', fg: '#fff' } };
const pStatusChip = st => `<span class="stage-chip" style="--sc:${PSTATUS[st]?.c};--sf:${PSTATUS[st]?.fg}">${PSTATUS[st]?.fr || st}</span>`;
// RAMS
const RAMS_DOC_TYPES = ['Method Statement + Risk Assessment', 'Risk Assessment', 'Method Statement', 'Task Specific RA'];
const RAMS_HRA = ['Work at height', 'Lifting operations', 'Excavation', 'Hot works', 'Confined space', 'Electrical works', 'Demolition', 'Work near live services', 'Plant and vehicle movement', 'Scaffolding', 'Roof work'];
const RAMS_PPE = ['Helmet', 'Safety shoes', 'High-vis clothing', 'Gloves', 'Safety glasses', 'Hearing protection', 'Harness', 'Dust mask FFP2/FFP3', 'Face shield'];
const RSTATUS = { draft: { fr: 'Brouillon', c: '#9AA6B8', fg: '#fff' }, pending: { fr: 'En approbation', c: '#F5B400', fg: '#1A1A1A' }, approved: { fr: 'Approuvée', c: '#2E7D32', fg: '#fff' }, refused: { fr: 'Refusée', c: '#C62828', fg: '#fff' }, expired: { fr: 'Expirée', c: '#7A1010', fg: '#fff' } };
const ramsState = r => r.status === 'approved' && r.validUntil && r.validUntil < todayISO() ? 'expired' : (r.status || 'draft');
const rStatusChip = r => { const s = ramsState(r); return `<span class="stage-chip" style="--sc:${RSTATUS[s]?.c};--sf:${RSTATUS[s]?.fg}">${RSTATUS[s]?.fr || s}</span>`; };
// méthode Kinney & Wiruth : R = P × E × S
const KINNEY = { P: [0.1, 0.2, 0.5, 1, 3, 6, 10], E: [0.5, 1, 2, 3, 6, 10], S: [1, 3, 7, 15, 40, 100] };
const kinneyR = (p, e, s) => (+p || 0) * (+e || 0) * (+s || 0);
const kinneyLevel = r => r > 400 ? { l: 'Arrêt de l’activité', c: '#7A1010' } : r > 200 ? { l: 'Élevé', c: '#C62828' } : r > 70 ? { l: 'Substantiel', c: '#E8590C' } : r > 20 ? { l: 'Faible', c: '#F5B400' } : r > 0 ? { l: 'Négligeable', c: '#2E7D32' } : { l: '—', c: '#9AA6B8' };
// champ de formulaire générique (permis, RAMS) ; data-x = clé dans l'objet « vals »
function fieldHTML(f, v, dis = false) {
  if (dis) { // lecture seule : résumé lisible
    const val = f.t === 'yn' ? (v === true ? 'Yes' : v === false ? 'No' : '') : f.t === 'multi' ? (v || []).join(' · ') : f.t === 'date' ? (v ? dateFR(v) : '') : (v ?? '');
    return `<div class="kv ${f.t === 'area' || f.t === 'multi' ? 'kv-long' : ''}"><span>${esc(f.l)}</span><b class="${f.t === 'yn' && v === false ? 'kv-no' : ''}">${esc(String(val)) || '<span class="muted">—</span>'}</b></div>`;
  }
  const lab = `<label class="f">${esc(f.l)}${f.req ? ' <span class="req">*</span>' : ''}</label>`;
  const d = dis ? 'disabled' : '';
  if (f.t === 'yn') return lab + `<div class="seg yn" data-xyn="${f.k}"><button type="button" data-v="1" class="${v === true ? 'on' : ''}" ${d}>Yes</button><button type="button" data-v="0" class="${v === false ? 'on' : ''}" ${d}>No</button></div>`;
  if (f.t === 'multi') return lab + `<div class="chips-wrap">${f.o.map(o => `<button type="button" class="pchip ${(v || []).includes(o) ? 'on' : ''}" data-xm="${f.k}" data-v="${esc(o)}" ${d}>${esc(o)}</button>`).join('')}</div>`;
  if (f.t === 'sel') return lab + `<select class="in" data-x="${f.k}" ${d}><option value="">— Choisir —</option>${f.o.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  if (f.t === 'area') return lab + `<textarea class="in" data-x="${f.k}" ${d}>${esc(v || '')}</textarea>`;
  const type = { date: 'date', time: 'time', num: 'number' }[f.t] || 'text';
  return lab + `<input class="in" type="${type}" data-x="${f.k}" value="${esc(v ?? '')}" ${type === 'number' ? 'inputmode="decimal" min="0"' : ''} ${d}>`;
}
const isEmpty = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
/** Branche les champs fieldHTML d'un conteneur sur un objet ; onChange après chaque modification */
function bindFields(root, obj, onChange) {
  root.addEventListener('input', e => { const k = e.target.dataset.x; if (!k || e.target.tagName === 'SELECT') return; obj[k] = e.target.type === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value; onChange(false); });
  root.addEventListener('change', e => { const k = e.target.dataset.x; if (k && e.target.tagName === 'SELECT') { obj[k] = e.target.value; onChange(true); } });
  root.addEventListener('click', e => {
    const m = e.target.closest('[data-xm]');
    if (m && !m.disabled) { const k = m.dataset.xm, s = new Set(obj[k] || []); s.has(m.dataset.v) ? s.delete(m.dataset.v) : s.add(m.dataset.v); obj[k] = [...s]; m.classList.toggle('on', s.has(m.dataset.v)); onChange(true); return; }
    const y = e.target.closest('[data-xyn] [data-v]');
    if (y && !y.disabled) { const k = y.closest('[data-xyn]').dataset.xyn; obj[k] = y.dataset.v === '1'; y.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === y)); onChange(true); }
  });
}
const shortRef = (prefix) => { const d = new Date(); return `${prefix}-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${Array.from(crypto.getRandomValues(new Uint8Array(3)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('')}`; };
/** Personnes d'une fonction donnée (étape d'approbation), sinon tout le monde au-dessus du demandeur */
function stepPicker(step, requester, onPick, steps = flowOf('permit'), what = 'ce permis') {
  const S = steps[step];
  const match = S.lift ? (p => (PROJECT?.liftDirectors || []).includes(p.id)) : (p => (S.jobs || [S.job]).includes(p.job));
  const has = Object.entries(DIR).some(([id, p]) => match({ id, ...p }));
  const strict = !!(S.lift || S.jobs) || step === steps.length - 1; // client, lift director ou dernière étape : jamais « quelqu'un au-dessus », seulement un admin en attendant
  const none = S.lift ? `Aucun lift director n’est défini pour ce projet (paramètres du projet) : en attendant, choisissez un administrateur.`
    : S.jobs ? `Aucun compte « client » dans l’équipe : invitez le client, ou choisissez un administrateur en attendant.`
    : strict ? `Personne n’a encore la fonction « ${S.l} » : c’est la dernière signature, choisissez un administrateur en attendant.`
    : `Personne n’a encore la fonction « ${S.l} » dans l’équipe : choisissez une personne au-dessus du demandeur.`;
  personSheet({ title: steps.length > 1 ? `Étape ${step + 1} · ${S.l}` : `Approbation · ${S.l}`, hint: has ? `Choisissez le ${S.l.toLowerCase() === 'client' ? 'représentant du client' : S.l} qui approuvera ${what}.` : none,
    only: has ? match : strict ? (p => p.role === 'admin') : (p => isAbove(p.id, requester)), onPick });
}
/** v4.86 : depuis un plan de levage validé — permis de levage déjà relié au plan de levage (la RAMS reste à choisir) */
async function newLiftPermit(l) {
  const p = await db.put('permits', {
    ref: shortRef('PTW'), owner: cloud.uid(), projectId: l.projectId || PROJECT?.id || DEFAULT_PROJECT, type: 'lifting', status: 'draft', step: 0, approver: null, approvals: [],
    holderName: cloud.enabled ? cloud.myName() : (await getSettings()).inspector || '', holderPhone: '', holderEmail: cloud.enabled ? cloud.myEmail() : '',
    subId: l.subId || null, company: l.company || DIR[cloud.uid()]?.company || '', ramsId: null, liftId: l.id, zone: l.zone || '', planId: l.planId || null, pin: l.pin || null,
    description: l.title || '', startDate: l.startDate || todayISO(), startTime: '07:00', endDate: l.endDate || l.startDate || todayISO(), endTime: '17:00', workers: '',
    x: { planNo: [l.ref, l.rev].filter(Boolean).join(' '), planApproved: true, whatLifted: l.title || '', supName: l.supName || '' }, photos: [] });
  toast('Permis de levage créé : choisissez la RAMS puis envoyez-le');
  location.hash = '#/permit/' + p.id;
}
async function newPermit(at = {}) {
  openSheet(`<h3>Nouveau permis</h3><p class="muted">Quel type de travaux ?</p>
    <div class="theme-pick">${Object.entries(PERMIT_TYPES).map(([k, t]) => `<button type="button" data-pt="${k}"><span class="tp-n" style="background:${t.c};color:#fff">${ic('permit', 16)}</span><span class="grow"><b>${esc(t.fr)}</b><small class="muted" style="display:block">${esc(t.l)}</small></span>${ic('chevron', 16)}</button>`).join('')}</div>
    <button class="btn block" data-close style="margin-top:10px">Annuler</button>`,
  (el, close) => el.addEventListener('click', async e => {
    const b = e.target.closest('[data-pt]'); if (!b) return; close();
    const p = await db.put('permits', {
      ref: shortRef('PTW'), owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, type: b.dataset.pt, status: 'draft', step: 0, approver: null, approvals: [],
      holderName: cloud.enabled ? cloud.myName() : (await getSettings()).inspector || '', holderPhone: '', holderEmail: cloud.enabled ? cloud.myEmail() : '',
      subId: null, company: DIR[cloud.uid()]?.company || '', ramsId: null, zone: '', planId: null, pin: null, description: '', startDate: todayISO(), startTime: '07:00', endDate: todayISO(), endTime: '17:00', workers: '', x: {}, photos: [], ...at,
    });
    location.hash = '#/permit/' + p.id;
  }));
}
function permitStepper(p, steps = flowOf('permit')) {
  if (p.status === 'draft') return '';
  const doneUpTo = p.status === 'approved' || p.status === 'closed' ? steps.length : (p.approvals || []).length;
  return `<ol class="stepper p-steps">${steps.map((s, k) => {
    const a = (p.approvals || []).find(x => x.step === k);
    const refusedHere = p.status === 'refused' && p.refusal?.step === k;
    const cls = refusedHere ? 'ref' : k < doneUpTo ? 'done' : k === (p.step || 0) && p.status === 'pending' ? 'cur' : '';
    return `<li class="${cls}"><i>${refusedHere ? ic('x', 12) : k < doneUpTo ? ic('check', 12) : ''}</i><span>${s.s || ['CM', 'HSE M.', 'CM client', 'HSE client'][k]}</span><small>${a ? esc(personFull(a.by).split(' ')[0]) : k === (p.step || 0) && p.status === 'pending' && p.approver ? esc(personFull(p.approver).split(' ')[0]) : ''}</small></li>`;
  }).join('')}</ol>`;
}
async function vPermit(id) {
  const p = fixStep(await db.get('permits', id)); if (p && !p.ref) p.ref = 'PTW-' + String(p.id).replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase();
  if (!p || p.deleted) return vNotFound();
  await loadDir();
  const T0 = PERMIT_TYPES[p.type] || { l: p.type, f: [], c: '#607D8B' }, T = { ...T0, l: T0.fr || T0.l };
  const { subs, subList, plans, planList } = await maps();
  const rams = (await pAll('rams')).filter(r => ramsState(r) === 'approved');
  const chems = (await pAll('chemicals')).filter(c => !c.deleted).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const owner = isMine(p) && (!teamOn() || !p.owner || p.owner === cloud.uid()), admin = cloud.isAdmin() && cloud.enabled;
  const edit = (p.status === 'draft' && (owner || admin));
  // v4.61 : permis de levage relié à un lifting plan validé (au lieu d'un n° tapé à la main)
  const liftsOK = p.type === 'lifting' ? (await pAll('lifts')).filter(l => !l.deleted && l.status === 'approved') : [];
  const liftSel = liftsOK.find(l => l.id === p.liftId) || null;
  if (liftSel && edit && !p.x.planNo) Object.assign(p.x, { planNo: [liftSel.ref, liftSel.rev].filter(Boolean).join(' '), planApproved: true, whatLifted: p.x.whatLifted || liftSel.title || '', supName: p.x.supName || liftSel.supName || '' });
  const liftBox = p.type !== 'lifting' ? '' : `<div class="section-head"><span>Plan de levage</span></div><div class="card" id="p-lift">
    ${edit ? `<label class="f">Plan de levage validé <span class="req">*</span></label><select class="in" id="p-liftsel"><option value="">— Choisir —</option>${liftsOK.filter(l => l.id === p.liftId || !l.endDate || l.endDate >= (p.startDate || todayISO())).map(l => `<option value="${l.id}" ${l.id === p.liftId ? 'selected' : ''}>${esc([l.ref, l.rev].filter(Boolean).join(' '))} · ${esc(l.title || '')}</option>`).join('')}</select>` : ''}
    ${liftSel ? `<a class="set-row" href="#/lift/${liftSel.id}" style="display:flex;gap:10px;align-items:center;margin-top:8px">${ic('crane', 20)}<span class="grow"><b>${esc([liftSel.ref, liftSel.rev].filter(Boolean).join(' '))} · ${esc(liftSel.title || '')}</b><small class="muted" style="display:block">${esc([liftSel.crane?.model, liftSel.maxLoad ? liftSel.maxLoad + ' t' : '', liftSel.radius ? liftSel.radius + ' m' : ''].filter(Boolean).join(' · '))} · ${dateFR(liftSel.startDate)} → ${dateFR(liftSel.endDate)}</small></span>${ic('chevron', 18)}</a>
      ${(() => { const is = liftIssues(liftSel, p.startDate || todayISO()); return is.length ? `<div class="flow-refused" style="margin-top:8px">${ic('alert', 18)}<span><b>Levage non autorisé</b><small>${is.map(esc).join(' · ')}</small></span></div>` : ''; })()}`
      : !liftsOK.length ? '<p class="muted small" style="margin:8px 0 0">Aucun plan de levage validé : le conducteur le crée dans Levages, puis il est validé.</p>' : ''}
  </div>`;
  const myTurn = p.status === 'pending' && (p.approver === cloud.uid() || admin);
  setTop({ title: T.l, sub: p.ref, back: '#/permits' });
  const save = debounce(() => db.put('permits', p), 300);
  onCleanup(() => save.flush());
  const planId = p.planId && plans[p.planId] ? p.planId : planList[0]?.id || null;
  p.x = p.x || {};
  const common = [
    { k: 'description', l: 'Description of Work Scope', t: 'area', req: 1 },
    { k: 'startDate', l: 'Activity Start Date', t: 'date', req: 1 }, { k: 'startTime', l: 'Start Time', t: 'time' },
    { k: 'endDate', l: T.maxDays ? `Expected Activity End Date (max. ${T.maxDays} days)` : 'Expected End Date', t: 'date', req: !!T.maxDays }, { k: 'endTime', l: 'Expected End Time', t: 'time' },
    { k: 'workers', l: 'Names of the workers involved', t: 'area' },
  ];
  const holder = [{ k: 'holderName', l: 'Permit Holder — name', t: 'text', req: 1 }, { k: 'holderPhone', l: 'Permit Holder — phone', t: 'text' }, { k: 'holderEmail', l: 'Permit Holder — email', t: 'text', req: 1 }];
  const r = rams.find(x => x.id === p.ramsId);
  const head = `<div class="card inc-head" style="box-shadow:inset 4px 0 0 ${T.c}, var(--sh-2)">
    <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${T.c};--sf:#fff">${esc(T.l)}</span>${pStatusChip(p.status)}<span class="grow"></span><span class="muted small">${esc(p.ref)}</span></div>
    <div class="act-head-title">${esc(p.description || T.fr)}</div>
    <div class="muted small">${esc([dateFR(p.startDate) + (p.startTime ? ' ' + p.startTime : ''), p.endDate && p.endDate !== p.startDate ? '→ ' + dateFR(p.endDate) : (p.endTime ? '→ ' + p.endTime : ''), p.zone ? 'Zone ' + p.zone : '', subs[p.subId]?.name || p.company].filter(Boolean).join(' · '))}</div>
    ${permitStepper(p)}
    ${p.status === 'refused' ? `<div class="flow-refused">${ic('x', 18)}<span><b>Refusé par ${esc(personFull(p.refusal?.by))} · étape ${(p.refusal?.step ?? 0) + 1} (${esc(flowL('permit', p.refusal?.step ?? 0))})</b><small>${esc(p.refusal?.note || '')}</small></span></div>` : ''}
    ${p.status === 'approved' ? `<div class="flow-ok">${ic('check', 18)}<span><b>Permis approuvé</b><small>Les travaux peuvent commencer. Clôturez le permis à la fin des travaux.</small></span></div>` : ''}
    <div class="flow-btns">${permitButtons(p, owner, admin, myTurn)}</div></div>`;
  view.innerHTML = `${head}
    <div class="section-head"><span>Demande</span></div>
    <div class="card" id="p-common">
      ${edit ? '' : `<div class="kv"><span>Requesting Company</span><b>${esc(subs[p.subId]?.name || p.company || mainCo())}</b></div><div class="kv"><span>Approved RAMS</span><b>${r ? `<a href="#/rams/${r.id}">${esc(r.ref)} · ${esc(r.name)}</a>` : '—'}</b></div>`}
      <div ${edit ? '' : 'hidden'}><label class="f" style="margin-top:0">Requesting Company <span class="req">*</span></label>
      <select class="in" id="p-sub" ${edit ? '' : 'disabled'}><option value="">${esc(p.company || mainCo())}</option>${subList.filter(s => !s.archived || s.id === p.subId).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === p.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      </div>${holder.map(f => fieldHTML(f, p[f.k], !edit)).join('')}
      <div ${edit ? '' : 'hidden'}><label class="f">Approved RAMS number <span class="req">*</span></label>
      <select class="in" id="p-rams" ${edit ? '' : 'disabled'}><option value="">— ${rams.length ? 'Choisir une RAMS approuvée' : 'Aucune RAMS approuvée dans le registre'} —</option>${rams.map(x => `<option value="${x.id}" ${x.id === p.ramsId ? 'selected' : ''}>${esc(x.ref)} · ${esc(x.name)}</option>`).join('')}</select>
      ${r ? `<a class="small" href="#/rams/${r.id}">Voir la RAMS ${esc(r.ref)}</a>` : ''}</div>${r?.permits?.length && !r.permits.includes(p.type) ? `<p class="obs-need">Cette RAMS ne prévoit pas de permis ${esc(T.l)}.</p>` : ''}
      ${common.map(f => fieldHTML(f, p[f.k], !edit)).join('')}
      <label class="f">Produits dangereux utilisés (COSHH)</label>
      ${edit ? `<input class="in" id="p-chq" placeholder="${chems.length ? 'Rechercher un produit du chantier…' : 'Aucun produit dans le registre Produits dangereux'}" autocomplete="off" ${chems.length ? '' : 'disabled'}><div class="lib-res" id="p-chr"></div>` : ''}
      <div class="chips-wrap" id="p-chs" style="padding:8px 0 0">${(p.chems || []).map(id => chems.find(c => c.id === id)).filter(Boolean).map(c => `<span class="pchip on" style="display:inline-flex;align-items:center;gap:6px"><a href="#/chem/${c.id}" style="color:inherit">${esc(c.name || 'Produit')}</a>${edit ? `<button type="button" data-chx="${c.id}" aria-label="Retirer" style="border:0;background:none;color:inherit;padding:0">${ic('x', 14)}</button>` : ''}</span>`).join('') || (edit ? '' : '<span class="muted small">Aucun</span>')}</div>
    </div>
    ${liftBox}
    <div class="section-head"><span>Questions · ${esc(T.l)}</span></div>
    <div class="card" id="p-type">${T.f.map(f => fieldHTML(f, p.x[f.k], !edit)).join('') || '<p class="muted">Pas de question propre à ce type.</p>'}</div>
    <div class="section-head"><span>Location of Works</span><span class="muted small">${planId ? esc(plans[planId]?.name || '') : ''}</span></div>
    <div class="card">
      ${placeHTML('p', p, plans[planId], { edit, req: true, ph: 'Zone du plan', h: 30 })}
    </div>
    ${(p.approvals || []).length || p.status !== 'draft' ? `<div class="section-head"><span>Approbations</span></div>
    <div class="card"><ol class="history">${[...(p.express ? [`<li class="h-approve"><span><b>Permis de dernière minute</b> <span class="muted">approuvé directement par ${esc(personFull(p.express.by))} · ${dateFR(p.express.at.slice(0, 10))}</span></span></li>`] : []), ...(p.approvals || []).map(a => `<li class="h-approve"><span><b>Étape ${a.step + 1} · ${esc(flowL('permit', a.step))}</b> <span class="muted">approuvé par ${esc(personFull(a.by))}</span>${a.note ? `<q>${esc(a.note)}</q>` : ''}</span><small>${dtFR(a.at)}</small></li>`),
      p.status === 'pending' ? `<li><span><b>Étape ${p.step + 1} · ${esc(flowL('permit', p.step))}</b> <span class="muted">en attente de ${esc(personFull(p.approver, '—'))}</span></span><small></small></li>` : '',
      p.status === 'refused' ? `<li class="h-refuse"><span><b>Refusé</b> <span class="muted">par ${esc(personFull(p.refusal?.by))}</span><q>${esc(p.refusal?.note || '')}</q></span><small>${dtFR(p.refusal?.at)}</small></li>` : '',
      p.submittedAt ? `<li><span><b>Demandé</b> <span class="muted">par ${esc(personFull(p.owner, p.holderName))}</span></span><small>${dtFR(p.submittedAt)}</small></li>` : ''].reverse().join('')}</ol></div>` : ''}
    ${p.status === 'draft' && owner ? `<button class="btn danger block" id="p-del" style="margin-top:16px">${ic('trash')} Supprimer le brouillon</button>` : ''}
    ${p.status === 'draft' && (owner || admin) ? `<div class="done-bar ph-only"><button class="btn primary block" id="p-send">${ic('check', 20)} Envoyer pour approbation</button></div>` : ''}`;
  if (edit) reqProgress(view);
  bindFields($('#p-common'), p, flush => flush ? save.flush() : save());
  bindFields($('#p-type'), p.x, flush => flush ? save.flush() : save());
  $('#p-liftsel')?.addEventListener('change', e => {
    const l = liftsOK.find(x => x.id === e.target.value); p.liftId = l?.id || null;
    if (l) Object.assign(p.x, { planNo: [l.ref, l.rev].filter(Boolean).join(' '), planApproved: true, whatLifted: p.x.whatLifted || l.title || '', supName: p.x.supName || l.supName || '' });
    save.flush(); render();
  });
  $('#p-sub').onchange = e => { p.subId = e.target.value || null; save.flush(); };
  $('#p-rams').onchange = e => { p.ramsId = e.target.value || null; save.flush(); render(); };
  $('#p-chq')?.addEventListener('input', e => {
    const q = ltNorm(e.target.value).trim();
    const hits = q.length < 1 ? [] : chems.filter(c => !(p.chems || []).includes(c.id) && ltNorm([c.name, c.manufacturer].join(' ')).includes(q)).slice(0, 6);
    $('#p-chr').innerHTML = hits.map(c => `<button type="button" class="lib-hit" data-cha="${c.id}"><b>${esc(c.name)}</b><small>${esc([c.manufacturer, chStFR(c), (c.classes || []).join(', ')].filter(Boolean).join(' · '))}</small></button>`).join('');
  });
  $('#p-chs')?.parentElement.addEventListener('click', e => {
    const a = e.target.closest('[data-cha]'), x = e.target.closest('[data-chx]');
    if (a) { p.chems = [...new Set([...(p.chems || []), a.dataset.cha])]; save.flush(); render(); }
    if (x) { p.chems = (p.chems || []).filter(id => id !== x.dataset.chx); save.flush(); render(); }
  });
  await bindPlace('p', p, plans[planId], { edit, color: T.c, label: 'P', onChange: fl => fl ? save.flush() : save() });
  $('#p-del')?.addEventListener('click', async () => { if (await confirmBox('Supprimer ce brouillon ?', '', 'Supprimer')) { await db.remove('permits', p.id); location.replace('#/permits'); } });
  view.querySelector('.flow-btns').addEventListener('click', e => { const b = e.target.closest('[data-pgo]'); if (b) { save.flush(); permitGo(p, b.dataset.pgo); } });
  $('#p-send')?.addEventListener('click', () => { save.flush(); permitGo(p, 'submit'); }); // v5.2 : même action, bouton sous le pouce
}
function permitButtons(p, owner, admin, myTurn) {
  if (p.status === 'draft') return owner || admin ? `<button class="btn primary block" data-pgo="submit">${ic('check', 18)} Envoyer pour approbation</button>${admin && teamOn() ? `<button class="btn block" data-pgo="express" style="margin-top:8px">${ic('clock', 18)} Dernière minute : approuver directement</button>` : ''}` : '';
  if (p.status === 'pending') return `${myTurn ? `<div class="flow-2"><button class="btn danger" data-pgo="refuse">${ic('x', 18)} Refuser</button><button class="btn primary" data-pgo="approve">${ic('check', 18)} Approuver</button></div>` : `<p class="flow-wait">${ic('clock', 18)}<span>En attente de <b>${esc(personFull(p.approver, '—'))}</b> · étape ${p.step + 1} / ${flowOf('permit').length}</span></p>`}
    ${owner && !myTurn ? `<button class="btn block" data-pgo="cancel" style="margin-top:8px">Annuler la demande</button>` : ''}`;
  if (p.status === 'approved') return owner || admin ? `<button class="btn block" data-pgo="close">Clôturer le permis (fin des travaux)</button>` : '';
  if (p.status === 'refused') return owner ? `<button class="btn primary block" data-pgo="redo">${ic('edit', 18)} Refaire une demande</button>` : '';
  return '';
}
async function permitGo(p, op) {
  const T = PERMIT_TYPES[p.type];
  if (op === 'express') { // admin : permis de dernière minute, approuvé sans passer par la boucle (RAMS facultative)
    const miss = [...[{ k: 'holderName', l: 'titulaire' }, { k: 'description', l: 'description' }, { k: 'startDate', l: 'date de début' }].filter(f => isEmpty(p[f.k])).map(f => f.l), !p.zone && 'zone', ...T.f.filter(f => f.req && isEmpty(p.x?.[f.k])).map(f => f.l)].filter(Boolean);
    if (miss.length) { flagRequired(); toast('À compléter : ' + miss.slice(0, 4).join(', ') + (miss.length > 4 ? '…' : ''), 4500); return; }
    if (!await confirmBox('Permis de dernière minute', 'Le permis est approuvé tout de suite à ton nom, sans passer par les 4 étapes. Ce sera indiqué sur le permis.', 'Approuver')) return;
    const now = new Date().toISOString();
    Object.assign(p, { status: 'approved', approver: null, submittedAt: now, approvedAt: now, express: { by: cloud.uid(), at: now }, participants: [...new Set([...(p.participants || []), p.owner, cloud.uid()].filter(Boolean))] });
    await db.put('permits', p); toast('Permis approuvé (dernière minute)'); render(); return;
  }
  if (op === 'submit') {
    const miss = [...[{ k: 'holderName', l: 'titulaire' }, { k: 'holderEmail', l: 'email du titulaire' }, { k: 'description', l: 'description' }, { k: 'startDate', l: 'date de début' }].filter(f => isEmpty(p[f.k])).map(f => f.l),
      !p.ramsId && 'RAMS approuvée', p.type === 'lifting' && !p.liftId && 'plan de levage validé', !p.zone && 'zone', T.maxDays && !p.endDate && 'date de fin', ...T.f.filter(f => f.req && isEmpty(p.x?.[f.k])).map(f => f.l)].filter(Boolean);
    if (miss.length) { flagRequired(); toast('À compléter : ' + miss.slice(0, 4).join(', ') + (miss.length > 4 ? '…' : ''), 4500); return; }
    if (T.maxDays && p.endDate && (new Date(p.endDate) - new Date(p.startDate)) / 864e5 > T.maxDays) { toast(`${T.l} : ${T.maxDays} jours maximum`, 3500); return; }
    if (p.type === 'lifting') { const l = await db.get('lifts', p.liftId); const is = l ? liftIssues(l, p.startDate || todayISO()) : ['plan de levage introuvable']; if (is.length) { toast('Levage non autorisé : ' + is[0], 4500); return; } }
    if (!teamOn()) { p.status = 'approved'; p.submittedAt = new Date().toISOString(); await db.put('permits', p); render(); return; }
    return stepPicker(0, p.owner || cloud.uid(), async id => { if (!id) return; p.status = 'pending'; p.step = 0; p.approver = id; p.submittedAt = new Date().toISOString(); p.refusal = null; await db.put('permits', p); toast(`Envoyé à ${personFull(id)} pour approbation`); render(); });
  }
  if (op === 'approve') {
    const note = '';
    const done = async next => {
      p.approvals = [...(p.approvals || []).filter(a => a.step !== p.step), { step: p.step, by: cloud.uid(), at: new Date().toISOString(), note }];
      if (next) { p.step += 1; p.approver = next; toast(`Approuvé · envoyé à ${personFull(next)} (étape ${p.step + 1})`); }
      else { p.status = 'approved'; p.approver = null; p.approvedAt = new Date().toISOString(); toast('Permis approuvé'); }
      await db.put('permits', p); render();
    };
    if (p.step >= flowOf('permit').length - 1) return done(null);
    return stepPicker(p.step + 1, p.owner, id => id && done(id));
  }
  if (op === 'refuse') {
    openSheet(`<h3>Refuser le permis</h3><p class="muted">Le demandeur verra votre raison. Le permis refusé est terminé : il pourra refaire une demande.</p>
      <textarea class="in" id="pr-note" rows="3" placeholder="ex. RAMS non adaptée, extincteur périmé…"></textarea>
      <div style="display:grid;gap:10px;margin-top:12px"><button class="btn danger block" id="pr-go">Refuser</button><button class="btn block" data-close>Annuler</button></div>`,
    (el, close) => el.querySelector('#pr-go').onclick = async () => {
      const note = el.querySelector('#pr-note').value.trim(); if (!note) { toast('Indiquez la raison du refus'); return; }
      close(); p.status = 'refused'; p.refusal = { by: cloud.uid(), note, at: new Date().toISOString(), step: p.step }; p.approver = null;
      await db.put('permits', p); toast('Permis refusé'); render();
    });
    return;
  }
  if (op === 'cancel' && await confirmBox('Annuler la demande ?', '', 'Annuler la demande')) { p.status = 'cancelled'; p.approver = null; await db.put('permits', p); render(); return; }
  if (op === 'close' && await confirmBox('Clôturer le permis ?', 'À faire à la fin des travaux.', 'Clôturer', 'primary')) { p.status = 'closed'; p.closedAt = new Date().toISOString(); await db.put('permits', p); toast('Permis clôturé'); render(); return; }
  if (op === 'redo') {
    const { id, ref, status, step, approver, approvals, refusal, submittedAt, approvedAt, closedAt, createdAt, updatedAt, participants, ...rest } = p;
    const n = await db.put('permits', { ...rest, ref: shortRef('PTW'), status: 'draft', step: 0, approver: null, approvals: [], redoOf: p.ref, owner: cloud.uid() });
    toast('Nouvelle demande créée à partir du permis refusé'); location.hash = '#/permit/' + n.id;
  }
}
const permF = { st: 'active', type: '', sort: { k: 'start', d: -1 } };
function permitCard(p, subs) {
  const T0 = PERMIT_TYPES[p.type] || { l: p.type, c: '#607D8B' }, T = { ...T0, l: T0.fr || T0.l };
  return `<a class="card link inc-card" href="#/permit/${p.id}" style="box-shadow:inset 4px 0 0 ${T.c}, var(--sh-1)">
    <div class="row" style="gap:8px"><span class="stage-chip" style="--sc:${T.c};--sf:#fff">${esc(T.l)}</span>${pStatusChip(p.status)}<span class="grow"></span><span class="muted small">${dateFR(p.startDate)}</span></div>
    <div class="act-title">${esc(p.description || T.fr)}</div>
    ${p.status === 'refused' ? `<div class="act-refused">${ic('x', 14)} Refusé : ${esc(p.refusal?.note || '')}</div>` : ''}
    <div class="muted small act-meta"><span class="ellip">${esc([p.ref, p.zone ? 'Zone ' + p.zone : '', p.status === 'pending' ? `étape ${p.step + 1}/${flowOf('permit').length} · ${personFull(p.approver, '')}` : ''].filter(Boolean).join(' · '))}</span>${subs[p.subId] ? subChip(subs[p.subId]) : ''}</div></a>`;
}
async function vPermits() {
  setTop({ title: 'Permis', sub: PROJECT?.name || '' });
  await loadDir();
  const { subs } = await maps();
  const all = (await pAll('permits')).filter(p => p.status !== 'draft' || isMine(p)).sort((a, b) => ((b.startDate || '') + (b.startTime || '')).localeCompare((a.startDate || '') + (a.startTime || '')));
  const F = { active: ['En cours', p => ['draft', 'pending', 'approved'].includes(p.status)], pending: ['À approuver', p => p.status === 'pending'], approved: ['Approuvés', p => p.status === 'approved'], refused: ['Refusés', p => p.status === 'refused'], closed: ['Clôturés', p => p.status === 'closed' || p.status === 'cancelled'] };
  const draw = () => {
    const pool = all.filter(p => (!permF.type || p.type === permF.type) && (!permF.mine || p.owner === cloud.uid())), list = lt('perm', pool.filter(F[permF.st][1]), p => p.startDate, p => [p.ref, p.description, p.zone, p.holderName].join(' '));
    $('#pbody').innerHTML = `<div class="seg obs-filter">${Object.entries(F).map(([k, [l, f]]) => `<button type="button" data-ps="${k}" class="${permF.st === k ? 'on' : ''}">${l}<b>${pool.filter(f).length}</b></button>`).join('')}</div>
      <div class="inc-cards">${ltCut('perm', list, '#pbody').map(p => permitCard(p, subs)).join('') || (all.length ? '<div class="empty">Aucun permis pour ce filtre.</div>' : emptyBig('perm'))}</div>
      <div class="card dg-wrap inc-table"><table class="dg"><thead><tr>${[['ref', 'N°'], ['type', 'Type'], ['st', 'Statut'], ['chez', 'Étape / chez'], ['by', 'Demandé par'], ['sub', 'Entreprise'], ['zone', 'Zone'], ['start', 'Début'], ['end', 'Fin'], ['holder', 'Titulaire'], ['desc', 'Description']].map(([k, l]) => `<th data-psort="${k}" class="${permF.sort.k === k ? 'on' : ''}">${l}${permF.sort.k === k ? (permF.sort.d > 0 ? ' ↑' : ' ↓') : ''}</th>`).join('')}</tr></thead><tbody>
      ${ltCut('perm', [...list].sort((x, y) => { const g = { ref: p => p.ref || '', type: p => PERMIT_TYPES[p.type]?.fr || '', st: p => p.status, chez: p => p.status === 'pending' ? personFull(p.approver, '') : '', by: p => personFull(p.owner, p.holderName || ''), sub: p => subs[p.subId]?.name || p.company || '', zone: p => p.zone || '', start: p => (p.startDate || '') + (p.startTime || ''), end: p => p.endDate || '', holder: p => p.holderName || '', desc: p => p.description || '' }[permF.sort.k] || (p => p.startDate || ''); const a = g(x), b = g(y); return (a < b ? -1 : a > b ? 1 : 0) * permF.sort.d; }), '#pbody').map(p => `<tr data-href="#/permit/${p.id}" tabindex="0"><td><a href="#/permit/${p.id}">${esc(p.ref)}</a></td><td>${esc(PERMIT_TYPES[p.type]?.fr || p.type)}</td><td>${pStatusChip(p.status)}</td><td>${p.status === 'pending' ? `${p.step + 1}/${flowOf('permit').length} · ${esc(personFull(p.approver, '—'))}` : p.express ? 'Dernière minute' : '—'}</td><td>${esc(personFull(p.owner, p.holderName || '—'))}</td>
        <td>${subs[p.subId] ? subChip(subs[p.subId]) : esc(p.company || mainCo())}</td><td>${esc(p.zone || '—')}</td><td class="it-due">${dateFR(p.startDate)}<br><span class="muted">${esc(p.startTime || '')}</span></td><td class="it-due">${dateFR(p.endDate)}<br><span class="muted">${esc(p.endTime || '')}</span></td><td>${esc(p.holderName || '—')}</td><td class="it-what"><b>${esc(p.description || '—')}</b></td></tr>`).join('') || '<tr><td colspan="11" class="empty">Aucun permis</td></tr>'}</tbody></table></div>`;
    view.querySelectorAll('.inc-table tr[data-href]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('a')) location.hash = tr.dataset.href; }; });
  };
  view.innerHTML = `<button class="btn primary big mod-new" id="p-new">${ic('plus')} Demander un permis</button>${ltBar('perm')}
    <div class="seg u-tabs" id="p-mine"><button type="button" data-pm="" class="${!permF.mine ? 'on' : ''}">Tous les permis</button><button type="button" data-pm="1" class="${permF.mine ? 'on' : ''}">Mes permis</button></div>
    <select class="in" id="p-type" style="margin-bottom:10px"><option value="">Tous les types</option>${Object.entries(PERMIT_TYPES).map(([k, t]) => `<option value="${k}" ${permF.type === k ? 'selected' : ''}>${esc(t.l)}</option>`).join('')}</select>
    <div id="pbody"></div>`;
  draw(); ltBind('perm', draw, 'Permis');
  $('#p-new').onclick = () => newPermit();
  $('#p-type').onchange = e => { permF.type = e.target.value; draw(); };
  $('#p-mine').onclick = e => { const b = e.target.closest('[data-pm]'); if (!b) return; permF.mine = !!b.dataset.pm; if (permF.mine && permF.st === 'active') permF.st = 'approved'; $('#p-mine').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); draw(); };
  view.addEventListener('click', e => { const so = e.target.closest('[data-psort]'); if (so) { permF.sort = { k: so.dataset.psort, d: permF.sort.k === so.dataset.psort ? -permF.sort.d : 1 }; draw(); return; } const b = e.target.closest('[data-ps]'); if (b) { permF.st = b.dataset.ps; draw(); } });
}
// ---------- RAMS (Method Statement + Risk Assessment) : registre, risques Kinney, approbation, signatures ----------
async function newRams() {
  const start = todayISO(), until = new Date(Date.now() + ramsDays() * 864e5).toLocaleDateString('sv-SE');
  const r = await db.put('rams', {
    ref: '', name: '', owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, status: 'draft', step: 0, approver: null, approvals: [], docType: RAMS_DOC_TYPES[0], subId: null, company: '',
    description: '', link: '', folderLink: '', startDate: start, validUntil: until, preparedBy: cloud.enabled ? cloud.myName() : '', supervisor: null, ehsLead: null, contractorEhs: '',
    chemicals: '', hra: [], permits: [], areas: '', equipment: '', ppe: [], training: '', risks: [], signatures: [], photos: [], createdDate: start, packageLead: '', projectLeadPhone: '', ehsLeadPhone: '',
  });
  markFresh(r); location.hash = '#/rams/' + r.id;
}
const ramsTab = { id: null, tab: 'sum' };
const areaList = r => String(r.areas || '').split(/\s*[,;]\s*/).filter(Boolean);
// mesures de maîtrise : les 5 colonnes de la RAMS (hiérarchie des mesures)
const R_MEAS = [['mElim', 'Élimination'], ['mSubst', 'Substitution'], ['mTech', 'Protections techniques'], ['mOrg', 'Mesures organisationnelles'], ['mPpe', 'EPI']];
const measuresHTML = x => { const l = R_MEAS.filter(([k]) => x[k]).map(([k, n]) => `<li><b>${n} :</b> ${esc(x[k])}</li>`).join(''); return l || x.measures ? `<ul class="k-meas">${l}${x.measures ? `<li>${esc(x.measures)}</li>` : ''}</ul>` : ''; };
const rCell = (p, e, s) => { const R = kinneyR(p, e, s), L = kinneyLevel(R); return `<span class="k-r" style="--kc:${L.c}" title="${esc(L.l)}">${R ? Math.round(R * 10) / 10 : '—'}</span>`; };
async function vRams(id) {
  let ramsPV = null;
  const r = fixStep(await db.get('rams', id));
  if (!r || r.deleted) return vNotFound();
  ghost('rams', r);
  await loadDir();
  const { subs, subList, plans, planList } = await maps();
  const ramsPlan = plans[r.planId] || planList[0];
  const ramsZones = [...new Set(planZonesOf(ramsPlan).map(z => z.name))].sort(natural);
  const st = ramsState(r), admin = cloud.isAdmin() && cloud.enabled;
  const owner = !teamOn() || !r.owner || r.owner === cloud.uid();
  const edit = r.status === 'draft' && (owner || admin);
  const myTurn = r.status === 'pending' && (r.approver === cloud.uid() || admin);
  const canSign = st === 'approved' && (owner || admin || (teamOn() && r.supervisor === cloud.uid()));
  if (ramsTab.id !== id) { ramsTab.id = id; ramsTab.tab = edit ? 'sheet' : 'sum'; }
  setTop({ title: r.ref ? `RAMS ${r.ref}` : 'Nouvelle RAMS', sub: r.name || '', back: '#/rams' });
  const save = debounce(() => db.put('rams', r), 300);
  onCleanup(() => save.flush());
  const top = [...(r.risks || [])].map(x => ({ ...x, R0: kinneyR(x.p0, x.e0, x.s0), R1: kinneyR(x.p1, x.e1, x.s1) })).sort((a, b) => b.R1 - a.R1);
  const comp = subs[r.subId]?.name || r.company || mainCo();
  const head = `<div class="card inc-head">
    <div class="row wrap" style="gap:8px">${rStatusChip(r)}<span class="stage-chip draft">${esc(r.docType || 'RAMS')}</span><span class="grow"></span><span class="muted small">${r.validUntil ? 'valable jusqu’au ' + dateFR(r.validUntil) : ''}</span></div>
    <div class="act-head-title">${esc(r.name || 'RAMS à compléter')}</div>
    <div class="muted small">${esc([r.ref ? 'N° ' + r.ref : '', comp, r.areas].filter(Boolean).join(' · '))}</div>
    ${permitStepper(r, flowOf('rams'))}
    ${r.status === 'refused' ? `<div class="flow-refused">${ic('x', 18)}<span><b>Refusée par ${esc(personFull(r.refusal?.by))} · ${esc(flowL('rams', r.refusal?.step ?? 0))}</b><small>${esc(r.refusal?.note || '')}</small></span></div>` : ''}
    ${st === 'expired' ? `<div class="flow-refused">${ic('clock', 18)}<span><b>RAMS expirée</b><small>Renouvellement tous les ${ramsDays()} jours : faites approuver une nouvelle version.</small></span></div>` : ''}
    <div class="flow-btns">${r.status === 'draft' ? (owner || admin ? `<button class="btn primary block" data-rgo="submit">${ic('check', 18)} Envoyer pour approbation</button>` : '')
      : r.status === 'refused' ? (owner ? `<button class="btn primary block" data-rgo="redo">${ic('edit', 18)} Refaire une demande</button>` : '')
      : myTurn ? `<div class="flow-2"><button class="btn danger" data-rgo="refuse">${ic('x', 18)} Refuser</button><button class="btn primary" data-rgo="approve">${ic('check', 18)} Approuver</button></div>`
      : r.status === 'pending' ? `<p class="flow-wait">${ic('clock', 18)}<span>En attente de <b>${esc(personFull(r.approver, '—'))}</b> · étape ${(r.step || 0) + 1} / ${flowOf('rams').length} (${esc(flowL('rams', r.step || 0))})</span></p>`
      : st === 'expired' && (owner || admin) ? `<button class="btn block" data-rgo="renew">Renouveler (nouvelle version à approuver)</button>` : ''}</div></div>`;
  const tabs = [['sum', 'Résumé'], ['sheet', 'Fiche'], ['risk', `Risques${(r.risks || []).length ? ' · ' + r.risks.length : ''}`], ['sign', `Signatures${(r.signatures || []).length ? ' · ' + r.signatures.length : ''}`]];
  const sum = `<div class="section-head"><span>En bref</span></div>
    <div class="card">
      <p style="margin-top:0">${esc(r.description || '—')}</p>
      <div class="kv"><span>Entreprise</span><b>${esc(comp)}</b></div>
      <div class="kv"><span>Validité</span><b>${dateFR(r.startDate)} → ${dateFR(r.validUntil)}</b></div>
      <div class="kv"><span>Permis requis</span><b>${esc((r.permits || []).map(k => PERMIT_TYPES[k]?.fr || k).join(', ') || '—')}</b></div>
      <div class="kv"><span>Activités à haut risque</span><b>${esc((r.hra || []).join(', ') || '—')}</b></div>
      <div class="kv"><span>EPI</span><b>${esc((r.ppe || []).join(', ') || '—')}</b></div>
      <div class="kv"><span>Formations</span><b>${esc(r.training || '—')}</b></div>
      <div class="kv"><span>Contacts</span><b>${esc([r.supervisor ? 'Superviseur : ' + personFull(r.supervisor) : '', r.ehsLead ? 'EHS Lead : ' + personFull(r.ehsLead) + (r.ehsLeadPhone ? ' (' + r.ehsLeadPhone + ')' : '') : '', r.packageLead ? 'Package lead : ' + r.packageLead : '', r.projectLeadPhone ? 'Project lead : ' + r.projectLeadPhone : '', r.contractorEhs ? 'EHS entreprise : ' + r.contractorEhs : ''].filter(Boolean).join(' · ') || '—')}</b></div>
      ${r.link && /^https:\/\//.test(r.link) ? `<a class="btn block" href="${esc(r.link)}" target="_blank" rel="noopener" style="margin-top:12px">${ic('file')} Ouvrir la RAMS complète</a>` : ''}
    </div>
    <div class="section-head"><span>Risques principaux</span><span class="muted small">risque résiduel</span></div>
    ${top.slice(0, 5).map(x => `<div class="card k-card"><div class="row" style="gap:10px"><span class="grow"><b>${esc(x.hazard || x.task || '—')}</b><small class="muted" style="display:block">${esc(x.task || '')}</small></span>${rCell(x.p1, x.e1, x.s1)}</div>${measuresHTML(x)}</div>`).join('') || '<div class="card muted small">Aucun risque saisi.</div>'}`;
  const fSheet = [
    { k: 'ref', l: 'RAMS Number', t: 'text', req: 1 }, { k: 'name', l: 'RAMS Name', t: 'text', req: 1 }, { k: 'docType', l: 'Document type', t: 'sel', o: RAMS_DOC_TYPES, req: 1 },
    { k: 'description', l: 'Work description', t: 'area', req: 1 }, { k: 'createdDate', l: 'Date de création', t: 'date' }, { k: 'startDate', l: 'Start date', t: 'date', req: 1 }, { k: 'validUntil', l: 'Valid until (renouvellement 90 jours)', t: 'date', req: 1 },
    { k: 'link', l: 'RAMS link (SharePoint)', t: 'text' }, { k: 'folderLink', l: 'Folder link', t: 'text' }, { k: 'preparedBy', l: 'Prepared by', t: 'text', req: 1 },
    { k: 'contractorEhs', l: 'Contractor EHS (nom, téléphone)', t: 'text', req: 1 }, { k: 'packageLead', l: 'Package lead (nom, téléphone)', t: 'text' },
    { k: 'projectLeadPhone', l: 'Téléphone du project lead', t: 'text' }, { k: 'ehsLeadPhone', l: 'Téléphone de l’' + ehsLeadL(), t: 'text' }, { k: 'areas', l: 'Areas', t: 'text', req: 1 },
    { k: 'hra', l: 'HRA — activités à haut risque', t: 'multi', o: RAMS_HRA, req: 1 }, { k: 'equipment', l: 'Matériel et équipements', t: 'area' }, { k: 'chemicals', l: 'Chemicals (COSHH)', t: 'text' },
    { k: 'ppe', l: 'EPI obligatoires', t: 'multi', o: RAMS_PPE }, { k: 'training', l: 'Formations requises', t: 'text' }];
  const sheet = `<div class="section-head"><span>Fiche (frontsheet)</span></div>
    <div class="card" id="r-sheet">
      ${edit ? '' : `<div class="kv"><span>Company</span><b>${esc(comp)}</b></div>`}
      <div ${edit ? '' : 'hidden'}><label class="f" style="margin-top:0">Company <span class="req">*</span></label>
      <select class="in" id="r-sub" ${edit ? '' : 'disabled'}><option value="">${esc(mainCo())}</option>${subList.filter(s => !s.archived || s.id === r.subId).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === r.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      </div>${fSheet.map(f => fieldHTML(f, r[f.k], !edit)).join('')}
      ${edit && ramsZones.length ? `<label class="f">Zones du plan</label><div class="zq">${ramsZones.map(z => `<button type="button" class="${areaList(r).includes(z) ? 'on' : ''}" data-rz="${esc(z)}">${esc(z)}</button>`).join('')}</div>` : ''}
      ${ramsPlan && planZonesOf(ramsPlan).length && (edit || areaList(r).length) ? `<label class="f">Lieu sur le plan</label><div id="r-plan" class="pv plan-box" style="height:30vh"></div>${edit ? '<p class="muted small place-hint">Touchez une zone du plan ou une étiquette ci-dessus pour l’ajouter ou la retirer.</p>' : ''}` : ''}
      <label class="f">Permit required activities</label>
      <div class="chips-wrap">${Object.entries(PERMIT_TYPES).map(([k, t]) => `<button type="button" class="pchip ${(r.permits || []).includes(k) ? 'on' : ''}" data-rp="${k}" ${edit ? '' : 'disabled'}>${esc(t.l)}</button>`).join('')}</div>
    </div>
    ${teamOn() ? `<div class="card who-box" style="padding:0">${peopleRow('supervisor', 'Contractor supervisor · fait signer les ouvriers', r.supervisor, edit, false)}${peopleRow('ehsLead', ehsLeadL(), r.ehsLead, edit, false)}</div>` : ''}`;
  const risk = `<div class="section-head"><span>Analyse de risques</span><span class="muted small">Kinney : R = P × E × S</span></div>
    <div class="card small muted k-legend">${[[400, 'Arrêt'], [200, 'Élevé'], [70, 'Substantiel'], [20, 'Faible'], [1, 'Négligeable']].map(([v, l]) => `<span><i style="background:${kinneyLevel(v + 0.1).c}"></i>${l}</span>`).join('')}</div>
    ${!edit ? (r.risks || []).map((x, k) => `<div class="card k-card">
      <div class="row" style="gap:10px"><span class="grow"><small class="muted">${esc(x.task || 'Risque ' + (k + 1))}</small><b style="display:block">${esc(x.hazard || '—')}</b><small>${esc(x.risk || '')}</small></span></div>
      <div class="k-flow"><span><small>Initial</small>${rCell(x.p0, x.e0, x.s0)}</span>${ic('chevron', 16)}<span><small>Résiduel</small>${rCell(x.p1, x.e1, x.s1)}</span><span class="muted small grow">${kinneyLevel(kinneyR(x.p1, x.e1, x.s1)).l}</span></div>
      ${measuresHTML(x)}</div>`).join('') || '<div class="card muted small">Aucun risque saisi.</div>' : (r.risks || []).map((x, k) => `<div class="card k-card" data-rk="${k}">
      <div class="row" style="gap:8px"><b class="grow">Risque ${k + 1}</b>${edit ? `<button class="icon-btn" data-rdel="${k}" aria-label="Supprimer">${ic('trash', 18)}</button>` : ''}</div>
      ${[['task', 'Tâche'], ['hazard', 'Danger'], ['risk', 'Risque']].map(([f, l]) => `<label class="f">${l}</label><input class="in" data-rf="${f}" value="${esc(x[f] || '')}" ${edit ? '' : 'disabled'}>`).join('')}
      <div class="k-pes"><span class="k-lab">Initial</span>${['p0', 'e0', 's0'].map((f, n) => `<label><small>${'PES'[n]}</small><select class="in" data-rf="${f}" ${edit ? '' : 'disabled'}><option value="">—</option>${KINNEY['PES'[n]].map(v => `<option ${+x[f] === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`).join('')}<span class="k-out">${rCell(x.p0, x.e0, x.s0)}</span></div>
      <div class="k-meas-h">Mesures de maîtrise</div>${x.measures ? `<label class="f">Mesures (ancienne saisie)</label><textarea class="in" data-rf="measures" rows="2" ${edit ? '' : 'disabled'}>${esc(x.measures)}</textarea>` : ''}
      ${R_MEAS.map(([f, l]) => `<label class="f">${l}</label><textarea class="in" rows="1" data-rf="${f}" ${edit ? '' : 'disabled'}>${esc(x[f] || '')}</textarea>`).join('')}
      <div class="k-pes"><span class="k-lab">Résiduel</span>${['p1', 'e1', 's1'].map((f, n) => `<label><small>${'PES'[n]}</small><select class="in" data-rf="${f}" ${edit ? '' : 'disabled'}><option value="">—</option>${KINNEY['PES'[n]].map(v => `<option ${+x[f] === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`).join('')}<span class="k-out">${rCell(x.p1, x.e1, x.s1)}</span></div>
    </div>`).join('') || '<div class="card muted small">Aucun risque. Ajoutez les tâches de la RAMS avec leurs dangers.</div>'}
    ${edit ? `<button class="btn block" id="r-add">${ic('plus')} Ajouter un risque</button>` : ''}`;
  const sign = `<div class="section-head"><span>Prise de connaissance des ouvriers</span><span class="muted small">${(r.signatures || []).length || ''}</span></div>
    ${(r.signatures || []).map((s2, k) => `<div class="card wit-card"><div class="row" style="gap:12px"><span class="p-av">${initialsOf(s2.name)}</span><span class="grow"><b>${esc(s2.name)}</b><small class="muted">Badge ${esc(s2.badge || '—')} · ${dtFR(s2.at)}</small></span><img class="sig-mini" data-sig="${esc(s2.blobId)}" alt="Signature de ${esc(s2.name)}"></div></div>`).join('') || `<div class="card muted small">${st === 'approved' ? 'Aucune signature. Chaque ouvrier signe sur ce téléphone après le briefing de la RAMS.' : 'Les ouvriers signent une fois la RAMS approuvée.'}</div>`}
    ${canSign ? `<button class="btn primary block" id="r-sign">${ic('edit')} Faire signer un ouvrier</button>` : ''}`;
  const bodyOf = t => ({ sum, sheet, risk, sign }[t] || sum);
  view.innerHTML = `${head}<div class="inc-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" class="${ramsTab.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div><div id="r-body">${bodyOf(ramsTab.tab)}</div>
    ${r.status === 'draft' && owner ? `<button class="btn danger block" id="r-del" style="margin-top:16px">${ic('trash')} Supprimer le brouillon</button>` : ''}
    ${r.status === 'draft' && (owner || admin) ? `<div class="done-bar ph-only"><button class="btn primary block" data-rgo="submit" id="r-send">${ic('check', 20)} Envoyer pour approbation</button></div>` : ''}`;
  const bind = async () => {
    if ($('#r-sheet')) { bindFields($('#r-sheet'), r, fl => fl ? save.flush() : save()); $('#r-sub').onchange = e => { r.subId = e.target.value || null; save.flush(); }; }
    if ($('#r-plan')) {
      const zs = planZonesOf(ramsPlan), areas = () => zs.map(z => areaList(r).includes(z.name) ? { id: z.id, pts: z.pts, kind: 'sel', tap: edit, label: z.name } : { id: z.id, pts: z.pts, kind: 'zone', tap: edit, label: z.name });
      const sel = zs.filter(z => areaList(r).includes(z.name)).flatMap(z => z.pts);
      ramsPV = createPlanViewer($('#r-plan'), { imageURL: await db.blobURL(ramsPlan.blobId), areas: areas(), pins: [],
        ...(edit ? { onZoneTap: a => { const z = zs.find(q => q.id === a.id); if (!z) return; const l = areaList(r); r.areas = (l.includes(z.name) ? l.filter(q => q !== z.name) : [...l, z.name]).join(', '); r.planId = ramsPlan.id; ramsPV.setAreas(areas()); view.querySelectorAll('[data-rz]').forEach(b => b.classList.toggle('on', areaList(r).includes(b.dataset.rz))); const inp = view.querySelector('[data-x="areas"]'); if (inp) inp.value = r.areas; save.flush(); } } : {}) });
      ramsPV.refreshAreas = () => ramsPV.setAreas(areas());
      if (sel.length) setTimeout(() => ramsPV.focusArea(sel), 150);
      onCleanup(() => ramsPV.destroy());
    }
    for (const im of view.querySelectorAll('[data-sig]')) im.src = await db.blobURL(im.dataset.sig).catch(() => '');
  };
  await bind();
  if (edit && $('#r-sheet')) reqProgress(view); // v5.21 : même barre « Encore N champs » que le permis
  view.addEventListener('click', async e => {
    const tb = e.target.closest('[data-tab]');
    if (tb) { save.flush(); ramsTab.tab = tb.dataset.tab; render(); return; }
    const rz = e.target.closest('[data-rz]');
    if (rz) { const l = areaList(r), z = rz.dataset.rz; r.areas = (l.includes(z) ? l.filter(q => q !== z) : [...l, z]).join(', '); rz.classList.toggle('on'); r.planId ||= ramsPlan?.id || null; ramsPV?.refreshAreas?.(); const inp = view.querySelector('[data-x="areas"]'); if (inp) inp.value = r.areas; save.flush(); return; }
    const rp = e.target.closest('[data-rp]');
    if (rp && !rp.disabled) { const s2 = new Set(r.permits || []); s2.has(rp.dataset.rp) ? s2.delete(rp.dataset.rp) : s2.add(rp.dataset.rp); r.permits = [...s2]; rp.classList.toggle('on'); save.flush(); return; }
    const pp = e.target.closest('[data-people]');
    if (pp) { save.flush(); const k = pp.dataset.people; personSheet({ title: k === 'supervisor' ? 'Contractor supervisor' : ehsLeadL(), current: r[k], noneLabel: 'Personne', onPick: async v => { r[k] = v || null; await db.put('rams', r); render(); } }); return; }
    if (e.target.closest('#r-add')) { r.risks = [...(r.risks || []), { task: '', hazard: '', risk: '', mElim: '', mSubst: '', mTech: '', mOrg: '', mPpe: '' }]; await db.put('rams', r); render(); return; }
    const rd = e.target.closest('[data-rdel]');
    if (rd && await confirmBox('Supprimer ce risque ?', '', 'Supprimer')) { r.risks = r.risks.filter((_, k) => k !== +rd.dataset.rdel); await db.put('rams', r); render(); return; }
    if (e.target.closest('#r-sign')) return workerSignSheet(r);
    if (e.target.closest('#r-del') && await confirmBox('Supprimer ce brouillon ?', '', 'Supprimer')) { await db.remove('rams', r.id); location.replace('#/rams'); return; }
    const g = e.target.closest('[data-rgo]');
    if (g) { save.flush(); ramsGo(r, g.dataset.rgo); }
  });
  const onRisk = e => {
    const card = e.target.closest('[data-rk]'), f = e.target.dataset.rf; if (!card || !f) return;
    const k = +card.dataset.rk; r.risks[k] = { ...r.risks[k], [f]: e.target.tagName === 'SELECT' ? (e.target.value === '' ? null : +e.target.value) : e.target.value };
    if (e.target.tagName === 'SELECT') { const x = r.risks[k]; card.querySelectorAll('.k-out')[f.endsWith('0') ? 0 : 1].innerHTML = f.endsWith('0') ? rCell(x.p0, x.e0, x.s0) : rCell(x.p1, x.e1, x.s1); save.flush(); } else save();
  };
  view.addEventListener('input', onRisk); view.addEventListener('change', onRisk);
}
async function ramsGo(r, op) {
  if (op === 'submit') {
    const req = [['ref', 'n°'], ['name', 'nom'], ['description', 'description'], ['validUntil', 'validité'], ['preparedBy', 'préparée par'], ['contractorEhs', 'EHS entreprise'], ['areas', 'zones']];
    const miss = [...req.filter(([k]) => isEmpty(r[k])).map(([, l]) => l), !(r.hra || []).length && 'activités à haut risque', !(r.risks || []).length && 'au moins un risque'].filter(Boolean);
    if (miss.length) { toast('À compléter : ' + miss.join(', '), 4500); return; }
    if (!teamOn()) { r.status = 'approved'; await db.put('rams', r); render(); return; }
    return stepPicker(0, r.owner || cloud.uid(), async id => { if (!id) return; r.status = 'pending'; r.step = 0; r.approver = id; r.approvals = []; r.refusal = null; r.submittedAt = new Date().toISOString(); await db.put('rams', r); toast(`Envoyée à ${personFull(id)} pour approbation`); render(); }, flowOf('rams'), 'cette RAMS');
  }
  if (op === 'approve') {
    const done = async next => {
      r.approvals = [...(r.approvals || []).filter(a => a.step !== r.step), { step: r.step, by: cloud.uid(), at: new Date().toISOString() }];
      if (next) { r.step += 1; r.approver = next; toast(`Approuvée · envoyée à ${personFull(next)} (étape ${r.step + 1})`); }
      else { r.status = 'approved'; r.approver = null; r.approval = { by: cloud.uid(), at: new Date().toISOString() }; toast('RAMS approuvée'); }
      await db.put('rams', r); render();
    };
    if ((r.step || 0) >= flowOf('rams').length - 1) return done(null);
    return stepPicker((r.step || 0) + 1, r.owner, id => id && done(id), flowOf('rams'), 'cette RAMS');
  }
  if (op === 'refuse') {
    openSheet(`<h3>Refuser la RAMS</h3><p class="muted">L’auteur verra votre raison. La RAMS refusée est terminée : il pourra refaire une demande.</p><textarea class="in" id="rr-note" rows="3"></textarea>
      <div style="display:grid;gap:10px;margin-top:12px"><button class="btn danger block" id="rr-go">Refuser</button><button class="btn block" data-close>Annuler</button></div>`,
    (el, close) => el.querySelector('#rr-go').onclick = async () => {
      const note = el.querySelector('#rr-note').value.trim(); if (!note) { toast('Indiquez la raison'); return; }
      close(); r.status = 'refused'; r.refusal = { by: cloud.uid(), note, at: new Date().toISOString(), step: r.step || 0 }; r.approver = null; await db.put('rams', r); toast('RAMS refusée'); render();
    });
    return;
  }
  if (op === 'renew' || op === 'redo') {
    const { id, status, step, approver, approvals, approval, refusal, signatures, submittedAt, createdAt, updatedAt, participants, editors, ...rest } = r;
    const n = await db.put('rams', { ...rest, status: 'draft', step: 0, approver: null, approvals: [], signatures: [], ...(op === 'renew' ? { startDate: todayISO(), validUntil: new Date(Date.now() + ramsDays() * 864e5).toLocaleDateString('sv-SE'), previous: r.id } : { redoOf: r.id }), owner: cloud.uid() });
    toast(op === 'redo' ? 'Nouvelle demande créée à partir de la RAMS refusée' : 'Nouvelle version à faire approuver'); location.hash = '#/rams/' + n.id;
  }
}
/** Signature d'un ouvrier (nom, badge, signature au doigt) sur le téléphone du conducteur — sans compte */
function workerSignSheet(r) {
  personSignSheet({ title: 'Signature de l’ouvrier', intro: `L’ouvrier confirme avoir reçu le briefing de la RAMS ${esc(r.ref || '')} et en avoir compris les risques et mesures.`,
    onSave: async a => { r.signatures = [...(r.signatures || []), a]; photoBy(r, [a.blobId]); await db.put('rams', r); toast(`Signature de ${a.name} enregistrée`); render(); } });
}
const ramsF = { st: 'valid' };
async function vRamsList() {
  setTop({ title: 'RAMS', sub: PROJECT?.name || '' });
  await loadDir();
  const { subs } = await maps();
  const all = (await pAll('rams')).filter(r => r.status !== 'draft' || isMine(r)).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  const F = { valid: ['Approuvées', r => ramsState(r) === 'approved'], todo: ['En approbation', r => r.status === 'pending'], draft: ['Brouillons / refusées', r => r.status === 'draft' || r.status === 'refused'], expired: ['Expirées', r => ramsState(r) === 'expired'] };
  const card = r => `<a class="card link inc-card" href="#/rams/${r.id}">
    <div class="row" style="gap:8px">${rStatusChip(r)}<span class="grow"></span><span class="muted small">${r.validUntil ? 'jusqu’au ' + dateFR(r.validUntil) : ''}</span></div>
    <div class="act-title">${esc(r.name || 'RAMS à compléter')}</div>
    <div class="muted small act-meta"><span class="ellip">${esc([r.ref ? 'N° ' + r.ref : '', (r.permits || []).map(k => PERMIT_TYPES[k]?.fr).filter(Boolean).join(', '), (r.signatures || []).length ? r.signatures.length + ' signature' + (r.signatures.length > 1 ? 's' : '') : ''].filter(Boolean).join(' · '))}</span>${subs[r.subId] ? subChip(subs[r.subId]) : ''}</div></a>`;
  const draw = () => {
    const list = lt('rams', all.filter(F[ramsF.st][1]), r => r.startDate || r.createdAt, r => [r.ref, r.name, (r.permits || []).map(k => PERMIT_TYPES[k]?.fr).join(' '), subs[r.subId]?.name].join(' '));
    $('#rbody').innerHTML = `<div class="seg obs-filter">${Object.entries(F).map(([k, [l, f]]) => `<button type="button" data-rs="${k}" class="${ramsF.st === k ? 'on' : ''}">${l}<b>${all.filter(f).length}</b></button>`).join('')}</div>${ltCut('rams', list, '#rbody').map(card).join('') || (all.length ? '<div class="empty">Aucune RAMS pour ce filtre.</div>' : emptyBig('rams'))}`;
  };
  view.innerHTML = `<button class="btn primary big mod-new" id="r-new">${ic('plus')} Nouvelle RAMS</button>${ltBar('rams')}<div id="rbody"></div>`;
  draw(); ltBind('rams', draw, 'RAMS');
  $('#r-new').onclick = () => newRams();
  view.addEventListener('click', e => { const b = e.target.closest('[data-rs]'); if (b) { ramsF.st = b.dataset.rs; draw(); } });
}
/** Accueil : permis et RAMS qui m'attendent, et mes permis refusés récemment */
async function homePermits(subs) {
  if (!teamOn()) return '';
  const u = cloud.uid(), admin = cloud.isAdmin();
  const perms = (await pAll('permits')).filter(p => !p.deleted), rams = (await pAll('rams')).filter(r => !r.deleted);
  const items = [
    ...perms.filter(p => p.status === 'pending' && p.approver === u).map(p => ({ href: '#/permit/' + p.id, t: `${PERMIT_TYPES[p.type]?.fr} · ${p.description || p.ref}`, s: `Permis à approuver · étape ${p.step + 1}/${flowOf('permit').length} · ${dateFR(p.startDate)}`, c: '#F5B400', icon: 'permit' })),
    ...(await pAll('lifts')).filter(l => !l.deleted && l.status === 'pending' && l.approver === u).map(l => ({ href: '#/lift/' + l.id, t: `Plan de levage ${l.ref || ''} · ${l.title || ''}`, s: 'Plan de levage à valider', c: '#F5B400', icon: 'crane' })),
    ...rams.filter(r => r.status === 'pending' && r.approver === u).map(r => ({ href: '#/rams/' + r.id, t: `RAMS ${r.ref} · ${r.name}`, s: 'RAMS à approuver', c: '#F5B400', icon: 'rams' })),
    ...rams.filter(r => r.owner === u && r.status === 'refused' && (Date.now() - new Date(r.refusal?.at || 0)) < 7 * 864e5).map(r => ({ href: '#/rams/' + r.id, t: `RAMS ${r.ref} refusée`, s: r.refusal?.note || '', c: '#C62828', icon: 'x', bad: true })),
    ...perms.filter(p => p.owner === u && p.status === 'refused' && (Date.now() - new Date(p.refusal?.at || 0)) < 7 * 864e5).map(p => ({ href: '#/permit/' + p.id, t: `${PERMIT_TYPES[p.type]?.fr} refusé`, s: p.refusal?.note || '', c: '#C62828', icon: 'x', bad: true })),
    ...perms.filter(p => p.owner === u && p.status === 'approved' && p.endDate >= todayISO()).map(p => ({ href: '#/permit/' + p.id, t: `${PERMIT_TYPES[p.type]?.fr} approuvé`, s: `${p.description || p.ref} · ${dateFR(p.startDate)}`, c: '#2E7D32', icon: 'check' })),
  ];
  if (!items.length) return '';
  return `<div class="section-head"><span>Permis et RAMS</span><a class="small" href="#/permits">Tout voir</a></div>
    <div class="inc-alerts">${items.slice(0, 5).map(x => `<a class="inc-alert" href="${x.href}"><span class="ia-ic" style="background:color-mix(in srgb, ${x.c} 14%, var(--surface));color:${x.c}">${ic(x.icon, 20)}</span><span class="grow"><b class="ellip">${esc(x.t)}</b><small class="ellip" style="${x.bad ? 'color:var(--danger)' : ''}">${esc(x.s)}</small></span>${ic('chevron', 18)}</a>`).join('')}</div>`;
}

/** Signature d'une personne sur le téléphone (nom, n° de badge, signature au doigt) — sans compte */
function personSignSheet({ title, intro, withCompany = false, onSave, prefill = {}, onSkip = null }) {
  openSheet(`<h3>${esc(title)}</h3><p class="muted small" style="margin-top:-6px">${intro}</p>
    <div class="btns" style="margin:0"><div><label class="f" style="margin-top:0">Nom complet</label><input class="in" id="ws-n" autocomplete="off" value="${esc(prefill.name || '')}"></div><div><label class="f" style="margin-top:0">N° de badge</label><input class="in" id="ws-b" autocomplete="off" inputmode="numeric"></div></div>
    ${withCompany ? `<label class="f">Entreprise</label><input class="in" id="ws-c2" autocomplete="off" value="${esc(prefill.company || '')}">` : ''}
    <label class="f">Signature</label><canvas class="sig-pad" id="ws-c"></canvas>
    <div class="btns" style="margin-top:10px"><button class="btn" id="ws-x">Effacer</button><button class="btn primary" id="ws-ok">Valider</button></div>
    ${onSkip ? '<button class="btn block ghost" id="ws-skip" style="margin-top:8px">Passer, signer plus tard</button>' : ''}`,
  (el, close) => {
    if (onSkip) { let done = false; const skip = () => { if (!done) { done = true; close(); onSkip(); } }; el.querySelector('#ws-skip').onclick = skip; el.parentElement.addEventListener('click', e => { if (e.target === el.parentElement) skip(); }); el._noSkip = () => { done = true; }; }
    const cv = el.querySelector('#ws-c'), b = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = b.width * dpr; cv.height = b.height * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr); g.lineWidth = 2.6; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0A1322';
    let drawing = false, inked = false, last = null;
    const pt = e => { const q = cv.getBoundingClientRect(); return { x: e.clientX - q.left, y: e.clientY - q.top }; };
    cv.addEventListener('pointerdown', e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); drawing = true; last = pt(e); });
    cv.addEventListener('pointermove', e => { if (!drawing) return; const p = pt(e); g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(p.x, p.y); g.stroke(); last = p; inked = true; });
    const up = () => { drawing = false; }; cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    el.querySelector('#ws-x').onclick = () => { g.clearRect(0, 0, cv.width, cv.height); inked = false; };
    el.querySelector('#ws-ok').onclick = async () => {
      const name = el.querySelector('#ws-n').value.trim(), badge = el.querySelector('#ws-b').value.trim(), company = el.querySelector('#ws-c2')?.value.trim() || '';
      if (!name) return toast('Nom de la personne');
      if (!inked) return toast('Signez dans le cadre');
      const out = document.createElement('canvas'); out.width = cv.width; out.height = cv.height;
      const o = out.getContext('2d'); o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height); o.drawImage(cv, 0, 0);
      const blobId = await db.putBlob(await new Promise(rs => out.toBlob(rs, 'image/jpeg', 0.85)));
      el._noSkip?.(); close(); onSave({ name, badge, company, blobId, at: new Date().toISOString(), by: cloud.uid() });
    };
  });
}
async function newEvent() {
  const me = cloud.enabled ? cloud.myName() : (await getSettings()).inspector || '';
  const prev = (await pAll('events')).map(evNorm).sort((a, b) => ((b.date || '') + (b.time || '')).localeCompare((a.date || '') + (a.time || ''))).slice(0, 30);
  const create = async (base) => {
    const now = new Date();
    const ev = await db.put('events', { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, title: '', zone: '', planId: null, pin: null, subIds: [], subsInvolved: null, topics: '', link: '',
      attendees: [], headcount: null, externals: null, rec: [], durationH: '', askSign: false, photos: [], presenter: me, reportedBy: me, ...base,
      date: todayISO(), time: now.toTimeString().slice(0, 5) });
    location.hash = '#/event/' + ev.id;
  };
  openSheet(`<h3>Nouvelle communication</h3><p class="muted">Planifier, enregistrer ou copier un événement précédent ?</p>
    <div class="seg type-seg" id="ne-m"><button type="button" data-m="plan">Planifier<small>à venir</small></button><button type="button" data-m="register" class="on">Enregistrer<small>a eu lieu</small></button><button type="button" data-m="copy">Copier<small>un précédent</small></button></div>
    <div id="ne-b" style="margin-top:12px"></div>
    <button class="btn block" data-close style="margin-top:10px">Annuler</button>`,
  (el, close) => {
    let mode = 'register';
    const draw = () => {
      el.querySelectorAll('#ne-m [data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
      el.querySelector('#ne-b').innerHTML = mode === 'copy'
        ? (prev.length ? `<div class="theme-pick">${prev.map(e => `<button type="button" data-cp="${e.id}"><span class="grow"><b>${esc(e.title || 'Sans sujet')}</b><small class="muted" style="display:block">${esc((EVENT_TYPES[e.type] || EVENT_TYPES.comm).l)} · ${dateFR(e.date)}</small></span>${ic('chevron', 16)}</button>`).join('')}</div>` : '<div class="empty small">Aucune communication à copier.</div>')
        : `<p class="muted small" style="margin:0 0 6px">Type d’événement</p><div class="theme-pick">${Object.entries(EVENT_TYPES).map(([k, t]) => `<button type="button" data-et="${k}"><span class="tp-n" style="background:${t.c};color:#fff">${ic('megaphone', 16)}</span><span class="grow"><b>${esc(t.l)}</b><small class="muted" style="display:block">${esc(t.en)}</small></span>${ic('chevron', 16)}</button>`).join('')}</div>`;
    };
    draw();
    el.addEventListener('click', async e => {
      const m = e.target.closest('#ne-m [data-m]'); if (m) { mode = m.dataset.m; draw(); return; }
      const t = e.target.closest('[data-et]'); if (t) { close(); return create({ type: t.dataset.et, mode }); }
      const c = e.target.closest('[data-cp]'); if (c) {
        const o = prev.find(x => x.id === c.dataset.cp); close();
        const keep = ['type', 'title', 'zone', 'planId', 'pin', 'presenter', 'subIds', 'subsInvolved', 'topics', 'link', 'rec', 'durationH', 'askSign'];
        return create({ ...Object.fromEntries(keep.filter(k => o[k] !== undefined).map(k => [k, structuredClone(o[k])])), mode: 'register' });
      }
    });
  });
}
// v4.53 : formation certifiante (certificat, organisme, validité)
const EV_CERT_Y = ['1 an', '2 ans', '3 ans', '4 ans', '5 ans', '10 ans', 'Sans limite'];
const evCertUntil = ev => { const y = parseInt(ev.certYears, 10); if (!ev.certifying || !y || !ev.date) return ''; const d = new Date(ev.date + 'T12:00:00'); d.setFullYear(d.getFullYear() + y); return d.toISOString().slice(0, 10); };
// ---- v4.53 : invités d'une formation / réunion, mail groupé, calendrier ----
const evDurMin = ev => { const d = String(ev.durationH || ''); const m = { '1/4 h': 15, '1/2 h': 30, '3/4 h': 45 }[d]; return m || (parseFloat(d) ? parseFloat(d) * 60 : 60); };
function evICS(ev, T) {
  const pad = n => String(n).padStart(2, '0'), [y, mo, d] = (ev.date || todayISO()).split('-').map(Number), [h, mi] = (ev.time || '08:00').split(':').map(Number);
  const st = new Date(y, mo - 1, d, h, mi), en = new Date(st.getTime() + evDurMin(ev) * 60000);
  const f = x => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}T${pad(x.getHours())}${pad(x.getMinutes())}00`;
  const tx = t => String(t || '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Atlas//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${ev.id}@audit-hse`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(st)}`, `DTEND:${f(en)}`,
    `SUMMARY:${tx(`${T.l} · ${ev.title || ''}`)}`, `LOCATION:${tx([PROJECT?.name, ev.zone ? 'zone ' + ev.zone : ''].filter(Boolean).join(' · '))}`, `DESCRIPTION:${tx([ev.topics, ev.presenter ? 'Animateur : ' + ev.presenter : ''].filter(Boolean).join('\n'))}`,
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}
async function evMail(ev, T) {
  const prof = (await db.getMeta('profiles')) || {};
  const mails = [...new Set((ev.invitees || []).map(x => x.email || prof[x.uid]?.email).filter(m => m && !m.endsWith(cloud.NO_MAIL)))];
  if (!mails.length) return toast('Aucune adresse email parmi les invités : ajoutez-les avec leur email');
  const when = `${ev.date ? dateFR(ev.date) : ''}${ev.time ? ' à ' + ev.time : ''}`;
  const subject = `${T.l} : ${ev.title || ''} — ${when}`;
  const body = [`Bonjour,`, ``, `Vous êtes invité(e) : ${T.l.toLowerCase()} « ${ev.title || ''} ».`, `Quand : ${when}${ev.durationH ? ' (durée ' + ev.durationH + ')' : ''}`, `Où : ${[PROJECT?.name, ev.zone ? 'zone ' + ev.zone : ''].filter(Boolean).join(' · ')}`, ev.presenter ? `Animateur : ${ev.presenter}` : '', ev.certifying === true ? `Formation certifiante${ev.certName ? ' : ' + ev.certName : ''}${ev.certBody ? ' (' + ev.certBody + ')' : ''}${ev.certYears ? ', valable ' + ev.certYears : ''}` : '', ev.topics ? `\nProgramme :\n${ev.topics}` : '', ``, `Merci de votre présence.`, cloud.enabled ? cloud.myName() : ''].filter(x => x !== '').join('\n');
  const chunks = []; for (let i = 0; i < mails.length; i += 50) chunks.push(mails.slice(i, i + 50));
  const open = c => { location.href = `mailto:?bcc=${encodeURIComponent(c.join(','))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`; };
  if (chunks.length === 1) return open(chunks[0]);
  openSheet(`<h3>Envoyer en ${chunks.length} mails</h3><p class="muted">${mails.length} adresses : l’app Mail accepte environ 50 destinataires par envoi.</p><div style="display:grid;gap:8px">${chunks.map((c, i) => `<button class="btn block" data-ch="${i}">Mail ${i + 1} · ${c.length} invités</button>`).join('')}<button class="btn block" data-close>Fermer</button></div>`,
    el => el.addEventListener('click', e => { const b = e.target.closest('[data-ch]'); if (b) { open(chunks[+b.dataset.ch]); b.classList.add('on'); b.textContent += ' ✓'; } }));
}
function inviteesSheet(ev, onDone) {
  const dir = DIR || {}, picked = new Map((ev.invitees || []).map(x => [x.uid || x.email || x.name, x]));
  const people = Object.entries(dir).filter(([, p]) => p.name).map(([uid, p]) => ({ uid, name: p.name, company: p.company || '' })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const comps = [...new Set(people.map(p => p.company).filter(Boolean))].sort();
  openSheet(`<h3>Inviter des personnes</h3>
    <input class="in" id="iv-q" type="search" placeholder="Rechercher un nom, une entreprise…" autocomplete="off">
    ${comps.length ? `<div class="chips-wrap" style="padding:8px 0 0">${comps.map(c => `<button type="button" class="pchip" data-comp="${esc(c)}">${ic('users', 14)} Toute l’entreprise ${esc(c)}</button>`).join('')}</div>` : ''}
    <div class="iv-list" id="iv-l"></div>
    <details class="more"><summary>Personne sans compte dans l’app</summary>
      <div class="btns" style="margin:8px 0 0"><div><label class="f" style="margin-top:0">Nom</label><input class="in" id="iv-n" autocomplete="off"></div><div><label class="f" style="margin-top:0">Entreprise</label><input class="in" id="iv-c" autocomplete="off"></div></div>
      <label class="f">Email</label><input class="in" id="iv-e" type="email" inputmode="email" autocomplete="off" placeholder="prenom.nom@…">
      <button type="button" class="btn block" id="iv-add" style="margin-top:8px">${ic('plus', 18)} Ajouter</button></details>
    <button class="btn primary block" id="iv-ok" style="margin-top:12px">Valider</button>`, (el, close) => {
    const draw = () => { const q = (el.querySelector('#iv-q').value || '').toLowerCase();
      el.querySelector('#iv-l').innerHTML = people.filter(p => !q || (p.name + ' ' + p.company).toLowerCase().includes(q)).map(p => `<label class="pp-row"><span class="p-av">${initialsOf(p.name)}</span><span class="grow"><b>${esc(p.name)}</b><small>${esc(p.company)}</small></span><input type="checkbox" class="switch" data-uid="${p.uid}" ${picked.has(p.uid) ? 'checked' : ''}></label>`).join('') || '<p class="muted small">Personne trouvée</p>'; };
    draw(); el.querySelector('#iv-q').oninput = draw;
    el.addEventListener('change', e => { const c = e.target.closest('[data-uid]'); if (!c) return; const p = people.find(x => x.uid === c.dataset.uid); c.checked ? picked.set(p.uid, { uid: p.uid, name: p.name, company: p.company }) : picked.delete(p.uid); });
    el.addEventListener('click', e => { const b = e.target.closest('[data-comp]'); if (!b) return; people.filter(p => p.company === b.dataset.comp).forEach(p => picked.set(p.uid, { uid: p.uid, name: p.name, company: p.company })); b.classList.add('on'); draw(); toast(`Entreprise ${b.dataset.comp} ajoutée`); });
    el.querySelector('#iv-add').onclick = () => { const n = el.querySelector('#iv-n').value.trim(), m = el.querySelector('#iv-e').value.trim(); if (!n) return el.querySelector('#iv-n').focus(); if (m && !/^\S+@\S+\.\S+$/.test(m)) return toast('Adresse email invalide');
      picked.set(m || n, { name: n, email: m, company: el.querySelector('#iv-c').value.trim() }); ['#iv-n', '#iv-e', '#iv-c'].forEach(k => { el.querySelector(k).value = ''; }); toast(`${n} ajouté(e)`); };
    el.querySelector('#iv-ok').onclick = () => { ev.invitees = [...picked.values()]; ev.participants = [...new Set(ev.invitees.map(x => x.uid).filter(Boolean))]; close(); onDone(); };
  });
}
function inviteesHTML(ev, edit) {
  const inv = ev.invitees || [], here = new Set((ev.attendees || []).map(a => (a.name || '').trim().toLowerCase()));
  const present = x => here.has((x.name || '').trim().toLowerCase());
  return `<div class="section-head"><span>Invités</span><span class="muted small">${inv.length ? `${inv.filter(present).length}/${inv.length} présent${inv.length > 1 ? 's' : ''}` : ''}</span></div>
    <div class="card">${inv.length ? `<div class="iv-list">${inv.map((x, i) => `<div class="pp-row iv-row"><span class="p-av ${present(x) ? 'ok' : ''}">${present(x) ? ic('check', 16) : initialsOf(x.name)}</span><span class="grow"><b>${esc(x.name)}</b><small>${esc([x.company, present(x) && evCertUntil(ev) ? 'certifié jusqu’au ' + dateFR(evCertUntil(ev)) : x.uid && ev.rsvp?.[x.uid] === 'yes' ? '✓ sera présent' : x.uid && ev.rsvp?.[x.uid] === 'no' ? '✗ sera absent' : x.uid ? 'pas encore répondu' : x.email || 'sans email'].filter(Boolean).join(' · '))}</small></span>
        ${edit && !present(x) && (ev.askSign === true || ev.mode === 'register') ? `<button type="button" class="btn ghost-sm" data-isign="${i}">Faire signer</button>` : ''}${edit ? `<button type="button" class="icon-btn" data-irm="${i}" aria-label="Retirer ${esc(x.name)}">${ic('x', 18)}</button>` : ''}</div>`).join('')}</div>`
      : `<p class="muted small" style="margin:0 0 8px">Invitez les personnes concernées : elles le verront dans l’app (À traiter) et vous pourrez leur envoyer un mail groupé.</p>`}
      ${edit ? `<div class="iv-btns"><button type="button" class="btn block" id="iv-open">${ic('users', 18)} ${inv.length ? 'Modifier les invités' : 'Inviter des personnes'}</button>
        ${inv.length ? `<div class="flow-2"><button type="button" class="btn" id="iv-mail">${ic('mail', 18)} Mail groupé</button><button type="button" class="btn" id="iv-ics">${ic('calendar', 18)} Calendrier</button></div>` : ''}</div>` : ''}</div>`;
}
function rsvpHTML(ev) {
  const me = cloud.uid(); if (!cloud.enabled || !me || !(ev.participants || []).includes(me) || ev.date < todayISO()) return '';
  const a = ev.rsvp?.[me];
  return `<div class="card rsvp-card"><b>Vous êtes invité</b><p class="muted small">${a === 'yes' ? 'Vous avez répondu : présent.' : a === 'no' ? 'Vous avez répondu : absent.' : 'Merci de répondre pour aider l’organisateur.'}</p>
    <div class="flow-2"><button type="button" class="btn ${a === 'yes' ? 'primary' : ''}" data-rsvp="yes" aria-pressed="${a === 'yes'}">${ic('check', 18)} Je serai présent</button><button type="button" class="btn ${a === 'no' ? 'danger-soft' : ''}" data-rsvp="no" aria-pressed="${a === 'no'}">${ic('x', 18)} Absent</button></div></div>`;
}
async function vEvent(id) {
  const ev = await db.get('events', id);
  if (!ev || ev.deleted) return vNotFound();
  await loadDir();
  const { subs, subList, plans, planList } = await maps();
  evNorm(ev);
  const T = EVENT_TYPES[ev.type] || EVENT_TYPES.comm, edit = isMine(ev);
  const evPlan = plans[ev.planId] || planList[0] || null;
  setTop({ title: T.l, sub: ev.title || 'Communication', back: '#/events' });
  const save = debounce(() => db.put('events', ev), 300);
  onCleanup(() => save.flush());
  if (ev.durationH === undefined && ev.duration) ev.durationH = ev.duration <= 15 ? '1/4 h' : ev.duration <= 30 ? '1/2 h' : ev.duration <= 45 ? '3/4 h' : Math.min(40, Math.round(ev.duration / 60)) + ' h';
  const F = [{ k: 'date', l: 'Date', t: 'date', req: 1 }, { k: 'time', l: 'Heure', t: 'time' }, { k: 'title', l: 'Sujet', t: 'text', req: 1 },
    { k: 'presenter', l: 'Animateur / formateur', t: 'text', req: 1 }, { k: 'headcount', l: 'Nombre total de participants (BESIX/JV, sous-traitants et externes)', t: 'num' },
    { k: 'externals', l: 'Dont participants externes (sous-traitants et autres, hors BESIX/JV)', t: 'num' },
    { k: 'rec', l: 'Enregistrer les participants', t: 'multi', o: EV_REC }, { k: 'subsInvolved', l: 'Sous-traitant(s) concerné(s) ?', t: 'yn' }];
  const F2 = [{ k: 'durationH', l: 'Durée', t: 'sel', o: EV_DUR, req: 1 }, { k: 'reportedBy', l: 'Déclaré par', t: 'text', req: 1 },
    { k: 'topics', l: 'Points abordés', t: 'area' }, { k: 'link', l: 'Support (lien SharePoint)', t: 'text' }, { k: 'askSign', l: 'Demander la signature des participants ?', t: 'yn' }];
  const n = (ev.attendees || []).length;
  view.innerHTML = `
    <div class="card inc-head" style="box-shadow:inset 4px 0 0 ${T.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${T.c};--sf:#fff">${esc(T.l)}</span>${ev.certifying === true ? `<span class="stage-chip" style="--sc:#0B7285;--sf:#fff">${ic('shield', 12)} Certifiante</span>` : ''}<span class="stage-chip" style="--sc:${ev.mode === 'plan' ? '#F5B400' : '#2E7D32'};--sf:${ev.mode === 'plan' ? '#1A1A1A' : '#fff'}">${ev.mode === 'plan' ? 'Planifié' : 'Enregistré'}</span><span class="grow"></span><span class="muted small">${dateFR(ev.date)}${ev.time ? ' · ' + esc(ev.time) : ''}</span></div>
      <div class="act-head-title">${esc(ev.title || 'Communication à compléter')}</div>
      <div class="ev-stats"><span><b>${n || ev.headcount || 0}</b><small>participant${(n || ev.headcount) > 1 ? 's' : ''}</small></span><span><b>${(ev.subIds || []).length || '—'}</b><small>entreprise${(ev.subIds || []).length > 1 ? 's' : ''}</small></span><span><b>${esc(ev.durationH || '—')}</b><small>durée</small></span></div>
    </div>
    <div class="section-head"><span>Détails</span></div>
    <div class="card">${edit ? `<label class="f" style="margin-top:0">Statut</label><div class="seg" id="e-mode"><button type="button" data-m="plan" class="${ev.mode === 'plan' ? 'on' : ''}">Planifié</button><button type="button" data-m="register" class="${ev.mode !== 'plan' ? 'on' : ''}">Enregistré (a eu lieu)</button></div>
      <label class="f">Type d’événement</label><div class="chips-wrap" style="padding:0">${Object.entries(EVENT_TYPES).map(([k, t]) => `<button type="button" class="pchip ${ev.type === k ? 'on' : ''}" data-ety="${k}">${esc(t.l)}</button>`).join('')}</div>` : ''}</div>
    <div class="card" id="e-f">${F.map(f => fieldHTML(f, ev[f.k], !edit)).join('')}
      ${ev.link && /^https:\/\//.test(ev.link) && !edit ? `<a class="btn block" href="${esc(ev.link)}" target="_blank" rel="noopener" style="margin-top:10px">${ic('file')} Ouvrir le support</a>` : ''}
      <div id="e-subs" ${ev.subsInvolved === true ? '' : 'hidden'}><label class="f">Lesquels ?</label>
      <div class="chips-wrap">${subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<button type="button" class="pchip ${(ev.subIds || []).includes(s.id) ? 'on' : ''}" data-es="${s.id}" ${edit ? '' : 'disabled'}>${esc(s.name)}</button>`).join('') || '<span class="muted small">Aucune entreprise sur ce projet.</span>'}</div></div>
      <div id="e-f2">${F2.filter(f => f.k !== 'durationH' || ev.mode !== 'plan').map(f => fieldHTML(f, ev[f.k], !edit)).join('')}</div>
      <div id="e-cf">${fieldHTML({ k: 'certifying', l: 'Formation certifiante ?', t: 'yn' }, ev.certifying, !edit)}
        <div id="e-cert" ${ev.certifying === true ? '' : 'hidden'}>${fieldHTML({ k: 'certName', l: 'Certificat délivré (ex. VCA, BA4, IPAF nacelle, secouriste)', t: 'text' }, ev.certName, !edit)}${fieldHTML({ k: 'certBody', l: 'Organisme de formation', t: 'text' }, ev.certBody, !edit)}${fieldHTML({ k: 'certYears', l: 'Validité du certificat', t: 'sel', o: EV_CERT_Y }, ev.certYears, !edit)}</div></div>
      <label class="f">Photos et documents</label>${edit ? `<label class="btn block">${ic('camera')} Ajouter une photo<input type="file" accept="image/*" class="hidden-input" id="e-photo" multiple></label>` : ''}<div class="thumbs" id="e-thumbs"></div>
    </div>
    <div id="e-rsvp">${rsvpHTML(ev)}</div>
    <div id="e-inv">${inviteesHTML(ev, edit)}</div>
    <div class="section-head"><span>Lieu</span><span class="muted small">${evPlan ? esc(evPlan.name || '') : ''}</span></div>
    <div class="card">${placeHTML('e', ev, evPlan, { edit, ph: 'ex. base vie, zone B2', h: 28 })}</div>
    <div id="e-sec-sign" ${ev.askSign === true || (ev.attendees || []).length ? '' : 'hidden'}><div class="section-head"><span>Signatures des participants</span><span class="muted small">${n ? n + ' signature' + (n > 1 ? 's' : '') : ''}</span></div>
    ${(ev.attendees || []).map(a => `<div class="card wit-card"><div class="row" style="gap:12px"><span class="p-av">${initialsOf(a.name)}</span><span class="grow"><b>${esc(a.name)}</b><small class="muted">${esc([a.company, a.badge ? 'Badge ' + a.badge : ''].filter(Boolean).join(' · '))}</small></span><img class="sig-mini" data-sig="${esc(a.blobId)}" alt="Signature de ${esc(a.name)}"></div></div>`).join('')}
    ${edit ? `<button class="btn primary block" id="e-sign">${ic('edit')} Faire signer un participant</button>
      </div>
      <button class="btn danger block" id="e-del" style="margin-top:16px">${ic('trash')} Supprimer</button>` : ''}`;
  const onF = fl => { $('#e-subs').hidden = ev.subsInvolved !== true; $('#e-sec-sign') && ($('#e-sec-sign').hidden = ev.askSign !== true && !(ev.attendees || []).length); fl ? save.flush() : save(); };
  bindFields($('#e-f'), ev, onF); bindFields($('#e-f2'), ev, onF); bindFields($('#e-cf'), ev, fl => { $('#e-cert').hidden = ev.certifying !== true; onF(fl); });
  $('#e-mode')?.addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (!b) return; ev.mode = b.dataset.m; save.flush(); render(); });
  view.querySelectorAll('[data-ety]').forEach(b => b.onclick = () => { ev.type = b.dataset.ety; save.flush(); render(); });
  $('#e-thumbs').innerHTML = await thumbsHTML(ev.photos);
  for (const im of view.querySelectorAll('[data-sig]')) im.src = await db.blobURL(im.dataset.sig).catch(() => '');
  await bindPlace('e', ev, evPlan, { edit, color: T.c, label: 'C', onChange: fl => fl ? save.flush() : save() });
  $('#e-head')?.addEventListener('input', e => { ev.headcount = e.target.value === '' ? null : +e.target.value; save(); });
  $('#e-photo')?.addEventListener('change', async e => { toast('Compression…'); ev.photos = [...(ev.photos || []), ...await addPhotos(e.target.files)]; save.flush(); $('#e-thumbs').innerHTML = await thumbsHTML(ev.photos); e.target.value = ''; });
  view.addEventListener('click', async e => {
    const sb = e.target.closest('[data-es]');
    if (sb && !sb.disabled) { const s2 = new Set(ev.subIds || []); s2.has(sb.dataset.es) ? s2.delete(sb.dataset.es) : s2.add(sb.dataset.es); ev.subIds = [...s2]; sb.classList.toggle('on'); save.flush(); return; }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, !edit ? null : async () => { ev.photos = ev.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); $('#e-thumbs').innerHTML = await thumbsHTML(ev.photos); }, !edit ? null : async nid => { const old = ph.dataset.photo; ev.photos = ev.photos.map(p => p === old ? nid : p); save.flush(); db.deleteBlob(old).catch(() => {}); $('#e-thumbs').innerHTML = await thumbsHTML(ev.photos); });
    if (e.target.closest('#iv-open')) { save.flush(); return inviteesSheet(ev, async () => { await db.put('events', ev); $('#e-inv').innerHTML = inviteesHTML(ev, edit); toast('Invités enregistrés'); }); }
    { const rb = e.target.closest('[data-rsvp]'); if (rb) { rb.disabled = true; try { const d = await cloud.rsvp(ev.id, rb.dataset.rsvp); ev.rsvp = d.rsvp; await db.putRaw('events', ev); $('#e-rsvp').innerHTML = rsvpHTML(ev); toast(rb.dataset.rsvp === 'yes' ? 'Merci, l’organisateur sait que vous venez' : 'Réponse envoyée : absent'); } catch { rb.disabled = false; toast('Pas de connexion : réessayez plus tard'); } return; } }
    if (e.target.closest('#iv-mail')) { save.flush(); return evMail(ev, T); }
    if (e.target.closest('#iv-ics')) { save.flush(); return readySheet(new File([evICS(ev, T)], `${(ev.title || 'formation').replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.ics`, { type: 'text/calendar' })); }
    { const rm = e.target.closest('[data-irm]'); if (rm) { ev.invitees.splice(+rm.dataset.irm, 1); ev.participants = [...new Set(ev.invitees.map(x => x.uid).filter(Boolean))]; save.flush(); $('#e-inv').innerHTML = inviteesHTML(ev, edit); return; } }
    { const sg = e.target.closest('[data-isign]'); if (sg) { const x = ev.invitees[+sg.dataset.isign]; save.flush(); return personSignSheet({ title: 'Présence', intro: `${esc(x.name)} confirme avoir suivi « ${esc(ev.title || T.l)} ».`, withCompany: true, prefill: { name: x.name, company: x.company }, onSave: async a => { ev.attendees = [...(ev.attendees || []), a]; await db.put('events', ev); await certFromEvent(ev, { ...a, uid: x.uid || null }); toast(`${a.name} : présence enregistrée`); render(); } }); } }
    if (e.target.closest('#e-sign')) { save.flush(); personSignSheet({ title: 'Présence', intro: `Le participant confirme avoir suivi « ${esc(ev.title || T.l)} ».`, withCompany: true, onSave: async a => { ev.attendees = [...(ev.attendees || []), a]; await db.put('events', ev); await certFromEvent(ev, a); toast(`${a.name} : présence signée`); render(); } }); }
    if (e.target.closest('#e-del') && await confirmBox('Supprimer cette communication ?', '', 'Supprimer')) { await db.remove('events', ev.id); location.replace('#/events'); }
  });
}
const evF = { type: '' };
async function vEvents() {
  setTop({ title: 'Communication', sub: PROJECT?.name || '' });
  const { subs } = await maps();
  const all = (await pAll('events')).map(evNorm).sort((a, b) => ((b.date || '') + (b.time || '')).localeCompare((a.date || '') + (a.time || '')));
  const month = todayISO().slice(0, 7), thisMonth = all.filter(e => (e.date || '').startsWith(month));
  const people = list => list.reduce((s, e) => s + ((e.attendees || []).length || e.headcount || 0), 0);
  const draw = () => {
    const list = lt('ev', all.filter(e => !evF.type || e.type === evF.type), e => e.date, e => [e.title, e.presenter, e.zone].join(' '));
    $('#ebody').innerHTML = `<div class="seg obs-filter"><button type="button" class="${!evF.type ? 'on' : ''}" data-ef="">Toutes<b>${all.length}</b></button>${Object.entries(EVENT_TYPES).filter(([k]) => all.some(e => e.type === k)).map(([k, t]) => `<button type="button" class="${evF.type === k ? 'on' : ''}" data-ef="${k}">${esc(t.l)}<b>${all.filter(e => e.type === k).length}</b></button>`).join('')}</div>
      ${ltCut('ev', list, '#ebody').map(e => { const t = EVENT_TYPES[e.type] || EVENT_TYPES.comm, np = (e.attendees || []).length || e.headcount || 0; return `<a class="card link inc-card" href="#/event/${e.id}" style="box-shadow:inset 4px 0 0 ${t.c}, var(--sh-1)">
        <div class="row" style="gap:8px"><span class="stage-chip" style="--sc:${t.c};--sf:#fff">${esc(t.l)}</span>${e.certifying === true ? '<span class="stage-chip" style="--sc:#0B7285;--sf:#fff">Certifiante</span>' : ''}<span class="grow"></span><span class="muted small">${dateFR(e.date)}</span></div>
        <div class="act-title">${esc(e.title || 'À compléter')}</div>
        <div class="muted small act-meta"><span class="ellip">${esc([np ? np + ' participant' + (np > 1 ? 's' : '') : '', e.presenter ? 'par ' + e.presenter : '', e.zone ? 'Zone ' + e.zone : ''].filter(Boolean).join(' · '))}</span>${(e.subIds || []).slice(0, 2).map(id => subs[id] ? subChip(subs[id]) : '').join('')}</div></a>`; }).join('') || (all.length ? '<div class="empty">Aucune communication pour ce filtre.</div>' : emptyBig('ev'))}`;
  };
  view.innerHTML = `<button class="btn primary big mod-new" id="e-new">${ic('plus')} Nouvelle communication</button>${ltBar('ev')}
    <div class="glance ev-glance"><a><b>${thisMonth.length}</b><span>Ce mois-ci</span></a><a><b>${people(thisMonth)}</b><span>Participants</span></a><a><b>${all.length}</b><span>Au total</span></a></div>
    <div id="ebody"></div>`;
  draw(); ltBind('ev', draw, 'Communication');
  $('#e-new').onclick = () => newEvent();
  view.addEventListener('click', e => { const b = e.target.closest('[data-ef]'); if (b) { evF.type = b.dataset.ef; draw(); } });
}
/** Un conducteur (ou tout utilisateur) ajoute une entreprise au projet ; l'admin la retrouve dans la liste */
function addCompanySheet(onDone) {
  openSheet(`<h3>Ajouter une entreprise</h3><p class="muted">Elle sera ajoutée au projet ${esc(PROJECT?.name || '')}.</p>
    <label class="f" style="margin-top:0">Nom de l’entreprise</label><input class="in" id="nc-n" autocomplete="off">
    <label class="f">Type</label><div class="seg type-seg" id="nc-t"><button type="button" data-t="entreprise" class="on">Entreprise<small>livre, travaille sur le chantier</small></button><button type="button" data-t="sub">Sub<small>intervient et repart</small></button></div>
    <div class="btns" style="margin-bottom:0"><div><label class="f">Contact</label><input class="in" id="nc-c" autocomplete="off"></div><div><label class="f">Téléphone</label><input class="in" id="nc-p" type="tel" autocomplete="off"></div></div>
    <div style="display:grid;gap:10px;margin-top:14px"><button class="btn primary block" id="nc-ok">Ajouter</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    let type = 'entreprise';
    el.querySelector('#nc-t').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; type = b.dataset.t; el.querySelectorAll('#nc-t button').forEach(x => x.classList.toggle('on', x === b)); };
    el.querySelector('#nc-ok').onclick = async () => {
      const name = el.querySelector('#nc-n').value.trim(); if (!name) { toast('Nom de l’entreprise'); return; }
      const existing = await db.all('subs', { includeDeleted: true });
      if (existing.some(s => !s.deleted && (s.name || '').trim().toLowerCase() === name.toLowerCase())) { toast('Cette entreprise existe déjà'); return; }
      const s = await db.put('subs', { name, type, contact: el.querySelector('#nc-c').value.trim(), phone: el.querySelector('#nc-p').value.trim(), color: PALETTE[existing.length % PALETTE.length], archived: false,
        owner: cloud.uid(), projectIds: PROJECT ? [PROJECT.id] : [], addedBy: cloud.enabled ? cloud.myName() : '' });
      close(); toast(`${name} ajoutée au projet`); onDone?.(s);
    };
  });
}

// ---------- registres partagés du projet : Équipement QHSE + Produits dangereux (COSHH, sans fiche de données de sécurité) ----------
const EQUIP_TYPES = { extinguisher: ['Extincteur', 12], firstaid: ['Trousse de secours', 6], aed: ['Défibrillateur (DEA)', 12], eyewash: ['Rince-œil', 6], spill: ['Kit anti-pollution', 6], blanket: ['Couverture anti-feu', 12],
  harness: ['Harnais / longe', 12], gas: ['Détecteur de gaz', 6], lifting: ['Accessoire de levage', 6], ladder: ['Échelle / escabeau', 12], stretcher: ['Civière', 12], other: ['Autre', 12] };
const EQUIP_ST = { ok: { fr: 'Conforme', c: '#2E7D32', fg: '#fff' }, due: { fr: 'Contrôle dépassé', c: '#C62828', fg: '#fff' }, soon: { fr: 'À contrôler bientôt', c: '#F5B400', fg: '#1A1A1A' }, ko: { fr: 'Hors service', c: '#7A1010', fg: '#fff' }, new: { fr: 'Jamais contrôlé', c: '#9AA6B8', fg: '#fff' } };
const addMonths = (iso, m) => { const d = new Date(iso); d.setMonth(d.getMonth() + (+m || 12)); return d.toLocaleDateString('sv-SE'); };
const equipState = e => e.outOfService ? 'ko' : !e.nextCheck ? 'new' : e.nextCheck < todayISO() ? 'due' : (new Date(e.nextCheck) - Date.now()) / 864e5 <= 30 ? 'soon' : 'ok';
const GHS = { GHS01: 'Explosif', GHS02: 'Inflammable', GHS03: 'Comburant', GHS04: 'Gaz sous pression', GHS05: 'Corrosif', GHS06: 'Toxique', GHS07: 'Nocif / irritant', GHS08: 'Danger pour la santé', GHS09: 'Dangereux pour l’environnement' };
const ghsBadges = list => (list || []).map(g => `<span class="ghs" title="${esc(GHS[g] || g)}"><i></i><b>${esc(g.replace('GHS0', ''))}</b></span>`).join('');
const REG = {
  equipment: { store: 'equipment', title: 'Équipement QHSE', one: 'équipement', icon: 'extinguisher', c: '#AD1457', route: '#/equipment', item: '#/equip/' },
  chemical: { store: 'chemicals', title: 'Produits dangereux', one: 'produit', icon: 'flask', c: '#E65100', route: '#/chemicals', item: '#/chem/' },
};
async function newRegItem(kind, at = {}) {
  const base = { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, subId: null, zone: '', planId: null, pin: null, photos: [], notes: '', addedBy: cloud.enabled ? cloud.myName() : '', ...at };
  const rec = kind === 'equipment'
    ? await db.put('equipment', { ...base, type: 'extinguisher', name: '', serial: '', period: 12, lastCheck: null, nextCheck: null, outOfService: false, checks: [] })
    : await db.put('chemicals', { ...base, name: '', supplier: '', ghs: [], quantity: null, unit: 'L', container: '', storage: '', usage: '', approved: null });
  if (kind === 'chemical') markFresh(rec);
  location.hash = REG[kind].item + rec.id;
}
async function vRegList(kind) {
  const R = REG[kind];
  setTop({ title: R.title, sub: PROJECT?.name || '' });
  const { subs, subList } = await maps();
  const all = (await pAll(R.store)).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const f = (vRegList.f ||= {})[kind] ||= { st: '', sub: '' };
  const counts = kind === 'equipment' ? Object.fromEntries(Object.keys(EQUIP_ST).map(k => [k, all.filter(e => equipState(e) === k).length])) : null;
  const draw = () => {
    let list = all.filter(x => !f.sub || x.subId === f.sub);
    if (kind === 'equipment' && f.st) list = list.filter(e => f.st === 'todo' ? ['due', 'soon', 'new'].includes(equipState(e)) : equipState(e) === f.st);
    if (kind === 'chemical') list = lt('chem', list, x => x.createdAt, x => [x.name, x.manufacturer, x.ptype, x.zone].join(' '));
    $('#gbody').innerHTML = list.map(x => kind === 'equipment' ? `<a class="card link inc-card" href="${R.item}${x.id}" style="box-shadow:inset 4px 0 0 ${EQUIP_ST[equipState(x)].c}, var(--sh-1)">
        <div class="row" style="gap:8px"><span class="stage-chip" style="--sc:${EQUIP_ST[equipState(x)].c};--sf:${EQUIP_ST[equipState(x)].fg}">${EQUIP_ST[equipState(x)].fr}</span><span class="grow"></span><span class="muted small">${x.nextCheck ? 'prochain contrôle ' + dateFR(x.nextCheck) : ''}</span></div>
        <div class="act-title">${esc(x.name || EQUIP_TYPES[x.type]?.[0] || 'Équipement')}</div>
        <div class="muted small act-meta"><span class="ellip">${esc([EQUIP_TYPES[x.type]?.[0], x.serial ? 'N° ' + x.serial : '', x.zone ? 'Zone ' + x.zone : ''].filter(Boolean).join(' · '))}</span>${subs[x.subId] ? subChip(subs[x.subId]) : ''}</div></a>`
      : `<a class="card link inc-card" href="${R.item}${x.id}" style="box-shadow:inset 4px 0 0 ${R.c}, var(--sh-1)">
        <div class="row" style="gap:6px"><span class="stage-chip" style="--sc:${CH_ST_C[chStage(x)]};--sf:#fff">${esc(chStFR(x))}</span><span class="muted small ellip">${esc((x.classes || []).join(' · '))}</span><span class="grow"></span>${x.approved === false ? '<span class="stage-chip" style="--sc:#C62828;--sf:#fff">Refusé</span>' : ''}</div>
        <div class="act-title">${esc(x.name || 'Produit à compléter')}</div>
        <div class="muted small act-meta"><span class="ellip">${esc([x.supplier, x.quantity ? x.quantity + ' ' + (x.unit || '') : '', x.storage ? 'Stockage : ' + x.storage : (x.zone ? 'Zone ' + x.zone : '')].filter(Boolean).join(' · '))}</span>${subs[x.subId] ? subChip(subs[x.subId]) : ''}</div></a>`).join('')
      || (all.length ? '<div class="empty">Rien pour ce filtre.</div>' : kind === 'chemical' ? emptyBig('chem') : `<div class="empty">Aucun ${R.one} pour l’instant.</div>`);
    if (kind === 'chemical' && list.length) $('#gbody').innerHTML = `<div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Produit</th><th>Statut</th><th>Fabricant</th><th>Type</th><th>Classification</th><th>Isocyanates</th><th>Date FDS</th><th>Entreprise</th><th>Zone</th></tr></thead><tbody>${list.map(x => `<tr data-href="#/chem/${x.id}" tabindex="0"><td class="it-what"><b>${esc(x.name || '—')}</b></td><td><span class="st-chip" style="--sc:${CH_ST_C[chStage(x)]}">${esc(chStFR(x))}</span></td><td>${esc(x.manufacturer || '—')}</td><td>${esc(x.ptype || '—')}</td><td class="it-what">${esc((x.classes || []).join(', ') || '—')}</td><td>${x.iso === true ? 'Oui' : x.iso === false ? 'Non' : '—'}</td><td class="it-due">${x.sdsDate ? dateFR(x.sdsDate) : '—'}</td><td>${subs[x.subId] ? subChip(subs[x.subId]) : '—'}</td><td>${esc(x.zone || '—')}</td></tr>`).join('')}</tbody></table></div><div class="inc-cards">${$('#gbody').innerHTML}</div>`;
  };
  view.innerHTML = `<button class="btn primary big mod-new" id="g-new">${ic('plus')} Ajouter un ${R.one}</button>${kind === 'chemical' ? ltBar('chem') : ''}
    ${kind === 'equipment' ? `<div class="glance ev-glance"><a data-gst="todo" class="${counts.due ? 'is-late' : ''}"><b>${counts.due + counts.soon + counts.new}</b><span>À contrôler</span></a><a data-gst="ko"><b>${counts.ko}</b><span>Hors service</span></a><a data-gst=""><b>${all.length}</b><span>Au total</span></a></div>`
      : `<div class="glance ev-glance"><a><b>${all.length}</b><span>Produits</span></a><a><b>${new Set(all.map(x => x.subId).filter(Boolean)).size}</b><span>Entreprises</span></a><a><b>${all.filter(x => chStage(x) !== 'Validated').length}</b><span>À valider</span></a><a style="display:none"><b></b><span>Très dangereux</span></a></div>`}
    <select class="in" id="g-sub" style="margin-bottom:12px"><option value="">Toutes les entreprises</option>${subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${f.sub === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
    <div id="gbody"></div>`;
  draw(); if (kind === 'chemical') ltBind('chem', draw, 'Produits dangereux');
  $('#g-new').onclick = () => newRegItem(kind);
  if (kind === 'chemical' && (cloud.isAdmin() || !cloud.enabled)) {
    const cat = await db.getMeta('catalog', null), lib = cat?.items || [];
    // bibliothèque importée ici mais pas encore sur le serveur (ex. envoi refusé avant la v4.31) : on la renvoie toute seule
    if (cloud.enabled && lib.length && (await db.getMeta('catalogSynced', '')) !== cat.importedAt)
      cloud.putCatalog(cat).then(() => { db.setMeta('catalogSynced', cat.importedAt); toast(`Bibliothèque envoyée au serveur (${lib.length} produits)`); }).catch(err => toast('Bibliothèque : envoi au serveur impossible : ' + err.message, 6000));
    view.insertAdjacentHTML('beforeend', `<label class="btn block" style="margin-top:16px">${ic('upload')} Bibliothèque BESIX : importer le CSV Oasis${lib.length ? ` (${lib.length} produits)` : ''}<input type="file" accept=".csv,text/csv" class="hidden-input" id="g-lib"></label>`);
    $('#g-lib').onchange = async e => {
      const rows = parseCSV(await e.target.files[0].text()); const h = rows.shift().map(t => t.trim());
      const col = n => h.findIndex(t => t.toLowerCase().startsWith(n));
      const c = ['commercial name', 'manufacturer', 'classification', 'type of product', 'contains isocyanates', 'stage', 'region', 'date sds', 'safety data sheet'].map(col);
      if (c[0] < 0) return toast('Fichier non reconnu (colonne « Commercial name » manquante)');
      const items = rows.filter(r => (r[c[0]] || '').trim()).map(r => c.map(k => k < 0 ? '' : String(r[k] || '').trim().replace(/\s+/g, ' ')))
        .map(r => { const m = r[7].match(/^(\d{2})\/(\d{2})\/(\d{4})/); if (m) r[7] = `${m[3]}-${m[2]}-${m[1]}`; return r; });
      const data = { items, importedAt: new Date().toISOString() };
      await db.setMeta('catalog', data); if (cloud.enabled) await cloud.putCatalog(data).then(() => db.setMeta('catalogSynced', data.importedAt)).catch(err => toast('Envoi au serveur impossible : ' + err.message, 6000));
      toast(`${items.length} produits importés`); render();
    };
  }
  $('#g-sub').onchange = e => { f.sub = e.target.value; draw(); };
  view.querySelectorAll('[data-gst]').forEach(a => a.onclick = () => { f.st = f.st === a.dataset.gst ? '' : a.dataset.gst; view.querySelectorAll('[data-gst]').forEach(x => x.classList.toggle('sel', x === a && !!f.st)); draw(); });
}
/** CSV (séparateur , ou ;) avec champs entre guillemets et retours à la ligne */
async function vRegItem(kind, id) {
  const R = REG[kind];
  const x = await db.get(R.store, id);
  if (!x || x.deleted) return vNotFound();
  const settle = ghost(R.store, x);
  await loadDir();
  const { subs, subList, plans, planList } = await maps();
  setTop({ title: x.name || (kind === 'equipment' ? 'Nouvel équipement' : 'Nouveau produit'), sub: R.title, back: R.route });
  const save = debounce(() => db.put(R.store, x), 300);
  onCleanup(() => save.flush());
  const planId = x.planId && plans[x.planId] ? x.planId : planList[0]?.id || null;
  const st = kind === 'equipment' ? EQUIP_ST[equipState(x)] : null;
  const F = kind === 'equipment'
    ? [{ k: 'name', l: 'Nom / repère', t: 'text', req: 1 }, { k: 'serial', l: 'N° de série / d’inventaire', t: 'text' }, { k: 'period', l: 'Périodicité du contrôle (mois)', t: 'num' }, { k: 'notes', l: 'Remarques', t: 'area' }]
    : [{ k: 'region', l: 'Region', t: 'sel', o: ['EU', 'Outside of EU'] }, { k: 'name', l: 'Commercial name', t: 'text', req: 1 }, { k: 'synonyms', l: 'Product name synonyms', t: 'text' },
      { k: 'manufacturer', l: 'Manufacturer', t: 'text', req: 1 }, { k: 'supplier', l: 'Supplier', t: 'text' }, { k: 'ptype', l: 'Type of product (paint, grease, oil…)', t: 'text', req: 1 },
      { k: 'hphr', l: 'Hazard statements (H-phrases)', t: 'text' }, { k: 'pphr', l: 'Precautionary statements (P-phrases)', t: 'text' }, { k: 'euh', l: 'Hazard statements EU only (EUH-phrases)', t: 'text' },
      { k: 'classes', l: 'Classification', t: 'multi', o: CH_CLASS, req: 1 }, { k: 'cas', l: 'CAS nr', t: 'text' }, { k: 'ufi', l: 'UFI code', t: 'text' },
      { k: 'iso', l: 'Contains isocyanates?', t: 'yn', req: 1 }, { k: 'nonEU', l: 'Product manufactured and imported from outside EU and used in EU?', t: 'yn', req: 1 },
      { k: 'sdsDate', l: 'Date SDS was issued', t: 'date', req: 1 }, { k: 'ppe', l: 'EPI obligatoires', t: 'multi', o: CH_PPE }, { k: 'summary', l: 'Résumé des dangers', t: 'area' }, { k: 'firstAid', l: 'Premiers secours', t: 'area' },
      { k: 'stage', l: 'Stage', t: 'sel', o: CH_STAGES }, { k: 'notes', l: 'Remarques', t: 'area' }];
  if (kind === 'chemical') { x.stage = chStage(x); x.region ||= 'EU'; x.manufacturer ??= x.supplier && !x.manufacturer ? x.supplier : x.manufacturer; }
  view.innerHTML = `
    <div class="card inc-head" style="box-shadow:inset 4px 0 0 ${st ? st.c : R.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px">${st ? `<span class="stage-chip" style="--sc:${st.c};--sf:${st.fg}">${st.fr}</span>` : `<span class="stage-chip" style="--sc:${CH_ST_C[x.stage]};--sf:#fff">${esc(CH_ST_FR[x.stage] || x.stage)}</span>${x.iso === true ? '<span class="stage-chip" style="--sc:#7A1010;--sf:#fff">Isocyanates</span>' : ''}`}<span class="grow"></span><span class="muted small">${x.addedBy ? 'ajouté par ' + esc(x.addedBy) : ''}</span></div>
      <div class="act-head-title">${esc(x.name || (kind === 'equipment' ? 'Nouvel équipement' : 'Nouveau produit'))}</div>
      ${kind === 'chemical' && (x.danger || (x.ppe || []).length || x.summary) ? `<div class="ch-sum">${x.danger ? `<span class="stage-chip" style="--sc:${CH_DANGER[x.danger] || '#999'};--sf:#fff">Danger ${esc(x.danger)}</span>` : ''}${x.ai && x.stage !== 'Validated' ? '<span class="eqr-tag">Proposé par l’IA · à vérifier</span>' : ''}
        ${x.summary ? `<p>${esc(x.summary)}</p>` : ''}${(x.ppe || []).length ? `<div class="ch-ppe"><small>EPI obligatoires</small>${x.ppe.map(p => `<span>${esc(p)}</span>`).join('')}</div>` : ''}</div>` : ''}
      ${kind === 'equipment' ? `<div class="ev-stats"><span><b>${x.lastCheck ? dateFR(x.lastCheck).slice(0, 5) : '—'}</b><small>dernier contrôle</small></span><span><b>${x.nextCheck ? dateFR(x.nextCheck).slice(0, 5) : '—'}</b><small>prochain</small></span><span><b>${(x.checks || []).length}</b><small>contrôles</small></span></div>
        <div class="flow-btns"><div class="flow-2"><button class="btn ${x.outOfService ? 'primary' : 'danger'}" id="q-ko">${x.outOfService ? 'Remettre en service' : 'Hors service'}</button><button class="btn primary" id="q-check">${ic('check', 18)} Contrôler</button></div></div>` : ''}
    </div>
    ${kind === 'equipment' ? `<div class="section-head"><span>Type</span></div><div class="card"><div class="chips-wrap">${Object.entries(EQUIP_TYPES).map(([k, [l]]) => `<button type="button" class="pchip ${x.type === k ? 'on' : ''}" data-qt="${k}">${esc(l)}</button>`).join('')}</div></div>`
      : `<div class="card ai-card"><span class="set-ic">${ic('bulb', 20)}</span><div class="grow"><b>Remplir avec l’IA</b><small>Déposez la FDS (PDF) : l’IA propose la fiche, vous vérifiez avant d’appliquer. Le PDF n’est pas conservé.</small></div><label class="btn">${ic('upload', 18)} Choisir la FDS<input type="file" accept="application/pdf,.pdf" class="hidden-input" id="q-ai"></label></div>
      <div class="section-head"><span>Bibliothèque BESIX</span><span class="muted small" id="q-libn"></span></div><div class="card"><input class="in" id="q-lib" placeholder="Rechercher un produit (nom, fabricant)…" autocomplete="off"><div class="lib-res" id="q-libr"></div></div>`}
    <div class="section-head"><span>Fiche</span></div>
    <div class="card" id="q-f">${F.map(f => fieldHTML(f, x[f.k])).join('')}
      <label class="f">Entreprise</label><select class="in" id="q-sub"><option value="">${esc(mainCo())} / général</option>${subList.filter(s => !s.archived || s.id === x.subId).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === x.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      <label class="f">Photo${kind === 'chemical' ? ' de l’étiquette' : ''}</label><label class="btn block">${ic('camera')} Ajouter une photo<input type="file" accept="image/*" class="hidden-input" id="q-photo" multiple></label><div class="thumbs" id="q-thumbs"></div>
    </div>
    <div class="section-head"><span>Emplacement</span><span class="muted small">${planId ? esc(plans[planId]?.name || '') : ''}</span></div>
    <div class="card">${placeHTML('q', x, plans[planId], { h: 30 })}</div>
    ${kind === 'equipment' ? `<div class="section-head"><span>Historique des contrôles</span></div>
      <div class="card">${(x.checks || []).length ? `<ol class="history">${[...x.checks].reverse().map(c => `<li class="${c.ok ? 'h-approve' : 'h-refuse'}"><span><b>${c.ok ? 'Conforme' : 'Non conforme'}</b> <span class="muted">par ${esc(personFull(c.by, c.byName || '—'))}</span>${c.note ? `<q>${esc(c.note)}</q>` : ''}</span><small>${dateFR(c.date)}</small></li>`).join('')}</ol>` : '<p class="muted small" style="margin:0">Pas encore de contrôle.</p>'}</div>` : ''}
    ${isMine(x) || cloud.isAdmin() ? `<button class="btn danger block" id="q-del" style="margin-top:16px">${ic('trash')} Supprimer</button>` : ''}
    <p class="muted small" style="text-align:center">Enregistrement automatique</p>
    ${kind === 'chemical' && (isMine(x) || cloud.isAdmin()) ? `<div class="done-bar"><button class="btn primary block" id="q-done">${ic('check', 20)} Enregistrer</button></div>` : ''}`;
  // v5.0 : bouton « Enregistrer » sous le pouce (l'enregistrement reste automatique)
  $('#q-done')?.addEventListener('click', async () => {
    if (!(x.name || '').trim()) { toast('Indiquez d’abord le nom du produit'); view.querySelector('[data-f="name"], input[name="name"], #q-f input')?.focus(); return; }
    await save.flush(); toast('Produit enregistré'); location.hash = R.route;
  });
  settle?.();
  bindFields($('#q-f'), x, fl => fl ? save.flush() : save());
  if (kind === 'chemical') {
    // v4.81 : FDS (PDF) → proposition de fiche par l'IA ; rien n'est écrit tant que la personne n'a pas validé
    $('#q-ai').onchange = async e => {
      const file = e.target.files[0]; e.target.value = ''; if (!file) return;
      if (!cloud.enabled) return toast('L’IA fonctionne en mode équipe (connexion nécessaire).', 5000);
      if (!navigator.onLine) return toast('Pas de réseau : l’IA a besoin d’une connexion.', 5000);
      if (file.size > 8e6 || !/pdf$/i.test(file.type || file.name)) return toast(AI_ERR.file, 5000);
      const wait = openSheet(`<h3>Lecture de la FDS…</h3><p class="muted">L’IA lit le document. Cela prend 10 à 40 secondes : gardez l’app ouverte.</p><div class="ai-wait"><i></i></div>`);
      let res;
      try { const b64 = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = ko; fr.readAsDataURL(file); }); res = await cloud.ai('sds', { pdf: b64 }); }
      catch (err) { res = { ok: false, error: err?.name === 'AbortError' ? 'busy' : 'service' }; }
      wait();
      if (!res?.ok) return toast(AI_ERR[res?.error] || 'L’IA n’a pas pu lire ce document. Remplissez la fiche à la main.', 6000);
      const p = res.fiche, rows = [['Nom commercial', p.name], ['Fabricant', p.manufacturer], ['Type de produit', p.ptype], ['Classification', (p.classes || []).join(' · ')], ['Mentions H', p.hphr], ['Conseils P', p.pphr], ['Mentions EUH', p.euh], ['CAS', p.cas], ['UFI', p.ufi], ['Isocyanates', p.iso === true ? 'Oui' : p.iso === false ? 'Non' : ''], ['Date de la FDS', p.sdsDate ? dateFR(p.sdsDate) : ''], ['Premiers secours', p.firstAid]].filter(r => r[1]);
      openSheet(`<h3>Proposition de l’IA</h3>
        <div class="ch-sum">${p.danger ? `<span class="stage-chip" style="--sc:${CH_DANGER[p.danger] || '#999'};--sf:#fff">Danger ${esc(p.danger)}</span>` : ''}${p.summary ? `<p>${esc(p.summary)}</p>` : ''}${(p.ppe || []).length ? `<div class="ch-ppe"><small>EPI obligatoires</small>${p.ppe.map(v => `<span>${esc(v)}</span>`).join('')}</div>` : ''}</div>
        <div class="ai-rows">${rows.map(([l, v]) => `<div class="kv ${String(v).length > 40 ? 'kv-long' : ''}"><span>${l}</span><b>${esc(String(v))}</b></div>`).join('')}</div>
        <p class="muted small">L’IA peut se tromper : comparez avec la FDS avant de valider le produit. La fiche reste « FDS à vérifier ».</p>
        <div class="flow-2"><button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" id="ai-ok">${ic('check', 18)} Appliquer à la fiche</button></div>`, (el, close) => {
        el.querySelector('#ai-ok').onclick = () => {
          for (const k of ['name', 'synonyms', 'manufacturer', 'supplier', 'ptype', 'hphr', 'pphr', 'euh', 'cas', 'ufi', 'summary', 'firstAid', 'danger']) if (p[k]) x[k] = p[k];
          if ((p.classes || []).length) x.classes = p.classes; if ((p.ppe || []).length) x.ppe = p.ppe; if (typeof p.iso === 'boolean') x.iso = p.iso; if (/^\d{4}-\d{2}-\d{2}$/.test(p.sdsDate || '')) x.sdsDate = p.sdsDate;
          x.ai = { at: todayISO(), by: cloud.uid() }; if (x.stage === 'Validated') x.stage = 'SDS to be reviewed';
          save.flush(); close(); render(); toast('Fiche remplie : vérifiez puis validez');
        };
      });
    };
    const lib = (await db.getMeta('catalog', null))?.items || [];
    $('#q-libn').textContent = lib.length ? lib.length + ' produits' : 'pas encore importée';
    const norm = t => (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    $('#q-lib').oninput = e => {
      const q = norm(e.target.value).trim();
      const hits = q.length < 2 ? [] : lib.filter(r => norm(r[0] + ' ' + r[1]).includes(q)).slice(0, 8);
      $('#q-libr').innerHTML = hits.map((r, n) => `<button type="button" class="lib-hit" data-lib="${lib.indexOf(r)}"><b>${esc(r[0])}</b><small>${esc([r[1], r[3], r[5]].filter(Boolean).join(' · '))}</small></button>`).join('') || (q.length >= 2 ? '<div class="muted small" style="padding:8px 2px">Aucun produit trouvé : remplir la fiche à la main.</div>' : '');
    };
    $('#q-libr').onclick = e => {
      const b = e.target.closest('[data-lib]'); if (!b) return; const r = lib[+b.dataset.lib];
      Object.assign(x, { name: r[0], manufacturer: r[1], classes: (r[2] || '').split(/\s*[,;]\s*/).filter(v => CH_CLASS.includes(v)), ptype: r[3], iso: r[4] === 'Yes' ? true : r[4] === 'No' ? false : null, stage: CH_STAGES.includes(r[5]) ? r[5] : 'SDS to be reviewed', region: r[6] || 'EU', sdsDate: r[7] || '', sdsRef: r[8] || '', catalog: true });
      save.flush(); render(); toast('Fiche remplie depuis la bibliothèque');
    };
  }
  $('#q-thumbs').innerHTML = await thumbsHTML(x.photos);
  $('#q-sub').onchange = e => { x.subId = e.target.value || null; save.flush(); };
  $('#q-photo').onchange = async e => { toast('Compression…'); x.photos = [...(x.photos || []), ...photoBy(x, await addPhotos(e.target.files))]; save.flush(); $('#q-thumbs').innerHTML = await thumbsHTML(x.photos); e.target.value = ''; };
  await bindPlace('q', x, plans[planId], { color: st ? st.c : R.c, label: kind === 'equipment' ? 'EQ' : 'CH', onChange: fl => fl ? save.flush() : save() });
  view.addEventListener('click', async e => {
    const qt = e.target.closest('[data-qt]');
    if (qt) { x.type = qt.dataset.qt; if (!x.period || x.period === EQUIP_TYPES[x.type]?.[1]) x.period = EQUIP_TYPES[x.type][1]; view.querySelectorAll('[data-qt]').forEach(b => b.classList.toggle('on', b === qt)); save.flush(); return; }
    const g = e.target.closest('[data-ghs]');
    if (g) { const s2 = new Set(x.ghs || []); s2.has(g.dataset.ghs) ? s2.delete(g.dataset.ghs) : s2.add(g.dataset.ghs); x.ghs = Object.keys(GHS).filter(k => s2.has(k)); g.classList.toggle('on'); save.flush(); return; }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, async () => { x.photos = x.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); $('#q-thumbs').innerHTML = await thumbsHTML(x.photos); }, async nid => { const old = ph.dataset.photo; x.photos = x.photos.map(p => p === old ? nid : p); save.flush(); db.deleteBlob(old).catch(() => {}); $('#q-thumbs').innerHTML = await thumbsHTML(x.photos); });
    if (e.target.closest('#q-ko')) { x.outOfService = !x.outOfService; save.flush(); toast(x.outOfService ? 'Équipement mis hors service' : 'Équipement remis en service'); render(); }
    if (e.target.closest('#q-check')) {
      save.flush();
      openSheet(`<h3>Contrôle · ${esc(x.name || EQUIP_TYPES[x.type]?.[0] || '')}</h3>
        <label class="f" style="margin-top:0">Date</label><input class="in" type="date" id="qc-d" value="${todayISO()}">
        <label class="f">Résultat</label><div class="seg yn" id="qc-r"><button type="button" data-v="1" class="on">Conforme</button><button type="button" data-v="0">Non conforme</button></div>
        <label class="f">Remarque</label><textarea class="in" id="qc-n" rows="2" placeholder="ex. pression OK, scellé présent"></textarea>
        <p class="muted small">Prochain contrôle : dans ${x.period || 12} mois.</p>
        <div style="display:grid;gap:10px"><button class="btn primary block" id="qc-ok">Enregistrer le contrôle</button><button class="btn block" data-close>Annuler</button></div>`,
      (el, close) => {
        let ok = true;
        el.querySelector('#qc-r').onclick = ev => { const b = ev.target.closest('[data-v]'); if (!b) return; ok = b.dataset.v === '1'; el.querySelectorAll('#qc-r button').forEach(z => z.classList.toggle('on', z === b)); };
        el.querySelector('#qc-ok').onclick = async () => {
          const date = el.querySelector('#qc-d').value || todayISO();
          x.checks = [...(x.checks || []), { date, ok, note: el.querySelector('#qc-n').value.trim(), by: cloud.uid(), byName: cloud.enabled ? cloud.myName() : '' }];
          x.lastCheck = date; x.nextCheck = addMonths(date, x.period); if (!ok) x.outOfService = true;
          await db.put(R.store, x); close(); toast(ok ? 'Contrôle enregistré' : 'Non conforme : équipement mis hors service'); render();
        };
      });
    }
    if (e.target.closest('#q-del') && await confirmBox(`Supprimer ce ${R.one} ?`, '', 'Supprimer')) { await db.remove(R.store, x.id); location.replace(R.route); }
  });
}

// ---------- Metrics HSE (modèle Oasis « Health and Safety Metric », sans BE SAFE) : heures travaillées par mois ----------
const MET_CATS = [['besix', 'Employés BESIX'], ['partner', 'Employés du partenaire JV'], ['direct', 'Employés directs JV'], ['sub', 'Sous-traitants']];
const MET_ST = { draft: { fr: 'Brouillon', c: '#9AA6B8', fg: '#fff' }, submitted: { fr: 'À valider', c: '#F5B400', fg: '#1A1A1A' }, returned: { fr: 'Renvoyé', c: '#C62828', fg: '#fff' }, validated: { fr: 'Validé', c: '#2E7D32', fg: '#fff' } };
const metHours = m => MET_CATS.reduce((s, [k]) => s + (+m.hours?.[k]?.h || 0), 0);
const metPeople = m => MET_CATS.reduce((s, [k]) => s + (+m.hours?.[k]?.n || 0), 0);
const metLabel = m => `${MONTHS[(+m.month || 1) - 1]} ${m.year || ''}`;
const metRef = m => 'HSM-' + String(m.id || '').replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase();
const nf = n => (+n || 0).toLocaleString(locale());
const canValidate = m => teamOn() && m.status === 'submitted' && m.owner !== cloud.uid() && (m.validator ? m.validator === cloud.uid() || cloud.isAdmin() : cloud.isAdmin());
async function newMetric() {
  const all = await pAll('metrics');
  // mois proposé : le mois précédent (on déclare les heures du mois écoulé)
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
  const year = d.getFullYear(), month = d.getMonth() + 1;
  const dup = all.find(m => !m.deleted && +m.year === year && +m.month === month && m.scope !== 'office');
  if (dup && !await confirmBox(`${metLabel(dup)} existe déjà`, 'Une déclaration existe déjà pour ce mois sur ce projet. En créer une autre quand même ?', 'Créer')) { location.hash = '#/metric/' + dup.id; return; }
  const m = await db.put('metrics', { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, year, month, active: true, scope: 'site', office: '', country: 'Belgique',
    reporter: cloud.uid(), reporterName: cloud.enabled ? cloud.myName() : (await getSettings()).inspector || '', hours: Object.fromEntries(MET_CATS.map(([k]) => [k, { h: null, n: null }])),
    comments: '', perfReview: null, photos: [], status: 'draft', validator: null, log: [] });
  location.hash = '#/metric/' + m.id;
}
async function metGo(m, what, extra = {}) {
  const at = new Date().toISOString(), by = cloud.uid(), byName = cloud.enabled ? cloud.myName() : '';
  if (what === 'submit') { m.status = 'submitted'; m.validator = extra.validator ?? m.validator ?? null; m.returned = null; }
  if (what === 'validate') { m.status = 'validated'; m.validation = { by, byName, at }; }
  if (what === 'return') { m.status = 'returned'; m.returned = { by, byName, at, note: extra.note }; }
  if (what === 'reopen') { m.status = 'draft'; m.validation = null; }
  m.log = [...(m.log || []), { what, by, byName, at, note: extra.note || '' }];
  await db.put('metrics', m);
}
async function vMetric(id) {
  const m = await db.get('metrics', id);
  if (!m || m.deleted) return vNotFound();
  await loadDir();
  const S = MET_ST[m.status] || MET_ST.draft, mine = isMine(m);
  const edit = (mine && ['draft', 'returned'].includes(m.status)) || (cloud.isAdmin() && m.status !== 'validated') || !teamOn();
  setTop({ title: metLabel(m), sub: 'Indicateurs HSE', back: '#/metrics' });
  const save = debounce(() => db.put('metrics', m), 300);
  onCleanup(() => save.flush());
  const yn = (k, v) => edit ? `<div class="seg yn" data-xyn="${k}"><button type="button" data-v="1" class="${v === true ? 'on' : ''}">Oui</button><button type="button" data-v="0" class="${v === false ? 'on' : ''}">Non</button></div>` : `<b>${v === true ? 'Oui' : v === false ? 'Non' : '—'}</b>`;
  const years = [...new Set([new Date().getFullYear() - 1, new Date().getFullYear(), +m.year])].sort();
  const catBlock = ([k, l]) => `<div class="met-cat"><div class="met-cat-h">${esc(l)}</div><div class="met-pair">
      <label><span>Heures</span>${edit ? `<input class="in" type="number" min="0" inputmode="numeric" data-mh="${k}" data-f="h" value="${esc(m.hours?.[k]?.h ?? '')}">` : `<b>${m.hours?.[k]?.h != null ? nf(m.hours[k].h) : '—'}</b>`}</label>
      <label><span>Personnes</span>${edit ? `<input class="in" type="number" min="0" inputmode="numeric" data-mh="${k}" data-f="n" value="${esc(m.hours?.[k]?.n ?? '')}">` : `<b>${m.hours?.[k]?.n != null ? nf(m.hours[k].n) : '—'}</b>`}</label></div></div>`;
  view.innerHTML = `
    <div class="card inc-head" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span><span class="grow"></span><span class="muted small">${metRef(m)}</span></div>
      <div class="act-head-title">${esc(metLabel(m))}</div>
      <div class="ev-stats"><span><b id="m-th">${nf(metHours(m))}</b><small>heures</small></span><span><b id="m-tp">${nf(metPeople(m))}</b><small>personnes</small></span><span><b>${m.active === false ? 'Non' : 'Oui'}</b><small>activité</small></span></div>
      ${m.status === 'returned' && m.returned ? `<div class="met-ret"><b>Renvoyé par ${esc(personFull(m.returned.by, m.returned.byName))}</b><q>${esc(m.returned.note || '')}</q></div>` : ''}
      ${m.status === 'validated' && m.validation ? `<p class="muted small" style="margin:8px 0 0">Validé par ${esc(personFull(m.validation.by, m.validation.byName))} le ${dateFR(m.validation.at.slice(0, 10))}</p>` : ''}
      ${m.status === 'submitted' ? `<p class="muted small" style="margin:8px 0 0">À valider par ${esc(m.validator ? personFull(m.validator, '—') : 'un administrateur')}</p>` : ''}
      <div class="flow-btns" id="m-flow"></div>
    </div>
    <div class="section-head"><span>Période</span></div>
    <div class="card" id="m-per">
      ${edit ? `<div class="btns" style="margin:0"><div><label class="f" style="margin-top:0">Année <span class="req">*</span></label><select class="in" id="m-y">${years.map(y => `<option ${+m.year === y ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
        <div><label class="f" style="margin-top:0">Mois <span class="req">*</span></label><select class="in" id="m-m">${MONTHS.map((n, i) => `<option value="${i + 1}" ${+m.month === i + 1 ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
        <label class="f">Activités ce mois-ci</label>${yn('active', m.active)}`
      : `<div class="kv"><span>Période</span><b>${esc(metLabel(m))}</b></div><div class="kv"><span>Activités ce mois-ci</span>${yn('active', m.active)}</div>`}
    </div>
    <div class="section-head"><span>Chantier ou bureau</span></div>
    <div class="card" id="m-site">
      ${edit ? `<div class="seg" id="m-scope"><button type="button" data-s="site" class="${m.scope !== 'office' ? 'on' : ''}">Chantier</button><button type="button" data-s="office" class="${m.scope === 'office' ? 'on' : ''}">Bureau</button></div>` : ''}
      ${m.scope === 'office' ? (edit ? `<label class="f">Bureau <span class="req">*</span></label><input class="in" data-x="office" value="${esc(m.office || '')}" autocomplete="off">` : `<div class="kv"><span>Bureau</span><b>${esc(m.office || '—')}</b></div>`)
        : `<div class="kv"><span>Chantier</span><b>${esc(PROJECT?.name || '—')}</b></div>`}
      ${edit ? `<label class="f">Pays <span class="req">*</span></label><input class="in" data-x="country" value="${esc(m.country || '')}" autocomplete="off">` : `<div class="kv"><span>Pays</span><b>${esc(m.country || '—')}</b></div>`}
      <div class="kv"><span>Déclaré par</span><b>${esc(personFull(m.reporter || m.owner, m.reporterName || '—'))}</b></div>
    </div>
    <div class="section-head"><span>Heures travaillées sur le ${m.scope === 'office' ? 'bureau' : 'projet'}</span></div>
    <div class="card met-grid">${MET_CATS.map(catBlock).join('')}</div>
    <div class="section-head"><span>Compléments</span></div>
    <div class="card" id="m-more">
      ${edit ? `<label class="f" style="margin-top:0">Commentaires</label><textarea class="in" data-x="comments">${esc(m.comments || '')}</textarea>
        <label class="f">Revue mensuelle de performance H&amp;S applicable ?</label>${yn('perfReview', m.perfReview)}`
      : `<div class="kv kv-long"><span>Commentaires</span><b>${esc(m.comments || '') || '<span class="muted">—</span>'}</b></div><div class="kv"><span>Revue mensuelle H&amp;S</span>${yn('perfReview', m.perfReview)}</div>`}
      <label class="f">Pièces jointes</label>${edit ? `<label class="btn block">${ic('camera')} Ajouter une photo ou un scan<input type="file" accept="image/*" class="hidden-input" id="m-photo" multiple></label>` : ''}<div class="thumbs" id="m-thumbs"></div>
    </div>
    ${(m.log || []).length ? `<div class="section-head"><span>Historique</span></div><div class="card"><ol class="history">${[...m.log].reverse().map(h => `<li class="${h.what === 'validate' ? 'h-approve' : h.what === 'return' ? 'h-refuse' : ''}"><span><b>${{ submit: 'Envoyé pour validation', validate: 'Validé', return: 'Renvoyé', reopen: 'Rouvert' }[h.what] || h.what}</b> <span class="muted">par ${esc(personFull(h.by, h.byName || '—'))}</span>${h.note ? `<q>${esc(h.note)}</q>` : ''}</span><small>${dtFR(h.at)}</small></li>`).join('')}</ol></div>` : ''}
    ${mine && m.status !== 'validated' || cloud.isAdmin() ? `<button class="btn danger block" id="m-del" style="margin-top:16px">${ic('trash')} Supprimer</button>` : ''}`;
  // boutons du circuit : envoyer / valider / renvoyer
  const flow = [];
  if (teamOn() && mine && ['draft', 'returned'].includes(m.status)) flow.push(`<button class="btn primary big block" id="m-send">${ic('check', 18)} Envoyer pour validation</button>`);
  if (canValidate(m)) flow.push(`<div class="flow-2"><button class="btn danger" id="m-ret">Renvoyer</button><button class="btn primary" id="m-ok">${ic('check', 18)} Valider</button></div>`);
  if (cloud.isAdmin() && m.status === 'validated') flow.push(`<button class="btn block" id="m-reopen">Rouvrir pour correction</button>`);
  $('#m-flow').innerHTML = flow.join('');
  for (const id of ['m-per', 'm-site', 'm-more']) bindFields($('#' + id), m, fl => fl ? save.flush() : save());
  $('#m-thumbs').innerHTML = await thumbsHTML(m.photos);
  const totals = () => { $('#m-th').textContent = nf(metHours(m)); $('#m-tp').textContent = nf(metPeople(m)); };
  view.addEventListener('input', e => { const t = e.target.closest('[data-mh]'); if (!t) return; m.hours ||= {}; (m.hours[t.dataset.mh] ||= {})[t.dataset.f] = t.value === '' ? null : Math.max(0, +t.value); totals(); save(); });
  $('#m-y')?.addEventListener('change', e => { m.year = +e.target.value; save.flush(); setTop({ title: metLabel(m), sub: 'Indicateurs HSE', back: '#/metrics' }); });
  $('#m-m')?.addEventListener('change', e => { m.month = +e.target.value; save.flush(); setTop({ title: metLabel(m), sub: 'Indicateurs HSE', back: '#/metrics' }); });
  $('#m-photo')?.addEventListener('change', async e => { toast('Compression…'); m.photos = [...(m.photos || []), ...await addPhotos(e.target.files)]; save.flush(); $('#m-thumbs').innerHTML = await thumbsHTML(m.photos); e.target.value = ''; });
  view.addEventListener('click', async e => {
    const sc = e.target.closest('[data-s]');
    if (sc && edit) { m.scope = sc.dataset.s; save.flush(); render(); return; }
    const ph = e.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, !edit ? null : async () => { m.photos = m.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); $('#m-thumbs').innerHTML = await thumbsHTML(m.photos); }, !edit ? null : async nid => { const old = ph.dataset.photo; m.photos = m.photos.map(p => p === old ? nid : p); save.flush(); db.deleteBlob(old).catch(() => {}); $('#m-thumbs').innerHTML = await thumbsHTML(m.photos); });
    if (e.target.closest('#m-send')) {
      save.flush();
      if (!m.year || !m.month || !m.country || (m.scope === 'office' && !m.office)) { toast('Complétez la période, le pays et le bureau'); return; }
      if (m.active !== false && !metHours(m)) { toast('Indiquez les heures travaillées (ou « Non » pour les activités)'); return; }
      personSheet({ title: 'Qui valide ?', hint: 'Choisissez la personne qui valide les metrics de ce mois.', current: m.validator, noneLabel: 'Les administrateurs', above: m.owner,
        onPick: async v => { await metGo(m, 'submit', { validator: v }); toast('Envoyé pour validation'); render(); } });
    }
    if (e.target.closest('#m-ok')) { await metGo(m, 'validate'); toast('Indicateurs validés'); render(); }
    if (e.target.closest('#m-reopen')) { await metGo(m, 'reopen'); toast('Déclaration rouverte'); render(); }
    if (e.target.closest('#m-ret')) {
      openSheet(`<h3>Renvoyer pour correction</h3><p class="muted">${esc(personFull(m.owner, m.reporterName || 'Le déclarant'))} verra votre commentaire dans l’app.</p>
        <textarea class="in" id="mr-n" rows="3" placeholder="Ce qu’il faut corriger"></textarea>
        <div style="display:grid;gap:10px;margin-top:12px"><button class="btn danger block" id="mr-ok">Renvoyer</button><button class="btn block" data-close>Annuler</button></div>`,
      (el, close) => { el.querySelector('#mr-ok').onclick = async () => { const note = el.querySelector('#mr-n').value.trim(); if (!note) { toast('Ajoutez un commentaire'); return; } close(); await metGo(m, 'return', { note }); toast('Renvoyé avec votre commentaire'); render(); }; });
    }
    if (e.target.closest('#m-del') && await confirmBox('Supprimer cette déclaration ?', '', 'Supprimer')) { await db.remove('metrics', m.id); location.replace('#/metrics'); }
  });
}
async function vMetrics() {
  setTop({ title: 'Indicateurs HSE', sub: PROJECT?.name || '' });
  await loadDir();
  const all = (await pAll('metrics')).filter(m => !m.deleted).sort((a, b) => (b.year - a.year) || (b.month - a.month));
  const y = new Date().getFullYear(), ofYear = all.filter(m => +m.year === y), last = all[0];
  const toValidate = all.filter(canValidate).length;
  view.innerHTML = `<button class="btn primary big mod-new" id="m-new">${ic('plus')} Nouvelle déclaration mensuelle</button>
    <div class="glance ev-glance"><a><b>${nf(ofYear.reduce((s, m) => s + metHours(m), 0))}</b><span>Heures ${y}</span></a><a><b>${last ? nf(metPeople(last)) : '—'}</b><span>Personnes · ${last ? esc(MONTHS[last.month - 1].toLowerCase()) : 'dernier mois'}</span></a><a class="${toValidate ? 'is-late' : ''}"><b>${toValidate}</b><span>À valider</span></a></div>
    ${ltBar('met')}<div id="mbody"></div>`;
  const drawM = () => { const list = lt('met', all, m => `${m.year}-${String(m.month).padStart(2, '0')}-15`, m => [metRef(m), metLabel(m), m.office, personFull(m.reporter || m.owner, m.reporterName || '')].join(' '));
    $('#mbody').innerHTML = `<div class="inc-cards">${list.map(m => { const S = MET_ST[m.status] || MET_ST.draft; return `<a class="card link inc-card" href="#/metric/${m.id}" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-1)">
      <div class="row" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span><span class="grow"></span><span class="muted small">${metRef(m)}</span></div>
      <div class="act-title">${esc(metLabel(m))}${m.scope === 'office' ? ' · ' + esc(m.office || 'Bureau') : ''}</div>
      <div class="muted small act-meta"><span class="ellip">${m.active === false ? 'Pas d’activité' : `${nf(metHours(m))} h · ${nf(metPeople(m))} personnes`} · par ${esc(personFull(m.reporter || m.owner, m.reporterName || '—'))}</span></div></a>`; }).join('') || (all.length ? '<div class="empty">Aucune déclaration pour ce filtre.</div>' : emptyBig('met'))}</div>
    ${list.length ? `<div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Metric ID</th><th>Déclaré par</th><th>Date</th><th>Projet / bureau</th><th>Pays</th><th>Étape</th><th>Mois</th><th>Année</th><th>Validateur</th>${MET_CATS.map(([, l]) => `<th>${esc(l)} · heures</th><th>${esc(l)} · personnes</th>`).join('')}<th>Total heures</th></tr></thead><tbody>
      ${list.map(m => { const S = MET_ST[m.status] || MET_ST.draft; return `<tr data-href="#/metric/${m.id}"><td><a href="#/metric/${m.id}">${metRef(m)}</a></td><td>${esc(personFull(m.reporter || m.owner, m.reporterName || '—'))}</td><td>${m.log?.[0] ? dtFR(m.log[0].at) : '—'}</td><td>${esc(m.scope === 'office' ? m.office || 'Bureau' : PROJECT?.name || '')}</td><td>${esc(m.country || '')}</td>
        <td><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span></td><td>${String(m.month).padStart(2, '0')}</td><td>${m.year}</td><td>${esc(m.validation ? personFull(m.validation.by, m.validation.byName) : m.validator ? personFull(m.validator, '—') : 'Admins')}</td>
        ${MET_CATS.map(([k]) => `<td class="num">${m.hours?.[k]?.h != null ? nf(m.hours[k].h) : ''}</td><td class="num">${m.hours?.[k]?.n != null ? nf(m.hours[k].n) : ''}</td>`).join('')}<td class="num"><b>${nf(metHours(m))}</b></td></tr>`; }).join('')}</tbody></table></div>` : ''}`;
    view.querySelectorAll('tr[data-href]').forEach(r => r.onclick = ev => { if (!ev.target.closest('a')) location.hash = r.dataset.href; }); };
  drawM(); ltBind('met', drawM, 'Indicateurs HSE');
  $('#m-new').onclick = () => newMetric();
}
async function homeMetrics() {
  if (!teamOn()) return '';
  const u = cloud.uid(), all = (await pAll('metrics')).filter(m => !m.deleted);
  const items = [...all.filter(canValidate).map(m => ({ href: '#/metric/' + m.id, t: `Indicateurs ${metLabel(m)} à valider`, s: `${nf(metHours(m))} h · par ${personFull(m.owner, m.reporterName || '—')}`, c: '#F5B400', icon: 'chart' })),
    ...all.filter(m => m.owner === u && m.status === 'returned').map(m => ({ href: '#/metric/' + m.id, t: `Indicateurs ${metLabel(m)} renvoyés`, s: m.returned?.note || '', c: '#C62828', icon: 'x', bad: true }))];
  if (!items.length) return '';
  return `<div class="section-head"><span>Indicateurs HSE</span><a class="small" href="#/metrics">Tout voir</a></div>
    <div class="inc-alerts">${items.slice(0, 4).map(x => `<a class="inc-alert" href="${x.href}"><span class="ia-ic" style="background:color-mix(in srgb, ${x.c} 14%, var(--surface));color:${x.c}">${ic(x.icon, 20)}</span><span class="grow"><b class="ellip">${esc(x.t)}</b><small class="ellip" style="${x.bad ? 'color:var(--danger)' : ''}">${esc(x.s)}</small></span>${ic('chevron', 18)}</a>`).join('')}</div>`;
}

// ---------- Lieu commun à tous les modules : plan + zones prédéfinies (toucher une zone = la choisir) ----------
const planZonesOf = plan => (plan?.zones || []).filter(z => z.name && z.pts?.length > 2);
/** HTML du bloc « Lieu » : zone (choix sur le plan ou dans la liste), plan avec les zones, épingle */
function placeHTML(key, rec, plan, { edit = true, req = false, ph = 'ex. B3, niveau +1', h = 34 } = {}) {
  const zones = planZonesOf(plan).sort((a, b) => natural(a.name, b.name));
  return `${edit ? `<label class="f" style="margin-top:0" for="${key}-zone">Zone${req ? ' <span class="req">*</span>' : ''}</label><input class="in" id="${key}-zone" value="${esc(rec.zone || '')}" autocomplete="off" placeholder="${esc(zones.length ? 'Touchez une zone ci-dessous ou sur le plan' : ph)}">`
      : `<div class="kv"><span>Zone</span><b>${esc(rec.zone || '—')}</b></div>`}
    ${edit && zones.length ? `<div id="${key}-zpick" class="zpick"></div><div class="zq" id="${key}-zq">${zones.map(z => `<button type="button" class="${z.name === rec.zone ? 'on' : ''}" data-zq="${esc(z.id)}" data-zsec="${esc(z.sector || '')}">${esc(z.name)}</button>`).join('')}</div>` : ''}
    ${plan ? `<div id="${key}-plan" class="pv plan-box" style="height:${h}vh;margin-top:12px"></div>
      ${edit ? `<p class="muted small place-hint">${zones.length ? 'Touchez une zone du plan : elle est choisie et l’épingle se place à l’endroit touché.' : 'Touchez le plan pour placer l’épingle.'}${!zones.length && cloud.isAdmin() ? ` <a href="#/plan/${plan.id}/zones">Tracer les zones de ce plan</a>` : ''}</p>` : ''}` : ''}`;
}
/** Branche le bloc « Lieu » : zones du plan affichées, zone choisie mise en évidence, épingle */
async function bindPlace(key, rec, plan, { edit = true, color = '#0B2D5B', label = '', onChange } = {}) {
  const input = $('#' + key + '-zone');
  const zones = planZonesOf(plan);
  let pv = null;
  const areas = () => zones.map(z => z.name === rec.zone ? { id: z.id, pts: z.pts, kind: 'sel', tap: true, label: z.name } : { id: z.id, pts: z.pts, kind: 'zone', label: z.name });
  const pins = () => rec.pin && (!rec.planId || rec.planId === plan?.id) ? [{ id: key, ...rec.pin, color, label }] : [];
  const sync = () => { if (input && input.value !== (rec.zone || '')) input.value = rec.zone || ''; $('#' + key + '-zq')?.querySelectorAll('[data-zq]').forEach(b => b.classList.toggle('on', b.textContent === rec.zone)); pv?.setAreas(areas()); pv?.setPins(pins()); };
  const RK = 'zrec:' + (plan?.id || ''), recent = () => { try { return JSON.parse(localStorage.getItem(RK) || '[]'); } catch { return []; } };
  const remember = name => { try { localStorage.setItem(RK, JSON.stringify([name, ...recent().filter(x => x !== name)].slice(0, 4))); } catch { /* stockage indisponible */ } };
  const pick = (z, pt, focus) => { rec.zone = z.name; rec.planId = plan.id; rec.pin = pt || centroid(z.pts); remember(z.name); sync(); onChange?.(true); navigator.vibrate?.(15); if (focus) pv?.focusArea(z.pts); };
  // secteurs (si l'admin en a défini) : on choisit le secteur, puis la zone ; les dernières zones utilisées en tête
  const sectors = [...new Set(zones.map(z => z.sector).filter(Boolean))];
  let secSel = zones.find(z => z.name === rec.zone)?.sector || '';
  const drawPick = () => {
    const box = $('#' + key + '-zpick'), chips = $('#' + key + '-zq'); if (!box || !chips) return;
    const rec4 = recent().map(nm => zones.find(z => z.name === nm)).filter(Boolean);
    box.innerHTML = (rec4.length ? `<div class="zp-l">Dernières zones</div><div class="zq zq-rec">${rec4.map(z => `<button type="button" class="${z.name === rec.zone ? 'on' : ''}" data-zq="${esc(z.id)}">${esc(z.name)}</button>`).join('')}</div>` : '')
      + (sectors.length ? `<div class="zp-l">Secteur</div><div class="zq zq-sec">${sectors.map(q => `<button type="button" class="${q === secSel ? 'on' : ''}" data-zs="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : '');
    chips.hidden = !!sectors.length && !secSel;
    chips.querySelectorAll('[data-zq]').forEach(b => { b.hidden = !!sectors.length && b.dataset.zsec !== secSel; });
  };
  if (input && edit) {
    zonePicker(input, plan);
    input.addEventListener('input', () => { rec.zone = input.value; onChange?.(false); const z = zones.find(x => x.name === rec.zone); pv?.setAreas(areas()); if (z) $('#' + key + '-zq')?.querySelectorAll('[data-zq]').forEach(b => b.classList.toggle('on', b.dataset.zq === z.id)); });
    input.addEventListener('change', () => { rec.zone = input.value.trim(); onChange?.(true); sync(); });
  }
  const zClick = e => {
    const s2 = e.target.closest('[data-zs]');
    if (s2) { secSel = secSel === s2.dataset.zs ? '' : s2.dataset.zs; drawPick(); const pts = zones.filter(z => z.sector === secSel).flatMap(z => z.pts); if (pts.length) pv?.focusArea(pts); return; }
    const b = e.target.closest('[data-zq]'); if (!b) return; const z = zones.find(x => x.id === b.dataset.zq); if (z) { secSel = z.sector || secSel; pick(z, null, true); drawPick(); }
  };
  $('#' + key + '-zq')?.addEventListener('click', zClick); $('#' + key + '-zpick')?.addEventListener('click', zClick);
  drawPick();
  if (plan && $('#' + key + '-plan')) {
    const sel = zones.find(z => z.name === rec.zone);
    pv = createPlanViewer($('#' + key + '-plan'), { imageURL: await db.blobURL(plan.blobId), pins: pins(), areas: areas(), focus: rec.pin || (sel ? centroid(sel.pts) : null),
      ...(edit ? { onZoneTap: (a, x, y) => { const z = zones.find(q => q.id === a.id); if (z) pick(z, { x, y }); }, onTap: (x, y) => { rec.pin = { x, y }; rec.planId = plan.id; sync(); onChange?.(true); } } : {}) });
    if (sel && !rec.pin) setTimeout(() => pv.focusArea(sel.pts), 150);
    onCleanup(() => pv.destroy());
  }
  return pv;
}

// ---------- Knowledge base (modèle Oasis : nom, catégorie, ordre, « à lire et confirmer », restriction par projet, contenu) ----------
const KB_CATS = ['Definition', 'Guidance note'];
const KB_ST = { draft: { fr: 'Brouillon', c: '#9AA6B8', fg: '#fff' }, published: { fr: 'Relecture terminée', c: '#2E7D32', fg: '#fff' } };
const kbAcked = a => (a.acks || []).some(x => x.by === cloud.uid());
const kbToRead = a => teamOn() && a.status === 'published' && a.ack && !kbAcked(a);
async function kbAll() {
  return (await db.all('articles')).filter(a => !a.deleted && (!a.restrict || (a.projects || []).includes(PROJECT?.id)) && (a.status === 'published' || cloud.isAdmin() || !cloud.enabled || a.owner === cloud.uid()))
    .sort((a, b) => (+a.sortOrder || 0) - (+b.sortOrder || 0) || natural(a.name || '', b.name || ''));
}
/** Mise en forme simple et sûre (le texte est échappé) : **gras**, _italique_, # titre, - liste, | tableau |, [lien](https://…) */
function kbFormat(src) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)_(.+?)_(?=\s|$|[.,;:!?])/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|\s)(https:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  const out = []; let list = null, table = null, para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } if (list) { out.push(`<ul>${list.map(l => `<li>${inline(l)}</li>`).join('')}</ul>`); list = null; }
    if (table) { const rows = table.filter(r => !/^\|?\s*:?-{2,}/.test(r)).map(r => r.replace(/^\||\|$/g, '').split('|').map(c => c.trim())); out.push(`<div class="kb-tbl"><table>${rows.map((r, i) => `<tr>${r.map(c => i ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`).join('')}</tr>`).join('')}</table></div>`); table = null; } };
  for (const raw of String(src || '').split('\n')) {
    const l = raw.trimEnd();
    if (!l.trim()) { flush(); continue; }
    if (/^#{1,3}\s/.test(l)) { flush(); out.push(`<h3>${inline(l.replace(/^#+\s/, ''))}</h3>`); continue; }
    if (/^\s*[-•]\s/.test(l)) { if (para.length || table) flush(); (list ||= []).push(l.replace(/^\s*[-•]\s/, '')); continue; }
    if (/^\s*\|/.test(l)) { if (para.length || list) flush(); (table ||= []).push(l.trim()); continue; }
    if (list || table) flush();
    para.push(l);
  }
  flush();
  return out.join('');
}
async function newArticle() {
  const a = await db.put('articles', { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, name: '', category: KB_CATS[0], sortOrder: 0, ack: false, restrict: false, projects: [], body: '', status: 'draft', acks: [], createdAt: new Date().toISOString() });
  kbEdit.id = a.id; location.hash = '#/kb/' + a.id;
}
const kbEdit = { id: null };
async function vArticle(id) {
  const a = await db.get('articles', id);
  if (!a || a.deleted) return vNotFound();
  await loadDir();
  const admin = !cloud.enabled || cloud.isAdmin(), editing = admin && kbEdit.id === id;
  const S = KB_ST[a.status] || KB_ST.draft;
  setTop({ title: a.name || 'Nouvel article', sub: a.category || 'Base documentaire', back: '#/kb' });
  const save = debounce(() => db.put('articles', a), 300);
  onCleanup(() => save.flush());
  const cats = [...new Set([...KB_CATS, ...(await db.all('articles')).map(x => x.category).filter(Boolean)])];
  const projects = (await db.all('projects')).filter(p => !p.deleted && !p.archived);
  if (!editing) {
    const acked = (a.acks || []).find(x => x.by === cloud.uid());
    view.innerHTML = `<article class="card kb-art">
        <div class="row wrap" style="gap:8px"><span class="stage-chip draft">${esc(a.category || '—')}</span>${a.status !== 'published' ? `<span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span>` : ''}${a.ack ? '<span class="stage-chip" style="--sc:#1565C0;--sf:#fff">À lire et confirmer</span>' : ''}</div>
        <h2>${esc(a.name || 'Sans titre')}</h2>
        <div class="kb-body">${kbFormat(a.body) || '<p class="muted">Pas encore de contenu.</p>'}</div>
        <p class="muted small" style="margin:14px 0 0">${a.restrict ? 'Projets : ' + esc((a.projects || []).map(pid => projects.find(p => p.id === pid)?.name || '').filter(Boolean).join(', ') || '—') + ' · ' : ''}créé le ${dateFR((a.createdAt || '').slice(0, 10))}</p>
      </article>
      ${a.ack && teamOn() && a.status === 'published' ? (acked ? `<p class="kb-ok">${ic('check', 18)} Lu et compris le ${dateFR(acked.at.slice(0, 10))}</p>` : `<button class="btn primary big block" id="k-ack">${ic('check', 18)} J’ai lu et compris</button>`) : ''}
      ${admin && a.ack ? `<div class="section-head"><span>Lu et confirmé par</span><span class="muted small">${(a.acks || []).length}</span></div>
        <div class="card">${(a.acks || []).length ? `<ol class="history">${[...a.acks].reverse().map(x => `<li class="h-approve"><span><b>${esc(personFull(x.by, x.byName || '—'))}</b></span><small>${dtFR(x.at)}</small></li>`).join('')}</ol>` : '<p class="muted small" style="margin:0">Personne pour l’instant.</p>'}</div>` : ''}
      ${admin ? `<button class="btn block" id="k-edit" style="margin-top:12px">${ic('edit')} Modifier</button>` : ''}`;
    $('#k-ack')?.addEventListener('click', async () => { a.acks = [...(a.acks || []), { by: cloud.uid(), byName: cloud.myName(), at: new Date().toISOString() }]; await db.put('articles', a); toast('Lecture confirmée'); render(); });
    $('#k-edit')?.addEventListener('click', () => { kbEdit.id = id; render(); });
    return;
  }
  const tools = [['b', 'Gras', '**', '**'], ['h', 'Titre', '\n# ', ''], ['l', 'Liste', '\n- ', ''], ['a', 'Lien', '[', '](https://)'], ['t', 'Tableau', '\n| Colonne 1 | Colonne 2 |\n|---|---|\n| ', ' |  |\n']];
  view.innerHTML = `<div class="card inc-head" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span><span class="grow"></span><span class="muted small">créé le ${dateFR((a.createdAt || '').slice(0, 10))}</span></div>
      <div class="flow-btns"><div class="flow-2"><button class="btn" id="k-view">Aperçu</button>${a.status === 'published' ? '<button class="btn" id="k-draft">Repasser en brouillon</button>' : `<button class="btn primary" id="k-pub">${ic('check', 18)} Publier</button>`}</div></div>
    </div>
    <div class="card" id="k-f">
      <label class="f" style="margin-top:0">Nom <span class="req">*</span></label><input class="in" data-x="name" value="${esc(a.name || '')}" placeholder="ex. Definition-Near miss" autocomplete="off">
      <label class="f">Catégorie <span class="req">*</span></label><input class="in" data-x="category" list="k-cats" value="${esc(a.category || '')}" autocomplete="off"><datalist id="k-cats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <label class="f">Ordre d’affichage</label><input class="in" type="number" data-x="sortOrder" value="${esc(a.sortOrder ?? 0)}" inputmode="numeric">
      <label class="f">À lire et confirmer par chacun ?</label><div class="seg yn" data-xyn="ack"><button type="button" data-v="1" class="${a.ack ? 'on' : ''}">Oui</button><button type="button" data-v="0" class="${!a.ack ? 'on' : ''}">Non</button></div>
      <label class="f">Projets</label><label class="check-row"><input type="checkbox" id="k-restrict" ${a.restrict ? 'checked' : ''}> Réserver à certains projets</label>
      <div class="chips-wrap" id="k-projs" ${a.restrict ? '' : 'hidden'}>${projects.map(p => `<button type="button" class="pchip ${(a.projects || []).includes(p.id) ? 'on' : ''}" data-kp="${p.id}">${esc(p.name)}</button>`).join('')}</div>
      <label class="f">Contenu <span class="req">*</span></label>
      <div class="kb-tools">${tools.map(([k, l]) => `<button type="button" class="btn sm" data-kt="${k}">${l}</button>`).join('')}</div>
      <textarea class="in kb-src" data-x="body" id="k-body" rows="12" placeholder="Écrivez le texte. **gras**, # titre, - liste, [lien](https://…)">${esc(a.body || '')}</textarea>
    </div>
    <button class="btn danger block" id="k-del" style="margin-top:16px">${ic('trash')} Supprimer l’article</button>`;
  bindFields($('#k-f'), a, fl => fl ? save.flush() : save());
  $('#k-restrict').onchange = e => { a.restrict = e.target.checked; $('#k-projs').hidden = !a.restrict; if (a.restrict && !(a.projects || []).length && PROJECT) { a.projects = [PROJECT.id]; render(); } save.flush(); };
  view.addEventListener('click', async e => {
    const kp = e.target.closest('[data-kp]');
    if (kp) { const s2 = new Set(a.projects || []); s2.has(kp.dataset.kp) ? s2.delete(kp.dataset.kp) : s2.add(kp.dataset.kp); a.projects = [...s2]; kp.classList.toggle('on'); save.flush(); return; }
    const kt = e.target.closest('[data-kt]');
    if (kt) { const [, , pre, post] = tools.find(t => t[0] === kt.dataset.kt), ta = $('#k-body'), s0 = ta.selectionStart, s1 = ta.selectionEnd;
      ta.setRangeText(pre + ta.value.slice(s0, s1) + post, s0, s1, 'end'); ta.focus(); a.body = ta.value; save(); return; }
    if (e.target.closest('#k-view')) { save.flush(); kbEdit.id = null; render(); }
    if (e.target.closest('#k-pub')) { save.flush(); if (!a.name?.trim() || !a.category?.trim() || !a.body?.trim()) { toast('Complétez le nom, la catégorie et le contenu'); return; } a.status = 'published'; a.publishedAt = new Date().toISOString(); await db.put('articles', a); kbEdit.id = null; toast('Article publié'); render(); }
    if (e.target.closest('#k-draft')) { a.status = 'draft'; await db.put('articles', a); render(); }
    if (e.target.closest('#k-del') && await confirmBox('Supprimer cet article ?', '', 'Supprimer')) { await db.remove('articles', a.id); location.replace('#/kb'); }
  });
}
const kbF = { cat: '', q: '' };
async function vKb() {
  setTop({ title: 'Base documentaire', sub: 'Définitions, notes et procédures' });
  await loadDir();
  const all = await kbAll(), admin = !cloud.enabled || cloud.isAdmin();
  const cats = [...new Set(all.map(a => a.category || 'Autre'))].sort();
  const toRead = all.filter(kbToRead).length;
  const draw = () => {
    const q = kbF.q.trim().toLowerCase();
    const list = all.filter(a => (!kbF.cat || (a.category || 'Autre') === kbF.cat) && (!q || (a.name || '').toLowerCase().includes(q) || (a.body || '').toLowerCase().includes(q)));
    view.querySelectorAll('[data-kc]').forEach(b => b.classList.toggle('on', b.dataset.kc === kbF.cat));
    if (!list.length) { $('#kbody').innerHTML = all.length ? '<div class="empty">Aucun article ne correspond.</div>' : emptyBig('kb'); return; }
    $('#kbody').innerHTML = `<div class="inc-cards">${list.map(a => `<a class="card link kb-card" href="#/kb/${a.id}"><span class="grow"><b>${esc(a.name || 'Sans titre')}</b><small class="muted">${esc(a.category || '')}${a.status !== 'published' ? ' · Brouillon' : ''}</small></span>${kbToRead(a) ? '<span class="kb-new">À lire</span>' : ''}${ic('chevron', 18)}</a>`).join('') || '<div class="empty">Aucun article.</div>'}</div>
      ${list.length ? `<div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Nom</th><th>Workflow</th><th>Catégorie</th><th>Projets</th><th>Créé le</th><th>À lire et confirmer</th>${admin ? '<th>Lu par</th>' : ''}</tr></thead><tbody>
        ${list.map(a => `<tr data-href="#/kb/${a.id}"><td><a href="#/kb/${a.id}">${esc(a.name || 'Sans titre')}</a></td><td>${(KB_ST[a.status] || KB_ST.draft).fr}</td><td>${esc(a.category || '')}</td><td>${a.restrict ? (a.projects || []).length + ' projet(s)' : 'Tous'}</td><td>${a.createdAt ? dtFR(a.createdAt) : ''}</td><td>${a.ack ? (kbToRead(a) ? '<span class="kb-new">À lire</span>' : 'Oui') : '—'}</td>${admin ? `<td class="num">${a.ack ? (a.acks || []).length : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : ''}`;
    view.querySelectorAll('tr[data-href]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = r.dataset.href; });
  };
  view.innerHTML = `${admin ? `<button class="btn primary big mod-new" id="k-new">${ic('plus')} Ajouter un article</button>` : ''}
    <input class="in" type="search" id="k-q" placeholder="Rechercher un titre ou un mot…" value="${esc(kbF.q)}" autocomplete="off" style="margin-bottom:12px">
    <div class="kb-blocks" ${all.length ? '' : 'hidden'}><button type="button" data-kc="" class="${!kbF.cat ? 'on' : ''}"><b>${all.length}</b><span>Tout</span></button>${cats.map(c => `<button type="button" data-kc="${esc(c)}" class="${kbF.cat === c ? 'on' : ''}"><b>${all.filter(a => (a.category || 'Autre') === c).length}</b><span>${esc(c)}</span></button>`).join('')}${toRead ? `<button type="button" class="kb-toread" data-kc="__read"><b>${toRead}</b><span>À lire</span></button>` : ''}</div>
    <div id="kbody"></div>`;
  draw();
  $('#k-new')?.addEventListener('click', () => newArticle());
  $('#k-q').addEventListener('input', e => { kbF.q = e.target.value; draw(); });
  view.querySelectorAll('[data-kc]').forEach(b => b.onclick = () => {
    if (b.dataset.kc === '__read') { const first = all.find(kbToRead); if (first) location.hash = '#/kb/' + first.id; return; }
    kbF.cat = kbF.cat === b.dataset.kc ? '' : b.dataset.kc; draw();
  });
}
async function homeKb() {
  if (!teamOn()) return '';
  const list = (await kbAll()).filter(kbToRead);
  if (!list.length) return '';
  return `<div class="section-head"><span>À lire</span><a class="small" href="#/kb">Base documentaire</a></div>
    <div class="inc-alerts">${list.slice(0, 3).map(a => `<a class="inc-alert" href="#/kb/${a.id}"><span class="ia-ic" style="background:color-mix(in srgb, #1565C0 14%, var(--surface));color:#1565C0">${ic('file', 20)}</span><span class="grow"><b class="ellip">${esc(a.name)}</b><small class="ellip">${esc(a.category || '')} · à lire et confirmer</small></span>${ic('chevron', 18)}</a>`).join('')}</div>`;
}

const EQ_REQ = { ii: ['Internal inspection', 6], ei: ['External inspection', 12], ic: ['Internal calibration', 12], ec: ['External calibration', 12],
  sect: ['Visite SECT (12 mois)', 12], sect3: ['Contrôle SECT des organes (3 mois)', 3], scaf: ['Inspection échafaudage (7 jours)', 0, 7] };
const EQ_OLD = { extinguisher: ['emergency', 'Fire extinguisher'], firstaid: ['emergency', 'First aid material'], aed: ['emergency', 'AED'], eyewash: ['emergency', 'Eyewash station'], spill: ['emergency', 'Spill kit'], blanket: ['emergency', 'Fire blanket'], stretcher: ['emergency', 'Stretcher and related lifting accessories'], harness: ['ppe', 'Fall arrest harness'], gas: ['monitoring', 'Collective gas monitoring device'], lifting: ['plant', ''], ladder: ['plant', ''], other: ['other', ''] };
// v4.62 : un profil par type d'équipement (de la visseuse au Manitou) — règles du Code du bien-être livre IV et du RGPT art. 280-281
const EQ_MOBILE = ['Excavator', 'Wheel loader', 'Dumper', 'Telehandler', 'Forklift', 'Mobile elevating work platform', 'Roller'];
const EQ_TOOL = ['Power tool', 'Cordless tool', 'Angle grinder', 'Cut-off saw'];
const eqProfile = e => e.cat === 'lifting' ? 'lift' : e.cat === 'accessory' ? 'acc'
  : e.cat === 'plant' ? (EQ_MOBILE.includes(e.sub) ? 'mobile' : EQ_TOOL.includes(e.sub) ? 'tool' : e.sub === 'Hand tool' ? 'hand' : 'machine')
  : e.cat === 'height' ? (['Scaffold', 'Mobile scaffold tower'].includes(e.sub) ? 'scaffold' : e.sub === 'Rope access kit' ? 'rope' : 'ladder')
  : e.cat === 'ppe' ? 'ppe' : e.cat === 'monitoring' ? 'measure' : 'basic';
const EQ_DOCS = { ce: 'Déclaration CE de conformité', manual: 'Notice d’utilisation en FR ou NL', sectPv: 'PV SECT de mise en service avec la charge maximale', report: 'Dernier rapport de contrôle (machine louée ou d’occasion)',
  cert: 'Certificat du fabricant avec la CMU', calc: 'Note de calcul de résistance et de stabilité', plan: 'Plan de montage', notice: 'Notice d’utilisation de l’échafaudeur', en131: 'Marquage EN 131', en: 'Marquage CE et norme EN de l’EPI' };
const EQ_CK_BASE = ['Aucun dommage visible', 'Arrêt et arrêt d’urgence fonctionnent', 'Protecteurs en place', 'Avertissements et signalisation présents', 'Coupure des énergies identifiable'];
const EQ_LAW_BASE = ['Les 3 feux verts : commande, livraison, mise en service.', 'Utilisation réservée aux personnes désignées et notice compréhensible.', 'Vérifications consignées, preuve du dernier contrôle avec l’équipement.'];
const EQ_PROF = {
  mobile: { l: 'Engin mobile automoteur', reqs: ['ii', 'ei'], lock: [], docs: ['ce', 'manual', 'report'], operator: true,
    checks: [...EQ_CK_BASE, 'Structure anti-renversement et ceinture', 'Freins et frein de secours', 'Rétroviseurs ou caméras : visibilité suffisante', 'Éclairage de travail', 'Avertisseur de recul et gyrophare', 'Extincteur à bord', 'Clé ou système contre la mise en marche non autorisée'],
    law: ['Conduite réservée aux personnes formées.', 'Règles de circulation et piétons hors de la zone.', 'Moteur thermique seulement si l’air reste sain.'] },
  lift: { l: 'Appareil de levage', reqs: ['sect', 'sect3'], lock: ['sect', 'sect3'], docs: ['ce', 'manual', 'sectPv'], operator: true,
    checks: [...EQ_CK_BASE, 'Plaque de charge et abaques visibles', 'Limiteur de charge et fins de course testés', 'Crochet avec linguet de sécurité', 'Stabilisateurs et calage adaptés au sol'],
    law: ['Contrôle SECT avant mise en service, après transformation, puis tous les 12 mois.', 'Câbles, chaînes, crochets, freins et limiteurs : au moins tous les 3 mois.', 'Signaleur si le grutier ne voit pas toute la trajectoire, arrêt si la météo se dégrade.', 'Zones d’action qui se croisent : mesures anti-collision.'] },
  acc: { l: 'Accessoire de levage', reqs: ['sect3'], lock: ['sect3'], docs: ['cert'],
    checks: ['Marquage CMU lisible', 'Pas de fil cassé, maillon déformé, coupure ou usure', 'Linguet du crochet présent et fonctionnel'],
    law: ['Marquage des caractéristiques, choix selon la charge et l’élingage.', 'Rangement qui évite toute détérioration.', 'Contrôle au moins tous les 3 mois, nouvel essai après réparation par soudure.'] },
  machine: { l: 'Machine', reqs: ['ii'], lock: [], docs: ['ce', 'manual'], checks: EQ_CK_BASE, law: [] },
  tool: { l: 'Outillage électroportatif', reqs: ['ii'], lock: [], docs: ['ce', 'manual'],
    checks: ['Marquage CE présent', 'Câble, prise ou batterie en bon état', 'Carter et protections en place', 'Interrupteur fonctionne'],
    law: ['Marquage CE : les feux 2 et 3 ne portent que sur ce que le marquage ne couvre pas.'] },
  measure: { l: 'Appareil de mesure', gated: false, reqs: ['ec'], lock: ['ec'], docs: [], checks: [], law: ['Appareil de mesure : étalonné ou vérifié, preuve conservée.', 'Rangé et entretenu selon la notice du fabricant.'] },
  hand: { l: 'Outillage à main', gated: false, reqs: [], lock: [], docs: [], checks: ['Outil en bon état (manche, tête, lame)'], law: ['Équipement adapté au travail à réaliser.'] },
  scaffold: { l: 'Échafaudage', reqs: ['scaf'], lock: [], docs: ['manual', 'calc', 'plan', 'notice'],
    checks: ['Appuis sur un sol résistant', 'Ancrages ou amarrages en place', 'Garde-corps, lisse intermédiaire et plinthes', 'Planchers complets et fixés', 'Pas de vide dangereux côté façade', 'Accès sûr entre les niveaux', 'Étiquette de réception posée'],
    law: ['Personne compétente désignée ; note de calcul, plan de montage et notice.', 'Parties pas prêtes signalées et fermées.', 'Seuls des travailleurs formés montent ou y travaillent.'] },
  ladder: { l: 'Échelle ou escabeau', reqs: ['ii'], lock: [], docs: ['en131'],
    checks: ['Patins antidérapants', 'Montants et échelons intacts', 'Système anti-écartement (escabeau)'],
    law: ['Seulement si le risque est faible et la durée courte.', 'Stable, échelons horizontaux, l’échelle dépasse le niveau d’accès.'] },
  rope: { l: 'Accès sur cordes', reqs: ['ii'], lock: [], docs: ['en'],
    checks: ['Deux cordes ancrées séparément', 'Harnais et antichute mobile contrôlés', 'Descendeur autobloquant', 'Plan de sauvetage et équipier présent'],
    law: ['Interdit si systématique, seulement si l’analyse des risques le justifie.', 'Jamais seul, surveillance d’une personne compétente.'] },
};
const eqP = e => EQ_PROF[eqProfile(e)] || null;
// choix d'Ahmed (03/12) : pas d'EPI ni d'outillage pour le moment — masqués à la saisie, les anciennes fiches restent lisibles
const EQ_HIDE_CAT = ['ppe'], EQ_HIDE_SUB = [...EQ_TOOL, 'Hand tool'];
const eqStocked = e => !!eqP(e) || e.cat === 'ppe';
const eqNorm = e => { if (!e.cat) { const o = EQ_OLD[e.type] || ['other', '']; e.cat = o[0]; e.sub = o[1]; } e.reqs ||= e.nextCheck ? ['ii'] : []; e.next ||= e.nextCheck ? { ii: e.nextCheck } : {}; e.last ||= e.lastCheck ? { ii: e.lastCheck } : {};
  if (eqP(e) && eqP(e).gated !== false && !e.gates) e.gates = { g1: { st: '' }, g2: { st: '' }, g3: { st: '' } };
  if (eqStocked(e)) e.stock ||= 'store';
  const lk = eqP(e)?.lock || []; if (lk.some(r => !(e.reqs || []).includes(r))) e.reqs = [...new Set([...(e.reqs || []), ...lk])];
  return e; };
const eqGatesOk = e => !e.gates || ['g1', 'g2', 'g3'].every(g => ['ok', 'na'].includes(e.gates[g]?.st));
const eqReqs = e => (e.reqs || []).filter(r => EQ_REQ[r]);
const eqNext = e => eqReqs(e).map(r => e.next?.[r]).filter(Boolean).sort()[0] || null;
const eqLast = e => eqReqs(e).map(r => e.last?.[r]).filter(Boolean).sort().pop() || null;
const eqState = e => { eqNorm(e); if (e.stock === 'scrap') return 'scrap'; if (e.outOfService) return 'out'; if (e.stock === 'repair') return 'repair'; if (e.recheck) return 'recheck'; if (!eqGatesOk(e)) return 'gates';
  const n = eqNext(e); if (!n) return 'registered'; if (n < todayISO()) return 'overdue'; return (new Date(n) - Date.now()) / 864e5 <= 30 ? 'due' : 'registered'; };
const eqUsable = e => ['registered', 'due'].includes(eqState(e));
const eqHolder = e => e.stock === 'out' ? personFull(e.holder, e.holderName || '—') : '';
const eqLate = e => e.stock === 'out' && !!e.due && e.due < todayISO();
const eqStockFR = e => e.stock === 'out' ? 'Attribué à ' + eqHolder(e) + (e.due ? (eqLate(e) ? ' · retour en retard' : ' · retour le ' + dateFR(e.due)) : '') : e.stock === 'repair' ? 'En réparation' : e.stock === 'scrap' ? 'Rebut' : 'Au magasin';
const eqWhyNot = e => { const s = eqState(e); return s === 'gates' ? 'Les 3 feux verts ne sont pas tous verts.' : s === 'overdue' ? 'Un contrôle est en retard.' : s === 'out' ? 'L’équipement est hors service.' : s === 'repair' ? 'L’équipement est en réparation.' : s === 'scrap' ? 'L’équipement est au rebut.' : s === 'recheck' ? 'Il doit être revérifié (modification, réparation ou incident) : faites un contrôle.' : ''; };
const eqAddPeriod = (e, r, d) => { const q = EQ_REQ[r]; if (q?.[2]) { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + q[2]); return x.toISOString().slice(0, 10); } return addMonths(d, e.cat === 'plant' && r === 'ii' ? 3 : q[1]); };
const eqType = e => [EQ_CATS[e.cat]?.fr, EQ_FR[e.sub] || e.sub || e.subOther].filter(Boolean).join(' | ');
const eqRef = e => 'QEP-' + String(e.id || '').replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase();
async function newEquip(at = {}) {
  const e = await db.put('equipment', { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, cat: 'emergency', sub: 'Fire extinguisher', subOther: '', name: '', manufacturer: '', model: '', supplier: '', serial: '',
    arrival: todayISO(), isNew: false, ownership: 'jv', subId: null, responsible: '', usedBy: '', respIsSub: null, reqs: ['ii'], last: {}, next: {}, outOfService: false, checks: [],
    certLink: '', manualLink: '', notes: '', zone: '', planId: null, pin: null, photos: [], addedBy: cloud.enabled ? cloud.myName() : '', ...at });
  EQ_FRESH.add(e.id); location.hash = '#/equip/' + e.id;
}
/** v4.74 : une fiche créée par « Enregistrer un équipement » puis quittée sans rien saisir est supprimée (pas de faux extincteur « Utilisable » dans la liste) */
const EQ_FRESH = new Set();
function eqDropIfEmpty(id) {
  setTimeout(async () => {
    if (location.hash.startsWith('#/equip/' + id)) return;
    const x = await db.get('equipment', id); EQ_FRESH.delete(id);
    if (x && !x.deleted && !x.name && !x.serial && !x.model && !x.manufacturer && !x.supplier && !(x.photos || []).length && !(x.moves || []).length && !(x.checks || []).length && !x.notes && !Object.values(x.gates || {}).some(g => g?.st)) await db.remove('equipment', id);
  }, 700);
}
const eqMe = () => ({ by: cloud.uid(), byName: cloud.enabled ? cloud.myName() : '', date: todayISO() });
/** change de type : nouvelles règles (contrôles légaux, documents, checklist d'entrée) */
function eqSetType(e) {
  const P = eqP(e);
  e.reqs = P ? [...new Set([...P.reqs, ...P.lock])] : (e.cat === 'emergency' ? ['ii'] : []);
  e.next = Object.fromEntries(Object.entries(e.next || {}).filter(([r]) => e.reqs.includes(r)));
  if (P && P.gated !== false) { const g = e.gates || {}; e.gates = { g1: g.g1?.st ? g.g1 : { st: '' }, g2: { st: '' }, g3: { st: '' } }; } else delete e.gates;
  e.gdocs = {}; e.entry = {};
  if (eqStocked(e)) e.stock ||= 'store';
}
const EQ_LIGHT = { ok: ['#2E7D32', 'Vert'], na: ['#7A8794', 'Sans objet'], '': ['#C9D1D9', 'En attente'] };
function eqGatesHTML(e, ehs, edit) {
  const P = eqP(e), G = e.gates || {}, done = g => ['ok', 'na'].includes(G[g]?.st);
  const who = g => G[g]?.st ? `<small class="eq-by">${esc([G[g].st === 'na' ? 'Sans objet' : 'Vert', G[g].by || G[g].byName ? personFull(G[g].by, G[g].byName) : '', dateFR(G[g].date), G[g].note].filter(Boolean).join(' · '))}</small>` : '';
  const light = g => `<span class="eq-light" style="--lc:${EQ_LIGHT[G[g]?.st || ''][0]}" aria-label="${EQ_LIGHT[G[g]?.st || ''][1]}">${done(g) ? ic('check', 14) : ''}</span>`;
  const box = v => `<span class="eq-box">${v === 'ok' ? ic('check', 14) : v === 'na' ? 'N/A' : ''}</span>`;
  const docs = P.docs.map(k => `<button type="button" class="eq-item ${e.gdocs?.[k] ? 'on' : ''}" data-gdoc="${k}" role="checkbox" aria-checked="${!!e.gdocs?.[k]}" ${edit && !done('g3') ? '' : 'disabled'}>${box(e.gdocs?.[k] ? 'ok' : '')}<span>${esc(EQ_DOCS[k])}</span></button>`).join('');
  const ckv = i => e.entry?.[i] || '';
  const ro = !(edit && !done('g3'));
  const cks = P.checks.map((c, i) => `<div class="eq-item eq-ck ${ckv(i) === 'ok' ? 'on' : ckv(i) === 'na' ? 'na' : ''}"><button type="button" class="eq-ck-b" data-gck="${i}" role="checkbox" aria-checked="${ckv(i) === 'ok'}" ${ro ? 'disabled' : ''}>${box(ckv(i))}<span>${esc(c)}</span></button>${ro ? '' : `<button type="button" class="eq-na-b ${ckv(i) === 'na' ? 'on' : ''}" data-gna="${i}" aria-label="Non applicable">N/A</button>`}</div>`).join('');
  const allCk = P.checks.every((_, i) => ckv(i));
  const btn = g => done(g) ? (ehs ? `<button type="button" class="btn small ghost" data-gundo="${g}">Annuler</button>` : '') : g === 'g2' ? '' : ehs ? `<button type="button" class="btn small primary" data-gok="${g}" ${g === 'g3' && !(done('g1') && done('g2') && allCk) ? 'disabled' : ''}>Valider</button>` : '<small class="muted eq-wait">Attente EHS</small>';
  const row = (g, title, txt, list = '') => `<div class="eq-gate"><div class="eq-gate-h">${light(g)}<div class="grow"><b>${title}</b>${who(g)}</div>${btn(g)}</div>${done(g) && g !== 'g3' ? '' : `<small class="eq-txt">${txt}</small>`}${list && !(done(g) && done('g3')) ? `<div class="eq-list">${list}</div>` : ''}</div>`;
  const body = row('g1', '1 · Commande', 'Les exigences de sécurité sont dans le bon de commande ou le contrat de location.')
    + row('g2', '2 · Livraison', 'Cochez les documents reçus : le feu passe au vert tout seul.', docs)
    + row('g3', '3 · Mise en service', 'Cochez chaque point vérifié, ou « N/A » s’il ne s’applique pas. Puis validation EHS.', cks)
    + (!done('g3') && ehs && !(done('g1') && done('g2') && allCk) ? '<p class="muted small eq-hint">Le feu 3 se valide quand les feux 1 et 2 sont verts et tous les points sont faits.</p>' : '');
  if (['g1', 'g2', 'g3'].every(done)) return `<details class="card eq-gates eq-done"><summary><span class="eq-dots">${['g1', 'g2', 'g3'].map(light).join('')}</span><span class="grow eq-done-t"><b>3 feux verts</b><small class="muted">Mis en service le ${dateFR(G.g3.date)} · voir le détail</small></span></summary>${body}</details>`;
  return `<div class="section-head"><span>Mise en service · 3 feux verts</span><span class="muted small">${['g1', 'g2', 'g3'].filter(done).length}/3</span></div><div class="card eq-gates">${body}</div>`;
}
function eqLawHTML(e) {
  const P = eqP(e); if (!P) return '';
  const L = [...(P.gated === false ? [] : EQ_LAW_BASE), ...P.law];
  return `<details class="card eq-law"><summary>${ic('book', 18)} Ce que dit la loi · ${esc(P.l)}</summary><ul>${L.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>`;
}
function eqShareText(e) {
  const G = e.gates, S = EQ_ST[eqState(e)];
  return [`${e.name || EQ_FR[e.sub] || e.sub || 'Équipement'} · ${eqRef(e)}`, eqType(e), [e.manufacturer, e.model, e.serial ? 'N° ' + e.serial : ''].filter(Boolean).join(' · '),
    `Statut : ${S.fr}${eqStocked(e) ? ' · ' + eqStockFR(e) : ''}`,
    G ? `3 feux verts : ${['g1', 'g2', 'g3'].map((g, i) => `${i + 1} ${['ok', 'na'].includes(G[g]?.st) ? '✓' : '✗'}`).join('  ')}` : '',
    ...eqReqs(e).map(r => `${EQ_REQ[r][0]} : dernier ${e.last?.[r] ? dateFR(e.last[r]) : '—'} · prochain avant ${e.next?.[r] ? dateFR(e.next[r]) : '—'}`),
    eqLink(e)].filter(Boolean).join('\n');
}
async function eqShare(e) {
  const text = eqShareText(e);
  if (navigator.share) { try { await navigator.share({ title: eqRef(e), text }); } catch { /* annulé */ } return; }
  try { await navigator.clipboard.writeText(text); toast('Fiche copiée : collez-la dans un mail ou Teams'); } catch { toast('Copie impossible sur cet appareil'); }
}
/** magasin : attribuer un équipement (le serveur vérifie aussi feux, contrôles et rôle) */
function eqAssignSheet(list, { to = '', req = null, due = '', onDone } = {}) {
  const bad = list.filter(e => !eqUsable(e) || e.stock !== 'store');
  if (bad.length) { toast(`${bad[0].name || eqRef(bad[0])} : ${eqWhyNot(bad[0]) || 'n’est pas au magasin.'}`, 4500); return; }
  const op = list.some(e => eqP(e)?.operator);
  const people = Object.entries(DIR).filter(([, p]) => p?.active !== false).sort((a, b) => String(a[1]?.name || '').localeCompare(String(b[1]?.name || ''), 'fr'));
  openSheet(`<h3>Attribuer ${list.length > 1 ? list.length + ' équipements' : esc(list[0].name || EQ_FR[list[0].sub] || eqRef(list[0]))}</h3>
    <label class="f" style="margin-top:0">À qui ?</label>${people.length ? `<select class="in" id="as-u"><option value="">— Choisir —</option>${people.map(([id, p]) => `<option value="${esc(id)}" ${id === to ? 'selected' : ''}>${esc(p?.name || p?.email || id)}</option>`).join('')}</select>` : `<input class="in" id="as-n" placeholder="Nom du conducteur" autocomplete="off">`}
    ${op ? `<label class="f">Opérateur / machiniste</label><input class="in" id="as-op" placeholder="Nom de la personne qui conduit" autocomplete="off">
      <div class="row" style="gap:8px"><label class="grow"><span class="f">Formation</span><select class="in" id="as-tt">${['Chariot télescopique', 'Chariot élévateur', 'Nacelle (IPAF)', 'Grue / pontier', 'Engins de terrassement', 'Élingueur', 'Autre'].map(x => `<option>${x}</option>`).join('')}</select></label>
        <label class="grow"><span class="f">Valable jusqu’au</span><input class="in" type="date" id="as-tu" min="${todayISO()}"></label></div>
      <p class="muted small" style="margin:4px 0 0">Obligatoire pour conduire un engin ou une grue.</p>` : ''}
    <label class="perm-row" style="margin-top:10px"><span class="grow"><b>Notice et consignes de sécurité expliquées</b></span><input type="checkbox" class="switch" id="as-br"></label>
    <label class="f">Retour prévu le <span class="muted small">(facultatif)</span></label><input class="in" type="date" id="as-due" value="${esc(due || '')}" min="${todayISO()}">
    <label class="f">Remarque</label><input class="in" id="as-t" placeholder="ex. zone B, pose des gaines" autocomplete="off">
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="as-ok">Attribuer</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    el.querySelector('#as-ok').onclick = async () => {
      const uid = el.querySelector('#as-u')?.value || '', name = uid ? personFull(uid) : (el.querySelector('#as-n')?.value || '').trim();
      if (!uid && !name) { toast('Choisissez la personne'); return; }
      const operator = (el.querySelector('#as-op')?.value || '').trim();
      const tu = el.querySelector('#as-tu')?.value || '', training = op ? { type: el.querySelector('#as-tt').value, until: tu } : null;
      if (op && (!operator || !tu)) { toast('Indiquez l’opérateur et la validité de sa formation'); return; }
      if (op && tu < todayISO()) { toast('Formation expirée : attribution impossible'); return; }
      if (!el.querySelector('#as-br').checked) { toast('Expliquez la notice et les consignes, puis cochez'); return; }
      const note = el.querySelector('#as-t').value.trim(), me = eqMe();
      for (const e of list) {
        const dueD = el.querySelector('#as-due').value || null;
        Object.assign(e, { stock: 'out', holder: uid || null, holderName: name, operator: operator || '', training, since: me.date, due: dueD, received: null });
        e.moves = [...(e.moves || []), { t: 'out', to: uid || null, toName: name, operator, training, brief: true, note, req, due: dueD, ...me }];
        await db.put('equipment', e);
      }
      close(); toast(list.length > 1 ? `${list.length} équipements attribués` : 'Équipement attribué'); onDone?.(uid || null, name, { operator, training, due: el.querySelector('#as-due').value || null });
    };
  });
}
function eqReturnSheet(e, onDone) {
  let ok = true; const who = eqHolder(e);
  openSheet(`<h3>Retour au magasin · ${esc(e.name || EQ_FR[e.sub] || eqRef(e))}</h3>
    <label class="f" style="margin-top:0">État au retour</label><div class="seg yn" id="rt-r"><button type="button" data-v="1" class="on">Bon état</button><button type="button" data-v="0">Endommagé</button></div>
    <label class="f">Remarque</label><input class="in" id="rt-t" placeholder="ex. élingue coupée, à remplacer" autocomplete="off">
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="rt-ok">Enregistrer le retour</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    el.querySelector('#rt-r').onclick = x => { const b = x.target.closest('[data-v]'); if (!b) return; ok = b.dataset.v === '1'; el.querySelectorAll('#rt-r button').forEach(z => z.classList.toggle('on', z === b)); };
    el.querySelector('#rt-ok').onclick = async () => {
      const note = el.querySelector('#rt-t').value.trim();
      Object.assign(e, { stock: ok ? 'store' : 'repair', holder: null, holderName: '', operator: '', since: null, due: null, received: null });
      if (!ok) e.outOfService = true;
      e.moves = [...(e.moves || []), { t: 'in', ok, note, ...eqMe() }];
      await db.put('equipment', e); close(); toast(ok ? 'Retour enregistré' : 'Endommagé : hors service, en réparation');
      eqSignHandover({ kind: 'in', items: [e], name: who, onDone });
    };
  });
}
const EQ_MOVE = { out: 'Attribué', in: 'Rendu au magasin', repair: 'Envoyé en réparation', store: 'Remis au magasin', scrap: 'Mis au rebut' };
async function vEquip(id) {
  const e = await db.get('equipment', id);
  if (!e || e.deleted) return vNotFound();
  if (e.bulk) { location.replace('#/stock/' + e.id); return; }
  eqNorm(e); await loadDir();
  if (EQ_FRESH.has(id)) onCleanup(() => eqDropIfEmpty(id));
  if (!eqMgr() && (cloud.viewAs() || !isMine(e))) return vEquipLite(e);
  const { subList, plans, planList } = await maps();
  const st = EQ_ST[eqState(e)], plan = plans[e.planId] || planList[0] || null, P = eqP(e);
  const ehs = eqIsEhs(), store = eqIsStore(), edit = cloud.canEdit('registers');
  setTop({ title: e.name || EQ_FR[e.sub] || e.sub || 'Nouvel équipement', sub: 'Équipement QHSE · ' + eqRef(e), back: '#/equipment' });
  const save = debounce(() => db.put('equipment', e), 300);
  onCleanup(() => save.flush());
  const C = EQ_CATS[e.cat] || EQ_CATS.other;
  const seg = (k, opts) => `<div class="seg" data-eseg="${k}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(e[k]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const F = [{ k: 'name', l: 'Nom / repère', t: 'text' }, { k: 'manufacturer', l: 'Fabricant', t: 'text', req: 1 }, { k: 'model', l: 'Modèle', t: 'text', req: 1 }, { k: 'supplier', l: 'Fournisseur', t: 'text' }, { k: 'serial', l: 'N° de série', t: 'text' }, { k: 'arrival', l: 'Date d’arrivée sur chantier', t: 'date', req: 1 }];
  const stocked = eqStocked(e), usable = eqUsable(e);
  const lock = P?.lock || [];
  const myReq = stocked && !store && e.stock === 'store' ? (await pAll('eqreqs')).find(r => !r.deleted && r.eqId === e.id && r.owner === cloud.uid() && r.status === 'pending') : null;
  const stockBtns = !stocked ? '' : store
    ? (e.stock === 'out' ? `<button class="btn primary" id="q-ret">${ic('undo', 18)} Retour au magasin</button>`
      : e.stock === 'store' && usable ? `<button class="btn primary" id="q-as">${ic('user', 18)} Attribuer</button>`
      : e.stock === 'repair' ? `<button class="btn primary" id="q-back">${ic('check', 18)} Réparé · remettre au magasin</button>` : '')
    : (e.stock === 'store' && usable && cloud.canEdit('registers') ? (myReq ? `<a class="btn" href="#/eqreq/${myReq.id}">Demande envoyée</a>` : `<button class="btn primary" id="q-req">${ic('send', 18)} Demander ce matériel</button>`) : '');
  view.innerHTML = `
    <div class="card inc-head" style="box-shadow:inset 4px 0 0 ${st.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${st.c};--sf:${st.fg}">${st.fr}</span>${stocked ? `<span class="chip eq-stock s-${esc(e.stock)}">${esc(eqStockFR(e))}</span>` : ''}<span class="grow"></span><span class="muted small">${eqRef(e)}</span></div>
      <div class="act-head-title">${esc(e.name || EQ_FR[e.sub] || e.sub || 'Nouvel équipement')}</div>
      <div class="muted small">${esc(eqType(e))}${P ? ' · ' + esc(P.l) : ''}</div>
      ${e.stock === 'out' ? `<div class="muted small">${esc([e.operator ? 'Opérateur : ' + e.operator : '', e.since ? 'depuis le ' + dateFR(e.since) : '', e.received ? 'reçu le ' + dateFR(e.received.date) : 'réception pas encore confirmée'].filter(Boolean).join(' · '))}</div>` : ''}
      ${eqLate(e) ? `<div class="notice warn small" style="margin-top:8px">Retour prévu le ${dateFR(e.due)} : en retard.</div>` : ''}
      ${e.recheck ? `<div class="eq-warn"><b>À revérifier · ${esc(e.recheck.why || '')}</b><span>Faites un contrôle${eqP(e)?.lock?.includes('sect') ? '' : ''} : l’équipement redevient utilisable s’il est conforme.</span></div>`
        : !usable && stocked && e.stock !== 'scrap' ? `<div class="notice warn small" style="margin-top:8px">${esc(eqWhyNot(e))} Il ne peut pas être attribué.</div>` : ''}
      <div class="ev-stats"><span><b>${eqLast(e) ? dateFR(eqLast(e)).slice(0, 5) : '—'}</b><small>dernier contrôle</small></span><span><b>${eqNext(e) ? dateFR(eqNext(e)).slice(0, 5) : '—'}</b><small>prochain</small></span><span><b>${(e.checks || []).length}</b><small>contrôles</small></span></div>
      <div class="flow-btns">${e.stock === 'out' && !e.received && e.holder && e.holder === cloud.uid() ? `<div style="display:grid;margin-bottom:8px"><button class="btn primary" id="q-rcv">${ic('check', 18)} J’ai bien reçu ce matériel</button></div>` : ''}${stockBtns ? `<div class="flow-1" style="display:grid;margin-bottom:8px">${stockBtns}</div>` : ''}
        <div class="${e.stock === 'repair' ? 'flow-1' : 'flow-2'}" style="${e.stock === 'repair' ? 'display:grid' : ''}">${e.stock === 'repair' ? '' : `<button class="btn ${e.outOfService ? 'primary' : 'danger'}" id="q-ko" ${e.outOfService && !(ehs || store) ? 'disabled' : ''}>${e.outOfService ? 'Remettre en service' : 'Hors service'}</button>`}<button class="btn ${e.stock === 'repair' ? '' : 'primary'}" id="q-check" ${eqReqs(e).length || e.recheck ? '' : 'disabled'}>${ic('check', 18)} Contrôler</button></div>
        <div style="display:grid;margin-top:8px"><button class="btn" id="q-share">${ic('share', 18)} Envoyer la fiche</button></div>
        ${e.stock !== 'scrap' && edit ? `<button class="btn block ghost" id="q-sig" style="margin-top:4px">${ic('alert', 18)} Signaler une modification ou un incident</button>` : ''}</div>
    </div>
    ${e.outOfService && e.stock !== 'repair' && !(ehs || store) ? '<p class="muted small" style="margin:-4px 4px 12px">Seul l’EHS ou le magasinier peut le remettre en service.</p>' : ''}
    ${e.gates ? `<div id="eq-gw">${eqGatesHTML(e, ehs, edit)}</div>` : ''}
    ${(e.incidents || []).length ? `<div class="section-head"><span>Incidents liés</span></div><div class="card">${e.incidents.map(i => `<a class="row eq-inc" href="#/incident/${esc(i.id)}"><span class="grow"><b>${esc(i.ref || 'Incident')}</b> <span class="muted small">${esc(i.title || '')}</span></span><small class="muted">${i.date ? dateFR(i.date) : ''}</small>${ic('chevron', 16)}</a>`).join('')}</div>` : ''}
    <div class="section-head"><span>Type d’équipement</span></div>
    <div class="card"><div class="chips-wrap">${Object.entries(EQ_CATS).filter(([k]) => !EQ_HIDE_CAT.includes(k) || e.cat === k).map(([k, c]) => `<button type="button" class="pchip ${e.cat === k ? 'on' : ''}" data-ecat="${k}">${esc(c.fr || c.l)}</button>`).join('')}</div>
      ${C.sub.length ? `<label class="f">Précision</label><select class="in" id="q-sub"><option value="">— Choisir —</option>${C.sub.filter(s => !EQ_HIDE_SUB.includes(s) || s === e.sub).map(s => `<option value="${esc(s)}" ${s === e.sub ? 'selected' : ''}>${esc(EQ_FR[s] || s)}</option>`).join('')}</select>`
        : `<label class="f">Précision</label><input class="in" id="q-subo" value="${esc(e.subOther || '')}" placeholder="ex. groupe de pompage, nettoyeur haute pression…" autocomplete="off">`}</div>
    <div class="section-head"><span>Fiche</span></div>
    <div class="card" id="q-f">${F.map(f => fieldHTML(f, e[f.k])).join('')}
      <label class="f">Équipement neuf ?</label>${seg('isNew', [[true, 'Oui'], [false, 'Non']])}
      <label class="f">Propriétaire</label>${seg('ownership', Object.entries(EQ_OWN))}
      <label class="f">Entreprise</label><select class="in" id="q-co"><option value="">${esc(mainCo())} / général</option>${subList.filter(s => !s.archived || s.id === e.subId).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === e.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      ${fieldHTML({ k: 'responsible', l: 'Responsable de l’équipement', t: 'text' }, e.responsible)}
      <label class="f">Le responsable est-il un sous-traitant ?</label>${seg('respIsSub', [[true, 'Oui'], [false, 'Non']])}
      ${stocked ? '' : fieldHTML({ k: 'usedBy', l: 'Actuellement utilisé par', t: 'text' }, e.usedBy)}
      <label class="f">Photos</label><label class="btn block">${ic('camera')} Ajouter une photo<input type="file" accept="image/*" class="hidden-input" id="q-photo" multiple></label><div class="thumbs" id="q-thumbs"></div>
      ${fieldHTML({ k: 'certLink', l: 'Certificat(s) · lien SharePoint (CE, PV SECT, CMU…)', t: 'text' }, e.certLink)}
      ${fieldHTML({ k: 'manualLink', l: 'Manuel d’utilisation · lien SharePoint', t: 'text' }, e.manualLink)}
      ${fieldHTML({ k: 'notes', l: 'Informations complémentaires', t: 'area' }, e.notes)}
    </div>
    <div class="section-head"><span>Inspection et étalonnage</span></div>
    <div class="card"><div class="chips-wrap">${Object.entries(EQ_REQ).filter(([k]) => eqReqs(e).includes(k) || (['sect', 'sect3'].includes(k) ? ['lift', 'acc'].includes(eqProfile(e)) : k === 'scaf' ? eqProfile(e) === 'scaffold' : true)).map(([k, [l]]) => `<button type="button" class="pchip ${eqReqs(e).includes(k) ? 'on' : ''}" data-ereq="${k}" ${lock.includes(k) ? 'disabled title="Obligatoire"' : ''}>${lock.includes(k) ? '🔒 ' : ''}${esc(l)}</button>`).join('')}${lock.length ? '' : `<button type="button" class="pchip ${!eqReqs(e).length ? 'on' : ''}" data-ereq="none">Nothing required</button>`}</div>
      ${lock.length ? '<p class="muted small" style="margin:6px 0 0">🔒 Contrôles obligatoires pour ce type d’équipement.</p>' : ''}
      ${eqReqs(e).map(r => `<div class="eq-req"><b>${esc(EQ_REQ[r][0])}</b><span class="muted small">dernier : ${e.last?.[r] ? dateFR(e.last[r]) : '—'}</span><label><span class="muted small">prochain avant</span><input class="in" type="date" data-enext="${r}" value="${esc(e.next?.[r] || '')}"></label></div>`).join('')}</div>
    <div class="section-head"><span>Emplacement</span><span class="muted small">${plan ? esc(plan.name || '') : ''}</span></div>
    <div class="card">${placeHTML('q', e, plan, { h: 30 })}</div>
    <div class="section-head"><span>Historique des contrôles</span></div>
    <div class="card">${(e.checks || []).length ? `<ol class="history">${[...e.checks].reverse().map(c => `<li class="${c.ok ? 'h-approve' : 'h-refuse'}"><span><b>${esc(EQ_REQ[c.req]?.[0] || (c.req === 'init' ? 'Vérification initiale' : 'Contrôle'))} · ${c.ok ? 'conforme' : 'non conforme'}</b> <span class="muted">par ${esc(personFull(c.by, c.byName || '—'))}</span>${c.note ? `<q>${esc(c.note)}</q>` : ''}</span><small>${dateFR(c.date)}</small></li>`).join('')}</ol>` : '<p class="muted small" style="margin:0">Pas encore de contrôle.</p>'}</div>
    ${stocked ? `<div class="section-head"><span>Mouvements du magasin</span></div>
    <div class="card">${(e.moves || []).length ? `<ol class="history">${[...e.moves].reverse().map(m => `<li class="${m.t === 'in' && m.ok === false || m.t === 'scrap' ? 'h-refuse' : 'h-approve'}"><span><b>${esc(EQ_MOVE[m.t] || m.t)}${m.t === 'out' ? ' à ' + esc(personFull(m.to, m.toName || '—')) : ''}${m.t === 'in' && m.ok === false ? ' · endommagé' : ''}</b> <span class="muted">par ${esc(personFull(m.by, m.byName || '—'))}</span>${m.operator ? `<q>Opérateur : ${esc(m.operator)}${m.training ? ` · formation ${esc(m.training.type)} valable jusqu’au ${dateFR(m.training.until)}` : ''}</q>` : ''}${m.due ? `<q>Retour prévu le ${dateFR(m.due)}</q>` : ''}${m.note ? `<q>${esc(m.note)}</q>` : ''}${m.sig ? `<span class="eq-sig"><img class="sig-mini" data-sig="${esc(m.sig.blobId)}" alt="Signature de ${esc(m.sig.name)}"><small>Signé par ${esc(m.sig.name)}</small><button type="button" class="btn small ghost" data-slip="${e.moves.indexOf(m)}">${ic('download', 14)} Bon PDF</button></span>` : ''}</span><small>${dateFR(m.date)}</small></li>`).join('')}</ol>` : '<p class="muted small" style="margin:0">Pas encore de mouvement.</p>'}
      ${store && e.stock !== 'scrap' ? `<div class="flow-2" style="margin-top:12px">${e.stock === 'store' ? `<button class="btn" id="q-rep">Envoyer en réparation</button>` : '<span></span>'}<button class="btn danger" id="q-scrap">Mettre au rebut</button></div>` : ''}</div>` : ''}
    <div class="flow-2" style="margin-top:16px"><button class="btn" id="q-dup">${ic('copy', 18)} Dupliquer</button>${cloud.isAdmin() && !(e.moves || []).length && !(e.checks || []).length ? `<button class="btn danger" id="q-del">${ic('trash')} Supprimer</button>` : '<span></span>'}</div>
    ${cloud.isAdmin() && ((e.moves || []).length || (e.checks || []).length) ? '<p class="muted small" style="margin:8px 4px 0">L’historique est une preuve : un équipement qui a servi ne se supprime pas, on le met au rebut.</p>' : ''}`;
  bindFields($('#q-f'), e, fl => fl ? save.flush() : save());
  $('#q-thumbs').innerHTML = await thumbsHTML(e.photos);
  for (const im of view.querySelectorAll('[data-sig]')) im.src = await db.blobURL(im.dataset.sig).catch(() => '');
  await bindPlace('q', e, plan, { color: st.c, label: 'EQ', onChange: fl => fl ? save.flush() : save() });
  $('#q-sub')?.addEventListener('change', ev => { const before = eqProfile(e); e.sub = ev.target.value; if (eqProfile(e) !== before) eqSetType(e); save.flush(); render(); });
  $('#q-subo')?.addEventListener('input', ev => { e.subOther = ev.target.value; save(); });
  $('#q-co').onchange = ev => { e.subId = ev.target.value || null; save.flush(); };
  $('#q-photo').onchange = async ev => { toast('Compression…'); e.photos = [...(e.photos || []), ...photoBy(e, await addPhotos(ev.target.files))]; save.flush(); $('#q-thumbs').innerHTML = await thumbsHTML(e.photos); ev.target.value = ''; };
  view.addEventListener('change', ev => { const n = ev.target.dataset.enext; if (n) { const v = ev.target.value || null; e.next = { ...e.next, [n]: v }; save.flush(); if (v && v < todayISO()) toast('Date déjà passée : ce contrôle sera « en retard » et l’équipement ne pourra pas être attribué. Vérifiez l’année.', 5000); else if (v) render(); } });
  // feux verts : mise à jour sur place (pas de rechargement, la page ne remonte pas)
  const redrawGates = () => { const w = $('#eq-gw'); if (!w) return render(); const open = w.querySelector('details')?.open; w.innerHTML = eqGatesHTML(e, ehs, edit); const d = w.querySelector('details'); if (d && open) d.open = true; };
  const gateOK = (g, st2, note = '') => { e.gates = { ...e.gates, [g]: { st: st2, note, ...eqMe() } }; };
  view.addEventListener('click', async ev => {
    const sg = ev.target.closest('[data-eseg] [data-v]');
    if (sg) { const k = sg.closest('[data-eseg]').dataset.eseg, v = sg.dataset.v; e[k] = v === 'true' ? true : v === 'false' ? false : v; sg.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === sg)); save.flush(); return; }
    const ct = ev.target.closest('[data-ecat]');
    if (ct) { e.cat = ct.dataset.ecat; e.sub = EQ_CATS[e.cat].sub[0] || ''; eqSetType(e); save.flush(); render(); return; }
    const rq = ev.target.closest('[data-ereq]');
    if (rq) { const r = rq.dataset.ereq; e.reqs = r === 'none' ? [...lock] : eqReqs(e).includes(r) ? eqReqs(e).filter(x => x !== r || lock.includes(x)) : [...eqReqs(e), r]; save.flush(); render(); return; }
    const gd = ev.target.closest('[data-gdoc]');
    if (gd) { e.gdocs = { ...e.gdocs, [gd.dataset.gdoc]: !e.gdocs?.[gd.dataset.gdoc] }; const all = P.docs.every(k => e.gdocs[k]); if (all && e.gates.g2?.st !== 'ok') gateOK('g2', 'ok'); if (!all && e.gates.g2?.st) e.gates = { ...e.gates, g2: { st: '' } }; save.flush(); redrawGates(); return; }
    const gc = ev.target.closest('[data-gck]');
    if (gc) { const i = gc.dataset.gck; e.entry = { ...e.entry, [i]: e.entry?.[i] === 'ok' ? '' : 'ok' }; save.flush(); redrawGates(); return; }
    const gn = ev.target.closest('[data-gna]');
    if (gn) { const i = gn.dataset.gna; e.entry = { ...e.entry, [i]: e.entry?.[i] === 'na' ? '' : 'na' }; save.flush(); redrawGates(); return; }
    const gu = ev.target.closest('[data-gundo]');
    if (gu && await confirmBox('Annuler ce feu vert ?', 'L’équipement ne pourra plus être attribué tant qu’il n’est pas revalidé.', 'Annuler le feu')) { e.gates = { ...e.gates, [gu.dataset.gundo]: { st: '' } }; save.flush(); render(); return; }
    const gk = ev.target.closest('[data-gok]');
    if (gk) {
      const g = gk.dataset.gok, sub = e.ownership === 'sub';
      openSheet(`<h3>${g === 'g1' ? 'Feu 1 · Commande' : 'Feu 3 · Mise en service'}</h3>
        <p class="muted small" style="margin-top:0">${g === 'g1' ? 'Le bon de commande ou le contrat de location reprend les exigences de sécurité.' : 'L’équipement est conforme et peut être utilisé sur le chantier.'}</p>
        <label class="f">${g === 'g1' ? 'N° de bon de commande ou remarque' : 'Remarque'}</label><input class="in" id="gk-t" autocomplete="off">
        <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="gk-ok">Valider le feu vert</button>
        ${g === 'g1' && sub ? '<button class="btn block" id="gk-na">Sans objet : machine du sous-traitant</button>' : ''}<button class="btn block" data-close>Annuler</button></div>`,
      (el, close) => {
        const done = async st2 => {
          gateOK(g, st2, el.querySelector('#gk-t').value.trim());
          if (g === 'g3') e.checks = [...(e.checks || []), { req: 'init', date: todayISO(), ok: true, note: 'Vérification initiale avant mise en service', by: cloud.uid(), byName: cloud.enabled ? cloud.myName() : '' }];
          await db.put('equipment', e); close(); toast('Feu vert validé'); render();
        };
        el.querySelector('#gk-ok').onclick = () => done('ok');
        el.querySelector('#gk-na')?.addEventListener('click', () => done('na'));
      });
      return;
    }
    const ph = ev.target.closest('[data-photo]');
    if (ph) photoViewer(ph.dataset.photo, async () => { e.photos = e.photos.filter(p => p !== ph.dataset.photo); await db.deleteBlob(ph.dataset.photo); save.flush(); $('#q-thumbs').innerHTML = await thumbsHTML(e.photos); }, async nid => { const old = ph.dataset.photo; e.photos = e.photos.map(p => p === old ? nid : p); save.flush(); db.deleteBlob(old).catch(() => {}); $('#q-thumbs').innerHTML = await thumbsHTML(e.photos); });
    if (ev.target.closest('#q-ko')) { e.outOfService = !e.outOfService; save.flush(); toast(e.outOfService ? 'Équipement mis hors service' : 'Équipement remis en service'); render(); }
    if (ev.target.closest('#q-label')) { save.flush(); eqLabelsPDF([e]); return; }
    if (ev.target.closest('#q-share')) { save.flush(); eqShare(e); return; }
    if (ev.target.closest('#q-as')) { save.flush(); if (!usable) { toast(eqWhyNot(e), 4000); return; } eqGive([e], [], { onDone: () => render() }); return; }
    if (ev.target.closest('#q-ret')) { save.flush(); eqReturnSheet(e, () => render()); return; }
    const sl = ev.target.closest('[data-slip]');
    if (sl) { const m = e.moves[+sl.dataset.slip]; eqSlipPDF({ kind: m.t === 'out' ? 'out' : 'in', items: [e], name: m.t === 'out' ? personFull(m.to, m.toName) : m.sig.name, operator: m.operator || '', training: m.training || null, due: m.due || null, sig: m.sig, date: m.date, by: personFull(m.by, m.byName || '') }); return; }
    if (ev.target.closest('#q-sig')) {
      save.flush();
      const incs = (await pAll('incidents')).filter(i => !i.deleted && i.stage !== 'draft').sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 30);
      let kind = 'mod';
      openSheet(`<h3>Signaler</h3><div class="seg" id="sg-k"><button type="button" data-k="mod" class="on">Modifié ou réparé</button><button type="button" data-k="inc">Impliqué dans un incident</button></div>
        <div id="sg-b"></div>
        <p class="muted small">L’équipement passe « À revérifier » : il ne peut plus être attribué jusqu’au prochain contrôle conforme.</p>
        <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="sg-ok">Enregistrer</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
        const body = () => { el.querySelector('#sg-b').innerHTML = kind === 'mod' ? '<label class="f">Ce qui a changé</label><input class="in" id="sg-t" placeholder="ex. flèche rallongée, chaîne réparée par soudure, nouveau godet" autocomplete="off">'
          : incs.length ? `<label class="f">Quel incident ?</label><select class="in" id="sg-i">${incs.map(i => `<option value="${esc(i.id)}">${esc([i.ref, i.title, i.date ? dateFR(i.date) : ''].filter(Boolean).join(' · '))}</option>`).join('')}</select>` : '<p class="muted small">Aucun incident déclaré pour le moment : déclarez-le d’abord dans Incidents.</p>'; };
        body();
        el.querySelector('#sg-k').onclick = x => { const b = x.target.closest('[data-k]'); if (!b) return; kind = b.dataset.k; el.querySelectorAll('#sg-k button').forEach(z => z.classList.toggle('on', z === b)); body(); };
        el.querySelector('#sg-ok').onclick = async () => {
          if (kind === 'mod') { const t = el.querySelector('#sg-t').value.trim(); if (!t) { toast('Décrivez la modification'); return; } e.recheck = { date: todayISO(), why: 'Modification : ' + t, ...eqMe() }; e.mods = [...(e.mods || []), { note: t, ...eqMe() }]; }
          else { const i = incs.find(x => x.id === el.querySelector('#sg-i')?.value); if (!i) return; e.incidents = [...(e.incidents || []).filter(x => x.id !== i.id), { id: i.id, ref: i.ref, title: i.title || '', date: i.date }]; e.recheck = { date: todayISO(), why: 'Incident ' + (i.ref || ''), ...eqMe() }; }
          await db.put('equipment', e); close(); toast('Équipement à revérifier'); render();
        };
      });
      return;
    }
    if (ev.target.closest('#q-rcv')) { e.received = { date: todayISO(), by: cloud.uid() }; await db.put('equipment', e); toast('Réception confirmée'); render(); return; }
    if (ev.target.closest('#q-req')) { save.flush(); newEqReq({ eqId: e.id, cat: e.cat, what: e.name || EQ_FR[e.sub] || e.sub || eqRef(e) }); return; }
    if (ev.target.closest('#q-rep')) { e.stock = 'repair'; e.moves = [...(e.moves || []), { t: 'repair', ...eqMe() }]; await db.put('equipment', e); toast('Envoyé en réparation'); render(); return; }
    if (ev.target.closest('#q-back')) { if (!await confirmBox('Réparé ?', 'L’équipement revient au magasin. Il faudra un contrôle avant de l’attribuer.', 'Oui, réparé')) return; e.stock = 'store'; e.outOfService = false; e.recheck = { date: todayISO(), why: 'Après réparation', ...eqMe() }; e.moves = [...(e.moves || []), { t: 'store', ...eqMe() }]; await db.put('equipment', e); toast('Remis au magasin · faites le contrôle après réparation'); render(); return; }
    if (ev.target.closest('#q-scrap') && await confirmBox('Mettre au rebut ?', 'L’équipement ne pourra plus être utilisé ni attribué.', 'Mettre au rebut')) { Object.assign(e, { stock: 'scrap', holder: null, holderName: '', operator: '', due: null, received: null }); e.moves = [...(e.moves || []), { t: 'scrap', ...eqMe() }]; await db.put('equipment', e); toast('Mis au rebut'); render(); return; }
    if (ev.target.closest('#q-dup')) {
      save.flush();
      const n = await promptNumber('Dupliquer', 'Combien de copies ? (même type, même fabricant ; n° de série, photos et historique vides)');
      if (!n || n < 1) return;
      const k = Math.min(50, Math.floor(n));
      for (let i = 0; i < k; i++) await db.put('equipment', { owner: cloud.uid(), projectId: e.projectId, cat: e.cat, sub: e.sub, subOther: e.subOther, name: e.name ? `${e.name} (${i + 2})` : '', manufacturer: e.manufacturer, model: e.model, supplier: e.supplier, serial: '',
        arrival: e.arrival, isNew: e.isNew, ownership: e.ownership, subId: e.subId, responsible: e.responsible, respIsSub: e.respIsSub, reqs: [...eqReqs(e)], last: {}, next: { ...e.next }, outOfService: false, checks: [],
        certLink: e.certLink, manualLink: e.manualLink, notes: e.notes, zone: e.zone, planId: null, pin: null, photos: [], addedBy: cloud.enabled ? cloud.myName() : '',
        ...(e.gates ? { gates: { g1: e.gates.g1?.st ? { ...e.gates.g1 } : { st: '' }, g2: e.gates.g2?.st ? { ...e.gates.g2 } : { st: '' }, g3: { st: '' } }, gdocs: { ...e.gdocs }, entry: {} } : {}), ...(eqStocked(e) ? { stock: 'store' } : {}) });
      toast(`${k} copie${k > 1 ? 's' : ''} créée${k > 1 ? 's' : ''} · le feu 3 se fait pour chacune`); location.hash = '#/equipment'; return;
    }
    if (ev.target.closest('#q-check')) {
      save.flush();
      const reqs = eqReqs(e).length ? eqReqs(e) : ['ii']; let req = reqs.find(r => e.next?.[r] === eqNext(e)) || reqs[0], ok = true;
      const nextOf = (r, d) => eqAddPeriod(e, r, d);
      openSheet(`<h3>Contrôle · ${esc(e.name || EQ_FR[e.sub] || e.sub || 'équipement')}</h3>
        <label class="f" style="margin-top:0">Quel contrôle ?</label><div class="chips-wrap" id="qc-q">${reqs.map(r => `<button type="button" class="pchip ${r === req ? 'on' : ''}" data-r="${r}">${esc(EQ_REQ[r][0])}</button>`).join('')}</div>
        <label class="f">Date</label><input class="in" type="date" id="qc-d" value="${todayISO()}">
        <label class="f">Résultat</label><div class="seg yn" id="qc-r"><button type="button" data-v="1" class="on">Conforme</button><button type="button" data-v="0">Non conforme</button></div>
        <label class="f">Prochain contrôle avant</label><input class="in" type="date" id="qc-n" value="${nextOf(req, todayISO())}">
        <label class="f">Remarque${['sect', 'sect3'].includes(req) ? ' · organisme et n° de rapport' : ''}</label><textarea class="in" id="qc-t" rows="2" placeholder="ex. rapport SECT n°…, pression OK, scellé présent"></textarea>
        <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="qc-ok">Enregistrer le contrôle</button><button class="btn block" data-close>Annuler</button></div>`,
      (el, close) => {
        const upd = () => { el.querySelector('#qc-n').value = nextOf(req, el.querySelector('#qc-d').value || todayISO()); };
        el.querySelector('#qc-q').onclick = x => { const b = x.target.closest('[data-r]'); if (!b) return; req = b.dataset.r; el.querySelectorAll('#qc-q button').forEach(z => z.classList.toggle('on', z === b)); upd(); };
        el.querySelector('#qc-d').onchange = upd;
        el.querySelector('#qc-r').onclick = x => { const b = x.target.closest('[data-v]'); if (!b) return; ok = b.dataset.v === '1'; el.querySelectorAll('#qc-r button').forEach(z => z.classList.toggle('on', z === b)); };
        el.querySelector('#qc-ok').onclick = async () => {
          const date = el.querySelector('#qc-d').value || todayISO(), next = el.querySelector('#qc-n').value || null;
          e.checks = [...(e.checks || []), { req, date, ok, next, note: el.querySelector('#qc-t').value.trim(), by: cloud.uid(), byName: cloud.enabled ? cloud.myName() : '' }];
          e.last = { ...e.last, [req]: date }; e.next = { ...e.next, [req]: next }; if (!ok) e.outOfService = true; else if (e.recheck) e.recheck = null;
          await db.put('equipment', e); close(); toast(ok ? 'Contrôle enregistré' : 'Non conforme : équipement mis hors service'); render();
        };
      });
    }
    if (ev.target.closest('#q-del') && await confirmBox('Supprimer cet équipement ?', 'Seulement en cas d’erreur de saisie.', 'Supprimer')) { await db.remove('equipment', e.id); location.replace('#/equipment'); }
  });
}
const eqF = { st: '', cat: '', sub: '', view: '', scrap: false, sel: null };
// ---- v4.47 : recherche globale (tous les modules du chantier) ----
async function globalSearch() {
  const nz = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const { subs } = await maps();
  const sn = x => [subs[x.subId]?.name, ...(x.subIds || []).map(i => subs[i]?.name)].filter(Boolean).join(' ');
  const SRC = [
    ['observations', 'Observation', 'eye', '#1565C0', '#/obs/', x => x.description || 'Observation', x => [x.date ? dateFR(x.date) : '', x.zone || x.location].filter(Boolean).join(' · ')],
    ['actions', 'Action', 'check', '#2E7D32', '#/action/', x => x.observation || x.title || 'Action', x => [x.actId, x.dueDate ? 'échéance ' + dateFR(x.dueDate) : ''].filter(Boolean).join(' · ')],
    ['incidents', 'Incident', 'alert', '#C62828', '#/incident/', x => x.title || 'Incident', x => [x.ref, x.date ? dateFR(x.date) : ''].filter(Boolean).join(' · ')],
    ['permits', 'Permis', 'file', '#6A1B9A', '#/permit/', x => x.title || PERMIT_TYPES[x.type]?.fr || 'Permis', x => [x.ref, x.startDate ? dateFR(x.startDate) : ''].filter(Boolean).join(' · ')],
    ['rams', 'RAMS', 'file', '#4527A0', '#/rams/', x => x.title || 'RAMS', x => x.ref || ''],
    ['equipment', 'Équipement', 'extinguisher', '#AD1457', '#/equip/', x => x.name || EQ_FR[x.sub] || x.sub || 'Équipement', x => [eqRef(x), x.serial ? 'N° ' + x.serial : '', x.zone].filter(Boolean).join(' · ')],
    ['chemicals', 'Produit', 'flask', '#E65100', '#/chem/', x => x.name || 'Produit', x => x.manufacturer || ''],
    ['events', 'Communication', 'megaphone', '#00838F', '#/event/', x => x.title || 'Communication', x => x.date ? dateFR(x.date) : ''],
    ['inspections', 'Audit PRT', 'clipboard', '#0B2D5B', '#/insp/', x => 'Audit ' + (sn(x) || ''), x => x.date ? dateFR(x.date) : ''],
  ];
  const data = (await Promise.all(SRC.map(async ([st, ...r]) => (await pAll(st).catch(() => [])).filter(x => !x.deleted).map(x => ({ x, r, t: nz([r[4](x), r[5](x), sn(x), x.notes, x.zone, x.serial, x.ref, x.id].join(' ')) }))))).flat();
  const subRows = Object.values(subs).filter(s => !s.archived).map(s => ({ x: s, r: ['Entreprise', 'users', '#37474F', '#/sub/', y => y.name, y => y.company && y.company !== y.name ? y.company : ''], t: nz([s.name, s.company, s.vat].join(' ')) }));
  const all = [...subRows, ...data];
  openSheet(`<h3>Rechercher</h3><input class="in" id="gs-q" type="search" placeholder="Nom, référence, entreprise, zone…" autocomplete="off" enterkeyhint="search"><div id="gs-r" class="gs-r"></div>`, (el, close) => {
    const q = el.querySelector('#gs-q'), out = el.querySelector('#gs-r');
    const draw = () => {
      const w = nz(q.value).split(/\s+/).filter(Boolean);
      if (!w.length) { out.innerHTML = `<p class="muted small" style="margin:12px 2px">${all.length} dossiers sur ce chantier. Tapez au moins un mot.</p>`; return; }
      const hits = all.filter(h => w.every(k => h.t.includes(k))).slice(0, 60);
      out.innerHTML = hits.length ? hits.map(({ x, r: [l, icn, c, href, ti, sub] }) => `<a class="gs-row" href="${href}${x.id}"><span class="help-ic" style="--mc:${c}">${ic(icn, 20)}</span><span class="grow"><b class="ellip">${esc(ti(x))}</b><small class="ellip">${esc([l, sub(x)].filter(Boolean).join(' · '))}</small></span>${ic('chevron', 18)}</a>`).join('')
        : `<div class="empty-state">${ic('search', 32)}<b>Aucun résultat</b><span class="small">Essayez un autre mot ou une référence (INC-, PTW-, QEP-…).</span></div>`;
    };
    q.addEventListener('input', debounce(draw, 120)); out.addEventListener('click', e => { if (e.target.closest('a')) close(); });
    draw(); setTimeout(() => q.focus(), 60);
  });
}
document.addEventListener('keydown', e => { if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !e.target.closest('input, textarea, select, [contenteditable]'))) { e.preventDefault(); globalSearch(); } });

// ---- v4.46 : étiquettes QR des équipements + scanner ----
const eqLink = e => location.origin + location.pathname + '#/equip/' + e.id;
async function qrCanvas(text, px = 600) {
  const qrcode = await lib('qr'); const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), m = 2, cell = Math.floor(px / (n + 2 * m)), c = document.createElement('canvas'); c.width = c.height = cell * (n + 2 * m);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) x.fillRect((k + m) * cell, (r + m) * cell, cell, cell);
  return c;
}
/** Planche A4 d'étiquettes (3 × 7, format Avery L7160 / 63,5 × 38,1 mm) — une par équipement */
async function eqLabelsPDF(list) {
  if (!list.length) return toast('Aucun équipement dans la liste affichée');
  toast(`Préparation de ${list.length} étiquette${list.length > 1 ? 's' : ''}…`);
  const { jsPDF } = await lib('pdf'); const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 63.5, H = 38.1, ML = 7.2, MT = 15.15, GX = 2.5, cols = 3, rows = 7;
  for (let i = 0; i < list.length; i++) {
    const e = list[i], k = i % (cols * rows); if (i && !k) doc.addPage();
    const x = ML + (k % cols) * (W + GX), y = MT + Math.floor(k / cols) * H;
    doc.setDrawColor(225); doc.setLineWidth(.1); doc.roundedRect(x + .4, y + .4, W - .8, H - .8, 2, 2);
    doc.addImage((await qrCanvas(eqLink(e), 360)).toDataURL('image/png'), 'PNG', x + 2.5, y + 4.05, 30, 30);
    const tx = x + 34.5, tw = W - 36.5;
    doc.setFillColor(11, 45, 91); doc.roundedRect(tx, y + 5, tw, 6.2, 1.2, 1.2, 'F');
    doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.text(eqRef(e), tx + tw / 2, y + 9.2, { align: 'center' });
    doc.setTextColor(20); doc.setFontSize(8.5); doc.text(doc.splitTextToSize(e.name || EQ_FR[e.sub] || e.sub || 'Équipement', tw).slice(0, 2), tx, y + 15.5);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(90);
    doc.text(doc.splitTextToSize([e.serial ? 'N° ' + e.serial : '', e.zone ? 'Zone ' + e.zone : ''].filter(Boolean).join(' · ') || (EQ_CATS[e.cat]?.fr || ''), tw).slice(0, 2), tx, y + 23.5);
    doc.setFontSize(6.5); doc.setTextColor(130); doc.text(doc.splitTextToSize((PROJECT?.name || 'Atlas') + ' · scanner pour contrôler', tw).slice(0, 2), tx, y + 31);
  }
  const blob = doc.output('blob'), name = `Etiquettes-QR-${todayISO()}.pdf`;
  readySheet(new File([blob], name, { type: 'application/pdf' }));
}
async function vScan() {
  setTop({ title: 'Scanner une étiquette', sub: 'Équipement QHSE', back: true });
  view.innerHTML = `<div class="scan-wrap"><video id="sc-v" playsinline muted></video><div class="scan-frame" aria-hidden="true"></div></div>
    <p class="muted small" style="text-align:center;margin:12px 0" id="sc-msg">Visez l’étiquette QR de l’équipement.</p>
    <label class="btn block">${ic('camera')} Ou prendre une photo de l’étiquette<input type="file" accept="image/*" capture="environment" id="sc-f" hidden></label>`;
  const msg = t => { const m = $('#sc-msg'); if (m) m.textContent = t; };
  const go = txt => { const m = /#\/equip\/([^/?#\s]+)/.exec(txt || ''); if (!m) { msg('Ce QR code n’est pas une étiquette d’équipement de l’app.'); return false; } stop(); location.hash = '#/equip/' + m[1]; return true; };
  let stream = null, live = true; const stop = () => { live = false; stream?.getTracks().forEach(t => t.stop()); };
  onCleanup(stop);
  const jsQR = await lib('scan').catch(e => { msg(e.message); return null; }); if (!jsQR) return;
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  const read = src => { const w = src.videoWidth || src.naturalWidth || src.width, h = src.videoHeight || src.naturalHeight || src.height; if (!w) return null;
    const s = Math.min(1, 960 / Math.max(w, h)); cv.width = w * s; cv.height = h * s; cx.drawImage(src, 0, 0, cv.width, cv.height);
    return jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' })?.data; };
  $('#sc-f').onchange = async e => { const f = e.target.files[0]; if (!f) return; const img = new Image(); img.src = URL.createObjectURL(f); await img.decode().catch(() => {}); const t = read(img); URL.revokeObjectURL(img.src); if (!t) msg('Aucun QR code trouvé sur la photo, réessayez plus près.'); else go(t); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    if (!live) return stop(); const v = $('#sc-v'); v.srcObject = stream; await v.play();
    const tick = () => { if (!live || !v.isConnected) return stop(); const t = read(v); if (t && go(t)) return; setTimeout(() => requestAnimationFrame(tick), 120); };
    tick();
  } catch { msg('Caméra indisponible : autorisez-la dans les réglages, ou prenez une photo de l’étiquette.'); $('.scan-wrap')?.classList.add('off'); }
}
async function vEquipList() {
  if (!eqMgr()) return vEquipAsk();
  setTop({ title: 'Équipement QHSE', sub: PROJECT?.name || '' });
  await loadDir();
  const { subs, subList } = await maps();
  const raw = await pAll('equipment'), bulkL = raw.filter(e => e.bulk && !e.deleted).sort((a, b) => stLow(b) - stLow(a) || a.name.localeCompare(b.name, 'fr'));
  eqF.view ||= 'list'; if (eqF.view === 'stock' && !bulkL.length) eqF.view = 'list';
  const scrapL = raw.filter(e => !e.bulk && !e.deleted && e.stock === 'scrap');
  const all = raw.filter(e => !e.bulk).map(eqNorm).filter(e => eqF.scrap ? e.stock === 'scrap' : e.stock !== 'scrap').sort((a, b) => (eqNext(a) || '9').localeCompare(eqNext(b) || '9'));
  const n = k => all.filter(e => eqState(e) === k).length;
  const mgr = eqIsStore() || eqIsEhs(), store = eqIsStore(), u = cloud.uid();
  const asked = new Set((await pAll('eqreqs')).filter(r => !r.deleted && r.status === 'pending' && r.owner === u && r.eqId).map(r => r.eqId));
  // matériel disponible : le magasinier l'attribue, le conducteur le demande d'un toucher
  const act = e => !(eqStocked(e) && e.stock === 'store' && eqUsable(e)) ? '' : store ? `<button type="button" class="btn small primary" data-give="${e.id}">Attribuer</button>`
    : cloud.canEdit('registers') ? (asked.has(e.id) ? '<span class="eqr-tag">Demandé</span>' : `<button type="button" class="btn small primary" data-ask="${e.id}">Demander</button>`) : '';
  const nReq = (await pAll('eqreqs')).filter(r => !r.deleted && r.status === 'pending' && (eqIsStore() || r.owner === cloud.uid())).length;
  const draw = () => {
    if (eqF.view === 'people') { $('#qbody').innerHTML = eqPeopleHTML(all); eqPeopleBind(all, () => render()); return; }
    if (eqF.view === 'stock') {
      $('#qbody').innerHTML = `${eqIsStore() ? `<button class="btn primary block" id="st-new" style="margin-bottom:12px">${ic('plus', 18)} Nouvel article en stock</button>` : ''}<div class="rq-cards">${bulkL.map(a => `<a class="card link inc-card" href="#/stock/${a.id}" style="box-shadow:inset 4px 0 0 ${stLow(a) ? '#C62828' : '#2E7D32'}, var(--sh-1)"><div class="row" style="gap:8px"><span class="grow act-title" style="margin:0">${esc(a.name)}</span><b class="st-n ${stLow(a) ? 'low' : ''}">${a.qty || 0}</b></div><div class="muted small">${esc(a.unit || 'pièces')}${stLow(a) ? ' · stock bas' : ''}</div></a>`).join('') || '<div class="empty">Aucun article. Ajoutez ici le petit matériel compté en quantité.</div>'}</div>`;
      $('#st-new')?.addEventListener('click', () => newStockItem()); return;
    }
    const list = lt('equip', all.filter(e => (!eqF.st || (eqF.st === 'assigned' ? e.stock === 'out' : eqF.st === 'store' ? e.stock === 'store' && eqUsable(e) : eqF.st === 'todo' ? ['gates', 'overdue', 'due', 'out', 'repair'].includes(eqState(e)) : eqState(e) === eqF.st)) && (!eqF.cat || e.cat === eqF.cat) && (!eqF.sub || e.subId === eqF.sub)), e => e.arrival || e.createdAt, e => [eqRef(e), e.name, eqType(e), e.serial, e.zone].join(' '));
    eqF.shown = list;
    view.querySelectorAll('[data-qst]').forEach(a => a.classList.toggle('sel', a.dataset.qst === eqF.st && !!eqF.st));
    const pk = e => eqF.sel ? ` data-pick="${e.id}"` : '', on = e => eqF.sel?.has(e.id) ? ' picked' : '';
    $('#qbody').innerHTML = `<div class="inc-cards">${ltCut('equip', list, '#qbody').map(e => { const S = EQ_ST[eqState(e)]; return `<a class="card link inc-card${on(e)}"${pk(e)} href="#/equip/${e.id}" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-1)">
        <div class="row" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span><span class="grow"></span><span class="muted small">${eqNext(e) ? 'avant le ' + dateFR(eqNext(e)) : ''}</span></div>
        <div class="act-title">${esc(e.name || EQ_FR[e.sub] || e.sub || e.subOther || EQ_CATS[e.cat]?.fr)}</div>
        <div class="muted small act-meta"><span class="ellip">${esc([EQ_FR[e.sub] || e.sub || e.subOther || EQ_CATS[e.cat]?.fr, e.serial ? 'N° ' + e.serial : '', e.zone ? 'Zone ' + e.zone : ''].filter(Boolean).join(' · '))}</span>${subs[e.subId] ? subChip(subs[e.subId]) : ''}</div>
        ${eqStocked(e) && e.stock !== 'scrap' ? `<div class="row eq-card-f"><span class="small eq-stock-line s-${esc(e.stock)} grow">${esc(eqStockFR(e))}</span>${act(e)}</div>` : ''}</a>`; }).join('') || '<div class="empty">Aucun équipement pour ce filtre.</div>'}</div>
      ${list.length ? `<div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Équipement</th><th>Statut</th><th>N° de série</th><th>Prochain contrôle</th><th>Magasin</th><th>Entreprise</th><th></th></tr></thead><tbody>
        ${ltCut('equip', list, '#qbody').map(e => { const S = EQ_ST[eqState(e)]; return `<tr data-href="#/equip/${e.id}"${pk(e)} class="${on(e)}"><td>${eqF.sel ? `<span class="eq-pickbox">${eqF.sel.has(e.id) ? ic('check', 14) : ''}</span>` : ''}<a href="#/equip/${e.id}"><b>${esc(eqName(e))}</b></a><div class="muted small">${esc([EQ_FR[e.sub] || e.sub || e.subOther || EQ_CATS[e.cat]?.fr, e.zone ? 'zone ' + e.zone : '', eqRef(e)].filter(Boolean).join(' · '))}</div></td><td><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span></td><td>${esc(e.serial || '')}</td>
          <td>${eqNext(e) ? dateFR(eqNext(e)) : '—'}</td><td>${esc(eqStocked(e) ? eqStockFR(e) : '—')}</td><td>${esc(subs[e.subId]?.name || mainCo())}</td><td class="eq-act">${act(e)}</td></tr>`; }).join('')}</tbody></table></div>` : ''}${!mgr && cloud.canEdit('registers') ? `<div class="card eq-ask"><b>Vous ne trouvez pas ce qu’il vous faut ?</b><span class="muted small">Le magasinier vous répond et vous attribue le matériel.</span><button type="button" class="btn primary block" id="q-ask2">${ic('send', 18)} Faire une demande de matériel</button></div>` : ''}`;
    view.querySelectorAll('tr[data-href]').forEach(r => r.onclick = x => { if (eqF.sel || x.target.closest('a, button')) return; location.hash = r.dataset.href; });
    eqSelBar(list);
  };
  view.innerHTML = `<div class="eq-top">${mgr ? `<button class="btn primary big mod-new eq-cta" id="q-new">${ic('plus')}<span><span class="lbl-l">Enregistrer un équipement</span><span class="lbl-s">Nouvel équipement</span><small>Nouveau matériel arrivé sur le chantier · il passe par les 3 feux verts</small></span></button>`
      : '<p class="eq-intro">Choisissez dans la liste le matériel « Utilisable · Au magasin » et touchez « Demander ». Si vous ne trouvez pas, faites une demande en bas de la liste.</p>'}
</div>
    <div class="inc-tabs eq-tabs">${[['list', 'Équipements'], ['people', 'Par conducteur'], ...(bulkL.length ? [['stock', 'Stock']] : [])].map(([k, l]) => `<button type="button" class="${eqF.view === k ? 'on' : ''}" data-qv="${k}">${l}${k === 'people' && all.some(eqLate) ? ' <span class="eq-n">' + all.filter(eqLate).length + '</span>' : k === 'stock' && bulkL.some(stLow) ? ' <span class="eq-n">' + bulkL.filter(stLow).length + '</span>' : ''}</button>`).join('')}<a class="eq-reqtab" href="#/eqreqs">${mgr ? 'Demandes' : 'Mes demandes'}${nReq ? ` <span class="eq-n">${nReq}</span>` : ''}</a></div>
    ${eqF.view === 'list' ? `<div class="eq-lh"><div class="eq-fbar${eqF.fOpen ? ' open' : ''}">${ltBar('equip', { tog: false })}<button type="button" class="btn eq-ftog" id="q-ftog" aria-expanded="${!!eqF.fOpen}">${ic('filter', 18)}<span>Filtres</span><span class="eq-n" id="q-fn" hidden></span></button>` : ''}
    ${eqF.view === 'list' ? `<div class="glance ev-glance eq-kpi"><a data-qst="store"><b>${all.filter(e => e.stock === 'store' && eqUsable(e)).length}</b><span>Disponible</span></a><a data-qst="assigned"><b>${all.filter(e => e.stock === 'out').length}</b><span>Attribué</span></a><a data-qst="todo" class="${n('overdue') + n('out') ? 'is-late' : ''}"><b>${n('gates') + n('overdue') + n('due') + n('out') + n('repair')}</b><span>À régler</span></a></div>
    <div class="btns eq-sels"><select class="in" id="q-fcat"><option value="">Tous les types</option>${Object.entries(EQ_CATS).filter(([k]) => !EQ_HIDE_CAT.includes(k) || all.some(e => e.cat === k)).map(([k, c]) => `<option value="${k}" ${eqF.cat === k ? 'selected' : ''}>${esc(c.fr || c.l)}</option>`).join('')}</select>
      <select class="in" id="q-fsub"><option value="">Toutes les entreprises</option>${subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${eqF.sub === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
    <button type="button" class="btn ${eqF.sel ? 'primary' : ''}" id="q-sel">${ic('check', 18)} ${eqF.sel ? 'Terminer la sélection' : 'Sélectionner plusieurs'}</button></div></div>` : ''}
    <div id="qbody"></div>
    ${eqF.view === 'list' && (scrapL.length || eqF.scrap) ? `<button class="btn block ghost" id="q-scr" style="margin-top:12px">${eqF.scrap ? 'Revenir au matériel en service' : `Voir le matériel au rebut (${scrapL.length})`}</button>` : ''}
    ${!mgr && cloud.canEdit('registers') ? `<button class="btn block ghost" id="q-reg" style="margin-top:12px">${ic('plus', 18)} Enregistrer un équipement (ex. machine d’un sous-traitant)</button>` : ''}`;
  draw(); if (eqF.view === 'list') ltBind('equip', draw, 'Equipements');
  view.querySelectorAll('[data-qv]').forEach(b => b.onclick = () => { eqF.view = b.dataset.qv; render(); });
  $('#q-new')?.addEventListener('click', () => newEquip());
  $('#q-ask')?.addEventListener('click', () => newEqReq());
  $('#q-sel')?.addEventListener('click', () => { eqF.sel = eqF.sel ? null : new Set(); render(); });
  // v4.78 : téléphone — période, types, entreprises, export et sélection repliés derrière « Filtres » (pastille = filtres actifs)
  const fCount = () => { const n = (LT.f.equip?.p ? 1 : 0) + (eqF.cat ? 1 : 0) + (eqF.sub ? 1 : 0), b = $('#q-fn'); if (b) { b.textContent = n; b.hidden = !n; } };
  fCount(); view.querySelector('.eq-fbar')?.addEventListener('change', () => setTimeout(fCount, 50));
  $('#q-ftog')?.addEventListener('click', () => { eqF.fOpen = !eqF.fOpen; view.querySelector('.eq-fbar')?.classList.toggle('open', eqF.fOpen); $('#q-ftog').setAttribute('aria-expanded', String(eqF.fOpen)); });
  onCleanup(() => document.getElementById('eq-selbar')?.remove());
  view.addEventListener('click', ev => {
    const pk = eqF.sel && ev.target.closest('[data-pick]');
    if (pk && !ev.target.closest('button')) { ev.preventDefault(); const id = pk.dataset.pick; eqF.sel.has(id) ? eqF.sel.delete(id) : eqF.sel.add(id); draw(); return; }
    if (ev.target.closest('#q-ask2')) { newEqReq(); return; }
    const a = ev.target.closest('[data-ask]'); if (a) { ev.preventDefault(); const e = all.find(x => x.id === a.dataset.ask); if (e) newEqReq({ eqId: e.id, cat: e.cat, what: eqName(e) }); return; }
    const g = ev.target.closest('[data-give]'); if (g) { ev.preventDefault(); const e = all.find(x => x.id === g.dataset.give); if (e) eqGive([e], [], { onDone: () => render() }); }
  });
  $('#q-reg')?.addEventListener('click', () => newEquip());
  $('#q-scr')?.addEventListener('click', () => { eqF.scrap = !eqF.scrap; render(); });

  $('#q-fcat')?.addEventListener('change', x => { eqF.cat = x.target.value; draw(); });
  $('#q-fsub')?.addEventListener('change', x => { eqF.sub = x.target.value; draw(); });
  view.querySelectorAll('[data-qst]').forEach(a => a.onclick = () => { eqF.st = eqF.st === a.dataset.qst ? '' : a.dataset.qst; draw(); });
}

/** v4.70 : actions groupées sur la sélection (contrôler, zone, attribuer, hors service) */
function eqSelBar(list) {
  document.getElementById('eq-selbar')?.remove(); document.body.classList.toggle('has-selbar', !!eqF.sel);
  if (!eqF.sel) return;
  const items = list.filter(e => eqF.sel.has(e.id)), n = items.length, store = eqIsStore();
  const bar = document.createElement('div'); bar.id = 'eq-selbar';
  bar.innerHTML = `<div class="eqs-top"><b>${n} sélectionné${n > 1 ? 's' : ''}</b><button type="button" class="btn small ghost" data-sa="all">${n === list.length ? 'Tout désélectionner' : 'Tout sélectionner'}</button></div>
    <div class="eqs-act"><button type="button" class="btn small primary" data-sa="check" ${n ? '' : 'disabled'}>${ic('check', 16)} Contrôler</button><button type="button" class="btn small" data-sa="zone" ${n ? '' : 'disabled'}>Zone</button>${store ? `<button type="button" class="btn small" data-sa="give" ${n ? '' : 'disabled'}>Attribuer</button>` : ''}<button type="button" class="btn small danger" data-sa="ko" ${n ? '' : 'disabled'}>Hors service</button></div>`;
  document.body.appendChild(bar);
  bar.onclick = async ev => {
    const k = ev.target.closest('[data-sa]')?.dataset.sa; if (!k) return;
    if (k === 'all') { if (n === list.length) eqF.sel.clear(); else list.forEach(e => eqF.sel.add(e.id)); render(); return; }
    if (k === 'give') { const bad = items.find(e => !(eqStocked(e) && e.stock === 'store' && eqUsable(e))); if (bad) { toast(`${eqName(bad)} : ${eqWhyNot(bad) || 'pas disponible au magasin'}`, 4500); return; } eqGive(items, [], { onDone: () => { eqF.sel = null; render(); } }); return; }
    if (k === 'ko') { if (!await confirmBox(`Mettre ${n} équipement${n > 1 ? 's' : ''} hors service ?`, '', 'Hors service')) return; for (const e of items) { e.outOfService = true; await db.put('equipment', e); } toast('Mis hors service'); eqF.sel = null; render(); return; }
    if (k === 'zone') { openSheet(`<h3>Zone de ${n} équipement${n > 1 ? 's' : ''}</h3><input class="in" id="sz-z" placeholder="ex. Base vie, DCH2 niveau 0" autocomplete="off"><div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="sz-ok">Enregistrer</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
      el.querySelector('#sz-ok').onclick = async () => { const z = el.querySelector('#sz-z').value.trim(); for (const e of items) { e.zone = z; await db.put('equipment', e); } close(); toast('Zone enregistrée'); eqF.sel = null; render(); }; }); return; }
    if (k === 'check') {
      const reqs = [...new Set(items.flatMap(e => eqReqs(e).length ? eqReqs(e) : ['ii']))];
      let req = reqs[0], ok = true;
      openSheet(`<h3>Contrôler ${n} équipement${n > 1 ? 's' : ''}</h3>
        <label class="f" style="margin-top:0">Quel contrôle ?</label><div class="chips-wrap" id="sc-q">${reqs.map(r => `<button type="button" class="pchip ${r === req ? 'on' : ''}" data-r="${r}">${esc(EQ_REQ[r]?.[0] || r)}</button>`).join('')}</div>
        <label class="f">Date</label><input class="in" type="date" id="sc-d" value="${todayISO()}">
        <label class="f">Résultat</label><div class="seg yn" id="sc-r"><button type="button" data-v="1" class="on">Tous conformes</button><button type="button" data-v="0">Non conformes</button></div>
        <label class="f">Remarque</label><input class="in" id="sc-t" placeholder="ex. tournée mensuelle, scellés et pression OK" autocomplete="off">
        <p class="muted small">La date du prochain contrôle se calcule pour chaque équipement.</p>
        <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="sc-ok">Enregistrer les ${n} contrôles</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
        el.querySelector('#sc-q').onclick = x => { const b = x.target.closest('[data-r]'); if (!b) return; req = b.dataset.r; el.querySelectorAll('#sc-q button').forEach(z => z.classList.toggle('on', z === b)); };
        el.querySelector('#sc-r').onclick = x => { const b = x.target.closest('[data-v]'); if (!b) return; ok = b.dataset.v === '1'; el.querySelectorAll('#sc-r button').forEach(z => z.classList.toggle('on', z === b)); };
        el.querySelector('#sc-ok').onclick = async () => {
          const date = el.querySelector('#sc-d').value || todayISO(), note = el.querySelector('#sc-t').value.trim(); let done = 0;
          for (const e of items) {
            const r = eqReqs(e).includes(req) ? req : eqReqs(e).length ? null : 'ii'; if (!r) continue;
            const next = eqAddPeriod(e, r, date);
            e.checks = [...(e.checks || []), { req: r, date, ok, next, note, by: cloud.uid(), byName: cloud.enabled ? cloud.myName() : '' }];
            e.last = { ...e.last, [r]: date }; e.next = { ...e.next, [r]: next }; if (!e.reqs?.includes(r)) e.reqs = [...(e.reqs || []), r];
            if (!ok) e.outOfService = true; else if (e.recheck) e.recheck = null;
            await db.put('equipment', e); done++;
          }
          close(); toast(`${done} contrôle${done > 1 ? 's' : ''} enregistré${done > 1 ? 's' : ''}${done < n ? ` · ${n - done} sans ce type de contrôle` : ''}`, 4000); eqF.sel = null; render();
        };
      });
    }
  };
}
/** v4.68 : vue du conducteur — demander du matériel, voir le sien (sans gestion) */
function eqIsStore() { return cloud.hasPerm('store'); }
function eqIsEhs() { return cloud.hasPerm('eqEhs'); }
const eqMgr = () => eqIsStore() || eqIsEhs();
/** recherche tolérante : chaque mot tapé doit se trouver (ou presque : 1 faute à partir de 4 lettres) dans le texte */
function lev1(a, b) { if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, d = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } } return d + (a.length - i) + (b.length - j) <= 1; }
function fuzzyHit(toks, hay) { const words = hay.split(/[^a-z0-9]+/).filter(Boolean); return toks.every(t => hay.includes(t) || (t.length >= 4 && words.some(w => lev1(t, w.slice(0, t.length)) || lev1(t, w.slice(0, t.length + 1)) || lev1(t, w.slice(0, t.length - 1))))); }
const askF = { q: '', st: 'free', cat: '', n: 40 };
/** v4.72 : comme le magasinier — recherche, compteurs, filtre type, tableau (PC) / lignes (téléphone), 40 par 40 */
async function vEquipAsk() {
  setTop({ title: 'Matériel', sub: PROJECT?.name || '' });
  await loadDir();
  const u = cloud.uid(), canAsk = cloud.canEdit('registers');
  const all = (await pAll('equipment')).filter(e => !e.deleted && !e.bulk).map(eqNorm).filter(e => eqStocked(e) && e.stock !== 'scrap');
  const reqs = (await pAll('eqreqs')).filter(r => !r.deleted && r.owner === u);
  const asked = new Set(reqs.filter(r => r.status === 'pending' && r.eqId).map(r => r.eqId)), nReq = reqs.filter(r => r.status === 'pending').length;
  const mine = all.filter(e => e.stock === 'out' && e.holder === u);
  const isFree = e => e.stock === 'store' && eqUsable(e);
  const others = all.filter(e => !(e.stock === 'out' && e.holder === u)).sort((x, y) => isFree(y) - isFree(x) || eqName(x).localeCompare(eqName(y), 'fr'));
  const typ = e => EQ_FR[e.sub] || e.sub || e.subOther || EQ_CATS[e.cat]?.fr || '';
  const info = e => [typ(e), e.serial ? 'N° ' + e.serial : ''].filter(Boolean).join(' · ');
  const dispo = e => isFree(e) ? 'Au magasin' : e.stock === 'out' ? `Chez ${eqHolder(e)}${!e.due ? '' : e.due < todayISO() ? ' · retour en retard' : ' · libre vers le ' + dateFR(e.due)}` : e.stock === 'repair' ? 'En réparation' : 'Pas encore prêt (contrôle)';
  const btn = e => !isFree(e) || !canAsk ? '' : asked.has(e.id) ? '<span class="eqr-tag">Demandé</span>' : `<button type="button" class="btn small primary" data-ask="${e.id}">Demander</button>`;
  const cats = Object.keys(EQ_CATS).filter(k => others.some(e => e.cat === k));
  const draw = () => {
    const q = ltNorm(askF.q).trim(), toks = q.split(/\s+/).filter(Boolean), hit = e => !q || fuzzyHit(toks, ltNorm([eqName(e), typ(e), e.serial, EQ_CATS[e.cat]?.fr].join(' ')));
    const base = others.filter(e => hit(e) && (!askF.cat || e.cat === askF.cat));
    const nFree = base.filter(isFree).length, nBusy = base.length - nFree;
    const list = askF.st === 'free' ? base.filter(isFree) : askF.st === 'busy' ? base.filter(e => !isFree(e)) : base;
    const shown = list.slice(0, askF.n), rest = list.length - shown.length;
    view.querySelectorAll('[data-ast]').forEach(x => x.classList.toggle('sel', x.dataset.ast === askF.st));
    view.querySelector('[data-ast="free"] b').textContent = nFree; view.querySelector('[data-ast="busy"] b').textContent = nBusy; view.querySelector('[data-ast="all"] b').textContent = base.length;
    const dot = e => isFree(e) ? '#2E7D32' : '#9AA5B1';
    $('#ak-body').innerHTML = list.length ? `
      <div class="card eqb-c inc-cards">${shown.map(e => `<div class="eqr${isFree(e) ? '' : ' off'}"><a class="grow eqr-l" href="#/equip/${e.id}"><span class="eqr-dot" style="--c:${dot(e)}"></span><span class="grow"><b class="ellip">${esc(eqName(e))}</b><small class="ellip">${esc(isFree(e) ? info(e) : dispo(e))}</small></span></a>${btn(e)}</div>`).join('')}</div>
      <div class="card items-table-wrap inc-table"><table class="items-table"><thead><tr><th>Équipement</th><th>Type</th><th>N° de série</th><th>Disponibilité</th><th></th></tr></thead><tbody>
        ${shown.map(e => `<tr data-href="#/equip/${e.id}"${isFree(e) ? '' : ' class="off"'}><td><a href="#/equip/${e.id}"><b>${esc(eqName(e))}</b></a></td><td>${esc(typ(e))}</td><td>${esc(e.serial || '—')}</td><td><span class="eq-av"><span class="eqr-dot" style="--c:${dot(e)}"></span>${esc(dispo(e))}</span></td><td class="eq-act">${btn(e)}</td></tr>`).join('')}</tbody></table></div>
      ${rest > 0 ? `<button type="button" class="btn block" id="ak-more" style="margin-top:10px">Voir plus · encore ${rest}</button>` : ''}`
      : `<div class="empty">${q ? `Rien ne correspond à « ${esc(askF.q)} ».` : 'Aucun matériel pour ce filtre.'}</div>`;
    $('#ak-more')?.addEventListener('click', () => { askF.n += 40; draw(); });
    view.querySelectorAll('#ak-body tr[data-href]').forEach(r => r.onclick = x => { if (x.target.closest('a, button')) return; location.hash = r.dataset.href; });
    const lbl = $('#ak-free-l'); if (lbl) lbl.textContent = q && !list.length ? `Demander « ${askF.q.trim()} » au magasinier` : 'Faire une demande de matériel';
  };
  view.innerHTML = `<div class="eq-ask-top"><p class="eq-intro">Cherchez le matériel et touchez <b>Demander</b> : le magasinier vous l’attribue.</p>
    <div class="eq-tools eq-tools-1"><a class="btn" href="#/eqreqs">${ic('clipboard', 18)}<span>Mes demandes</span>${nReq ? `<span class="eq-n">${nReq}</span>` : ''}</a></div></div>
    ${mine.length ? `<section class="eqb"><div class="eqb-h"><b>Mon matériel</b><span class="eqb-n">${mine.length}</span></div><div class="card eqb-c">${mine.map(e => `<div class="eqr"><a class="grow eqr-l" href="#/equip/${e.id}"><span class="eqr-dot" style="--c:${eqLate(e) ? '#C62828' : '#1565C0'}"></span><span class="grow"><b class="ellip">${esc(eqName(e))}</b><small class="ellip">${esc([info(e), e.due ? (eqLate(e) ? 'retour en retard · ' : 'à rendre le ') + dateFR(e.due) : ''].filter(Boolean).join(' · '))}</small></span></a>${e.received ? '<span class="eqr-tag">Reçu</span>' : `<button type="button" class="btn small primary" data-rcv="${e.id}">Bien reçu</button>`}</div>`).join('')}</div></section>` : ''}
    <div class="eq-fbar"><div class="lt-wrap eq-ask-s"><label class="lt-s">${ic('search', 18)}<input class="lt-q" id="ak-q" type="search" placeholder="Nom, type ou n° de série…" value="${esc(askF.q)}" aria-label="Rechercher" enterkeyhint="search" autocomplete="off"></label></div>
    <div class="glance ev-glance eq-kpi"><a data-ast="free"><b>0</b><span>Disponible</span></a><a data-ast="busy"><b>0</b><span>Déjà pris</span></a><a data-ast="all"><b>0</b><span>Tout</span></a></div>
    <div class="btns eq-sels"><select class="in" id="ak-cat"><option value="">Tous les types</option>${cats.map(k => `<option value="${k}" ${askF.cat === k ? 'selected' : ''}>${esc(EQ_CATS[k].fr || EQ_CATS[k].l)}</option>`).join('')}</select></div></div>
    <div id="ak-body"></div>
    ${canAsk ? `<div class="card eq-ask"><b>Vous ne trouvez pas ce qu’il vous faut ?</b><span class="muted small">Décrivez votre besoin : le magasinier vous répond et vous attribue le matériel.</span><button type="button" class="btn primary block" id="ak-free">${ic('send', 18)} <span id="ak-free-l">Faire une demande de matériel</span></button></div>` : ''}`;
  draw();
  $('#ak-q').addEventListener('input', debounce(x => { askF.q = x.target.value; askF.n = 40; draw(); }, 150));
  $('#ak-cat').addEventListener('change', x => { askF.cat = x.target.value; askF.n = 40; draw(); });
  view.querySelectorAll('[data-ast]').forEach(x => x.onclick = () => { askF.st = x.dataset.ast; askF.n = 40; draw(); });
  view.addEventListener('click', async ev => {
    if (ev.target.closest('#ak-free')) { const q = askF.q.trim(); newEqReq(q ? { what0: q } : {}); return; }
    const a = ev.target.closest('[data-ask]'); if (a) { ev.preventDefault(); const e = all.find(x => x.id === a.dataset.ask); if (e) newEqReq({ eqId: e.id, cat: e.cat, what: eqName(e) }); return; }
    const r = ev.target.closest('[data-rcv]'); if (r) { ev.preventDefault(); const e = all.find(x => x.id === r.dataset.rcv); if (e) { e.received = { date: todayISO(), by: u }; await db.put('equipment', e); toast('Réception confirmée'); render(); } }
  });
}
/** fiche vue par le conducteur : l'essentiel, sans gestion */
async function vEquipLite(e) {
  const u = cloud.uid(), S = EQ_ST[eqState(e)], usable = eqUsable(e);
  setTop({ title: eqName(e), sub: 'Matériel · ' + eqRef(e), back: '#/equipment' });
  const myReq = (await pAll('eqreqs')).find(r => !r.deleted && r.eqId === e.id && r.owner === u && r.status === 'pending');
  const mine = e.stock === 'out' && e.holder === u;
  view.innerHTML = `<div class="card inc-head" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span>${eqStocked(e) ? `<span class="chip eq-stock s-${esc(e.stock)}">${esc(mine ? 'Chez vous' + (e.due ? ' · à rendre le ' + dateFR(e.due) : '') : e.stock === 'out' ? 'Déjà attribué' : eqStockFR(e))}</span>` : ''}</div>
      <div class="act-head-title">${esc(eqName(e))}</div>
      <div class="muted small">${esc(eqType(e))}${e.serial ? ' · N° ' + esc(e.serial) : ''}</div>
      <div class="ev-stats"><span><b>${eqLast(e) ? dateFR(eqLast(e)).slice(0, 5) : '—'}</b><small>dernier contrôle</small></span><span><b>${eqNext(e) ? dateFR(eqNext(e)).slice(0, 5) : '—'}</b><small>prochain</small></span><span><b>${eqP(e)?.l ? '' : ''}${e.gates ? (eqGatesOk(e) ? '✓' : '—') : '✓'}</b><small>mis en service</small></span></div>
      <div class="flow-btns" style="display:grid;gap:8px">
        ${mine && !e.received ? `<button class="btn primary" id="l-rcv">${ic('check', 18)} J’ai bien reçu ce matériel</button>` : ''}
        ${!mine && e.stock === 'store' && usable && cloud.canEdit('registers') ? (myReq ? `<a class="btn" href="#/eqreq/${myReq.id}">Demande envoyée</a>` : `<button class="btn primary" id="l-ask">${ic('send', 18)} Demander ce matériel</button>`) : ''}
        ${!usable && !mine ? `<p class="muted small" style="margin:0">Pas disponible pour le moment.</p>` : ''}
        ${mine ? `<button class="btn danger" id="l-ko">${ic('alert', 18)} Signaler un problème · hors service</button>` : ''}
      </div></div>
    ${e.manualLink ? `<a class="btn block" href="${esc(e.manualLink)}" target="_blank" rel="noopener" style="margin-bottom:12px">${ic('file', 18)} Notice d’utilisation</a>` : ''}`;
  $('#l-rcv')?.addEventListener('click', async () => { e.received = { date: todayISO(), by: u }; await db.put('equipment', e); toast('Réception confirmée'); render(); });
  $('#l-ask')?.addEventListener('click', () => newEqReq({ eqId: e.id, cat: e.cat, what: eqName(e) }));
  $('#l-ko')?.addEventListener('click', async () => {
    if (!await confirmBox('Mettre hors service ?', 'Le magasinier et l’EHS verront le problème. Ne l’utilisez plus.', 'Hors service')) return;
    e.outOfService = true; await db.put('equipment', e); toast('Signalé : hors service'); render();
  });
}
// ---------- v4.62 : demandes de matériel (le conducteur demande, le magasinier attribue et retire du stock) ----------
const RQ_ST = { pending: { fr: 'À traiter', c: '#F5B400', fg: '#1A1A1A' }, approved: { fr: 'Attribué', c: '#2E7D32', fg: '#fff' }, refused: { fr: 'Refusé', c: '#C62828', fg: '#fff' }, returned: { fr: 'Rendu', c: '#5C6B7A', fg: '#fff' }, cancelled: { fr: 'Annulé', c: '#7A8794', fg: '#fff' } };
const rqRef = r => 'DM-' + String(r.id || '').replace(/[^a-z0-9]/gi, '').slice(-5).toUpperCase();
function newEqReq(pre = {}) {
  const cats = Object.entries(EQ_CATS).filter(([k]) => ['plant', 'lifting', 'accessory', 'height', 'monitoring', 'other'].includes(k));
  let cat = pre.cat || '';
  openSheet(`<h3>Demande de matériel</h3>
    ${pre.eqId ? `<p class="muted small" style="margin-top:0">${esc(pre.what)}</p>` : `<label class="f" style="margin-top:0">Type</label><div class="chips-wrap" id="rq-c">${cats.map(([k, c]) => `<button type="button" class="pchip ${cat === k ? 'on' : ''}" data-c="${k}">${esc(c.fr)}</button>`).join('')}</div>
    <label class="f">Quoi ?</label><input class="in" id="rq-w" placeholder="ex. 2 élingues chaîne 2 t, 3 m" autocomplete="off" value="${esc(pre.what0 || '')}">`}
    ${pre.eqId ? '' : `<label class="f">Quantité</label><input class="in" id="rq-q" type="number" inputmode="numeric" min="1" value="1">`}
    <div class="row" style="gap:8px"><label class="grow"><span class="f">Du</span><input class="in" type="date" id="rq-from" value="${todayISO()}"></label><label class="grow"><span class="f">Au</span><input class="in" type="date" id="rq-to"></label></div>
    <label class="f">Zone / travail prévu</label><input class="in" id="rq-z" placeholder="ex. bâtiment B, pose des gaines" autocomplete="off">
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="rq-ok">${ic('send', 18)} Envoyer au magasin</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    el.querySelector('#rq-c')?.addEventListener('click', x => { const b = x.target.closest('[data-c]'); if (!b) return; cat = cat === b.dataset.c ? '' : b.dataset.c; el.querySelectorAll('#rq-c button').forEach(z => z.classList.toggle('on', z.dataset.c === cat)); });
    el.querySelector('#rq-ok').onclick = async () => {
      const what = pre.eqId ? pre.what : el.querySelector('#rq-w').value.trim();
      if (!what) { toast('Écrivez ce dont vous avez besoin'); return; }
      const r = await db.put('eqreqs', { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, status: 'pending', what, cat, eqId: pre.eqId || null, qty: Math.max(1, +el.querySelector('#rq-q')?.value || 1),
        from: el.querySelector('#rq-from').value || todayISO(), to: el.querySelector('#rq-to').value || null, zone: el.querySelector('#rq-z').value.trim(), byName: cloud.enabled ? cloud.myName() : '' });
      close(); toast('Demande envoyée au magasin'); location.hash = '#/eqreq/' + r.id;
    };
  });
}
// ---------- v4.63 : choix du matériel (équipements + articles en quantité), stock en quantité, vue par conducteur ----------
const eqName = e => e.name || EQ_FR[e.sub] || e.sub || eqRef(e);
const stLow = a => (a.qty || 0) <= (a.min || 0);
/** feuille : cocher des équipements disponibles et des quantités d'articles → onPicked(équipements, [{ a, n }]) */
function eqPickSheet(eqs, { title = 'Choisir le matériel', pre = [], cat = '', onPicked }) {
  const free = eqs.filter(e => !e.bulk && eqStocked(e) && e.stock === 'store' && eqUsable(e));
  const bulk = eqs.filter(e => e.bulk && !e.deleted && (e.qty || 0) > 0);
  if (!free.length && !bulk.length) {
    const wait = eqs.filter(e => !e.bulk && !e.deleted && eqStocked(e) && e.stock === 'store' && !eqUsable(e)).slice(0, 12);
    openSheet(`<h3>Rien n’est prêt à être attribué</h3><p class="muted small" style="margin-top:0">Un équipement doit être « Utilisable » : ses 3 feux verts et ses contrôles à jour.</p>
      ${wait.length ? `<div class="eq-person-l">${wait.map(e => `<a href="#/equip/${e.id}" data-close><span class="grow ellip">${esc(eqName(e))}</span><small>${esc(eqState(e) === 'gates' ? ['g1', 'g2', 'g3'].filter(g => !['ok', 'na'].includes(e.gates?.[g]?.st)).map(g => 'feu ' + g.slice(1)).join(', ') + ' à faire' : EQ_ST[eqState(e)].fr)}</small></a>`).join('')}</div>` : '<p class="small">Aucun équipement au magasin : enregistrez-en un d’abord.</p>'}
      <div style="display:grid;gap:10px;margin-top:12px"><button class="btn block" data-close>Fermer</button></div>`);
    return;
  }
  const sel = new Set(pre.filter(id => free.some(e => e.id === id))), qn = {}; let lim = 40;
  openSheet(`<h3>${esc(title)}</h3><p class="muted small" style="margin-top:0">Seul le matériel au magasin avec ses 3 feux verts et ses contrôles à jour apparaît.</p>
    <input class="in" type="search" id="rg-q" placeholder="Rechercher…" autocomplete="off" style="margin-bottom:8px"><div id="rg-l" class="eq-pick"></div>
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="rg-ok">Continuer</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
    const draw = () => {
      // v4.74 : le matériel demandé en premier, puis le même type ; recherche tolérante ; 40 lignes à la fois (gros magasin)
      const q = ltNorm(el.querySelector('#rg-q').value).trim(), toks = q.split(/\s+/).filter(Boolean), hit = e => !q || fuzzyHit(toks, ltNorm([e.name, EQ_FR[e.sub], e.sub, eqRef(e), e.serial].join(' ')));
      const rank = e => (pre.includes(e.id) ? 0 : cat && e.cat === cat ? 1 : 2);
      const B = bulk.filter(hit), all = free.filter(e => hit(e) || sel.has(e.id)).sort((a, b) => rank(a) - rank(b) || eqName(a).localeCompare(eqName(b), 'fr')), F = all.slice(0, lim), more = all.length - F.length;
      el.querySelector('#rg-l').innerHTML = (F.length ? `<div class="eq-pick-h">Équipements</div>${F.map(e => `<label class="perm-row"><span class="grow eq-pk-t"><b>${esc(eqName(e))}</b><small class="muted">${esc([eqRef(e), EQ_FR[e.sub] || EQ_CATS[e.cat]?.fr].join(' · '))}</small></span><input type="checkbox" data-pk="${e.id}" ${sel.has(e.id) ? 'checked' : ''}></label>`).join('')}${more > 0 ? `<button type="button" class="btn block" id="rg-more" style="margin-top:8px">Voir plus · encore ${more}</button>` : ''}` : '')
        + (B.length ? `<div class="eq-pick-h">Articles en quantité</div>${B.map(a => `<div class="perm-row"><span class="grow eq-pk-t"><b>${esc(a.name)}</b><small class="muted">${a.qty} ${esc(a.unit || 'pièces')} en stock</small></span><input class="in eq-qn" type="number" inputmode="numeric" min="0" max="${a.qty}" data-qn="${a.id}" value="${qn[a.id] || ''}" placeholder="0" aria-label="Quantité"></div>`).join('')}` : '')
        || '<p class="muted small">Rien ne correspond.</p>';
    };
    draw(); el.querySelector('#rg-q').oninput = debounce(() => { lim = 40; draw(); }, 150);
    el.querySelector('#rg-l').addEventListener('click', x => { if (x.target.closest('#rg-more')) { lim += 40; draw(); } });
    el.querySelector('#rg-l').onchange = x => { const k = x.target.dataset.pk; if (k) x.target.checked ? sel.add(k) : sel.delete(k); };
    el.querySelector('#rg-l').oninput = x => { const k = x.target.dataset.qn; if (k) qn[k] = Math.max(0, Math.floor(+x.target.value || 0)); };
    el.querySelector('#rg-ok').onclick = () => {
      const lines = bulk.filter(a => qn[a.id] > 0).map(a => ({ a, n: Math.min(qn[a.id], a.qty) }));
      if (!sel.size && !lines.length) { toast('Cochez un équipement ou indiquez une quantité'); return; }
      close(); setTimeout(() => onPicked(free.filter(e => sel.has(e.id)), lines), 380);
    };
  });
}
/** sorties d'articles en quantité vers une personne */
async function stOut(lines, uid, name, req = null) {
  const me = eqMe();
  for (const { a, n } of lines) { a.qty = Math.max(0, (a.qty || 0) - n); a.issues = [...(a.issues || []), { t: 'out', n, to: uid || null, toName: name, req, ...me }]; await db.put('equipment', a); }
}
/** attribution complète : équipements (avec la feuille d'attribution) + articles, puis signature du conducteur */
function eqGive(items, lines, { to = '', req = null, due = '', onSaved, onDone } = {}) {
  const finish = async (uid, name, info = {}) => { await stOut(lines, uid, name, req); await onSaved?.(uid, name); eqSignHandover({ kind: 'out', items, lines, uid, name, operator: info.operator || '', training: info.training || null, due: info.due || null, req, onDone: () => onDone?.(uid, name) }); };
  if (items.length) return eqAssignSheet(items, { to, req, due, onDone: finish });
  const people = Object.entries(DIR).filter(([, p]) => p?.active !== false).sort((a, b) => String(a[1]?.name || '').localeCompare(String(b[1]?.name || ''), 'fr'));
  openSheet(`<h3>Sortie de stock</h3><p class="muted small" style="margin-top:0">${esc(lines.map(l => `${l.n} ${l.a.unit || 'pièces'} · ${l.a.name}`).join(' · '))}</p>
    <label class="f">À qui ?</label>${people.length ? `<select class="in" id="so-u"><option value="">— Choisir —</option>${people.map(([id, p]) => `<option value="${esc(id)}" ${id === to ? 'selected' : ''}>${esc(p?.name || p?.email || id)}</option>`).join('')}</select>` : `<input class="in" id="so-n" placeholder="Nom du conducteur" autocomplete="off">`}
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="so-ok">Valider la sortie</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
    el.querySelector('#so-ok').onclick = async () => {
      const uid = el.querySelector('#so-u')?.value || '', name = uid ? personFull(uid) : (el.querySelector('#so-n')?.value || '').trim();
      if (!uid && !name) { toast('Choisissez la personne'); return; }
      close(); toast('Sortie de stock enregistrée'); finish(uid || null, name);
    };
  });
}
// ---------- v4.64 : signature du conducteur à la remise et au retour + bon PDF ----------
const eqSlipRows = (items, lines) => [...items.map(e => [eqName(e), eqRef(e), e.serial || '', '1']), ...lines.map(l => [l.a?.name || l.name, eqRef(l.a || l), '', `${l.n} ${(l.a?.unit || l.unit || '')}`])];
/** bon de sortie ou de retour signé (PDF) */
async function eqSlipPDF({ kind = 'out', items = [], lines = [], name = '', operator = '', training = null, due = null, sig = null, date = todayISO(), by = '' }) {
  toast('Préparation du bon…');
  const { jsPDF } = await lib('pdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' }), W = 210, M = 14, BR = [11, 45, 91], INK = [15, 27, 45], MU = [85, 97, 112];
  const title = kind === 'out' ? 'Bon de sortie de matériel' : 'Bon de retour de matériel';
  doc.setFillColor(...BR); doc.rect(0, 0, W, 14, 'F'); doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); doc.text(title, M, 9.2);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.text(PROJECT?.name || '', W - M, 9.2, { align: 'right' });
  doc.setTextColor(...INK); doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text(title, M, 28);
  doc.autoTable({ startY: 34, theme: 'plain', margin: { left: M, right: M }, styles: { fontSize: 9.5, cellPadding: 1.6, textColor: INK }, columnStyles: { 0: { cellWidth: 48, textColor: MU }, 1: { fontStyle: 'bold' } },
    body: [[kind === 'out' ? 'Remis à' : 'Rendu par', name || '—'], ...(operator ? [['Opérateur / machiniste', operator]] : []), ...(training ? [['Formation de conduite', `${training.type} · valable jusqu’au ${dateFR(training.until)}`]] : []), ...(kind === 'out' ? [['Notice et consignes', 'expliquées à la remise']] : []), ['Date', dateFR(date)], ...(due ? [['Retour prévu le', dateFR(due)]] : []), ['Magasinier', by || '—']] });
  doc.autoTable({ startY: doc.lastAutoTable.finalY + 6, theme: 'grid', margin: { left: M, right: M }, styles: { fontSize: 9, cellPadding: 2, textColor: INK, lineColor: [210, 216, 224], lineWidth: 0.2 }, headStyles: { fillColor: BR, textColor: 255 },
    head: [['Matériel', 'Réf.', 'N° de série', 'Quantité']], body: eqSlipRows(items, lines) });
  let y = doc.lastAutoTable.finalY + 10;
  doc.setFontSize(9); doc.setTextColor(...MU);
  doc.text(doc.splitTextToSize(kind === 'out' ? 'Je reconnais avoir reçu le matériel ci-dessus en bon état, avec sa notice et les consignes de sécurité, et m’engage à l’utiliser conformément à ces consignes et à le rendre à la date prévue.' : 'Matériel rendu au magasin à la date ci-dessus.', W - 2 * M), M, y);
  y += 12; doc.setTextColor(...INK); doc.setFont('helvetica', 'bold'); doc.text('Signature', M, y); doc.setFont('helvetica', 'normal');
  if (sig?.blobId) { try { const bl = await db.getBlob(sig.blobId); if (bl) { const url = await new Promise(rs => { const r = new FileReader(); r.onload = () => rs(r.result); r.readAsDataURL(bl); }); doc.addImage(url, 'JPEG', M, y + 3, 70, 28); } } catch { /* signature indisponible */ }
    doc.setFontSize(8.5); doc.setTextColor(...MU); doc.text(`${sig.name}${sig.badge ? ' · badge ' + sig.badge : ''} · ${dtFR(sig.at)}`, M, y + 36); }
  else { doc.setDrawColor(180); doc.rect(M, y + 3, 70, 28); }
  const file = new File([doc.output('blob')], `${kind === 'out' ? 'Bon-sortie' : 'Bon-retour'}-${(name || 'materiel').replace(/[^\w-]+/g, '_')}-${date}.pdf`, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title }); return; } catch { /* annulé */ return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
/** fait signer la personne sur le téléphone du magasinier, puis propose le bon PDF */
function eqSignHandover({ kind = 'out', items = [], lines = [], uid = null, name = '', operator = '', training = null, due = null, req = null, onDone }) {
  const what = eqSlipRows(items, lines).map(r => `${r[3] !== '1' ? r[3] + ' · ' : ''}${r[0]}`).join(' · ');
  setTimeout(() => personSignSheet({ title: kind === 'out' ? 'Signature à la remise' : 'Signature au retour', prefill: { name },
    intro: `${esc(what)}${due ? ` · retour prévu le ${dateFR(due)}` : ''}. ${kind === 'out' ? 'Le conducteur signe pour confirmer qu’il a reçu ce matériel en bon état, avec sa notice et les consignes de sécurité.' : 'La personne signe le retour du matériel.'}`, onSkip: () => onDone?.(),
    onSave: async sig => {
      const s = { name: sig.name, badge: sig.badge, blobId: sig.blobId, at: sig.at };
      // on modifie l'objet affiché lui-même : la fiche ouverte le réenregistre en la quittant
      for (const e of items) {
        const m = [...(e.moves || [])]; for (let i = m.length - 1; i >= 0; i--) if (m[i].t === (kind === 'out' ? 'out' : 'in')) { m[i] = { ...m[i], sig: s }; break; }
        e.moves = m; if (kind === 'out') e.received = { date: todayISO(), by: uid || null, sig: s };
        photoBy(e, [s.blobId]); await db.put('equipment', e);
      }
      for (const { a } of lines) {
        const is = [...(a.issues || [])];
        for (let i = is.length - 1; i >= 0; i--) if (is[i].t === 'out') { is[i] = { ...is[i], sig: s }; break; }
        a.issues = is; photoBy(a, [s.blobId]); await db.put('equipment', a);
      }
      if (req) { const r = await db.get('eqreqs', req); if (r) { r[kind === 'out' ? 'sign' : 'signBack'] = s; await db.put('eqreqs', r); } }
      const by = cloud.enabled ? cloud.myName() : '';
      openSheet(`<h3>${kind === 'out' ? 'Remise signée' : 'Retour signé'}</h3><p class="muted small" style="margin-top:0">Signé par ${esc(s.name)}. Le bon PDF peut être envoyé par mail ou Teams ; il reste aussi dans l’historique de chaque équipement.</p>
        <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="sl-pdf">${ic('download', 18)} Bon ${kind === 'out' ? 'de sortie' : 'de retour'} (PDF)</button><button class="btn block" data-close>Fermer</button></div>`, (el, close) => {
        el.querySelector('#sl-pdf').onclick = () => eqSlipPDF({ kind, items, lines, name: s.name, operator, training, due, sig: s, by });
        el.querySelector('[data-close]').addEventListener('click', () => onDone?.());
      });
    } }), 380);
}
async function newStockItem() {
  openSheet(`<h3>Nouvel article en stock</h3><p class="muted small" style="margin-top:0">Pour le petit matériel compté en quantité (gants, cônes, rubalise, disques…).</p>
    <label class="f">Article</label><input class="in" id="si-n" placeholder="ex. Gants anti-coupure taille 9" autocomplete="off">
    <div class="row" style="gap:8px"><label class="grow"><span class="f">Quantité</span><input class="in" id="si-q" type="number" inputmode="numeric" min="0" value="0"></label>
      <label class="grow"><span class="f">Unité</span><select class="in" id="si-u">${['pièces', 'paires', 'rouleaux', 'boîtes', 'mètres', 'litres'].map(u => `<option>${u}</option>`).join('')}</select></label></div>
    <label class="f">Alerte quand il reste</label><input class="in" id="si-m" type="number" inputmode="numeric" min="0" value="5">
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="si-ok">Créer l’article</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
    el.querySelector('#si-ok').onclick = async () => {
      const name = el.querySelector('#si-n').value.trim(); if (!name) { toast('Indiquez l’article'); return; }
      const q = Math.max(0, Math.floor(+el.querySelector('#si-q').value || 0));
      const a = await db.put('equipment', { owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, bulk: true, cat: 'stock', name, unit: el.querySelector('#si-u').value, qty: q, min: Math.max(0, +el.querySelector('#si-m').value || 0),
        issues: q ? [{ t: 'in', n: q, note: 'Stock de départ', ...eqMe() }] : [], reqs: [], next: {}, last: {}, checks: [], photos: [] });
      close(); location.hash = '#/stock/' + a.id;
    };
  });
}
async function vStockItem(id) {
  const a = await db.get('equipment', id);
  if (!a || a.deleted || !a.bulk) return vNotFound();
  await loadDir();
  const store = eqIsStore();
  setTop({ title: a.name, sub: 'Stock · ' + eqRef(a), back: '#/equipment' });
  const out = (a.issues || []).filter(i => i.t === 'out'), byWho = {};
  out.forEach(i => { const k = i.to || 'n:' + i.toName; (byWho[k] ||= { name: personFull(i.to, i.toName || '—'), n: 0 }).n += i.n; });
  view.innerHTML = `<div class="card inc-head" style="box-shadow:inset 4px 0 0 ${stLow(a) ? '#C62828' : '#2E7D32'}, var(--sh-2)">
      <div class="row wrap" style="gap:8px">${stLow(a) ? '<span class="stage-chip" style="--sc:#C62828;--sf:#fff">Stock bas</span>' : '<span class="stage-chip" style="--sc:#2E7D32;--sf:#fff">En stock</span>'}<span class="grow"></span><span class="muted small">${eqRef(a)}</span></div>
      <div class="st-big"><b>${a.qty || 0}</b><span>${esc(a.unit || 'pièces')}</span></div>
      <div class="muted small">Alerte à ${a.min || 0} ${esc(a.unit || 'pièces')} · ${out.reduce((t, i) => t + i.n, 0)} sortis au total</div>
      ${store ? `<div class="flow-btns"><div class="flow-2"><button class="btn" id="st-in">${ic('plus', 18)} Entrée</button><button class="btn primary" id="st-out">${ic('user', 18)} Sortie</button></div></div>` : ''}</div>
    ${Object.keys(byWho).length ? `<div class="section-head"><span>Sorti par personne</span></div><div class="card">${Object.values(byWho).sort((x, y) => y.n - x.n).map(w => `<div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)"><span class="grow">${esc(w.name)}</span><b>${w.n} ${esc(a.unit || '')}</b></div>`).join('')}</div>` : ''}
    <div class="section-head"><span>Mouvements</span></div>
    <div class="card">${(a.issues || []).length ? `<ol class="history">${[...a.issues].reverse().map(i => `<li class="${i.t === 'in' ? 'h-approve' : ''}"><span><b>${i.t === 'in' ? 'Entrée' : 'Sortie'} · ${i.n} ${esc(a.unit || '')}${i.t === 'out' ? ' → ' + esc(personFull(i.to, i.toName || '—')) : ''}</b> <span class="muted">par ${esc(personFull(i.by, i.byName || '—'))}</span>${i.note ? `<q>${esc(i.note)}</q>` : ''}</span><small>${dateFR(i.date)}</small></li>`).join('')}</ol>` : '<p class="muted small" style="margin:0">Pas encore de mouvement.</p>'}</div>
    ${store ? `<div class="flow-2" style="margin-top:16px"><button class="btn" id="st-min">Seuil d’alerte</button><button class="btn danger" id="st-del">${ic('trash')} Supprimer</button></div>` : ''}`;
  $('#st-out')?.addEventListener('click', () => { if (!(a.qty > 0)) { toast('Plus de stock'); return; } promptNumber('Sortie', `Combien de ${a.unit || 'pièces'} ? (${a.qty} en stock)`).then(n => { n = Math.min(a.qty, Math.floor(n || 0)); if (n > 0) eqGive([], [{ a, n }], { onDone: () => render() }); }); });
  $('#st-in')?.addEventListener('click', async () => { const n = Math.floor(await promptNumber('Entrée', `Combien de ${a.unit || 'pièces'} reçus ?`) || 0); if (n <= 0) return; a.qty = (a.qty || 0) + n; a.issues = [...(a.issues || []), { t: 'in', n, note: 'Livraison', ...eqMe() }]; await db.put('equipment', a); toast('Entrée enregistrée'); render(); });
  $('#st-min')?.addEventListener('click', async () => { const n = await promptNumber('Seuil d’alerte', 'Alerte quand il reste combien ?'); if (n == null || n < 0) return; a.min = Math.floor(n); await db.put('equipment', a); render(); });
  $('#st-del')?.addEventListener('click', async () => { if (await confirmBox('Supprimer cet article ?', '', 'Supprimer')) { await db.remove('equipment', a.id); location.replace('#/equipment'); } });
}
/** « Par conducteur » : qui a quoi, retours en retard, réception à confirmer */
function eqPeopleHTML(all, { give = eqIsStore() } = {}) {
  const G = {};
  all.filter(e => !e.bulk && e.stock === 'out').forEach(e => { const k = e.holder || 'n:' + (e.holderName || '—'); (G[k] ||= { k, uid: e.holder, name: eqHolder(e), items: [] }).items.push(e); });
  const groups = Object.values(G).sort((x, y) => y.items.filter(eqLate).length - x.items.filter(eqLate).length || x.name.localeCompare(y.name, 'fr'));
  const store = eqIsStore();
  return `${give ? `<button class="btn block" id="pp-give" style="margin-bottom:10px">${ic('plus', 18)} Attribuer du matériel</button>` : ''}
    ${groups.map(g => { const late = g.items.filter(eqLate).length, todo = g.items.filter(e => !e.received).length; return `<div class="card eq-person">
      <div class="row" style="gap:10px"><span class="p-av">${initialsOf(g.name)}</span><span class="grow"><b>${esc(g.name)}</b><small class="muted">${g.items.length} équipement${g.items.length > 1 ? 's' : ''}${late ? ` · <span class="eq-late">${late} en retard</span>` : ''}${todo ? ` · ${todo} à confirmer` : ''}</small></span>
        ${store ? `<button class="btn small eq-tap eq-ret" data-pret="${esc(g.k)}">Tout rendu</button>` : g.uid === cloud.uid() && todo ? `<button class="btn small primary" data-prcv="${esc(g.k)}">Bien reçu</button>` : ''}</div>
      <div class="eq-person-l">${g.items.map(e => `<a href="#/equip/${e.id}" class="${eqLate(e) ? 'late' : ''}"><span class="grow ellip">${esc(eqName(e))}</span><small>${eqLate(e) ? '<span class="eq-late">en retard</span> · ' : ''}${e.due ? 'retour ' + dateFR(e.due).slice(0, 5) : ''}${e.received ? '' : `${e.due || eqLate(e) ? ' · ' : ''}à confirmer`}</small></a>`).join('')}</div></div>`; }).join('') || '<p class="muted small" style="margin:0 4px 8px">Aucun matériel attribué pour le moment.</p>'}`;
}
function eqPeopleBind(all, groupsRender) {
  const G = k => all.filter(e => !e.bulk && e.stock === 'out' && (e.holder || 'n:' + (e.holderName || '—')) === k);
  $('#pp-give')?.addEventListener('click', async () => eqPickSheet((await pAll('equipment')).filter(e => !e.deleted).map(e => e.bulk ? e : eqNorm(e)), { title: 'Attribuer du matériel', onPicked: (items, lines) => eqGive(items, lines, { onDone: groupsRender }) }));
  view.querySelectorAll('[data-pret]').forEach(b => b.onclick = async () => {
    const l = G(b.dataset.pret); if (!await confirmBox(`Tout est rendu (${l.length}) ?`, 'Les équipements reviennent au magasin en bon état. S’il y a de la casse, faites le retour depuis la fiche de l’équipement.', 'Oui, rendu')) return;
    const who = eqHolder(l[0]);
    for (const e of l) { Object.assign(e, { stock: 'store', holder: null, holderName: '', operator: '', since: null, due: null, received: null }); e.moves = [...(e.moves || []), { t: 'in', ok: true, ...eqMe() }]; await db.put('equipment', e); }
    toast('Matériel rendu au magasin'); eqSignHandover({ kind: 'in', items: l, name: who, onDone: groupsRender });
  });
  view.querySelectorAll('[data-prcv]').forEach(b => b.onclick = async () => { for (const e of G(b.dataset.prcv).filter(x => !x.received)) { e.received = { date: todayISO(), by: cloud.uid() }; await db.put('equipment', e); } toast('Réception confirmée'); groupsRender(); });
}
const rqF = { tab: '' };
async function vEqReqList() {
  const store = eqIsStore(), u = cloud.uid();
  setTop({ title: store ? 'Demandes reçues' : 'Mes demandes', sub: PROJECT?.name || '', back: '#/equipment' });
  await loadDir();
  const all = (await pAll('eqreqs')).filter(r => !r.deleted && (store || r.owner === u)).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  rqF.tab ||= store ? 'pending' : 'mine';
  const tabs = store ? [['pending', 'À traiter'], ['approved', 'En cours'], ['all', 'Toutes']] : [['mine', 'Mes demandes']];
  const list = all.filter(r => rqF.tab === 'pending' ? r.status === 'pending' : rqF.tab === 'approved' ? r.status === 'approved' : true);
  view.innerHTML = `${store ? '<p class="eq-intro">Les demandes des conducteurs arrivent ici : ouvrez-en une pour attribuer le matériel ou refuser.</p>' : ''}${!store && cloud.canEdit('registers') ? `<button class="btn primary big mod-new eq-cta" id="rq-new">${ic('send')}<span>Demander du matériel<small>Le magasinier choisit le matériel disponible et vous l’attribue</small></span></button>` : ''}
    ${tabs.length > 1 ? `<div class="inc-tabs" style="margin-bottom:12px">${tabs.map(([k, l]) => `<button type="button" class="${rqF.tab === k ? 'on' : ''}" data-rt="${k}">${esc(l)} <b>${all.filter(r => k === 'pending' ? r.status === 'pending' : k === 'approved' ? r.status === 'approved' : true).length}</b></button>`).join('')}</div>` : ''}
    <div class="rq-cards">${list.map(r => { const S = RQ_ST[r.status] || RQ_ST.pending; return `<a class="card link inc-card" href="#/eqreq/${r.id}" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-1)">
      <div class="row" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span><span class="grow"></span><span class="muted small">${rqRef(r)}</span></div>
      <div class="act-title">${r.qty > 1 ? r.qty + ' × ' : ''}${esc(r.what)}</div>
      <div class="muted small act-meta"><span class="ellip">${esc([personFull(r.owner, r.byName), r.from ? 'dès le ' + dateFR(r.from) : '', r.zone].filter(Boolean).join(' · '))}</span></div></a>`; }).join('') || '<div class="empty">Aucune demande.</div>'}</div>`;
  $('#rq-new')?.addEventListener('click', () => newEqReq());
  view.querySelectorAll('[data-rt]').forEach(b => b.onclick = () => { rqF.tab = b.dataset.rt; render(); });
}
async function vEqReq(id) {
  const r = await db.get('eqreqs', id);
  if (!r || r.deleted) return vNotFound();
  await loadDir();
  const store = eqIsStore(), mine = r.owner === cloud.uid(), S = RQ_ST[r.status] || RQ_ST.pending;
  setTop({ title: 'Demande ' + rqRef(r), sub: 'Demandes de matériel', back: '#/eqreqs' });
  const eqs = (await pAll('equipment')).filter(e => !e.deleted).map(e => e.bulk ? e : eqNorm(e));
  const given = eqs.filter(e => (r.eqIds || []).includes(e.id));
  const D = r.decision;
  view.innerHTML = `<div class="card inc-head" style="box-shadow:inset 4px 0 0 ${S.c}, var(--sh-2)">
      <div class="row wrap" style="gap:8px"><span class="stage-chip" style="--sc:${S.c};--sf:${S.fg}">${S.fr}</span><span class="grow"></span><span class="muted small">${rqRef(r)}</span></div>
      <div class="act-head-title">${r.qty > 1 ? r.qty + ' × ' : ''}${esc(r.what)}</div>
      <div class="muted small">${esc([EQ_CATS[r.cat]?.fr, 'demandé par ' + personFull(r.owner, r.byName), r.createdAt ? dateFR(r.createdAt.slice(0, 10)) : ''].filter(Boolean).join(' · '))}</div>
      <div class="ev-stats"><span><b>${r.from ? dateFR(r.from).slice(0, 5) : '—'}</b><small>du</small></span><span><b>${r.to ? dateFR(r.to).slice(0, 5) : '—'}</b><small>au</small></span>${r.eqId ? '' : `<span><b>${r.qty || 1}</b><small>quantité</small></span>`}</div>
      ${r.zone ? `<p class="small" style="margin:8px 0 0">${esc(r.zone)}</p>` : ''}
      ${D ? `<div class="notice ${r.status === 'refused' ? 'warn' : ''} small" style="margin-top:8px">${r.status === 'refused' ? 'Refusé' : 'Traité'} par ${esc(personFull(D.by, D.byName))} le ${dateFR(D.date)}${D.note ? ' · ' + esc(D.note) : ''}</div>` : ''}
      <div class="flow-btns">
        ${store && r.status === 'pending' ? `<div class="flow-2"><button class="btn danger" id="rq-ref">Refuser</button><button class="btn primary" id="rq-give">${ic('user', 18)} Attribuer du matériel</button></div>` : ''}
        ${store && r.status === 'approved' ? `<button class="btn primary block" id="rq-back">${ic('undo', 18)} Matériel rendu</button>` : ''}
        ${mine && r.status === 'pending' ? `<button class="btn block" id="rq-cancel" style="margin-top:8px">Annuler la demande</button>` : ''}
        ${r.sign ? `<button class="btn block" id="rq-slip" style="margin-top:8px">${ic('download', 18)} Bon de sortie signé (PDF)</button>` : ''}
      </div></div>
    ${given.length || (r.bulk || []).length ? `<div class="section-head"><span>Matériel attribué</span></div><div class="rq-cards">${given.map(e => `<a class="card link inc-card" href="#/equip/${e.id}"><div class="act-title">${esc(eqName(e))}</div><div class="muted small">${esc([eqRef(e), eqStockFR(e), e.stock === 'out' ? (e.received ? 'reçu le ' + dateFR(e.received.date) : 'réception à confirmer') : ''].filter(Boolean).join(' · '))}</div></a>`).join('')}${(r.bulk || []).map(l => `<a class="card link inc-card" href="#/stock/${l.id}"><div class="act-title">${l.n} ${esc(l.unit)} · ${esc(l.name)}</div><div class="muted small">Sortie de stock</div></a>`).join('')}</div>` : ''}`;
  $('#rq-slip')?.addEventListener('click', () => eqSlipPDF({ kind: 'out', items: given.filter(e => !e.bulk), lines: (r.bulk || []).map(l => ({ ...l, a: null })), name: r.sign.name, due: r.to || null, sig: r.sign, date: r.decision?.date || todayISO(), by: personFull(r.decision?.by, r.decision?.byName || '') }));
  $('#rq-cancel')?.addEventListener('click', async () => { if (!await confirmBox('Annuler la demande ?', '', 'Annuler la demande')) return; r.status = 'cancelled'; await db.put('eqreqs', r); render(); });
  $('#rq-ref')?.addEventListener('click', () => openSheet(`<h3>Refuser la demande</h3><label class="f" style="margin-top:0">Raison</label><input class="in" id="rr-t" placeholder="ex. plus en stock avant lundi" autocomplete="off">
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn danger block" id="rr-ok">Refuser</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
    el.querySelector('#rr-ok').onclick = async () => { const note = el.querySelector('#rr-t').value.trim(); if (!note) { toast('Indiquez la raison'); return; } r.status = 'refused'; r.decision = { note, ...eqMe() }; await db.put('eqreqs', r); close(); render(); };
  }));
  $('#rq-give')?.addEventListener('click', () => eqPickSheet(eqs, { pre: r.eqId ? [r.eqId] : [], cat: r.cat || '', onPicked: (items, lines) => eqGive(items, lines, { to: r.owner, req: r.id, due: r.to || '', onSaved: async () => {
    r.status = 'approved'; r.eqIds = items.map(e => e.id); r.bulk = lines.map(l => ({ id: l.a.id, name: l.a.name, n: l.n, unit: l.a.unit || '' })); r.decision = { ...eqMe() }; await db.put('eqreqs', r); }, onDone: () => render() }) }));
  $('#rq-back')?.addEventListener('click', async () => {
    if (!await confirmBox('Tout le matériel est rendu ?', 'Il retourne au magasin en bon état. S’il est abîmé, faites plutôt le retour depuis la fiche de l’équipement.', 'Oui, rendu')) return;
    const back = given.filter(x => !x.bulk && x.stock === 'out'), who = back[0] ? eqHolder(back[0]) : personFull(r.owner, r.byName);
    for (const e of back) { Object.assign(e, { stock: 'store', holder: null, holderName: '', operator: '', since: null, due: null, received: null }); e.moves = [...(e.moves || []), { t: 'in', ok: true, req: r.id, ...eqMe() }]; await db.put('equipment', e); }
    r.status = 'returned'; r.returned = eqMe(); await db.put('eqreqs', r); toast('Matériel rendu au magasin');
    if (back.length) eqSignHandover({ kind: 'in', items: back, name: who, req: r.id, onDone: () => render() }); else render();
  });
}
// ---------- Accueil : « Mes éléments à faire, vérifier ou suivre » (logique Oasis, un bloc par sujet) ----------
async function homeInbox(acts, subs, prof, opt = {}) {
  await loadStaff();
  const u = cloud.uid(), L = myLists(acts), team = teamOn(), admin = cloud.isAdmin();
  const R = (href, ref, title, sub, date, badge, late) => ({ href, ref, title, sub, date, badge, late });
  const incs = (await pAll('incidents')).filter(i => !i.deleted && i.stage !== 'draft');
  const incA = canValidateInc();
  const incLbl = i => i.stage === 'validate' ? 'À valider' : i.stage === 'review' ? 'À clôturer' : 'Enquête à mener';
  const incMine = incs.filter(i => (incA && (i.stage === 'validate' || i.stage === 'review')) || (i.stage === 'investigation' && team && incEditors(i).includes(u)));
  const incGr = incs.filter(i => incGrave(i) && !incMine.includes(i) && !['closed', 'cancelled'].includes(i.stage));
  const perms = (await pAll('permits')).filter(p => !p.deleted), rams = (await pAll('rams')).filter(r => !r.deleted);
  const recent = x => (Date.now() - new Date(x || 0)) < 7 * 864e5;
  const mets = (await pAll('metrics')).filter(m => !m.deleted);
  const eqs = (await pAll('equipment')).filter(e => !e.deleted && !e.bulk).map(eqNorm).filter(e => ['due', 'overdue'].includes(eqState(e)) && (admin || e.owner === u));
  const eqRaw = (await pAll('equipment')).filter(e => !e.deleted), eqAll = eqRaw.filter(e => !e.bulk).map(eqNorm), isStore = eqIsStore() && cloud.can('registers');
  const lateRet = isStore ? eqAll.filter(eqLate) : [], lowSt = isStore ? eqRaw.filter(e => e.bulk && stLow(e)) : [];
  const mreq = eqIsStore() && cloud.can('registers') ? (await pAll('eqreqs')).filter(r => !r.deleted && r.status === 'pending') : [];
  const gateEq = eqIsEhs() && cloud.can('registers') ? eqAll.filter(e => e.stock !== 'scrap' && e.gates && ['g1', 'g3'].some(g => !e.gates[g]?.st)) : [];
  const myEq = eqAll.filter(e => e.stock === 'out' && e.holder && e.holder === u);
  const evInv = (await pAll('events')).filter(e => !e.deleted && (e.participants || []).includes(u) && (e.date || '') >= todayISO()).sort((x, y) => (x.date + (x.time || '')).localeCompare(y.date + (y.time || '')));
  const kb = (await kbAll()).filter(kbToRead);
  const B = [
    { k: 'todo', t: 'Mes actions à faire', c: '#2E7D32', icon: 'action', acts: L.todo },
    { k: 'verify', t: 'Mes actions à vérifier', c: '#6A4BC4', icon: 'check', acts: L.approve },
    { k: 'assigned', t: 'Actions ouvertes que j’ai assignées', c: '#0B2D5B', icon: 'users', acts: L.assigned },
    { k: 'inc', t: 'Incidents en attente de moi', c: '#C62828', icon: 'siren', rows: [...incMine.map(i => R('#/incident/' + i.id, i.ref, i.title || i.ref, [incLbl(i), subs[i.subId]?.name].filter(Boolean).join(' · '), i.date, SEV[i.severity] ? { t: SEV[i.severity].fr, c: SEV[i.severity].c, fg: SEV[i.severity].fg } : null)),
      ...incGr.map(i => R('#/incident/' + i.id, i.ref, i.title || i.ref, 'Incident grave en cours', i.date, SEV[i.severity] ? { t: SEV[i.severity].fr, c: SEV[i.severity].c, fg: SEV[i.severity].fg } : null))] },
    { k: 'appr', t: 'Permis et RAMS en attente de mon approbation', c: '#B45309', icon: 'permit', rows: [...perms.filter(p => p.status === 'pending' && p.approver === u).map(p => R('#/permit/' + p.id, p.ref, `${PERMIT_TYPES[p.type]?.fr || 'Permis'} · ${p.description || ''}`, `Étape ${p.step + 1}/${flowOf('permit').length} · ${subs[p.subId]?.name || ''}`, p.startDate, { t: 'À approuver', c: '#F5B400', fg: '#1A1A1A' })),
      ...rams.filter(r => r.status === 'pending' && r.approver === u).map(r => R('#/rams/' + r.id, r.ref, `RAMS · ${r.name || ''}`, `Étape ${(r.step || 0) + 1}/${flowOf('rams').length}`, r.startDate, { t: 'À approuver', c: '#F5B400', fg: '#1A1A1A' }))] },
    { k: 'req', t: 'Mes demandes de permis et RAMS', c: '#37474F', icon: 'rams', rows: [...perms.filter(p => p.owner === u && (p.status === 'pending' || (p.status === 'refused' && recent(p.refusal?.at)) || (p.status === 'approved' && p.endDate >= todayISO()))).map(p => R('#/permit/' + p.id, p.ref, `${PERMIT_TYPES[p.type]?.fr || 'Permis'} · ${p.description || ''}`, p.status === 'refused' ? (p.refusal?.note || 'Refusé') : p.status === 'pending' ? `En attente · étape ${p.step + 1}/${flowOf('permit').length}` : 'Approuvé', p.startDate, PSTATUS[p.status] ? { t: PSTATUS[p.status].fr, c: PSTATUS[p.status].c, fg: PSTATUS[p.status].fg } : null, p.status === 'refused')),
      ...rams.filter(r => r.owner === u && (r.status === 'pending' || (r.status === 'refused' && recent(r.refusal?.at)))).map(r => R('#/rams/' + r.id, r.ref, `RAMS · ${r.name || ''}`, r.status === 'refused' ? (r.refusal?.note || 'Refusée') : `En attente · étape ${(r.step || 0) + 1}/${flowOf('rams').length}`, r.startDate, RSTATUS[r.status] ? { t: RSTATUS[r.status].fr, c: RSTATUS[r.status].c, fg: RSTATUS[r.status].fg } : null, r.status === 'refused'))] },
    { k: 'met', t: 'Indicateurs HSE à valider ou à corriger', c: '#0B7285', icon: 'chart', rows: [...mets.filter(canValidate).map(m => R('#/metric/' + m.id, metRef(m), `Indicateurs ${metLabel(m)}`, `${nf(metHours(m))} h · par ${personFull(m.owner, m.reporterName || '—')}`, null, { t: 'À valider', c: '#F5B400', fg: '#1A1A1A' })),
      ...mets.filter(m => m.owner === u && m.status === 'returned').map(m => R('#/metric/' + m.id, metRef(m), `Indicateurs ${metLabel(m)}`, m.returned?.note || 'Renvoyé', null, { t: 'Renvoyé', c: '#C62828' }, true))] },
    { k: 'eq', t: 'Équipements à contrôler', c: '#AD1457', icon: 'extinguisher', rows: eqs.map(e => R('#/equip/' + e.id, eqRef(e), e.name || e.sub || eqType(e), [eqType(e), e.zone ? 'Zone ' + e.zone : ''].filter(Boolean).join(' · '), eqNext(e), { t: EQ_ST[eqState(e)].fr, c: EQ_ST[eqState(e)].c, fg: EQ_ST[eqState(e)].fg }, eqState(e) === 'overdue')) },
    { k: 'mreq', t: 'Demandes de matériel à traiter', c: '#B45309', icon: 'clipboard', rows: mreq.map(r => R('#/eqreq/' + r.id, rqRef(r), `${r.qty > 1 ? r.qty + ' × ' : ''}${r.what}`, personFull(r.owner, r.byName), r.from, { t: 'À traiter', c: '#F5B400', fg: '#1A1A1A' })) },
    { k: 'gate', t: 'Équipements : feux verts à valider', c: '#5C6B7A', icon: 'extinguisher', rows: gateEq.map(e => R('#/equip/' + e.id, eqRef(e), e.name || EQ_FR[e.sub] || e.sub || eqType(e), !e.gates.g1?.st ? 'Feu 1 · commande' : !e.gates.g2?.st ? 'Feu 2 · documents de livraison, puis feu 3' : 'Feu 3 · mise en service', e.arrival, { t: 'Mise en service', c: '#5C6B7A' })) },
    { k: 'mret', t: 'Retours de matériel en retard', c: '#C62828', icon: 'clock', rows: lateRet.map(e => R('#/equip/' + e.id, eqRef(e), eqName(e), 'Chez ' + eqHolder(e), e.due, { t: 'En retard', c: '#C62828' }, true)) },
    { k: 'mlow', t: 'Stock bas', c: '#B45309', icon: 'alert', rows: lowSt.map(a => R('#/stock/' + a.id, '', a.name, `${a.qty || 0} ${a.unit || 'pièces'} · alerte à ${a.min || 0}`, null, { t: 'Stock bas', c: '#B45309' })) },
    { k: 'mymat', t: 'Matériel attribué à moi', c: '#2E7D32', icon: 'extinguisher', rows: myEq.map(e => R('#/equip/' + e.id, eqRef(e), eqName(e), [e.operator ? 'Opérateur : ' + e.operator : eqType(e), e.due ? 'retour le ' + dateFR(e.due) : ''].filter(Boolean).join(' · '), e.due || eqNext(e), !e.received ? { t: 'À confirmer', c: '#F5B400', fg: '#1A1A1A' } : eqLate(e) ? { t: 'Retour en retard', c: '#C62828' } : { t: EQ_ST[eqState(e)].fr, c: EQ_ST[eqState(e)].c, fg: EQ_ST[eqState(e)].fg }, eqLate(e) || eqState(e) === 'overdue')) },
    { k: 'evinv', t: 'Formations et réunions où je suis invité', c: '#6A1B9A', icon: 'megaphone', rows: evInv.map(e => R('#/event/' + e.id, '', `${(EVENT_TYPES[e.type] || EVENT_TYPES.comm).l} · ${e.title || ''}`, [e.time ? 'à ' + e.time : '', e.zone ? 'zone ' + e.zone : '', e.presenter ? 'par ' + e.presenter : ''].filter(Boolean).join(' · '), e.date, { t: e.date === todayISO() ? 'Aujourd’hui' : 'Invité', c: '#6A1B9A' })) },
    { k: 'scert', t: 'Certificats du personnel à renouveler', c: '#0B7285', icon: 'users', rows: (admin ? Object.values(subs) : []).filter(x => !x.archived).flatMap(x => staffAlerts(x).map(({ w, c }) => R('#/sub/' + x.id, '', `${w.name} · ${c.type}`, x.name, c.expiry, { t: docState(c).fr, c: docState(c).c }, docState(c).k === 'expired'))) },
    { k: 'sdoc', t: 'Documents d’entreprise à renouveler', c: '#6D4C41', icon: 'file', rows: (admin ? Object.values(subs) : []).filter(x => !x.archived).flatMap(x => subDocAlerts(x).map(d => R('#/sub/' + x.id, '', `${x.name} · ${d.type}`, d.label || '', d.expiry, { t: docState(d).fr, c: docState(d).c }, docState(d).k === 'expired'))) },
    { k: 'kb', t: 'À lire et confirmer', c: '#1565C0', icon: 'file', rows: kb.map(a => R('#/kb/' + a.id, '', a.name, a.category || '', null, null)) },
  ].filter(b => team || ['todo'].includes(b.k) || (b.rows && b.rows.length));
  const n = b => (b.acts || b.rows).length;
  const any = B.some(n);
  // aperçu de l'accueil : les premiers éléments à traiter (les plus urgents d'abord)
  TODO_TOP = B.filter(b => !['assigned', 'req', 'mymat'].includes(b.k)).flatMap(b => b.acts ? b.acts.map(a => ({ href: '#/action/' + a.id, title: a.observation || a.corrective || 'Action', ref: actionRef(a) || (a.zone ? 'Zone ' + String(a.zone).replace(/^zone\s+/i, '') : ''), sub: [b.t, actionRef(a)].filter(Boolean).join(' · '), date: a.dueDate, late: isLate(a), c: b.c, icon: b.icon }))
    : (b.rows || []).map(r => ({ ...r, sub: [b.t, r.ref].filter(Boolean).join(' · '), c: b.c, icon: b.icon })))
    .sort((x, y) => (y.late ? 1 : 0) - (x.late ? 1 : 0) || String(x.date || '9').localeCompare(String(y.date || '9')));
  setTodoBadge(B.filter(b => !['assigned', 'req', 'mymat'].includes(b.k)).reduce((t, b) => t + n(b), 0));
  if (opt.todo) return todoLayout(B, subs);
  const head = b => `<div class="ib-h"><span class="ib-dot" style="--c:${b.c}">${ic(b.icon, 16)}</span><b>${esc(b.t)}</b><span class="ib-n">${n(b)}</span></div>`;
  const row = r => opt.todo ? todoRow(r, B.find(b => b.rows && b.rows.includes(r))) : `<a class="ib-row ${r.late ? 'late' : ''}" href="${r.href}"><span class="grow"><b class="ellip">${esc(r.title)}</b><small class="ellip">${esc([r.ref, r.sub].filter(Boolean).join(' · '))}</small></span>${r.date ? `<span class="ib-date">${dateFR(r.date)}</span>` : ''}${r.badge ? `<span class="stage-chip" style="--sc:${r.badge.c};--sf:${r.badge.fg || '#fff'}">${esc(r.badge.t)}</span>` : ''}</a>`;
  const block = b => `<section class="ib-block ${n(b) ? '' : 'ib-empty'}">${head(b)}
    ${b.acts ? (b.acts.length ? `<div class="ib-phone">${b.acts.slice(0, 4).map(a => opt.todo ? todoActRow(a, subs) : actionCard(a, subs)).join('')}${b.acts.length > 4 ? `<a class="ib-more" href="#/actions">Voir les ${b.acts.length}</a>` : ''}</div><div class="ib-pc">${itemsTable(b.acts.slice(0, 12), subs, prof)}${b.acts.length > 12 ? `<a class="ib-more" href="#/actions">Voir les ${b.acts.length}</a>` : ''}</div>` : '<p class="ib-none">Aucun élément</p>')
      : (b.rows.length ? `<div class="ib-rows">${b.rows.slice(0, 6).map(row).join('')}</div>` : '<p class="ib-none">Aucun élément</p>')}</section>`;
  return `<div id="my-items"><h2 class="items-title">Mes éléments à faire, vérifier ou suivre</h2>
    ${any ? `<div class="ib-grid">${B.map(block).join('')}</div>` : '<p class="empty ib-allclear">Rien à faire pour l’instant</p>'}</div>`;
}

// ---------- téléphone : onglets « À faire » et « Menu » ----------
let lastTodoN = 0, TODO_TOP = [];
function setTodoBadge(n = lastTodoN) {
  lastTodoN = n;
  const tb = document.getElementById('todo-banner');
  if (tb) {
    tb.hidden = !n;
    // v5.23 : carte « À faire » façon Atlas — le nombre en grand, les deux plus urgents, rouge seulement pour le retard
    const due = r => { if (!r.date) return ''; const d = String(r.date).slice(0, 10), k = daysTo(d);
      return r.late ? `<span class="t-badge late">${ic('clock', 14)}${k < 0 ? `${-k} j de retard` : 'En retard'}</span>` : k === 0 ? `<span class="t-badge soon">${ic('clock', 14)}Aujourd’hui</span>` : `<span class="tb-date">${dateFR(d).slice(0, 5)}</span>`; };
    tb.innerHTML = `<div class="tb-head"><span><span class="tb-k">À faire</span><span class="tb-big"><b>${n}</b><span>${n > 1 ? 'éléments' : 'élément'}</span></span></span><span class="tb-all">Tout voir ${ic('chevron', 16)}</span></div>
      ${TODO_TOP.slice(0, 2).map(r => `<span class="tb-row" data-go="${esc(r.href)}"><span class="t-tile">${ic(r.icon, 20)}</span><span class="grow"><b class="ellip">${esc(r.title || '—')}</b><span class="tb-meta">${due(r)}<small class="ellip">${esc(r.ref || '')}</small></span></span><span class="t-chev">${ic('chevron', 18)}</span></span>`).join('')}`;
    tb.onclick = e => { const g = e.target.closest('[data-go]'); if (g) { e.preventDefault(); location.hash = g.dataset.go; } };
  }
  document.querySelectorAll('#tabbar a[data-tab="todo"]').forEach(t => {
    let b = t.querySelector('.tab-badge');
    if (!n) { b?.remove(); t.removeAttribute('aria-label'); return; }
    if (!b) { b = document.createElement('i'); b.className = 'tab-badge'; b.setAttribute('aria-hidden', 'true'); t.appendChild(b); }
    b.textContent = n > 99 ? '99+' : n; t.setAttribute('aria-label', `À faire, ${n} éléments`);
  });
}
// ---------- À faire (style v5.22) : tuile neutre = le type, badge = le statut, rouge réservé au retard ----------
function todoDue(a) {
  if (a.status === 'Closed' || !a.dueDate) return '';
  const n = daysTo(a.dueDate);
  if (n < 0) return `<span class="t-badge late">${ic('clock', 14)}${-n} j de retard</span>`;
  if (n === 0) return `<span class="t-badge soon">${ic('clock', 14)}Aujourd’hui</span>`;
  if (n === 1) return `<span class="t-badge soon">${ic('clock', 14)}Demain</span>`;
  return `<span class="t-badge">${ic('clock', 14)}Dans ${n} j</span>`;
}
function todoActRow(a, subs) {
  const team = teamOn();
  const who = !team ? '' : a.status === 'To verify'
    ? `<small class="t-who">${ic('shield', 14)} À vérifier par ${esc(personName(a.verifier) || 'l’admin')}</small>`
    : a.assignee && a.assignee !== cloud.uid() ? `<small class="t-who">${ic('user', 14)} ${esc(personName(a.assignee))}</small>` : '';
  const meta = ['Action', a.zone ? 'Zone ' + String(a.zone).replace(/^zone\s+/i, '') : '', subs[a.subId]?.name || '', actionRef(a) || (a.obsId ? 'Depuis une observation' : a.incidentId ? 'Incident ' + (a.incidentRef || '') : ''), a.status === 'In progress' ? 'En cours' : ''].filter(Boolean).join(' · ');
  return `<a class="t-row" href="#/action/${a.id}"><span class="t-tile">${ic('action', 20)}</span><span class="t-body">
    <span class="t-top">${todoDue(a)}<span class="t-prio p-${a.priority}">${prioIc(a.priority)}${esc(PRIO_FR[a.priority] || a.priority || '')}</span></span>
    <b class="t-title">${esc(a.observation || a.corrective || 'Observation à compléter')}</b>
    ${a.refusal && a.status !== 'Closed' && a.status !== 'To verify' ? `<small class="t-refused">${ic('alert', 14)} Refusée : ${esc(a.refusal.note || '')}</small>` : ''}
    ${meta ? `<small class="t-meta">${esc(meta)}</small>` : ''}${who}</span><span class="t-chev">${ic('chevron', 18)}</span></a>`;
}
function todoRow(r, b) {
  const d = r.date ? dateFR(String(r.date).slice(0, 10)).slice(0, 5) : '';
  const lateTxt = b?.k === 'eq' ? (d ? `Contrôle dû le ${d}` : 'Contrôle en retard') : ['mret', 'mymat'].includes(b?.k) ? (d ? `Retour dû le ${d}` : 'Retour en retard') : (r.badge?.t || 'En retard');
  const badge = r.late ? `<span class="t-badge late">${ic('clock', 14)}${esc(lateTxt)}</span>`
    : r.badge ? `<span class="stage-chip" style="--sc:${r.badge.c};--sf:${r.badge.fg || '#fff'}">${esc(r.badge.t)}</span>` : '';
  const date = d && !r.late ? `<span class="t-date">${dateFR(String(r.date).slice(0, 10))}</span>` : '';
  const sub = b?.k === 'eq' && /Zone /.test(r.sub || '') ? r.sub.slice(r.sub.lastIndexOf('Zone ')) : r.sub; // équipement : référence + zone, comme sur le terrain
  const meta = `${r.ref ? `<span class="t-ref">${esc(r.ref)}</span>` : ''}${r.ref && sub ? ' · ' : ''}${esc(sub || '')}`;
  return `<a class="t-row" href="${r.href}"><span class="t-tile">${ic(b?.icon || 'file', 20)}</span><span class="t-body">
    ${badge || date ? `<span class="t-top">${badge}${date}</span>` : ''}
    <b class="t-title">${esc(r.title || '—')}</b>${r.ref || sub ? `<small class="t-meta">${meta}</small>` : ''}</span><span class="t-chev">${ic('chevron', 18)}</span></a>`;
}
// Écran À faire : filtres + sections par urgence (En retard → À valider → À faire → À suivre), tous sujets mélangés
const T_CAT = { todo: 'act', verify: 'act', assigned: 'act', inc: 'inc', appr: 'perm', req: 'perm', eq: 'eq', mreq: 'eq', gate: 'eq', mret: 'eq', mlow: 'eq', mymat: 'eq' };
const T_CAT_L = [['act', 'Mes actions'], ['inc', 'Incidents'], ['perm', 'Permis et RAMS'], ['eq', 'Équipements'], ['other', 'Autres']];
const T_SEC = { verify: 'valid', inc: 'valid', appr: 'valid', met: 'valid', gate: 'valid', mreq: 'valid', assigned: 'follow', req: 'follow', mymat: 'follow' };
function todoLayout(B, subs) {
  const items = B.flatMap(b => b.acts
    ? b.acts.map(a => ({ k: b.k, late: isLate(a), date: a.dueDate || '9999', html: todoActRow(a, subs) }))
    : (b.rows || []).map(r => ({ k: b.k, late: !!r.late, date: String(r.date || '9999').slice(0, 10), html: todoRow(r, b) })))
    .map(i => ({ ...i, cat: T_CAT[i.k] || 'other', sec: T_SEC[i.k] || 'todo' }));
  const byDate = (x, y) => x.date.localeCompare(y.date);
  const counted = items.filter(i => i.sec !== 'follow');
  const late = counted.filter(i => i.late).sort(byDate), valid = counted.filter(i => !i.late && i.sec === 'valid').sort(byDate),
    todo = counted.filter(i => !i.late && i.sec === 'todo').sort(byDate), follow = items.filter(i => i.sec === 'follow').sort(byDate);
  const row = i => i.html.replace('<a class="t-row"', `<a class="t-row" data-cat="${i.cat}"`);
  const sec = (cls, icon, title, note, list) => list.length ? `<section class="t-sec ${cls}"><div class="t-sec-h"><h2>${ic(icon, 20)}${title}</h2><span>${note}</span></div><div class="t-list">${list.map(row).join('')}</div></section>` : '';
  const chips = [['all', 'Tout', counted.length], ...T_CAT_L.map(([k, l]) => [k, l, counted.filter(i => i.cat === k).length]).filter(c => c[2])]
    .map(([k, l, n], j) => `<button type="button" class="t-chip ${j ? '' : 'on'}" data-f="${k}" aria-pressed="${j ? 'false' : 'true'}">${l} <b>${n}</b></button>`).join('');
  if (!items.length) return `<div id="my-items" class="t-page"><div class="t-empty">${ic('check', 28)}<b>Rien à faire pour l’instant</b><span>Les actions, incidents et contrôles qui vous attendent apparaîtront ici.</span></div></div>`;
  return `<div id="my-items" class="t-page"><div class="t-chips" role="group" aria-label="Filtrer la liste">${chips}</div>
    ${sec('late', 'clock', 'En retard', 'Du plus ancien au plus récent', late)}
    ${sec('', 'alert', 'À valider', valid.length, valid)}
    ${sec('', 'action', 'À faire', 'Par échéance', todo)}
    ${sec('follow', 'users', 'À suivre', 'Assignés ou demandés par moi', follow)}</div>`;
}
async function vTodo() {
  setTop({ title: 'À faire', sub: PROJECT?.name || '' });
  const [{ subs }, acts] = await Promise.all([maps(), pAll('actions')]);
  const prof = cloud.enabled ? await db.getMeta('profiles', {}) : {};
  view.classList.add('v-todo');
  // v5.23 : sur téléphone, grand titre sur fond clair comme la maquette (la barre du haut se réduit à la zone de l'heure)
  const head = `<header class="t-head"><div><span class="tb-k">${esc([PROJECT?.name, PROJECT?.site].filter(Boolean).join(' · '))}</span><h1>À faire</h1></div><button type="button" class="t-search" aria-label="Rechercher dans toute l’app">${ic('search', 22)}</button></header>`;
  view.innerHTML = head + await homeInbox(acts, subs, prof, { todo: true });
  view.querySelector('.t-search')?.addEventListener('click', () => globalSearch());
  view.querySelector('.t-chips')?.addEventListener('click', e => {
    const c = e.target.closest('[data-f]'); if (!c) return;
    view.querySelectorAll('.t-chip').forEach(x => { x.classList.toggle('on', x === c); x.setAttribute('aria-pressed', x === c ? 'true' : 'false'); });
    view.querySelectorAll('.t-row').forEach(r => { r.hidden = c.dataset.f !== 'all' && r.dataset.cat !== c.dataset.f; });
    view.querySelectorAll('.t-sec').forEach(x => { x.hidden = !x.querySelector('.t-row:not([hidden])'); });
  });
}
async function vMenu() {
  setTop({ title: 'Suivi', sub: PROJECT?.name || '', actions: [{ icon: 'gear', aria: 'Réglages', onClick: () => location.hash = '#/settings' }] });
  const [insps, acts, incs, perms, rams, evs, eqs, chems, obs, mets] = await Promise.all(['inspections', 'actions', 'incidents', 'permits', 'rams', 'events', 'equipment', 'chemicals', 'observations', 'metrics'].map(x => pAll(x).then(l => l.filter(r => !r.deleted))));
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const month = insps.filter(i => i.date >= since), pcts = month.map(i => overallScore(i.scores, i.bonus, i.penalty).pct).filter(x => x !== null);
  const avgPct = pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;
  const C = { observation: obs.length, inspection: insps.length, incident: incs.filter(i => !['closed', 'cancelled'].includes(i.stage)).length, action: acts.filter(a => a.status !== 'Closed').length,
    communication: evs.length, permit: perms.filter(p => ['pending', 'approved'].includes(p.status)).length, rams: rams.filter(r => r.status === 'approved').length,
    equipment: eqs.map(eqNorm).filter(e => eqState(e) === 'overdue').length, hazard: chems.length, subs: null };
  const CL = { observation: 'observations', inspection: 'audits', incident: 'ouverts', action: 'ouvertes', communication: 'événements', permit: 'en cours', rams: 'approuvées', equipment: 'en retard', hazard: 'produits' };
  const row = (href, icon, c, l, s) => `<a class="menu-row" href="${href}"><span class="ib-dot" style="--c:${c}">${ic(icon, 18)}</span><span class="grow"><b>${esc(l)}</b>${s ? `<small>${esc(s)}</small>` : ''}</span>${ic('chevron', 18)}</a>`;
  const mods = MODULES.filter(m => m.href && modReady(m)).map(m => row(m.href, m.icon, m.c, m.k === 'inspection' ? 'Audits PRT' : m.label, C[m.k] === null || C[m.k] === undefined ? '' : `${C[m.k]} ${CL[m.k]}`));
  view.innerHTML = `${await kpiStrip(month, avgPct, acts.filter(isLate).length, acts.filter(a => a.status !== 'Closed').length)}
    <div class="section-head"><span>Registres</span></div><div class="card menu-list">${mods.join('')}</div>
    <div class="section-head"><span>Chantier</span></div><div class="card menu-list">
      ${row('#/metrics', 'chart', '#0B7285', 'Indicateurs HSE', `${mets.length} mois déclarés`)}
      ${row('#/kb', 'file', '#1565C0', 'Base documentaire', 'Définitions, notes et procédures')}
      ${cloud.isAdmin() || !cloud.enabled ? row('#/stats', 'chart', '#6A4BC4', 'Pilotage', 'Indicateurs et export Power BI') : ''}</div>
    <div class="section-head"><span>Réglages</span></div><div class="card menu-list">
      ${row('#/settings', 'gear', '#37474F', 'Réglages', 'Compte, projets, équipe, plans')}</div>`;
  view.querySelector('.kpi-strip')?.previousElementSibling?.remove();
}
// ---------- carte / plan ----------
const mapF = { view: 'all', period: 30, sub: '', scores: false, el: '', sec: '', f: {} };
const inPoly = (pt, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
async function vMap(q) {
  view.classList.add('full', 'map-page');
  const { subs, subList, plans, planList } = await maps();
  setTop({ title: 'Plan', sub: plans[await db.getMeta('lastPlan')]?.name || PROJECT?.name || '' });
  if (!planList.length) { view.classList.remove('full', 'map-page'); view.innerHTML = `<div class="empty-state card">${ic('map', 32)}<b>Aucun plan pour ce chantier</b><span>Importez le plan du site (image ou PDF) pour placer les zones, les observations et les permis.</span><a class="btn primary" href="#/plans">${ic('upload', 18)} Importer un plan</a></div>`; return; }
  const planId = q.get('plan') && plans[q.get('plan')] ? q.get('plan') : (plans[await db.getMeta('lastPlan')] ? await db.getMeta('lastPlan') : planList[0].id);
  await db.setMeta('lastPlan', planId);
  const onlyInsp = q.get('insp'), onlyTeam = q.get('team');
  const [insps, acts, obs] = await Promise.all([pAll('inspections'), pAll('actions'), pAll('observations')]);
  const [incs, perms, eqs, chems, lifts] = await Promise.all(['incidents', 'permits', 'equipment', 'chemicals', 'lifts'].map(x => pAll(x)));
  // v4.89 : une grue n'apparaît que si son permis de levage est approuvé (lifting plan validé + permis avec RAMS)
  const seePerms = !cloud.enabled || cloud.can('permit');
  const liftOn = l => liftActive(l) && (!seePerms || perms.some(p => !p.deleted && p.liftId === l.id && p.status === 'approved'));
  const liftIdx = new Map(lifts.filter(l => liftOn(l)).sort((a, b) => String(a.ref).localeCompare(String(b.ref))).map((l, i) => [l.id, i]));
  const liftCol = l => LIFT_COLORS[(liftIdx.get(l.id) ?? 0) % LIFT_COLORS.length];
  if (q.get('view')) mapF.view = q.get('view');
  const team = cloud.can('team') ? (await cloud.teamAudits()).filter(a => (!PROJECT || a.projectId === PROJECT.id)) : [];
  const active = subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name));
  const pctOf = i => overallScore(i.scores, i.bonus, i.penalty).pct;
  const VIEW_MOD = { audits: 'inspection', obs: 'observation', actions: 'action', inc: 'incident', perm: 'permit', lift: 'lifts', equip: 'equipment', chem: 'hazard' };
  const VIEWS = [['all', 'Tout'], ['risk', 'Risques'], ['audits', 'Audits'], ['obs', 'Observations'], ['actions', 'Actions'], ['inc', 'Incidents'], ['perm', 'Permis'], ['lift', 'Levages'], ['equip', 'Équipements'], ['chem', 'Produits']].filter(([v]) => !VIEW_MOD[v] || !modOff(VIEW_MOD[v]));
  // thèmes visibles selon les droits (le serveur applique les mêmes règles)
  const VOK = { risk: 'incident', inc: 'incident', perm: 'permit', equip: 'registers', chem: 'registers' };
  for (let n = VIEWS.length - 1; n >= 0; n--) if (VOK[VIEWS[n][0]] && !cloud.can(VOK[VIEWS[n][0]])) VIEWS.splice(n, 1);
  if (!VIEWS.some(v => v[0] === mapF.view)) mapF.view = 'all';
  if (mapF.view === 'zones') { mapF.view = 'audits'; mapF.scores = true; }
  const V = () => mapF.scores && ['all', 'audits'].includes(mapF.view) ? 'zones' : mapF.view;
  view.innerHTML = `
    <div class="map-bar">
      ${onlyInsp || onlyTeam ? `<div class="map-only"><span class="grow"><b>Un seul audit affiché</b></span><a class="btn small-btn" href="#/map?plan=${planId}">Tout afficher</a></div>` : `
      <div class="map-top"><div class="map-chips map-views" role="tablist" aria-label="Thème">${VIEWS.map(([k, l]) => `<button type="button" data-mv="${k}" class="${mapF.view === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button type="button" class="btn map-filt ${mapF.sub || mapF.period !== 30 || mapF.scores || planList.length > 1 ? 'set' : ''}" id="m-filt" aria-label="Filtres">${ic('filter', 18)}</button></div>
      <div class="map-chips map-els" id="m-els" aria-label="Élément"></div>
      <div class="map-chips map-secs" id="m-secs" aria-label="Secteur"></div>
      <div class="map-chips map-act" id="m-act" aria-label="Filtres actifs" hidden></div>
      <div class="lift-warn" id="m-warn" role="status" hidden></div>`}
    </div>
    <div class="map-main"><div id="map" class="pv map-fill"></div><aside class="map-side" id="m-side" aria-label="Éléments affichés sur le plan"></aside></div>
    <div class="map-key" id="m-key"></div>`;
  // le plan occupe exactement la place restante (la barre de filtres peut faire 1 ou 2 lignes)
  const sizeMap = () => {
    const m = $('#map'); if (!m) return;
    const tb = document.getElementById('tabbar')?.getBoundingClientRect();
    const bottom = tb && tb.top > innerHeight / 2 ? innerHeight - tb.top : 0;
    m.style.height = Math.max(260, innerHeight - m.getBoundingClientRect().top - window.scrollY * 0 - bottom - 2) + 'px';
    const side = $('#m-side'); if (side) side.style.height = m.style.height;
  };
  sizeMap(); addEventListener('resize', sizeMap); onCleanup(() => removeEventListener('resize', sizeMap));

  const since = () => mapF.period ? todayISO(-mapF.period) : '0000';
  const visible = () => insps.filter(i => i.planId === planId && (onlyInsp ? i.id === onlyInsp : !onlyTeam && i.date >= since() && (!mapF.sub || hasSub(i, mapF.sub))));
  const areaKey = i => i.area?.pts?.length > 2 ? 'a:' + (i.area.zoneId || JSON.stringify(i.area.pts)) : null;
  /** « lieux » : une zone tracée (toutes les tournées qui y ont eu lieu), ou une tournée / un audit placé par une épingle */
  const places = () => {
    const m = new Map();
    for (const i of visible()) {
      if (!i.pin && !areaKey(i)) continue;
      const k = areaKey(i) || 'v:' + (i.visitId || i.id);
      const e = m.get(k) || { k, list: [], area: null, pin: null };
      e.list.push(i);
      if (!e.area && areaKey(i)) e.area = i.area;
      if (!subIdsOf(i).length && i.pin) e.pin = i.pin; else e.pin ||= i.pin;
      m.set(k, e);
    }
    return [...m.values()].map(e => {
      e.list.sort((a, b) => (b.date + (b.updatedAt || '')).localeCompare(a.date + (a.updatedAt || '')));
      e.zone = e.list.find(i => i.zone)?.zone || e.area?.name || '';
      // score de la zone : dernier audit noté
      const lastScored = e.list.find(i => pctOf(i) !== null); e.pct = lastScored ? pctOf(lastScored) : null;
      const comp = e.list.filter(i => subIdsOf(i).length);
      e.n = Math.max(1, comp.length); return e;
    });
  };
  const planZones = () => plans[planId].zones || [];
  /** autres registres posés sur le plan : un thème, puis un élément (ex. Équipements → Extincteurs) */
  const GEN = {
    inc: { L: incs, mod: 'incident', ok: i => i.stage !== 'cancelled' && i.stage !== 'draft' && (i.date || '') >= since(), el: i => INC_TYPE_FR[(i.types || [])[0] || i.type] || 'Autre', icon: () => 'alert',
      c: i => i.stage === 'closed' ? PST.off : incGrave(i) ? PST.bad : PST.watch,
      what: i => [SEV[i.severity]?.fr ? 'Incident ' + SEV[i.severity].m : 'Incident', INC_STAGE_FR[i.stage === 'review' ? 'investigation' : i.stage]].filter(Boolean).join(' · '), text: i => i.title || i.ref, href: '#/incident/', date: i => i.date, one: 'incident',
      key: [[PST.bad, 'Grave (majeur, sérieux)'], [PST.watch, 'À traiter'], [PST.off, 'Clôturé']],
      F: [['sev', 'Gravité', SEVERITIES.map(k => [k, SEV[k].fr]), i => i.severity], ['stage', 'Étape', Object.entries(INC_STAGE_FR), i => i.stage === 'review' ? 'investigation' : i.stage]] },
    perm: { L: perms, mod: 'permit', ok: p => !['draft', 'cancelled'].includes(p.status), el: p => PERMIT_TYPES[p.type]?.fr || 'Autre permis', icon: () => 'permit',
      c: p => ({ approved: PST.ok, pending: PST.watch, refused: PST.bad })[p.status] || PST.off,
      what: p => (PERMIT_TYPES[p.type]?.fr || 'Permis') + ' · ' + (PERM_ST_FR[p.status] || ''), text: p => p.description || p.ref, href: '#/permit/', date: p => p.startDate || '', one: 'permis',
      key: [[PST.ok, 'Approuvé'], [PST.watch, 'À approuver'], [PST.bad, 'Refusé'], [PST.off, 'Clôturé']],
      F: [['st', 'Statut', Object.entries(PERM_ST_FR).filter(([k]) => !['draft', 'cancelled'].includes(k)), p => p.status]] },
    // levages : lifting plans validés et en cours aujourd'hui — grue + cercle de portée (visibles par tout le chantier)
    lift: { L: lifts, mod: null, ok: l => liftOn(l), el: l => LIFT_CRANES[l.crane?.type] || 'Grue', icon: () => 'crane',
      c: l => liftCol(l), what: l => [l.crane?.model, l.maxLoad ? l.maxLoad + ' t' : '', l.radius ? l.radius + ' m' : ''].filter(Boolean).join(' · '), text: l => l.title || l.ref, href: '#/lift/', date: l => l.startDate || '', one: 'levage',
      key: [], F: [] },
    equip: { L: eqs, mod: 'registers', ok: () => true, el: e => { eqNorm(e); return EQ_FR[e.sub] || e.sub || EQ_CATS[e.cat]?.fr || 'Autre'; }, icon: e => EQ_IC[eqNorm(e).sub] || 'shield',
      c: e => EQ_PST[eqState(e)], what: e => EQ_ST[eqState(e)].fr, text: e => e.name || eqType(e), href: '#/equip/', date: e => eqNext(e) || '', due: true, one: 'équipement',
      key: [[PST.ok, 'Contrôle à jour'], [PST.watch, 'Contrôle bientôt'], [PST.bad, 'Contrôle en retard'], [PST.off, 'Hors service']],
      F: [['st', 'État du contrôle', Object.entries(EQ_ST).map(([k, v]) => [k, v.fr]), e => eqState(e)], ['cat', 'Catégorie', Object.entries(EQ_CATS).map(([k, v]) => [k, v.fr || v.l]), e => eqNorm(e).cat], ['own', 'Propriétaire', Object.entries(EQ_OWN), e => e.ownership]] },
    chem: { L: chems, mod: 'registers', ok: () => true, el: () => '', icon: () => 'flask', c: x => CH_ST_C[chStage(x)] || PST.watch,
      what: x => chStage(x), text: x => x.name, href: '#/chem/', date: () => '', one: 'produit',
      key: [[PST.ok, 'Validated'], [PST.watch, 'À valider (SDS / HSE)'], [PST.bad, 'Rejected For Use']], F: [['stage', 'Stage', CH_STAGES.map(v => [v, v]), x => chStage(x)], ['cls', 'Classification', CH_CLASS.map(v => [v, v]), x => (x.classes || [])[0] || '']] },
  };
  /** filtres propres au thème (en plus de l'entreprise et de la période) */
  const FILT = { ...Object.fromEntries(Object.entries(GEN).map(([k, g]) => [k, g.F])),
    obs: [['type', 'Type', Object.entries(OBS_TYPES).map(([k, t]) => [k, t.l]), o => o.type]],
    actions: [['prio', 'Priorité', Object.entries(PRIO_FR), a => a.priority], ['late', 'Échéance', [['late', 'En retard'], ['ok', 'Dans les temps']], a => isLate(a) ? 'late' : 'ok']] };
  const fOK = (view, r) => (FILT[view] || []).every(([k, , , get]) => { const v = mapF.f[view + '.' + k]; return !v || get(r) === v; });
  const genRows = (k, withEl = true) => GEN[k].L.filter(r => !r.deleted && (r.planId || '') === planId && r.pin && GEN[k].ok(r) && (!mapF.sub || r.subId === mapF.sub) && fOK(k, r) && (!withEl || !mapF.el || GEN[k].el(r) === mapF.el));
  const zoneName = (x, y) => planZones().filter(z => inPoly({ x, y }, z.pts)).sort((a, b) => bbox(a.pts).w * bbox(a.pts).h - bbox(b.pts).w * bbox(b.pts).h)[0]?.name || '';
  const secZones = () => mapF.sec ? planZones().filter(z => z.sector === mapF.sec) : null;
  /** dans le secteur choisi ? (épingle dans une de ses zones, ou zone notée) */
  const secOK = f => { const zs = secZones(); if (!zs) return true; const pt = f.pin || (f.x !== undefined ? f : null); return zs.some(z => (pt && inPoly(pt, z.pts)) || (f.zone && f.zone === z.name)); };
  const visActs = () => acts.filter(a => a.planId === planId && a.pin && a.status !== 'Closed' && (!mapF.sub || a.subId === mapF.sub) && (mapF.view !== 'actions' || fOK('actions', a)));
  const visObs = (withEl = true) => obs.filter(o => (o.planId || '') === planId && o.pin && o.date >= since() && (!mapF.sub || o.subId === mapF.sub) && (mapF.view !== 'obs' || fOK('obs', o)) && (!withEl || !mapF.el || (OBS_TYPES[o.type]?.l || 'Observation') === mapF.el));
  /** v4.83 — carte des risques : chaque zone reçoit un score à partir de ce qui y est ouvert
   *  incident grave 3 · autre incident ouvert 2 · action en retard 2 · action ouverte 1 · acte dangereux 2 · condition dangereuse 1 · équipement en retard / hors service 1 */
  const RISK_LV = [[6, '#C62828', 'Critique'], [3, '#EF6C00', 'Élevé'], [1, '#F5A300', 'À surveiller'], [0, '#2E7D32', 'Sous contrôle']];
  const riskLv = n => RISK_LV.find(([m]) => n >= m);
  const zArea = z => bbox(z.pts).w * bbox(z.pts).h;
  const zoneOfRec = r => { const zs = planZones(); if (r.pin) { const z = zs.filter(q => inPoly(r.pin, q.pts)).sort((a, b) => zArea(a) - zArea(b))[0]; if (z) return z; } return r.zone ? zs.find(q => q.name === r.zone) || null : null; };
  const onPlan = r => !r.deleted && (!r.planId || r.planId === planId) && (!mapF.sub || r.subId === mapF.sub);
  const riskData = () => {
    const m = new Map(planZones().map(z => [z.id, { z, n: 0, c: { grave: 0, inc: 0, late: 0, act: 0, unsafe: 0, cond: 0, eq: 0 }, items: [] }]));
    const add = (r, k, w, it) => { const z = zoneOfRec(r); if (!z) return; const e = m.get(z.id); e.n += w; e.c[k]++; e.items.push({ ...it, w, pin: r.pin, date: it.date || '' }); };
    if (cloud.can('incident')) for (const i of incs) if (onPlan(i) && incOpen(i)) add(i, incGrave(i) ? 'grave' : 'inc', incGrave(i) ? 3 : 2, { id: 'g:inc:' + i.id, icon: 'alert', color: incGrave(i) ? PST.bad : PST.watch, what: incGrave(i) ? 'Incident grave' : 'Incident ouvert', text: i.title || i.ref, href: '#/incident/' + i.id, date: i.date });
    for (const a of acts) if (onPlan(a) && a.status !== 'Closed') add(a, isLate(a) ? 'late' : 'act', isLate(a) ? 2 : 1, { id: 'a:' + a.id, icon: 'action', color: isLate(a) ? PST.bad : PST.watch, what: isLate(a) ? 'Action en retard' : 'Action ouverte', text: a.corrective || a.observation, href: '#/action/' + a.id, date: a.dueDate });
    for (const o of obs) if (onPlan(o) && (o.date || '') >= since() && (o.type === 'act' || o.type === 'condition')) add(o, o.type === 'act' ? 'unsafe' : 'cond', o.type === 'act' ? 2 : 1, { id: 'o:' + o.id, icon: 'eye', color: OBS_ST[o.type], what: OBS_TYPES[o.type]?.l || 'Observation', text: o.description, href: '#/obs/' + o.id, date: o.date });
    if (cloud.can('registers')) for (const e of eqs) if (onPlan(e) && ['overdue', 'out'].includes(eqState(e))) add(e, 'eq', 1, { id: 'g:equip:' + e.id, icon: EQ_IC[eqNorm(e).sub] || 'shield', color: EQ_PST[eqState(e)], what: EQ_ST[eqState(e)].fr, text: e.name || eqType(e), href: '#/equip/' + e.id, date: eqNext(e) });
    return [...m.values()];
  };
  const RISK_TXT = [['grave', 'incident grave', 'incidents graves'], ['inc', 'incident', 'incidents'], ['late', 'action en retard', 'actions en retard'], ['unsafe', 'acte dangereux', 'actes dangereux'], ['cond', 'condition dangereuse', 'conditions dangereuses'], ['act', 'action ouverte', 'actions ouvertes'], ['eq', 'équipement non conforme', 'équipements non conformes']];
  const riskWhy = e => RISK_TXT.filter(([k]) => e.c[k]).map(([k, one, many]) => `${e.c[k]} ${e.c[k] > 1 ? many : one}`).join(' · ');
  const riskRows = list => { const max = Math.max(6, ...list.map(e => e.n)); return list.map((e, i) => { const [, c, l] = riskLv(e.n); return `
    <button type="button" class="rk-row" data-z="${esc(e.z.id)}"><span class="rk-i">${i + 1}</span>
      <span class="grow"><span class="rk-t"><b class="ellip">${esc(e.z.name)}</b>${e.z.sector ? `<small>${esc(e.z.sector)}</small>` : ''}</span><small class="rk-why">${esc(riskWhy(e))}</small><i class="rk-bar"><i style="width:${Math.round(e.n / max * 100)}%;background:${c}"></i></i></span>
      <span class="rk-n" style="--c:${c}" title="${esc(l)}">${e.n}</span></button>`; }).join(''); };
  const riskSheet = (zid, at) => {
    const e = riskData().find(x => x.z.id === zid); if (!e) return;
    const [, c, l] = riskLv(e.n);
    openSheet(`<div class="rk-sh-h"><span class="rk-n big" style="--c:${c}">${e.n}</span><span class="grow"><h3>Zone ${esc(e.z.name)}</h3><p class="muted small">${esc([e.z.sector, l].filter(Boolean).join(' · '))}</p></span></div>
      ${e.items.length ? `<div class="mf-list">${e.items.sort((a, b) => b.w - a.w).map(it => `<a class="mf-row" href="${it.href}" data-close><span class="mf-tag" style="--c:${esc(it.color)}">${ic(it.icon, 16)}</span><span class="grow"><b class="ellip">${esc(it.what)}</b>${it.text ? `<small class="ellip mf-text">${esc(it.text)}</small>` : ''}</span><span class="mf-date">${it.date ? esc(dateFR(it.date).slice(0, 5)) : ''}</span></a>`).join('')}</div>` : '<p class="muted">Rien d’ouvert dans cette zone.</p>'}
      <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="rk-new">${ic('plus', 18)} Ajouter ici</button><button class="btn block" data-close>Fermer</button></div>`,
    (el, close) => { el.querySelector('#rk-new').onclick = () => { close(); const p = at || centroid(e.z.pts); setTimeout(() => newObservationHere(planId, p, subList, e.z.name, 'obs', ''), 220); }; });
  };
  const computeAreas = () => {
    const ps = places(), used = new Set(ps.map(e => e.area?.zoneId).filter(Boolean));
    const zonesView = V() === 'zones';
    const out = planZones().filter(z => !used.has(z.id)).map(z => ({ id: 'z:' + z.id, pts: z.pts, kind: 'zone', label: z.name, color: '#FFFFFF', dim: !!mapF.sec && z.sector !== mapF.sec, on: !!mapF.sec && z.sector === mapF.sec }));
    // nom de chaque secteur, visible en vue d'ensemble (au centre de sa plus grande zone si le centre global tombe ailleurs)
    if (!onlyInsp && !mapF.sec) for (const n of [...new Set(planZones().map(z => z.sector).filter(Boolean))]) {
      const zs = planZones().filter(z => z.sector === n), ar = z => Math.abs(z.pts.reduce((a, p, i) => { const q = z.pts[(i + 1) % z.pts.length]; return a + p.x * q.y - q.x * p.y; }, 0) / 2);
      const tot = zs.reduce((a, z) => a + ar(z), 0) || 1;
      let at = zs.reduce((a, z) => { const c = centroid(z.pts), w = ar(z) / tot; return { x: a.x + c.x * w, y: a.y + c.y * w }; }, { x: 0, y: 0 });
      if (!zs.some(z => inPoly(at, z.pts))) at = centroid(zs.slice().sort((a, b) => ar(b) - ar(a))[0].pts);
      out.push({ id: 's:' + n, pts: zs[0].pts, at, kind: 'seclab', label: n, color: '#0B2D5B' });
    }
    if (mapF.view === 'risk' && !onlyInsp) {
      const rz = riskData().map(e => { const [, c] = riskLv(e.n); return { id: 'z:' + e.z.id, pts: e.z.pts, kind: e.n ? 'risk' : 'risk0', color: c, tap: true, hot: e.n >= 6, label: e.n ? `${e.z.name} · ${e.n}` : e.z.name, at: { x: centroid(e.z.pts).x, y: bbox(e.z.pts).y + Math.min(0.02, bbox(e.z.pts).h * 0.18) }, dim: !!mapF.sec && e.z.sector !== mapF.sec }; });
      out.splice(0, out.length, ...rz.filter(a => a.kind === 'risk0'), ...rz.filter(a => a.kind === 'risk').sort((a, b) => a.hot - b.hot));
    }
    if (['lift', 'all', 'risk'].includes(mapF.view) && !onlyInsp) for (const l of genRows('lift', false)) if (l.pin && liftReach(l, plans[planId])) out.push({ id: 'lc:' + l.id, circle: { x: l.pin.x, y: l.pin.y, r: liftReach(l, plans[planId]) }, kind: 'lift', color: liftCol(l), label: (l.crane?.model || 'Grue') + (l.radius ? ' · ' + l.radius + ' m' : '') });
    if (['actions', 'obs', 'risk', ...Object.keys(GEN)].includes(mapF.view) && !onlyInsp) return out;
    for (const e of ps) if (e.area) {
      const one = e.list.length === 1 ? e.list[0] : null;
      const color = zonesView ? (e.pct === null ? '#9E9E9E' : rating(e.pct).color) : one && subIdsOf(one).length ? auditColor(one, subs) : '#1A56A8';
      const label = zonesView ? `${e.zone || 'Zone'} · ${e.pct === null ? '—' : Math.round(e.pct * 100) + ' %'}` : `${e.zone || 'Zone'}${e.list.length > 1 ? ' · ' + e.list.length : ''}`;
      out.push({ id: 'p:' + e.k, pts: e.area.pts, kind: zonesView ? 'score' : 'area', color, label, tap: true });
    }
    team.filter(a => !onlyInsp && a.planId === planId && a.area?.pts && (onlyTeam ? a.id === onlyTeam : a.date >= since() && (!mapF.sub || (a.subIds || []).includes(mapF.sub))))
      .forEach(a => out.push({ id: 'ta:' + a.id, pts: a.area.pts, kind: 'team', color: teamColor(a, subs) }));
    return out;
  };
  const computePins = () => {
    const out = [];
    if (onlyInsp) {
      insps.filter(i => i.id === onlyInsp && i.pin && !areaKey(i)).forEach(i => out.push({ id: 'i:' + i.id, ...i.pin, color: auditColor(i, subs), label: auditAbbr(i, subs) }));
      acts.filter(a => a.planId === planId && a.pin && a.inspectionId === onlyInsp).forEach(a => out.push({ id: 'a:' + a.id, ...a.pin, label: '!', kind: 'action' }));
      return out;
    }
    if (mapF.view === 'risk') return riskData().flatMap(e => e.items.filter(it => it.pin).map(it => ({ id: it.id, ...it.pin, color: it.color, icon: it.icon }))).filter(secOK); // visibles en zoomant (CSS)
    if (GEN[mapF.view]) { const g = GEN[mapF.view]; return genRows(mapF.view).filter(secOK).map(r => ({ id: `g:${mapF.view}:${r.id}`, ...r.pin, color: g.c(r), icon: g.icon(r) })); }
    if (mapF.view === 'actions' || mapF.view === 'all') visActs().forEach(a => out.push({ id: 'a:' + a.id, ...a.pin, icon: 'action', color: isLate(a) ? PST.bad : PST.watch }));
    if (mapF.view === 'obs' || mapF.view === 'all') visObs().forEach(o => out.push({ id: 'o:' + o.id, ...o.pin, color: OBS_ST[o.type] || PST.none, icon: 'eye' }));
    if (mapF.view === 'actions' || mapF.view === 'obs') return out.filter(secOK);
    for (const e of places()) if (!e.area && e.pin) {
      const one = e.list.length === 1 ? e.list[0] : null;
      if (V() === 'zones') out.push({ id: 'p:' + e.k, ...e.pin, fixed: true, color: e.pct === null ? '#9E9E9E' : rating(e.pct).color, label: e.pct === null ? '—' : Math.round(e.pct * 100) });
      else out.push({ id: one ? 'i:' + one.id : 'p:' + e.k, ...e.pin, fixed: !one, count: e.list.length, color: pctState(e.pct), label: one ? auditAbbr(one, subs) : String(e.list.length) });
    }
    if (mapF.view === 'audits' || mapF.view === 'all') team.filter(a => a.planId === planId && a.pin && !a.area?.pts && (onlyTeam ? a.id === onlyTeam : a.date >= since() && (!mapF.sub || (a.subIds || []).includes(mapF.sub))))
      .forEach(a => out.push({ id: 't:' + a.id, ...a.pin, fixed: true, color: PST.off, label: (a.subIds || []).length === 1 ? abbr(subs[a.subIds[0]]?.name) : 'ZON', ghost: true }));
    return out.filter(secOK);
  };
  const PERIOD_FR = { 7: '7 jours', 30: '30 jours', 90: '3 mois', 0: 'depuis le début' };
  const subKey = ids => [...new Set(ids.filter(id => subs[id]?.name))].sort((x, y) => subs[x].name.localeCompare(subs[y].name))
    .map(id => `<span><i style="background:${esc(subs[id].color || '#9E9E9E')}"></i>${esc(subs[id].name)}</span>`).join('');
  /** Éléments affichés sur le plan, du plus récent au plus ancien : entreprise, HSE, type, date, zone */
  const feed = () => feedAll().filter(secOK);
  const feedAll = () => {
    if (mapF.view === 'all') { const keep = mapF.view; const all = ['audits', 'obs', 'actions'].flatMap(v => { mapF.view = v; const l = feedAll(); mapF.view = keep; return l; }); return all; }
    if (mapF.view === 'risk') return riskData().flatMap(e => e.items.map(it => ({ ...it, who: it.what, zone: e.z.name, tag: '' })));
    if (GEN[mapF.view]) { const g = GEN[mapF.view]; return genRows(mapF.view).map(r => ({ id: `g:${mapF.view}:${r.id}`, pin: r.pin, date: g.date(r), due: g.due, late: g.due && g.date(r) && g.date(r) < todayISO(), color: g.c(r), tag: '',
      what: g.what(r), who: g.text(r) || subs[r.subId]?.name || '', text: g.text(r) && subs[r.subId] ? subs[r.subId].name : '', zone: r.zone || '', icon: g.icon(r) })); }
    if (mapF.view === 'obs') return visObs().map(o => ({ id: 'o:' + o.id, pin: o.pin, date: o.date, color: OBS_ST[o.type] || PST.none, tag: '', icon: 'eye',
      what: OBS_TYPES[o.type]?.l || 'Observation', who: [subs[o.subId]?.name, personFull(o.owner, o.inspectors || '')].filter(Boolean).join(' · '), text: o.description, zone: o.zone }));
    if (mapF.view === 'actions') return visActs().map(a => ({ id: 'a:' + a.id, pin: a.pin, date: a.dueDate || '', due: true, color: isLate(a) ? PST.bad : PST.watch, tag: '', icon: 'action', late: isLate(a),
      what: `Action · ${(PRIO_FR[a.priority] || '').toLowerCase()}`, who: [subs[a.subId]?.name, teamOn() && a.assignee ? personFull(a.assignee) : ''].filter(Boolean).join(' · '), text: a.corrective || a.observation, zone: a.zone || '' }));
    return visible().filter(i => i.pin || areaKey(i)).map(i => { const pc = pctOf(i); return { id: 'i:' + i.id, pin: i.pin || (i.area?.pts ? centroid(i.area.pts) : null), area: i.area?.pts, date: i.date, color: pctState(pc), tag: auditAbbr(i, subs),
      what: `Audit PRT${pc === null ? '' : ' · ' + Math.round(pc * 100) + ' %'}`, who: [auditLabel(i, subs), i.inspectors || personFull(i.owner, '')].filter(Boolean).join(' · '), zone: i.zone || i.area?.name || '' }; });
  };
  // v5.9 : liste du plan limitée aux 100 plus récents (ou plus urgents) : le reste se trouve avec les filtres
  const FEED_MAX = 100;
  const feedHTML = list => list.length ? list.sort((x, y) => mapF.view === 'actions' || GEN[mapF.view]?.due ? (x.date || '9').localeCompare(y.date || '9') : (y.date || '').localeCompare(x.date || '')).slice(0, FEED_MAX).map(f => `
    <button type="button" class="mf-row" data-f="${esc(f.id)}"><span class="mf-tag" style="--c:${esc(f.color)}">${f.icon ? ic(f.icon, 16) : esc(f.tag)}</span>
      <span class="grow"><b class="ellip">${esc(f.text || f.what)}</b><small class="ellip">${esc([f.text ? f.what : '', f.who, f.zone ? 'Zone ' + String(f.zone).replace(/^zone\s+/i, '') : ''].filter(Boolean).join(' · '))}</small></span>
      <span class="mf-date ${f.late ? 'late' : ''}">${f.due ? '<small>échéance</small>' : ''}${f.date ? esc(dateFR(f.date).slice(0, 5)) : '—'}</span></button>`).join('')
      + (list.length > FEED_MAX ? `<p class="muted small mf-cap">Les ${FEED_MAX} premiers sur ${list.length}. Affinez avec les filtres ou la période.</p>` : '')
    : `<div class="empty small">Rien à afficher${mapF.view === 'actions' ? '' : ' sur la période'}.</div>`;
  const focusItem = id => {
    const f = feed().find(x => x.id === id); if (!f) return;
    if (f.area) pv.focusArea(f.area); else if (f.pin) pv.focus(f.pin.x, f.pin.y, 3);
    const [k, rid] = id.split(':');
    if (k === 'o') obsPinSheet(rid); else if (k === 'g') genSheet(id); else pinSheet(id, { subs, insps, acts });
  };
  const genSheet = id => {
    const [, k, rid] = id.split(':'), g = GEN[k], r = g?.L.find(x => x.id === rid); if (!r) return;
    openSheet(`<h3>${esc(g.text(r) || g.what(r))}</h3>
      <p class="muted">${esc([g.what(r), subs[r.subId]?.name, r.zone ? 'Zone ' + r.zone : ''].filter(Boolean).join(' · '))}</p>
      <div class="btns"><a class="btn primary" href="${g.href}${r.id}" data-close>Ouvrir</a><button class="btn" data-close>Fermer</button></div>`);
  };
  const drawKey = () => {
    const k = $('#m-key'), side = $('#m-side');
    if (!k) return;
    if (onlyInsp || onlyTeam) { k.innerHTML = ''; if (side) side.hidden = true; return; }
    const list = feed();
    const per = mapF.view === 'actions' ? 'actions ouvertes' : PERIOD_FR[mapF.period];
    const listBtn = `<button type="button" class="mk-list" id="mk-list">${ic('list', 16)} Liste</button>`;
    const dot = ([c, l]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`;
    const KEY = { audits: [[PST.ok, 'Score ≥ 80 %'], [PST.watch, '50–79 %'], [PST.bad, '< 50 %'], [PST.none, 'Non noté']], obs: [[PST.ok, 'Bonne pratique'], [PST.watch, 'Condition dangereuse'], [PST.bad, 'Acte dangereux']],
      actions: [[PST.watch, 'Action ouverte'], [PST.bad, 'En retard']], all: [[PST.ok, 'OK'], [PST.watch, 'À surveiller'], [PST.bad, 'En retard / grave'], [PST.off, 'Clôturé']] };
    const n = list.length, what = GEN[mapF.view] ? `${GEN[mapF.view].one}${n > 1 && !GEN[mapF.view].one.endsWith('s') ? 's' : ''}` : mapF.view === 'obs' ? `observation${n > 1 ? 's' : ''}` : mapF.view === 'actions' ? `action${n > 1 ? 's' : ''} ouverte${n > 1 ? 's' : ''}` : mapF.view === 'audits' ? `audit${n > 1 ? 's' : ''}` : `élément${n > 1 ? 's' : ''}`;
    const when = ['equip', 'chem', 'perm', 'actions'].includes(mapF.view) ? '' : ' · ' + PERIOD_FR[mapF.period];
    k.innerHTML = V() === 'zones'
      ? `<div class="mk-row">${RATINGS.map((r, i) => `<span><i style="background:${r.color}"></i>${['≥ 90 %', '80–89', '70–79', '50–69', '< 50 %'][i]}</span>`).join('')}<span><i style="background:#9E9E9E"></i>non noté</span></div><div class="mk-foot"><span>${n} ${what}${when}</span>${listBtn}</div>`
      : `<div class="mk-row">${(GEN[mapF.view]?.key || KEY[mapF.view] || KEY.all).map(dot).join('')}</div><div class="mk-foot"><span>${n} ${what}${mapF.el ? ' · ' + esc(mapF.el) : ''}${when}</span>${listBtn}</div>`;
    if (mapF.view === 'risk') {
      const R = riskData().filter(e => !mapF.sec || e.z.sector === mapF.sec), hot = R.filter(e => e.n > 0).sort((a, b) => b.n - a.n || a.z.name.localeCompare(b.z.name));
      const cnt = lv => R.filter(e => riskLv(e.n)[2] === lv).length;
      k.innerHTML = `<div class="mk-row">${RISK_LV.slice().reverse().map(([m, c, l]) => `<span><i style="background:${c}"></i>${esc(l)}${m ? ` <small>${m === 6 ? '≥ 6' : m === 3 ? '3–5' : '1–2'}</small>` : ''}</span>`).join('')}</div><div class="mk-foot"><span>${hot.length} zone${hot.length > 1 ? 's' : ''} à risque sur ${R.length}</span>${listBtn}</div>`;
      const top = `<div class="rk-kpis">${RISK_LV.slice(0, 3).map(([, c, l]) => `<span style="--c:${c}"><b>${cnt(l)}</b><small>${esc(l)}</small></span>`).join('')}</div>`;
      const body = !planZones().length ? '<div class="empty small">Ce plan n’a pas encore de zones : découpez-le dans Projets → Plans → Zones.</div>' : hot.length ? `<div class="rk-list">${riskRows(hot)}</div>` : '<div class="empty small">Aucune zone à risque : tout est sous contrôle.</div>';
      if (side) { side.hidden = false; side.innerHTML = `<div class="mf-head"><b>Zones à risque</b><span class="muted small">${mapF.sec ? esc(mapF.sec) : 'Tout le plan'}</span></div>${top}${body}<p class="rk-how muted small">Score = ce qui est ouvert dans la zone : incident grave 3 · incident 2 · action en retard 2 · acte dangereux 2 · action, condition dangereuse, équipement non conforme 1.</p>`; }
      $('#mk-list')?.addEventListener('click', () => openSheet(`<h3>Zones à risque</h3>${top}${hot.length ? `<div class="rk-list">${riskRows(hot)}</div>` : '<p class="muted">Aucune zone à risque.</p>'}<button class="btn block" data-close style="margin-top:10px">Fermer</button>`,
        (el, close) => el.addEventListener('click', e => { const r = e.target.closest('[data-z]'); if (r) { close(); setTimeout(() => riskFocus(r.dataset.z), 220); } })));
      k.insertAdjacentHTML('afterbegin', '<button type="button" class="mk-info" id="mk-info" aria-label="Légende">i</button>');
      k.classList.toggle('open', !!mapF.keyOpen);
      $('#mk-info').onclick = () => { mapF.keyOpen = !mapF.keyOpen; k.classList.toggle('open', mapF.keyOpen); };
      if ($('#m-warn')) $('#m-warn').hidden = true;
      return;
    }
    if (mapF.view !== 'lift' && $('#m-warn')) $('#m-warn').hidden = true;
    if (mapF.view === 'lift') {
      const L = genRows('lift', false).filter(l => l.pin && liftReach(l, plans[planId])), sz = MAP_PV?.size?.() || { w: 1, h: 1 }, hits = [];
      for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const a = L[i], b = L[j]; if (Math.hypot(a.pin.x - b.pin.x, (a.pin.y - b.pin.y) * (sz.w ? sz.h / sz.w : 1)) < liftReach(a, plans[planId]) + liftReach(b, plans[planId])) hits.push(`${a.crane?.model || a.ref || 'Grue'} ↔ ${b.crane?.model || b.ref || 'Grue'}`); }
      const w = $('#m-warn'); if (w) { w.hidden = !hits.length; w.innerHTML = hits.length ? `${ic('alert', 16)}<span><b>Portées qui se croisent aujourd’hui :</b> ${hits.map(esc).join(' · ')}. Vérifiez la coordination prévue dans les plans de levage.</span>` : ''; }
      k.innerHTML = `<div class="mk-row">${L.map(l => `<span><i style="background:${liftCol(l)}"></i>${esc(l.crane?.model || l.ref || 'Grue')}</span>`).join('') || '<span>Aucun levage autorisé aujourd’hui (plan de levage validé + permis approuvé)</span>'}</div><div class="mk-foot"><span>${n} levage${n > 1 ? 's' : ''} · aujourd’hui</span>${listBtn}</div>`;
    }
    k.insertAdjacentHTML('afterbegin', '<button type="button" class="mk-info" id="mk-info" aria-label="Légende">i</button>');
    k.classList.toggle('open', !!mapF.keyOpen);
    $('#mk-info').onclick = () => { mapF.keyOpen = !mapF.keyOpen; k.classList.toggle('open', mapF.keyOpen); };
    if (side) { side.hidden = false; side.innerHTML = `<div class="mf-head"><b>Sur le plan</b><span class="muted small">${list.length} · ${per}</span></div>${feedHTML(list)}`; }
    $('#mk-list')?.addEventListener('click', () => openSheet(`<h3>Sur le plan</h3><p class="muted small">${esc(VIEWS.find(v => v[0] === mapF.view)?.[1] || '')} · ${per}${mapF.sub && subs[mapF.sub] ? ' · ' + esc(subs[mapF.sub].name) : ''}</p>
      <div class="mf-list">${feedHTML(feed())}</div><button class="btn block" data-close style="margin-top:10px">Fermer</button>`,
      (el, close) => el.addEventListener('click', e => { const r = e.target.closest('[data-f]'); if (r) { close(); setTimeout(() => focusItem(r.dataset.f), 220); } })));
  };
  $('#m-side')?.addEventListener('click', e => { const z = e.target.closest('[data-z]'); if (z) return riskFocus(z.dataset.z); const r = e.target.closest('[data-f]'); if (r) focusItem(r.dataset.f); });
  const riskFocus = zid => { const z = planZones().find(q => q.id === zid); if (!z) return; pv.focusArea(z.pts); setTimeout(() => riskSheet(zid), 250); };
  const obsPinSheet = id => {
    const o = obs.find(x => x.id === id); if (!o) return;
    openSheet(`<h3>${esc(OBS_TYPES[o.type]?.l || 'Observation')}</h3>
      <p class="muted">${esc([subs[o.subId]?.name, dateFR(o.date), personFull(o.owner, o.inspectors || ''), o.zone ? 'Zone ' + o.zone : ''].filter(Boolean).join(' · '))}</p>
      ${o.description ? `<p>${esc(o.description)}</p>` : ''}
      <div class="btns"><a class="btn primary" href="#/obs/${o.id}" data-close>Ouvrir l’observation</a><button class="btn" data-close>Fermer</button></div>`);
  };
  const zoneSheet = (zid, x, y) => {
    const z = planZones().find(q => q.id === zid); if (!z) return newObservationHere(planId, { x, y }, subList, '', mapF.view, mapF.el);
    const inside = f => f.pin && inPoly(f.pin, z.pts) || (f.zone && f.zone === z.name);
    const keep = mapF.view; mapF.view = 'all'; const list = feed().filter(inside); mapF.view = keep;
    openSheet(`<h3>Zone ${esc(z.name)}</h3><p class="muted small">${list.length ? list.length + ' élément' + (list.length > 1 ? 's' : '') + ' · ' + PERIOD_FR[mapF.period] : 'Rien d’enregistré ici sur la période'}</p>
      ${list.length ? `<div class="mf-list">${feedHTML(list)}</div>` : ''}
      <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="zs-new">${ic('plus', 18)} Ajouter ici</button><button class="btn block" data-close>Fermer</button></div>`,
    (el, close) => {
      el.querySelector('#zs-new').onclick = () => { close(); setTimeout(() => newObservationHere(planId, { x, y }, subList, z.name, mapF.view, mapF.el), 220); };
      el.addEventListener('click', e => { const r = e.target.closest('[data-f]'); if (r) { close(); setTimeout(() => focusItem(r.dataset.f), 220); } });
    });
  };
  const placeSheet = k => {
    const e = places().find(x => x.k === k); if (!e) return;
    openSheet(`<h3>${esc(e.zone || 'Lieu')}</h3>
      <div class="row"><span class="grow muted">${e.list.length} audit${e.list.length > 1 ? 's' : ''} sur la période${e.pct === null ? '' : ' · dernier score'}</span>${e.pct === null ? '' : badge(e.pct)}</div>
      <div class="place-list">${inspList(e.list, subs)}</div>
      <button class="btn block" data-close style="margin-top:10px">Fermer</button>`, el => el.querySelectorAll('a').forEach(a => a.setAttribute('data-close', '')));
  };
  $('#map')?.classList.toggle('risk-view', mapF.view === 'risk');
  const pv = createPlanViewer($('#map'), {
    imageURL: await db.blobURL(plans[planId].blobId), pins: computePins(), areas: computeAreas(), cover: mapF.view === 'risk' && matchMedia('(min-width: 1024px)').matches ? false : 6, cluster: !onlyInsp,
    focus: onlyInsp ? (insps.find(i => i.id === onlyInsp)?.pin) : onlyTeam ? team.find(a => a.id === onlyTeam)?.pin : null,
    onPinTap: p => p.id.startsWith('g:') ? genSheet(p.id) : p.id.startsWith('t:') ? teamSheet(team.find(a => a.id === p.id.slice(2)), subs) : p.id.startsWith('p:') ? placeSheet(p.id.slice(2)) : p.id.startsWith('o:') ? obsPinSheet(p.id.slice(2)) : pinSheet(p.id, { subs, insps, acts }),
    onZoneTap: (z, x, y) => z.id.startsWith('p:') ? placeSheet(z.id.slice(2)) : z.id.startsWith('ta:') ? teamSheet(team.find(a => a.id === z.id.slice(3)), subs) : (z.id.startsWith('z:') ? (mapF.view === 'risk' ? riskSheet(z.id.slice(2), { x, y }) : zoneSheet(z.id.slice(2), x, y)) : newObservationHere(planId, { x, y }, subList)),
    // appui long sur une épingle puis glisser : on la déplace
    onPinMove: cloud.can('actions') ? async (p, x, y) => {
      const [kind, id] = p.id.split(':');
      const store = { i: 'inspections', a: 'actions', o: 'observations' }[kind]; if (!store) return;
      const rec = (kind === 'i' ? insps : kind === 'a' ? acts : obs).find(r => r.id === id);
      if (!rec || !isMine(rec)) return;
      rec.pin = { x, y }; await db.put(store, rec);
      toast('Épingle déplacée');
    } : null,
    onTap: (x, y) => newObservationHere(planId, { x, y }, subList, zoneName(x, y), mapF.view, mapF.el),
  });
  MAP_PV = pv;
  // v4.55 : aide au premier passage — les zones apparaissent en zoomant
  try { if (!localStorage.getItem('mapHint')) { const h = document.createElement('div'); h.className = 'map-hint'; h.textContent = 'Écartez deux doigts pour voir les zones'; $('#map').append(h); setTimeout(() => h.classList.add('out'), 4500); setTimeout(() => h.remove(), 5000); localStorage.setItem('mapHint', '1'); } } catch { /* ignore */ }

  onCleanup(() => pv.destroy());
  if (onlyInsp) { const ia = insps.find(i => i.id === onlyInsp)?.area?.pts; if (ia) setTimeout(() => pv.focusArea(ia), 150); }
  const redraw = () => { $('#map')?.classList.toggle('risk-view', mapF.view === 'risk'); pv.setPins(computePins()); pv.setAreas(computeAreas()); drawKey(); drawChips(); };
  drawKey();
  /** 2e ligne : les éléments du thème (ex. Extincteurs), avec leur nombre ; 3e ligne : les secteurs du plan */
  const drawChips = () => {
    const els = $('#m-els'), secs = $('#m-secs'); if (!els || !secs) return;
    const rows = mapF.view === 'obs' ? visObs(false).map(o => OBS_TYPES[o.type]?.l || 'Observation') : GEN[mapF.view] && mapF.view !== 'chem' ? genRows(mapF.view, false).map(GEN[mapF.view].el) : [];
    const n = {}; rows.forEach(x => { n[x] = (n[x] || 0) + 1; });
    if (mapF.el && !n[mapF.el]) mapF.el = '';
    const keys = Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
    els.hidden = keys.length < 2 && !mapF.el;
    els.innerHTML = `<button type="button" data-el="" class="${!mapF.el ? 'on' : ''}">Tous <small>${rows.length}</small></button>` + keys.map(x => `<button type="button" data-el="${esc(x)}" class="${mapF.el === x ? 'on' : ''}">${esc(x)} <small>${n[x]}</small></button>`).join('');
    const names = [...new Set(planZones().map(z => z.sector).filter(Boolean))].sort((a, b) => (SECTORS.indexOf(a) + 1 || 99) - (SECTORS.indexOf(b) + 1 || 99) || a.localeCompare(b));
    secs.hidden = !names.length;
    secs.innerHTML = `<button type="button" data-sec="" class="${!mapF.sec ? 'on' : ''}">Tout le plan</button>` + names.map(x => `<button type="button" data-sec="${esc(x)}" class="${mapF.sec === x ? 'on' : ''}">${esc(x)}</button>`).join('');
    const act = $('#m-act'), on = [];
    (FILT[mapF.view] || []).forEach(([k, , opts]) => { const v = mapF.f[mapF.view + '.' + k]; if (v) on.push([mapF.view + '.' + k, opts.find(o => o[0] === v)?.[1] || v]); });
    if (mapF.sub && subs[mapF.sub]) on.push(['sub', subs[mapF.sub].name]);
    if (mapF.period !== 30 && !['equip', 'chem', 'perm', 'actions'].includes(mapF.view)) on.push(['period', PERIOD_FR[mapF.period]]);
    if (act) { act.hidden = !on.length; act.innerHTML = on.map(([k, l]) => `<button type="button" data-rm="${esc(k)}">${esc(l)} ${ic('x', 14)}</button>`).join('') + (on.length > 1 ? '<button type="button" class="link" data-rm="*">Tout effacer</button>' : ''); }
    $('#m-filt')?.classList.toggle('set', on.length > 0);
    sizeMap();
  };
  view.querySelector('.map-views')?.addEventListener('click', e => {
    const b = e.target.closest('[data-mv]'); if (!b) return;
    mapF.view = b.dataset.mv; mapF.el = ''; view.querySelectorAll('[data-mv]').forEach(x => x.classList.toggle('on', x === b)); b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); redraw();
    if (mapF.view === 'risk' && matchMedia('(min-width: 1024px)').matches) pv.fit();
  });
  $('#m-els')?.addEventListener('click', e => { const b = e.target.closest('[data-el]'); if (!b) return; mapF.el = b.dataset.el; redraw(); });
  $('#m-act')?.addEventListener('click', e => {
    const b = e.target.closest('[data-rm]'); if (!b) return; const k = b.dataset.rm;
    if (k === '*') { mapF.f = {}; mapF.sub = ''; mapF.period = 30; } else if (k === 'sub') mapF.sub = ''; else if (k === 'period') mapF.period = 30; else delete mapF.f[k];
    redraw();
  });
  $('#m-secs')?.addEventListener('click', e => {
    const b = e.target.closest('[data-sec]'); if (!b) return;
    mapF.sec = mapF.sec === b.dataset.sec ? '' : b.dataset.sec; redraw();
    const zs = secZones(); if (zs?.length) pv.fitArea(zs.flatMap(z => z.pts)); else pv.fit(6);
  });
  drawChips();
  if (mapF.sec) { const zs = secZones(); if (zs?.length) setTimeout(() => pv.fitArea(zs.flatMap(z => z.pts)), 150); }
  $('#m-filt')?.addEventListener('click', () => openSheet(`<h3>Filtres · ${esc(VIEWS.find(v => v[0] === mapF.view)?.[1] || '')}</h3>
    ${(FILT[mapF.view] || []).map(([k, l, opts]) => `<label class="f" style="margin-top:0">${esc(l)}</label><div class="map-chips mf-grp" data-g="${mapF.view}.${k}"><button type="button" data-v="" class="${!mapF.f[mapF.view + '.' + k] ? 'on' : ''}">Tous</button>${opts.map(([v, t]) => `<button type="button" data-v="${esc(v)}" class="${mapF.f[mapF.view + '.' + k] === v ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>`).join('')}
    ${['all', 'risk', 'audits', 'obs', 'inc'].includes(mapF.view) ? `<label class="f" style="margin-top:${(FILT[mapF.view] || []).length ? 14 : 0}px">Période</label><div class="seg" id="mf-per">${[[7, '7 j'], [30, '30 j'], [90, '3 mois'], [0, 'Tout']].map(([v, l]) => `<button type="button" data-v="${v}" class="${mapF.period === v ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
    <label class="f">Entreprise</label><select class="in" id="mf-sub"><option value="">Toutes les entreprises</option>${active.map(x => `<option value="${x.id}" ${mapF.sub === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
    ${planList.length > 1 ? `<label class="f">Plan</label><select class="in" id="mf-plan">${planList.map(x => `<option value="${x.id}" ${x.id === planId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
    ${['all', 'audits'].includes(mapF.view) ? `<label class="perm-row" style="margin-top:14px"><span class="grow"><b>Scores PRT des zones</b><small>colore les zones auditées selon leur dernier score</small></span><input type="checkbox" class="switch" id="mf-sc" ${mapF.scores ? 'checked' : ''}></label>` : ''}
    <div style="display:grid;gap:10px;margin-top:14px"><button class="btn primary block" data-close>Voir le plan</button></div>`,
  el => {
    if (el.querySelector('#mf-per')) el.querySelector('#mf-per').onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; mapF.period = +b.dataset.v; el.querySelectorAll('#mf-per button').forEach(x => x.classList.toggle('on', x === b)); redraw(); };
    el.querySelector('#mf-sub').onchange = e => { mapF.sub = e.target.value; redraw(); };
    if (el.querySelector('#mf-sc')) el.querySelector('#mf-sc').onchange = e => { mapF.scores = e.target.checked; redraw(); };
    el.querySelectorAll('.mf-grp').forEach(g => g.onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; if (b.dataset.v) mapF.f[g.dataset.g] = b.dataset.v; else delete mapF.f[g.dataset.g]; g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); redraw(); });
    el.querySelector('#mf-plan')?.addEventListener('change', e => { location.hash = '#/map?plan=' + e.target.value; });
  }));
}
function pinSheet(pid, { subs, insps, acts }) {
  const [kind, id] = pid.split(':');
  if (kind === 'i') {
    const i = insps.find(x => x.id === id); const o = overallScore(i.scores, i.bonus, i.penalty);
    openSheet(`<h3>${esc(auditLabel(i, subs))}</h3><div class="row"><span class="grow muted">Audit PRT · ${dateFR(i.date)}${i.inspectors ? ' · par ' + esc(i.inspectors) : ''}</span>${badge(o.pct)}</div>
      ${i.zone ? `<p>${esc(i.zone)}</p>` : ''}
      <div class="btns"><a class="btn primary" href="#/insp/${i.id}" data-close>Ouvrir l’audit</a><button class="btn" data-close>Fermer</button></div>`);
  } else {
    const a = acts.find(x => x.id === id);
    openSheet(`<h3>Action — priorité ${esc((PRIO_FR[a.priority] || '').toLowerCase())}</h3>${actionCard(a, subs)}
      <div class="btns"><a class="btn primary" href="#/action/${a.id}" data-close>Ouvrir</a><button class="btn" data-close>Fermer</button></div>`);
  }
}
/** Toucher le plan (ou une zone) : ajouter quelque chose à cet endroit — le thème affiché est proposé en premier */
function newObservationHere(planId, pin, subList, zone = '', theme = '', el = '') {
  const at = { planId, pin, zone };
  const sub = Object.entries(EQ_FR).find(([, f]) => f === el)?.[0] || (EQ_CATS.emergency.sub.includes(el) ? el : '');
  const C = [
    ['obs', 'eye', 'Observation', 'Bonne pratique, acte ou condition dangereuse', true, () => newObservationSheet({ planId, pin, zone })],
    ['actions', 'action', 'Action corrective', 'Quelque chose à corriger par une entreprise', cloud.can('actions'), async () => { const a = await createAction(null, { subId: null, planId, pin }); a.zone = zone; await db.put('actions', a); location.hash = '#/action/' + a.id; }],
    ['inc', 'alert', 'Incident', 'Déclarer un incident à cet endroit', cloud.can('incident'), () => newIncident(at)],
    ['perm', 'permit', 'Permis de travail', 'Demander un permis pour cette zone', cloud.can('permit'), () => newPermit(at)],
    ['equip', 'extinguisher', sub ? `${EQ_FR[sub] || sub} (équipement)` : 'Équipement QHSE', 'Extincteur, trousse de secours, défibrillateur…', cloud.can('registers'), () => newEquip(sub ? { ...at, cat: 'emergency', sub } : at)],
    ['chem', 'flask', 'Produit dangereux', 'Stockage ou usage d’un produit', cloud.can('registers'), () => newRegItem('chemical', at)],
  ].filter(c => c[4]).sort((a, b) => (b[0] === theme) - (a[0] === theme));
  openSheet(`<h3>${zone ? 'Ajouter · zone ' + esc(zone) : 'Ajouter à cet endroit'}</h3>
    <div class="obs-choices">${C.map(([k, icon, l, d], n) => `<button type="button" class="obs-choice ${n === 0 && k === theme ? 'is-first' : ''}" data-h="${k}"><span class="help-ic" style="--mc:#0B2D5B">${ic(icon, 22)}</span><span class="grow"><b>${esc(l)}</b><small>${esc(d)}</small></span>${ic('chevron', 18)}</button>`).join('')}</div>
    <button class="btn block" data-close style="margin-top:10px">Annuler</button>`,
  (sh, close) => sh.addEventListener('click', e => {
    const b = e.target.closest('[data-h]'); if (!b) return;
    close(); setTimeout(() => C.find(c => c[0] === b.dataset.h)?.[5](), 200);
  }));
}

// ---------- sous-traitants ----------
let showArchived = false;
// ---------- onglet Audits : par date / par sous-traitant ----------
let auditSub = '';
/** Onglets de la page Audits (+ « Équipe » pour un HSE qui a le droit d'aperçu) */
const auditTabs = on => {
  const tabs = [['date', '#/audits', 'Par date'], ['sub', '#/subs', 'Par entreprise'], ...(cloud.can('team') ? [['team', '#/audits-team', 'Équipe']] : [])];
  return `<div class="tabs3 u-tabs">${tabs.map(([k, h, l]) => `<a class="${k === on ? 'on' : ''}" href="${h}">${l}</a>`).join('')}</div>`;
};
/** Aperçu d'un audit d'un autre HSE : chiffres et lieu, sans le détail */
const teamLabel = (a, subs) => { const n = (a.subIds || []).map(id => subs[id]?.name).filter(Boolean); return n.length ? n.join(' + ') : a.zone ? `Zone · ${a.zone}` : 'Audit de zone'; };
const teamColor = (a, subs) => (a.subIds || []).length === 1 ? subs[a.subIds[0]]?.color || '#607D8B' : '#607D8B';
function teamCard(a, subs) {
  return `<button type="button" class="card link insp-card team-card" data-team="${a.id}" style="--c:${esc(teamColor(a, subs))}">
    <div class="grow"><b class="insp-sub">${esc(teamLabel(a, subs))}</b>
      <div class="insp-meta">${esc(a.inspectors || 'HSE')} · ${dateFR(a.date)} · ${a.done || 0}/124 critères</div>
      ${a.zone ? `<div class="insp-loc">${ic('pin', 14)} ${esc(a.zone)}</div>` : ''}</div>
    ${a.pct === null || a.pct === undefined ? '<span class="badge none">—</span>' : badge(a.pct)}</button>`;
}
function teamSheet(a, subs) {
  openSheet(`<h3>${esc(teamLabel(a, subs))}</h3>
    <div class="row"><span class="grow muted">${dateFR(a.date)} · ${esc(a.inspectors || 'HSE')}</span>${a.pct === null || a.pct === undefined ? '' : badge(a.pct)}</div>
    ${a.zone ? `<p>${ic('pin', 16)} ${esc(a.zone)}</p>` : ''}
    <p class="muted small">${a.done || 0}/124 critères notés · aperçu de l’équipe : le détail reste visible par l’auteur et l’administrateur.</p>
    <div class="btns">${a.planId && (a.pin || a.area) ? `<a class="btn" href="#/map?plan=${a.planId}&team=${a.id}" data-close>${ic('map', 18)} Voir sur le plan</a>` : ''}<button class="btn primary" data-close>Fermer</button></div>`);
}
async function vTeamAudits() {
  if (!cloud.can('team')) return vNotFound();
  setTop({ title: 'Audits', sub: 'Aperçu de l’équipe' });
  const { subs } = await maps();
  const list = (await cloud.teamAudits()).filter(a => !PROJECT || a.projectId === PROJECT.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const today = todayISO(), week = todayISO(-7), month = todayISO(-31);
  const groups = [['Aujourd’hui', a => a.date === today], ['Cette semaine', a => a.date < today && a.date >= week], ['Ce mois-ci', a => a.date < week && a.date >= month], ['Plus ancien', a => a.date < month]];
  view.innerHTML = `${auditTabs('team')}
    <p class="muted small" style="margin:0 2px 10px">Audits des autres HSE : date, zone, entreprise et score. Le détail reste chez leur auteur.</p>
    ${groups.map(([label, f]) => { const g = list.filter(f); return g.length ? `<div class="section-head"><span>${label}</span><span class="muted small">${g.length}</span></div>${g.map(a => teamCard(a, subs)).join('')}` : ''; }).join('') || '<div class="empty">Aucun audit de l’équipe pour le moment.</div>'}`;
  view.addEventListener('click', e => { const b = e.target.closest('[data-team]'); if (b) teamSheet(list.find(a => a.id === b.dataset.team), subs); });
}
// HSE : un même nom tapé différemment (« jean » / « Jean ») = une seule personne
const hseKey = n => (n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const hseSplit = s => (s || '').split(/\s*(?:,|;|\/|&|\bet\b)\s*/i).map(x => x.trim()).filter(Boolean);
const titleCase = n => n.replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
/** Nom d'affichage : la variante écrite avec majuscule la plus fréquente */
function hseNames(list, namesOf) {
  const m = new Map();
  list.forEach(i => [...new Set(namesOf(i))].forEach(n => { const k = hseKey(n); if (!k) return; const e = m.get(k) || { k, v: new Map(), l: [] }; e.v.set(n, (e.v.get(n) || 0) + 1); e.l.push(i); m.set(k, e); }));
  return [...m.values()].map(e => { const v = [...e.v.entries()].sort((a, b) => (/\p{Lu}/u.test(b[0]) - /\p{Lu}/u.test(a[0])) || b[1] - a[1])[0][0]; return { k: e.k, n: /\p{Lu}/u.test(v) ? v : titleCase(v), l: e.l }; });
}
const auditF = { q: '', st: '', sub: '', hse: '' };
const openMonths = new Set();
const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
async function vAudits(q) {
  // en haut à droite : Excel d'un toucher, et le Pilotage (admin)
  setTop({ title: 'Audits', sub: PROJECT?.name || '', actions: [
    ...(cloud.isAdmin() ? [{ icon: 'chart', aria: 'Pilotage', onClick: () => location.hash = '#/stats' }] : []),
    ...(cloud.can('export') ? [{ icon: 'download', aria: 'Exporter en Excel', onClick: () => exportPowerBI().catch(e => toast('Erreur export : ' + e.message, 4000)) }] : []),
  ] });
  if (q?.get('hse') !== null && q?.get('hse') !== undefined) { auditF.hse = q.get('hse'); auditF.sub = ''; auditF.st = ''; }
  if (auditSub) { auditF.sub = auditSub; auditSub = ''; }
  const [{ subs, subList }, insps] = await Promise.all([maps(), pAll('inspections')]);
  const active = subList.filter(s => s.name && !s.archived).sort((a, b) => a.name.localeCompare(b.name));
  const people = hseNames(insps, i => hseSplit(i.inspectors)).sort((a, b) => a.n.localeCompare(b.n));
  const info = new Map(insps.map(i => [i.id, auditState(i)]));
  const today = todayISO(), week = todayISO(-6), thisMonth = today.slice(0, 7);
  // brouillons oubliés : rien noté depuis plus de 2 jours → rangés à part
  const staleDraft = i => info.get(i.id).st === 'draft' && i.date < todayISO(-2);
  const text = i => hseKey([auditLabel(i, subs), i.zone, i.ref, i.inspectors].join(' '));
  const draw = () => {
    const qk = hseKey(auditF.q);
    const base = insps.filter(i => (!auditF.sub || hasSub(i, auditF.sub)) && (!auditF.hse || hseSplit(i.inspectors).some(n => hseKey(n) === auditF.hse)) && (!qk || text(i).includes(qk)));
    const counts = { '': base.filter(i => !staleDraft(i)).length, wip: 0, done: 0, draft: 0 };
    base.forEach(i => counts[info.get(i.id).st]++);
    $('#a-st').innerHTML = [['', 'Tous'], ['wip', 'En cours'], ['done', 'Terminés'], ['draft', 'Brouillons']].map(([k, l]) => `<button data-st="${k}" class="${auditF.st === k ? 'on' : ''}">${l}<b>${counts[k]}</b></button>`).join('');
    const list = base.filter(i => auditF.st ? info.get(i.id).st === auditF.st : !staleDraft(i)).sort((a, b) => (b.date + (b.updatedAt || '')).localeCompare(a.date + (a.updatedAt || '')));
    // tranches : aujourd'hui, 7 derniers jours, puis un bloc par mois (les mois passés sont repliés)
    const buckets = new Map();
    list.forEach(i => {
      const k = i.date === today ? 'today' : i.date >= week ? 'week' : i.date.slice(0, 7);
      (buckets.get(k) || buckets.set(k, []).get(k)).push(i);
    });
    const search = !!(qk || auditF.hse || auditF.sub || auditF.st);
    const html = [...buckets.entries()].map(([k, g]) => {
      const label = k === 'today' ? 'Aujourd’hui' : k === 'week' ? '7 derniers jours' : k === thisMonth ? 'Plus tôt ce mois-ci' : `${MONTHS[+k.slice(5, 7) - 1]} ${k.slice(0, 4)}`;
      const scores = g.map(i => info.get(i.id).o.pct).filter(x => x !== null);
      const avgTxt = scores.length ? ` · moyenne ${Math.round(scores.reduce((a, b) => a + b, 0) / scores.length * 100)} %` : '';
      const fold = k.length === 7 && k !== thisMonth && !search && !openMonths.has(k);
      if (fold) return `<button type="button" class="card month-fold" data-m="${k}"><span class="grow"><b>${label}</b><small>${g.length} audit${g.length > 1 ? 's' : ''}${avgTxt}</small></span>${ic('chevron')}</button>`;
      return `<div class="section-head"><span>${label}</span><span class="muted small">${g.length}${k.length === 7 ? avgTxt : ''}</span></div>${inspList(g, subs)}`;
    }).join('');
    const stale = !auditF.st ? base.filter(staleDraft) : [];
    $('#alist').innerHTML = (html || (insps.length ? `<div class="empty">${search ? 'Aucun audit ne correspond' : 'Aucun audit pour ce filtre.'}</div>` : emptyBig('audit'))) +
      (stale.length ? `<button type="button" class="card month-fold drafts-fold" data-st-go="draft"><span class="grow"><b>${stale.length} brouillon${stale.length > 1 ? 's' : ''} oublié${stale.length > 1 ? 's' : ''}</b><small>Commencés mais rien de noté depuis plus de 2 jours</small></span>${ic('chevron')}</button>` : '') +
      (auditF.st === 'draft' && base.some(staleDraft) ? `<button class="btn block danger" id="a-purge" style="margin-top:12px">${ic('trash')} Supprimer les brouillons de plus de 2 jours</button>` : '');
  };
  const sel = (id, all, opts, v) => `<select class="in f-sel ${v ? 'set' : ''}" id="${id}"><option value="">${all}</option>${opts.map(([k, l]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  view.innerHTML = `
    ${cloud.can('audit') ? `<a class="btn primary big mod-new" href="#/start">${ic('plus')} Nouvel audit</a>` : ''}
    ${auditTabs('date')}
    <div class="a-top"><div class="a-search">${ic('search', 18)}<input class="in" id="a-q" type="search" placeholder="Rechercher…" aria-label="Rechercher une entreprise, une zone ou une référence" value="${esc(auditF.q)}" autocomplete="off"></div>
      <button type="button" class="btn a-fbtn ${auditF.sub || auditF.hse ? 'set' : ''}" id="a-fbtn" aria-expanded="false">${ic('filter', 18)}<span>Filtres${(auditF.sub ? 1 : 0) + (auditF.hse ? 1 : 0) ? ` (${(auditF.sub ? 1 : 0) + (auditF.hse ? 1 : 0)})` : ''}</span></button></div>
    <div class="a-filters" id="a-filters" ${auditF.sub || auditF.hse ? '' : 'hidden'}>
      ${sel('a-sub', 'Entreprises', active.map(s => [s.id, s.name]), auditF.sub)}
      ${people.length > 1 || auditF.hse ? sel('a-hse', 'Tous les HSE', people.map(p => [p.k, p.n]), auditF.hse) : ''}
    </div>
    <div class="seg obs-filter a-st" id="a-st"></div>
    <div id="alist"></div>`;
  draw();
  $('#a-fbtn').onclick = () => { const f = $('#a-filters'); f.hidden = !f.hidden; $('#a-fbtn').setAttribute('aria-expanded', String(!f.hidden)); };
  const fcount = () => { const n = (auditF.sub ? 1 : 0) + (auditF.hse ? 1 : 0); $('#a-fbtn span').textContent = n ? `Filtres (${n})` : 'Filtres'; $('#a-fbtn').classList.toggle('set', !!n); };
  let qt; $('#a-q').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => { auditF.q = e.target.value; draw(); }, 200); });
  $('#a-sub').onchange = e => { auditF.sub = e.target.value; e.target.classList.toggle('set', !!e.target.value); fcount(); draw(); };
  $('#a-hse') && ($('#a-hse').onchange = e => { auditF.hse = e.target.value; e.target.classList.toggle('set', !!e.target.value); fcount(); draw(); });
  view.addEventListener('click', async e => {
    const st = e.target.closest('[data-st]'); if (st) { auditF.st = st.dataset.st; draw(); return; }
    const go = e.target.closest('[data-st-go]'); if (go) { auditF.st = go.dataset.stGo; draw(); window.scrollTo(0, 0); return; }
    const m = e.target.closest('[data-m]'); if (m) { openMonths.add(m.dataset.m); draw(); return; }
    if (e.target.closest('#a-purge')) {
      const old = insps.filter(staleDraft);
      if (!await confirmBox(`Supprimer ${old.length} brouillon${old.length > 1 ? 's' : ''} ?`, 'Audits commencés il y a plus de 2 jours sans aucun critère noté.', 'Supprimer')) return;
      for (const i of old) await deleteInspection(i.id);
      toast('Brouillons supprimés'); render();
    }
  });
}

async function vSubs() {
  await loadStaff();
  setTop({ title: 'Sous-traitants', sub: PROJECT?.name || '' });
  const [{ subList: subs }, insps, acts] = await Promise.all([maps(), pAll('inspections'), pAll('actions')]);
  // v5.7 : actions ouvertes rangées par entreprise une seule fois (rapide même avec des milliers d'actions)
  const openBy = new Map(); acts.forEach(a => { if (a.subId && a.status !== 'Closed') { if (!openBy.has(a.subId)) openBy.set(a.subId, []); openBy.get(a.subId).push(a); } });
  const rows = subs.filter(s => showArchived || !s.archived).map(s => {
    const mine = insps.filter(i => hasSub(i, s.id)).map(i => ({ i, pct: overallScore(i.scores, i.bonus, i.penalty).pct })).filter(x => x.pct !== null).sort((a, b) => b.i.date.localeCompare(a.i.date));
    const last = mine[0]?.i, prev = mine[1];
    return { s, n: mine.length, last, trend: prev ? Math.round((mine[0].pct - prev.pct) * 100) : null, pct: mine[0]?.pct ?? null, open: (openBy.get(s.id) || []).length, late: (openBy.get(s.id) || []).filter(isLate).length };
  }).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.s.name.localeCompare(b.s.name));
  let rank = 0;
  // v5.6 : trois chiffres en tête, même bouton « Ajouter » que les autres écrans, outils rangés en bas
  const live = rows.filter(r => !r.s.archived), scored = live.filter(r => r.pct !== null);
  const avg = scored.length ? Math.round(scored.reduce((a, r) => a + r.pct, 0) / scored.length * 100) : null;
  const weak = scored.filter(r => ['Weak', 'Unacceptable'].includes(rating(r.pct).name)).length;
  view.innerHTML = `
    <button class="btn primary big mod-new" id="nc-new">${ic('plus')} Ajouter une entreprise</button>
    ${auditTabs('sub')}
    ${live.length ? `<div class="glance ev-glance sub-glance"><a><b>${live.length}</b><span>Entreprise${live.length > 1 ? 's' : ''}</span></a><a><b>${avg === null ? '—' : avg + ' %'}</b><span>Score moyen</span></a><a class="${weak ? 'late' : ''}"><b>${weak}</b><span>Score faible</span></a></div>` : ''}
    ${rows.length ? '<div class="section-head"><span>Classement — dernier audit</span></div>' : ''}
    ${rows.map(({ s, pct, open, late, n, last, trend }) => `<a class="card link row sub-row" href="#/sub/${s.id}" style="--c:${esc(s.color)};${s.archived ? 'opacity:.5' : ''}">
        <span class="rank">${pct === null ? '–' : ++rank}</span>
        <div class="grow"><b>${esc(s.name || 'Sans nom')}</b>
          ${s.addedBy && !(PROJECT?.companyIds || []).includes(s.id) ? `<div class="small" style="color:var(--brand-2);font-weight:600">Ajoutée par ${esc(s.addedBy)}</div>` : ''}
          <div class="small muted">${n ? `${n} audit${n > 1 ? 's' : ''} · dernier le ${dateFR(last.date).slice(0, 5)}` : 'Pas encore audité'}${trend !== null && trend !== 0 ? ` · <span class="trend ${trend > 0 ? 'up' : 'down'}">${trend > 0 ? '▲ +' : '▼ '}${trend} pts</span>` : ''}</div>
          ${open ? `<div class="small ${late ? 'late' : 'muted'}">${open} action${open > 1 ? 's' : ''} ouverte${open > 1 ? 's' : ''}${late ? ` · ${late} en retard` : ''}</div>` : ''}
          ${subDocAlerts(s).length ? `<div class="small late">${ic('alert', 14)} ${subDocAlerts(s).map(d => `${esc(d.type.split(' (')[0])} : ${docState(d).fr.toLowerCase()}`).join(' · ')}</div>` : ''}
          ${staffAlerts(s).length ? `<div class="small late">${ic('users', 14)} ${staffAlerts(s).length} certificat${staffAlerts(s).length > 1 ? 's' : ''} du personnel à renouveler</div>` : ''}</div>
        ${pct === null ? '' : badge(pct)}</a>`).join('') || (subs.length ? '<div class="empty">Aucune entreprise active.</div>' : emptyBig('sub'))}
    <div class="sub-tools">
      ${subs.some(s => s.archived) || showArchived ? `<label class="sub-arch"><input type="checkbox" id="arch" ${showArchived ? 'checked' : ''}> Afficher les entreprises archivées</label>` : '<span></span>'}
      ${cloud.isAdmin() ? `<button type="button" class="btn" id="bulk">${ic('upload', 18)} Import rapide</button>` : ''}</div>`;
  $('#arch') && ($('#arch').onchange = e => { showArchived = e.target.checked; render(); });
  $('#nc-new')?.addEventListener('click', () => cloud.isAdmin() ? newSub() : addCompanySheet(() => render()));
  $('#bulk') && ($('#bulk').onclick = () => openSheet(`<h3>Import rapide</h3>
    <p class="muted small">Un nom d’entreprise par ligne (copier-coller depuis Excel possible).</p>
    <textarea class="in" id="bulk-t" style="min-height:180px" placeholder="Entreprise A&#10;Entreprise B"></textarea>
    <div class="btns"><button class="btn" data-close>Annuler</button><button class="btn primary" id="bulk-go">Importer</button></div>`,
    (el, close) => el.querySelector('#bulk-go').onclick = async () => {
      const existing = await db.all('subs', { includeDeleted: true });
      const lines = el.querySelector('#bulk-t').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      let n = 0;
      for (const l of lines) {
        const [name, contact = '', phone = ''] = l.split(/\t|;/).map(x => x.trim());
        if (!name || existing.some(e => (e.name || '').toLowerCase() === name.toLowerCase())) continue;
        await db.put('subs', { name, contact, phone, color: PALETTE[(existing.length + n) % PALETTE.length], archived: false }); n++;
      }
      close(); toast(`${n} entreprise(s) ajoutée(s)`); render();
    }));
}
async function newSub() {
  const n = (await db.all('subs', { includeDeleted: true })).length;
  const s = await db.put('subs', { name: '', contact: '', phone: '', type: 'entreprise', color: PALETTE[n % PALETTE.length], archived: false });
  if (PROJECT) { PROJECT.companyIds = [...new Set([...(PROJECT.companyIds || []), s.id])]; await db.put('projects', PROJECT); }
  location.hash = `#/sub/${s.id}/edit`;
}
async function vSubEdit(id) {
  if (!cloud.isAdmin()) return vNotFound();
  // fiche abandonnée sans nom → supprimée en quittant l'écran
  onCleanup(async () => { const cur = await db.get('subs', id); if (cur && !cur.deleted && !(cur.name || '').trim()) await db.remove('subs', id); });
  const s = await db.get('subs', id);
  if (!s) return vNotFound();
  setTop({ title: s.name || 'Nouvelle entreprise', sub: typeOf(s).label, back: true });
  const save = debounce(() => db.put('subs', s), 300);
  onCleanup(() => save.flush());
  view.innerHTML = `
    <label class="f">Nom *</label><input class="in" data-k="name" value="${esc(s.name)}" placeholder="ex. Entreprise A">
    <label class="f">Type</label>
    <div class="seg type-seg" id="ctype">${Object.entries(COMPANY_TYPES).map(([k, t]) => `<button type="button" data-t="${k}" class="${(s.type || 'entreprise') === k ? 'on' : ''}">${t.label}<small>${t.hint}</small></button>`).join('')}</div>
    <label class="f">Responsable</label><input class="in" data-k="contact" value="${esc(s.contact)}">
    <label class="f">Téléphone</label><input class="in" type="tel" data-k="phone" value="${esc(s.phone)}">
    <label class="f">Couleur des épingles</label>
    <div class="row wrap">${PALETTE.map(c => `<button type="button" data-col="${c}" style="width:48px;height:48px;border-radius:12px;border:3px solid ${c === s.color ? 'var(--ink)' : 'transparent'};background:${c}"></button>`).join('')}
      <input type="color" data-k="color" value="${esc(s.color)}" style="width:56px;height:48px;border:0;background:none"></div>
    <label class="f">Logo (facultatif)</label>
    <div class="row"><img class="logo" id="logo" alt="Logo de l’entreprise" style="width:64px;height:64px;${s.logoId ? '' : 'display:none'}">
      <label class="btn grow">Choisir une image<input type="file" accept="image/*" class="hidden-input" id="logo-in"></label>
      ${s.logoId ? `<button class="btn danger" id="logo-del" aria-label="Retirer">${ic('x')}</button>` : ''}</div>
    <button class="btn block ${s.archived ? 'primary' : ''}" id="arch" style="margin-top:20px">${s.archived ? 'Désarchiver' : 'Archiver'}</button>
    <p class="muted small" style="text-align:center">Enregistrement automatique</p>`;
  if (s.logoId) { const u = await db.blobURL(s.logoId); if (u) $('#logo').src = u; }
  view.addEventListener('input', e => { const k = e.target.dataset.k; if (k) { s[k] = e.target.value; save(); if (k === 'name') $('#title').firstChild.textContent = s.name || 'Entreprise'; } });
  $('#ctype').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; s.type = b.dataset.t; $('#ctype').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); save.flush(); };
  view.addEventListener('click', e => {
    const c = e.target.closest('[data-col]'); if (!c) return;
    s.color = c.dataset.col; save.flush();
    view.querySelectorAll('[data-col]').forEach(b => b.style.borderColor = b === c ? 'var(--ink)' : 'transparent');
  });
  $('#logo-in').onchange = async e => { const f = e.target.files[0]; if (!f) return; s.logoId = await db.putBlob(await compressImage(f, 256, 0.85)); save.flush(); render(); };
  $('#logo-del')?.addEventListener('click', () => { s.logoId = null; save.flush(); render(); });
  $('#arch').onclick = () => { s.archived = !s.archived; save.flush(); toast(s.archived ? 'Archivé' : 'Réactivé'); render(); };
}
// ---- v4.48 : documents des entreprises (assurances, VCA…) avec date d'expiration ----
const SUB_DOC_TYPES = ['Assurance responsabilité civile', 'Assurance accidents du travail', 'Certificat VCA / SCC de l’entreprise', 'Attestations VCA des travailleurs', 'Déclaration Limosa / Checkin@work', 'Attestation ONSS / dettes sociales', 'Certificats d’aptitude (grue, nacelle, chariot…)', 'Analyse de risques / plan de prévention', 'Autre'];
const docState = d => { if (!d.expiry) return { k: 'none', fr: 'Sans date', c: '#78909C' }; const n = Math.round((new Date(d.expiry) - new Date(todayISO())) / 864e5);
  return n < 0 ? { k: 'expired', fr: 'Expiré', c: '#C62828', n } : n <= 30 ? { k: 'soon', fr: n === 0 ? 'Expire aujourd’hui' : `Expire dans ${n} j`, c: '#E65100', n } : { k: 'ok', fr: 'Valide', c: '#2E7D32', n }; };
const subDocAlerts = s => (s.docs || []).filter(d => ['expired', 'soon'].includes(docState(d).k));
function subDocSheet(s, d, onDone) {
  const isNew = !d; d = d ? { ...d, photos: [...(d.photos || [])] } : { id: crypto.randomUUID(), type: SUB_DOC_TYPES[0], label: '', expiry: '', notes: '', photos: [], addedAt: new Date().toISOString(), addedBy: cloud.enabled ? cloud.myName() : '' };
  openSheet(`<h3>${isNew ? 'Ajouter un document' : 'Document'}</h3>
    <label class="f">Type</label><select class="in" id="sd-type">${SUB_DOC_TYPES.map(t => `<option ${t === d.type ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
    <label class="f">Précision <span class="muted small">(n° de police, organisme…)</span></label><input class="in" id="sd-label" value="${esc(d.label)}" placeholder="ex. Ethias n° 45.123.456">
    <label class="f">Valable jusqu’au</label><input class="in" type="date" id="sd-exp" value="${esc(d.expiry)}">
    <label class="f">Photo ou scan</label><div id="sd-th"></div><label class="btn block">${ic('camera', 18)} Ajouter une photo<input type="file" accept="image/*" multiple hidden id="sd-ph"></label>
    <label class="f">Remarque</label><textarea class="in" id="sd-notes" rows="2">${esc(d.notes)}</textarea>
    <div style="display:grid;gap:10px;margin-top:14px"><button class="btn primary block" id="sd-ok">Enregistrer</button>${isNew ? '' : '<button class="btn block link" id="sd-del" style="color:#C62828">Supprimer ce document</button>'}</div>`, (el, close) => {
    const th = async () => { el.querySelector('#sd-th').innerHTML = await thumbsHTML(d.photos); }; th();
    el.querySelector('#sd-ph').onchange = async e => { d.photos.push(...await addPhotos(e.target.files)); e.target.value = ''; th(); };
    el.querySelector('#sd-th').onclick = e => { const ph = e.target.closest('[data-photo]'); if (ph) photoViewer(ph.dataset.photo, async () => { d.photos = d.photos.filter(x => x !== ph.dataset.photo); th(); }, null); };
    el.querySelector('#sd-ok').onclick = async () => {
      Object.assign(d, { type: el.querySelector('#sd-type').value, label: el.querySelector('#sd-label').value.trim(), expiry: el.querySelector('#sd-exp').value, notes: el.querySelector('#sd-notes').value.trim(), updatedAt: new Date().toISOString() });
      s.docs = [...(s.docs || []).filter(x => x.id !== d.id), d]; await db.put('subs', s); close(); toast('Document enregistré'); onDone();
    };
    el.querySelector('#sd-del')?.addEventListener('click', async () => { if (!await confirmBox('Supprimer ce document ?', '')) return; s.docs = (s.docs || []).filter(x => x.id !== d.id); await db.put('subs', s); close(); onDone(); });
  });
}
function subDocsHTML(s, canEdit) {
  const docs = [...(s.docs || [])].sort((a, b) => (a.expiry || '9').localeCompare(b.expiry || '9'));
  const missing = SUB_DOC_TYPES.slice(0, 4).filter(t => !docs.some(d => d.type === t));
  return `<div class="section-head"><span>Documents</span><span class="muted small">${docs.length}</span></div>
    <div class="card menu-list sub-docs">${docs.map(d => { const st = docState(d); return `<button type="button" class="menu-row" data-sdoc="${d.id}" ${canEdit ? '' : 'disabled'}>
        <span class="ib-dot" style="--c:${st.c}">${ic(st.k === 'ok' ? 'check' : st.k === 'none' ? 'file' : 'alert', 18)}</span>
        <span class="grow"><b>${esc(d.type)}</b><small>${esc([d.label, d.expiry ? 'jusqu’au ' + dateFR(d.expiry) : '', d.photos?.length ? d.photos.length + ' photo' + (d.photos.length > 1 ? 's' : '') : ''].filter(Boolean).join(' · '))}</small></span>
        <span class="stage-chip" style="--sc:${st.c};--sf:#fff">${st.fr}</span></button>`; }).join('')
      || `<div class="empty-state">${ic('file', 32)}<b>Aucun document</b><span class="small">Assurances, VCA, Limosa… avec leur date d’expiration : l’app prévient avant l’échéance.</span></div>`}
    ${canEdit ? `<button type="button" class="btn block" id="sd-add" style="margin:8px">${ic('plus', 18)} Ajouter un document</button>` : ''}</div>
    ${docs.length && missing.length ? `<p class="muted small" style="margin:6px 4px 0">Pas encore enregistré : ${missing.map(esc).join(', ')}.</p>` : ''}`;
}
// ---- v4.54 : personnel des sous-traitants (formations et certificats, avec expiration) ----
const CERT_TYPES = ['VCA / SCC (base)', 'VCA VOL (cadre)', 'BA4 / BA5 (électricité)', 'Travail en hauteur / harnais', 'Nacelle (IPAF)', 'Chariot élévateur', 'Grue / pontier', 'Élingueur', 'Échafaudage (monteur)', 'Secouriste / premiers soins', 'Espace confiné', 'Permis feu / travaux à chaud', 'Autre'];
const staffWorst = w => { const st = (w.certs || []).map(docState); return st.find(x => x.k === 'expired') || st.find(x => x.k === 'soon') || (st.length ? { k: 'ok', fr: `${st.length} certificat${st.length > 1 ? 's' : ''}`, c: '#2E7D32' } : { k: 'none', fr: 'Aucun certificat', c: '#78909C' }); };
// v4.57 : le personnel est rangé à part (document « staff-<entreprise> »), visible des seuls admins
let STAFF = {};
let checkForUpdate = async () => 'ok'; // v5.16 : remplacé à l'enregistrement du service worker
const staffList = id => STAFF[id] || [];
async function loadStaff() {
  if (cloud.enabled && !cloud.isAdmin()) { STAFF = {}; return; }
  STAFF = Object.fromEntries((await db.all('staff')).filter(x => !x.deleted).map(x => [x.subId, x.list || []]));
  // ancien emplacement (v4.54) : dans la fiche de l'entreprise → déplacé une fois
  for (const sb of await db.all('subs')) if (Array.isArray(sb.staff)) {
    STAFF[sb.id] = [...staffList(sb.id), ...sb.staff.filter(w => !staffList(sb.id).some(x => x.id === w.id))];
    await saveStaff(sb.id, STAFF[sb.id]); delete sb.staff; await db.put('subs', sb);
  }
}
async function saveStaff(subId, list) { STAFF[subId] = list; await db.put('staff', { id: 'staff-' + subId, subId, list, updatedAt: new Date().toISOString() }); }
async function loadStaffProj(subId) { STAFF_PROJ = (await db.all('projects')).filter(x => !x.archived && (x.companyIds || []).includes(subId)).sort((a, b) => a.name.localeCompare(b.name)); }
const staffAlerts = s => staffList(s.id).flatMap(w => (w.certs || []).filter(c => ['expired', 'soon'].includes(docState(c).k)).map(c => ({ w, c })));
function staffHTML(s, canEdit) {
  const staff = [...staffList(s.id)].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return `<div class="section-head"><span>Personnel</span><span class="muted small">${staff.length || ''}</span></div>
    <div class="card menu-list sub-docs">${staff.map(w => { const st = staffWorst(w); return `<button type="button" class="menu-row" data-staff="${w.id}">
        <span class="p-av">${initialsOf(w.name)}</span><span class="grow"><b>${esc(w.name)}</b><small>${esc([w.job, w.badge ? 'badge ' + w.badge : '', (w.certs || []).map(c => c.type.split(' (')[0].split(' /')[0]).slice(0, 3).join(', ')].filter(Boolean).join(' · '))}</small></span>
        <span class="stage-chip" style="--sc:${st.c};--sf:#fff">${esc(st.fr)}</span></button>`; }).join('')
      || `<div class="empty-state">${ic('users', 32)}<b>Aucune personne enregistrée</b><span class="small">Notez les ouvriers et leurs formations (VCA, nacelle, BA4…) : l’app prévient avant qu’un certificat expire.</span></div>`}
    ${canEdit ? `<button type="button" class="btn block" id="st-add" style="margin:8px 0 10px">${ic('plus', 18)} Ajouter une personne</button>
      <div class="st-imp"><label class="btn ghost" for="st-file">${ic('upload', 18)} Importer une liste Excel</label><input type="file" id="st-file" accept=".xlsx" hidden>
      <button type="button" class="btn ghost" id="st-tpl">${ic('download', 18)} Modèle à remplir</button></div>
      ${cloud.enabled && staff.length ? `<button type="button" class="btn block" id="st-qr" style="margin:0 0 10px">${ic('qr', 18)} Créer les accès et imprimer les QR codes</button>` : ''}` : ''}</div>`;
}
// ---- v5.15 : import du personnel depuis Excel (une ligne par personne, une colonne par formation) ----
const IMP_CERTS = CERT_TYPES.filter(t => t !== 'Autre');
const certKey = t => t.split(' (')[0].split(' /')[0].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const normTxt = t => String(t ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
function cellDate(v) {
  if (v instanceof Date && !isNaN(v)) return new Date(v.getTime() - v.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10);
  const m = String(v ?? '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  const my = String(v ?? '').trim().match(/^(\d{1,2})[/.-](\d{4})$/); if (my && +my[1] >= 1 && +my[1] <= 12) return new Date(Date.UTC(+my[2], +my[1], 0)).toISOString().slice(0, 10); // mois/année → fin du mois
  const i = String(v ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/); return i ? `${i[1]}-${i[2]}-${i[3]}` : null;
}
async function staffTemplate(s) {
  const XLSX = await lib('xlsx'), wb = XLSX.utils.book_new();
  const head = ['Nom et prénom', 'Fonction', 'N° de badge', 'Accueil sécurité (date)', ...IMP_CERTS.map(t => `${t} : valable jusqu’au`)];
  const ws = XLSX.utils.aoa_to_sheet([head, ['Exemple Jean', 'Chef d’équipe', '1234', '02/12/2026', '15/03/2028']]);
  ws['!cols'] = head.map((h, i) => ({ wch: i ? Math.max(14, Math.min(28, h.length)) : 24 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Personnel');
  const blob = new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  download(blob, `Personnel ${s.name} - modèle.xlsx`.replace(/[^\p{L}\p{N} ._-]/gu, ''));
}
function parseStaffRows(rows) {
  const hi = rows.findIndex(r => r.some(c => /^nom/.test(normTxt(c)))); if (hi < 0) return { err: 'Colonne « Nom » introuvable : utilisez le modèle à remplir.' };
  const H = rows[hi].map(normTxt), col = re => H.findIndex(h => re.test(h));
  const cN = col(/^nom/), cJ = col(/fonction|metier|poste/), cB = col(/badge/), cI = col(/accueil|induction/);
  const certCols = IMP_CERTS.map(t => [t, H.findIndex(h => h.startsWith(certKey(t)))]).filter(([, i]) => i >= 0);
  const out = [], bad = [];
  rows.slice(hi + 1).forEach((r, k) => {
    const name = String(r[cN] ?? '').trim().replace(/\s+/g, ' ').slice(0, 80); if (!name || /^exemple/i.test(name)) return;
    const certs = certCols.map(([type, i]) => { const raw = r[i]; if (raw == null || raw === '') return null; const d = cellDate(raw); if (!d) { bad.push(`ligne ${hi + k + 2} : date « ${String(raw).slice(0, 20)} » illisible`); return null; } return { type, expiry: d }; }).filter(Boolean);
    out.push({ name, job: cJ >= 0 ? String(r[cJ] ?? '').trim().slice(0, 60) : '', badge: cB >= 0 ? String(r[cB] ?? '').trim().slice(0, 30) : '', induction: cI >= 0 ? cellDate(r[cI]) : null, certs });
  });
  return { list: out, bad, nCert: certCols.length };
}
// ---- v5.15 : accès en lot pour le personnel d'une entreprise (identifiant + QR code imprimé, remis à l'accueil sécurité) ----
const slugName = n => n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 30) || 'ouvrier';
const newLogin = n => `${slugName(n)}.${crypto.getRandomValues(new Uint16Array(1))[0] % 9000 + 1000}${cloud.NO_MAIL}`;
async function staffAccess(s, onDone) {
  const staff = [...staffList(s.id)].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const projs = (await db.all('projects')).filter(x => !x.archived && !x.deleted && (!cloud.myScope() || cloud.myScope().includes(x.id)));
  const def = projs.find(x => x.id === PROJECT?.id) || projs[0];
  openSheet(`<h3>Accès du personnel</h3><p class="muted small" style="margin-top:-6px">${esc(s.name)}</p>
    <p class="muted">Chaque personne reçoit un identifiant et un QR code imprimé. Elle le scanne et choisit son mot de passe : ses informations sont déjà remplies.</p>
    <label class="f" for="sa-p">Chantier</label><select class="in" id="sa-p">${projs.map(x => `<option value="${esc(x.id)}" ${x.id === def?.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
    <label class="f">Personnes</label>
    <div class="card menu-list sa-list">${staff.map(w => `<label class="pp-row sa-row"><input type="checkbox" data-sa="${esc(w.id)}" ${w.uid ? 'disabled' : w.login ? '' : 'checked'}><span class="grow"><b>${esc(w.name)}</b><small>${esc([w.job, w.uid ? 'a déjà un compte' : w.login ? 'accès créé : le QR sera réimprimé' : ''].filter(Boolean).join(' · '))}</small></span></label>`).join('')}</div>
    <p class="muted small">Le QR code contient un code personnel : remettez chaque feuille en main propre, il ne sert qu’une fois.</p>
    <button type="button" class="btn primary block" id="sa-go">${ic('qr', 18)} Créer les accès et la planche PDF</button>`, (el, close) => {
    el.querySelector('#sa-go').onclick = async () => {
      const pid = el.querySelector('#sa-p').value, ids = [...el.querySelectorAll('[data-sa]:checked')].map(c => c.dataset.sa);
      if (!ids.length) return toast('Cochez au moins une personne'); if (!pid) return toast('Choisissez un chantier');
      const btn = el.querySelector('#sa-go'); btn.disabled = true; btn.textContent = 'Création des accès…';
      const list = [...staffList(s.id)], cards = [], fails = [];
      for (const id of ids) {
        const w = list.find(x => x.id === id); if (!w) continue;
        try {
          const job = fieldJob(w.job), mail = w.login || newLogin(w.name);
          await cloud.invite(mail, w.name, 'inspector', jobPerms(job), [pid], job, s.name, null);
          const code = await cloud.inviteCode(mail).catch(() => '');
          w.login = mail; cards.push({ name: w.name, job: w.job || jobName(job) || '', id: cloud.shownId(mail), link: inviteLink(mail, w.name, code) });
        } catch (e) { fails.push(`${w.name} : ${e.message || e}`); }
      }
      await saveStaff(s.id, list);
      if (cards.length) await accessCardsPDF(cards, s.name, projs.find(x => x.id === pid)?.name || '');
      close(); onDone();
      if (fails.length) toast(`${fails.length} accès non créé${fails.length > 1 ? 's' : ''} : ${fails[0]}`, 6000);
    };
  });
}
/** Planche A4 : 2 × 4 cartes d'accès (QR + identifiant + mode d'emploi en 3 langues) */
async function accessCardsPDF(cards, company, site) {
  const { jsPDF } = await lib('pdf'); const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 95, H = 68, ML = 10, MT = 12, G = 0, cols = 2, rows = 4;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i], k = i % (cols * rows); if (i && !k) doc.addPage();
    const x = ML + (k % cols) * (W + G), y = MT + Math.floor(k / cols) * (H + 1);
    doc.setDrawColor(200); doc.setLineWidth(.2); doc.setLineDashPattern([1.5, 1.5], 0); doc.rect(x, y, W, H); doc.setLineDashPattern([], 0);
    doc.addImage((await qrCanvas(c.link, 480)).toDataURL('image/png'), 'PNG', x + 4, y + 8, 44, 44);
    const tx = x + 51, tw = W - 55;
    doc.setTextColor(11, 45, 91); doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.text((BRAND.name || 'Atlas').toUpperCase() + (site ? ' · ' + site : ''), tx, y + 9);
    doc.setTextColor(20); doc.setFontSize(11); doc.text(doc.splitTextToSize(c.name, tw).slice(0, 2), tx, y + 15.5);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90); doc.text(doc.splitTextToSize([c.job, company].filter(Boolean).join(' · '), tw).slice(0, 2), tx, y + 25);
    doc.setFontSize(7); doc.setTextColor(110); doc.text('Identifiant / Login', tx, y + 33);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(20); doc.text(doc.splitTextToSize(c.id, tw).slice(0, 2), tx, y + 37.5);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.setTextColor(70);
    doc.text(doc.splitTextToSize('1. Scannez avec l’appareil photo · Scan with your camera · Scan met de camera', W - 8), x + 4, y + 57);
    doc.text(doc.splitTextToSize('2. Choisissez un mot de passe · Choose a password · Kies een wachtwoord', W - 8), x + 4, y + 62);
  }
  const blob = doc.output('blob'), name = `Acces-QR-${slugName(company)}-${todayISO()}.pdf`;
  readySheet(new File([blob], name, { type: 'application/pdf' }));
}
async function importStaff(s, file, onDone) {
  let res; try { res = parseStaffRows(await readSheet(file)); } catch (e) { return toast('Lecture impossible : ' + (e.message || e), 5000); }
  if (res.err) return toast(res.err, 5000);
  const cur = [...staffList(s.id)], key = w => w.badge ? 'b:' + normTxt(w.badge) : 'n:' + normTxt(w.name);
  const byKey = new Map(cur.map(w => [key(w), w])), byName = new Map(cur.map(w => [normTxt(w.name), w]));
  let nNew = 0, nUpd = 0;
  const plan = res.list.map(x => { const w = byKey.get(key(x)) || byName.get(normTxt(x.name)); w ? nUpd++ : nNew++; return [x, w]; });
  if (!plan.length) return toast('Aucune personne trouvée dans le fichier', 4000);
  openSheet(`<h3>Importer le personnel</h3><p class="muted small" style="margin-top:-6px">${esc(s.name)}</p>
    <div class="card imp-sum"><p><b>${nNew}</b> nouvelle${nNew > 1 ? 's' : ''} personne${nNew > 1 ? 's' : ''}</p><p><b>${nUpd}</b> déjà enregistrée${nUpd > 1 ? 's' : ''}, mise${nUpd > 1 ? 's' : ''} à jour</p>
      <p class="muted small">${res.nCert} colonne${res.nCert > 1 ? 's' : ''} de formation reconnue${res.nCert > 1 ? 's' : ''}. Rien n'est effacé : les formations du fichier s'ajoutent ou remplacent la même formation.</p></div>
    ${res.bad.length ? `<p class="tm-warn">${ic('alert', 16)} ${res.bad.length} date${res.bad.length > 1 ? 's' : ''} illisible${res.bad.length > 1 ? 's' : ''} ignorée${res.bad.length > 1 ? 's' : ''}</p><p class="muted small">${res.bad.slice(0, 5).map(esc).join('<br>')}</p>` : ''}
    <div class="card menu-list imp-prev">${plan.slice(0, 8).map(([x, w]) => `<div class="pp-row"><span class="p-av">${initialsOf(x.name)}</span><span class="grow"><b>${esc(x.name)}</b><small>${esc([w ? 'mise à jour' : 'nouvelle', x.job, x.certs.length ? x.certs.length + ' formation' + (x.certs.length > 1 ? 's' : '') : ''].filter(Boolean).join(' · '))}</small></span></div>`).join('')}
      ${plan.length > 8 ? `<p class="muted small" style="margin:8px 12px">et ${plan.length - 8} autre${plan.length - 8 > 1 ? 's' : ''}</p>` : ''}</div>
    <button type="button" class="btn primary block" id="imp-go">Importer ${plan.length} personne${plan.length > 1 ? 's' : ''}</button>`, (el, close) => {
    el.querySelector('#imp-go').onclick = async () => {
      const list = [...cur];
      for (const [x, w0] of plan) {
        const w = w0 ? { ...w0, certs: [...(w0.certs || [])] } : { id: crypto.randomUUID(), name: x.name, job: '', badge: '', certs: [] };
        if (x.job) w.job = x.job; if (x.badge) w.badge = x.badge; if (x.induction) w.induction = x.induction;
        for (const c of x.certs) { const i = w.certs.findIndex(y => y.type === c.type); if (i >= 0) w.certs[i] = { ...w.certs[i], expiry: c.expiry }; else w.certs.push(c); }
        const i = list.findIndex(y => y.id === w.id); if (i >= 0) list[i] = w; else list.push(w);
      }
      await saveStaff(s.id, list); close(); toast(`${plan.length} personne${plan.length > 1 ? 's' : ''} importée${plan.length > 1 ? 's' : ''}`); onDone();
    };
  });
}
let STAFF_PROJ = []; // chantiers où l'entreprise est cochée (pour affecter son personnel)
function staffSheet(s, w, canEdit, onDone) {
  const isNew = !w; w = w ? { ...w, certs: (w.certs || []).map(c => ({ ...c })) } : { id: crypto.randomUUID(), name: '', job: '', badge: '', certs: [] };
  const certRow = (c, i) => { const st = docState(c); return `<div class="pp-row"><span class="ib-dot" style="--c:${st.c}">${ic(st.k === 'ok' ? 'check' : st.k === 'none' ? 'file' : 'alert', 16)}</span><span class="grow"><b>${esc(c.type)}</b><small>${esc([c.obtained ? 'obtenu le ' + dateFR(c.obtained) : '', c.expiry ? 'jusqu’au ' + dateFR(c.expiry) : 'sans date de fin', c.fromEvent ? 'formation enregistrée dans l’app' : ''].filter(Boolean).join(' · '))}</small></span><span class="stage-chip" style="--sc:${st.c};--sf:#fff">${st.fr}</span>${canEdit ? `<button type="button" class="icon-btn" data-crm="${i}" aria-label="Retirer">${ic('x', 16)}</button>` : ''}</div>`; };
  openSheet(`<h3>${isNew ? 'Nouvelle personne' : esc(w.name)}</h3><p class="muted small" style="margin-top:-6px">${esc(s.name)}</p>
    <label class="f">Nom et prénom</label><input class="in" id="sw-n" value="${esc(w.name)}" autocomplete="off" ${canEdit ? '' : 'disabled'}>
    <div class="btns" style="margin:0"><div><label class="f">Fonction</label><input class="in" id="sw-j" list="sw-jobs" value="${esc(w.job || '')}" placeholder="ex. chef d’équipe, ouvrier, grutier" autocomplete="off" ${canEdit ? '' : 'disabled'}><datalist id="sw-jobs"><option value="Chef d’équipe"><option value="Ouvrier"><option value="Grutier"><option value="Opérateur d’engins"><option value="Élingueur / signaleur"><option value="Magasinier"><option value="Secouriste"><option value="Monteur"><option value="Électricien"><option value="Soudeur"><option value="Coffreur"><option value="Ferrailleur"><option value="Échafaudeur"></datalist></div><div><label class="f">N° de badge</label><input class="in" id="sw-b" value="${esc(w.badge || '')}" autocomplete="off" ${canEdit ? '' : 'disabled'}></div></div>
    ${teamOn() && Object.keys(DIR).length ? `<label class="f">Compte dans l’app <span class="muted small">(facultatif)</span></label><select class="in" id="sw-u" ${canEdit ? '' : 'disabled'}><option value="">Pas de compte</option>${Object.entries(DIR).sort((a, b) => String(a[1]?.name || '').localeCompare(String(b[1]?.name || ''), 'fr')).map(([id, p]) => `<option value="${esc(id)}" ${id === w.uid ? 'selected' : ''}>${esc(p?.name || p?.email || id)}</option>`).join('')}</select><p class="muted small" style="margin:4px 0 0">Si la personne a un compte, elle reçoit aussi le rappel avant l’expiration de ses certificats.</p>` : ''}
    <label class="f">Accueil sécurité fait le</label><input class="in" type="date" id="sw-ind" value="${esc(w.induction || '')}" ${canEdit ? '' : 'disabled'}>
    ${STAFF_PROJ.length > 1 ? `<label class="f">Chantiers où cette personne travaille</label><div class="check-grid">${STAFF_PROJ.map(x => `<label class="check-item"><input type="checkbox" data-swp="${esc(x.id)}" ${!(w.projects || []).length || w.projects.includes(x.id) ? 'checked' : ''} ${canEdit ? '' : 'disabled'}><b>${esc(x.name)}</b></label>`).join('')}</div>` : ''}
    <label class="f">Formations et certificats</label><div class="iv-list" id="sw-c"></div>
    ${canEdit ? `<details class="more" id="sw-new"><summary>Ajouter un certificat</summary>
      <label class="f">Formation</label><select class="in" id="sc-t">${CERT_TYPES.map(t => `<option>${esc(t)}</option>`).join('')}</select>
      <div class="btns" style="margin:0"><div><label class="f">Obtenu le</label><input class="in" type="date" id="sc-o"></div><div><label class="f">Valable jusqu’au</label><input class="in" type="date" id="sc-e"></div></div>
      <label class="btn block" style="margin-top:8px">${ic('camera', 18)} Photo du certificat<input type="file" accept="image/*" hidden id="sc-ph"></label><div id="sc-th"></div>
      <button type="button" class="btn block" id="sc-add" style="margin-top:8px">${ic('plus', 18)} Ajouter ce certificat</button></details>` : ''}
    <div style="display:grid;gap:10px;margin-top:14px">${canEdit ? `<button class="btn primary block" id="sw-ok">Enregistrer</button>${isNew ? '' : '<button class="btn block link" id="sw-del" style="color:#C62828">Retirer cette personne</button>'}` : '<button class="btn block" data-close>Fermer</button>'}</div>`, (el, close) => {
    let ph = [];
    const draw = () => { el.querySelector('#sw-c').innerHTML = (w.certs || []).sort((a, b) => (a.expiry || '9').localeCompare(b.expiry || '9')).map(certRow).join('') || '<p class="muted small" style="margin:4px 0">Aucun certificat pour l’instant.</p>'; };
    draw();
    el.querySelector('#sc-ph')?.addEventListener('change', async e => { ph.push(...await addPhotos(e.target.files)); el.querySelector('#sc-th').innerHTML = await thumbsHTML(ph); });
    el.querySelector('#sc-add')?.addEventListener('click', () => { const type = el.querySelector('#sc-t').value, obtained = el.querySelector('#sc-o').value, expiry = el.querySelector('#sc-e').value;
      w.certs.push({ id: crypto.randomUUID(), type, obtained, expiry, photos: ph }); ph = []; el.querySelector('#sc-th').innerHTML = ''; ['#sc-o', '#sc-e'].forEach(k => { el.querySelector(k).value = ''; }); draw(); toast('Certificat ajouté — pensez à enregistrer'); });
    el.querySelector('#sw-c').addEventListener('click', e => { const b = e.target.closest('[data-crm]'); if (b) { w.certs.splice(+b.dataset.crm, 1); draw(); } });
    el.querySelector('#sw-ok')?.addEventListener('click', async () => {
      w.name = el.querySelector('#sw-n').value.trim(); if (!w.name) return el.querySelector('#sw-n').focus();
      w.job = el.querySelector('#sw-j').value.trim(); w.badge = el.querySelector('#sw-b').value.trim(); w.induction = el.querySelector('#sw-ind').value || null;
      if (STAFF_PROJ.length > 1) { const on = [...el.querySelectorAll('[data-swp]')].filter(c => c.checked).map(c => c.dataset.swp); w.projects = on.length === STAFF_PROJ.length ? [] : on; } const u = el.querySelector('#sw-u'); if (u) w.uid = u.value || null; w.updatedAt = new Date().toISOString();
      await saveStaff(s.id, [...staffList(s.id).filter(x => x.id !== w.id), w]); close(); toast('Personnel enregistré'); onDone();
    });
    el.querySelector('#sw-del')?.addEventListener('click', async () => { if (!await confirmBox(`Retirer ${w.name} ?`, 'Ses certificats enregistrés seront retirés de l’app.', 'Retirer')) return; await saveStaff(s.id, staffList(s.id).filter(x => x.id !== w.id)); close(); onDone(); });
  });
}
/** Présence à une formation certifiante → certificat ajouté automatiquement à la fiche de la personne dans son entreprise */
async function certFromEvent(ev, a) {
  if (ev.certifying !== true || !a?.company || (cloud.enabled && !cloud.isAdmin())) return; // personnel : admins seulement
  await loadStaff();
  const subsAll = await db.all('subs'), norm = t => String(t || '').trim().toLowerCase();
  const s = subsAll.find(x => !x.deleted && norm(x.name) === norm(a.company)); if (!s) return;
  const list = [...staffList(s.id)]; let w = list.find(x => norm(x.name) === norm(a.name));
  if (!w) { w = { id: crypto.randomUUID(), name: a.name.trim(), badge: a.badge || '', certs: [] }; list.push(w); }
  if (a.uid && !w.uid) w.uid = a.uid; // compte dans l'app : la personne recevra elle-même le rappel d'échéance
  w.certs ||= []; if (w.certs.some(c => c.fromEvent === ev.id)) return;
  w.certs.push({ id: crypto.randomUUID(), type: ev.certName || `Formation ${ev.title || ''}`.trim(), obtained: ev.date || todayISO(), expiry: evCertUntil(ev), fromEvent: ev.id, body: ev.certBody || '' });
  await saveStaff(s.id, list).catch(() => {}); toast(`Certificat ajouté à la fiche de ${a.name} (${s.name})`);
}
async function vSub(id) {
  await loadStaff(); await loadDir();
  const s = await db.get('subs', id);
  if (!s) return vNotFound();
  setTop({ title: s.name || 'Entreprise', sub: `${typeOf(s).label} · historique des audits`, back: '#/subs', actions: cloud.isAdmin() ? [{ icon: 'edit', aria: 'Modifier', onClick: () => location.hash = `#/sub/${id}/edit` }] : [] });
  const [insps, acts] = await Promise.all([pAll('inspections').then(l => l.filter(i => hasSub(i, id))), pAll('actions').then(l => l.filter(a => a.subId === id))]);
  insps.sort((a, b) => a.date.localeCompare(b.date));
  const pts = insps.map(i => ({ i, pct: overallScore(i.scores, i.bonus, i.penalty).pct }));
  const open = acts.filter(a => a.status !== 'Closed');
  const late = acts.filter(isLate).length;
  const last = [...pts].reverse().find(p => p.pct !== null);
  const { subs } = await maps();
  const canDocs = cloud.isAdmin() || (cloud.enabled && s.owner === cloud.uid());
  view.innerHTML = `
    <div class="card sub-head" style="--c:${esc(s.color)}">
      ${s.logoId ? `<img class="logo" id="lg" alt="Logo de l’entreprise" style="width:56px;height:56px">` : `<span class="mono big">${esc(abbr(s.name))}</span>`}
      <div class="grow"><b>${esc(s.name)}</b>
        <div class="muted small">${insps.length} audit${insps.length > 1 ? 's' : ''}${s.contact ? ' · ' + esc(s.contact) : ''}${s.phone ? ` · <a href="tel:${esc(s.phone.replace(/\s/g, ''))}">${esc(s.phone)}</a>` : ''}</div></div>
      ${last ? badge(last.pct) : ''}
    </div>
    <div class="kpi-row">
      <div><b>${last ? Math.round(last.pct * 100) + '%' : '—'}</b><span>Dernier score</span></div>
      <div><b>${open.length}</b><span>Actions ouvertes</span></div>
      <div class="${late ? 'late' : ''}"><b>${late}</b><span>En retard</span></div>
    </div>
    <a class="btn primary big" href="#/new?sub=${id}" style="margin:6px 0 4px">${ic('plus')} Nouvel audit</a>
    <div id="sub-docs">${subDocsHTML(s, canDocs)}</div>
    ${!cloud.enabled || cloud.isAdmin() ? `<div id="sub-staff">${staffHTML(s, true)}</div>` : ''}
    <div class="section-head"><span>Évolution du score</span></div>${scoreBars(pts)}
    <div class="section-head"><span>Actions ouvertes</span><span class="muted small">${open.length}</span></div>${open.map(a => actionCard(a, subs)).join('') || '<div class="empty">Aucune action ouverte</div>'}
    <div class="section-head"><span>Audits</span><span class="muted small">${insps.length}</span></div>${[...insps].reverse().map(i => inspCard(i, subs)).join('') || '<div class="empty">Aucun audit</div>'}`;
  if (s.logoId) { const u = await db.blobURL(s.logoId); if (u) $('#lg').src = u; }
  const redraw = () => { $('#sub-docs').innerHTML = subDocsHTML(s, canDocs); };
  const redrawStaff = () => { $('#sub-staff').innerHTML = staffHTML(s, true); };
  loadStaffProj(s.id);
  $('#sub-staff')?.addEventListener('change', e => { if (e.target.id === 'st-file' && e.target.files[0]) { importStaff(s, e.target.files[0], redrawStaff); e.target.value = ''; } });
  $('#sub-staff')?.addEventListener('click', e => { if (e.target.closest('#st-tpl')) return staffTemplate(s); if (e.target.closest('#st-qr')) return staffAccess(s, redrawStaff); if (e.target.closest('#st-add')) return staffSheet(s, null, true, redrawStaff); const r = e.target.closest('[data-staff]'); if (r) staffSheet(s, staffList(s.id).find(w => w.id === r.dataset.staff), true, redrawStaff); });
  $('#sub-docs').onclick = e => { if (!canDocs) return; if (e.target.closest('#sd-add')) return subDocSheet(s, null, redraw); const r = e.target.closest('[data-sdoc]'); if (r) subDocSheet(s, (s.docs || []).find(d => d.id === r.dataset.sdoc), redraw); };
}
/** Score de chaque audit en barres verticales colorées (plus lisible qu'une courbe) */
function scoreBars(pts) {
  const v = pts.filter(p => p.pct !== null).slice(-8);
  if (!v.length) return '<div class="empty">Pas encore de score</div>';
  const w = 340, h = 200, L = 34, R = 6, T = 22, B = 26, bw = Math.min(34, (w - L - R) / v.length - 10);
  const y = p => T + (1 - p) * (h - T - B);
  const x = i => L + (i + 0.5) * (w - L - R) / v.length;
  return `<svg viewBox="0 0 ${w} ${h}" class="chart-box" role="img" aria-label="Évolution du score">
    ${[0, 0.5, 0.8, 1].map(t => `<line x1="${L}" x2="${w - R}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)" ${t ? 'stroke-dasharray="3 3"' : ''}/><text x="${L - 5}" y="${y(t) + 4}" font-size="12" text-anchor="end" opacity=".75">${t * 100}</text>`).join('')}
    ${v.map((p, i) => `<rect x="${x(i) - bw / 2}" y="${y(p.pct)}" width="${bw}" height="${y(0) - y(p.pct)}" rx="4" fill="${rating(p.pct).color}"/>
      <text x="${x(i)}" y="${y(p.pct) - 5}" font-size="13" font-weight="800" text-anchor="middle">${Math.round(p.pct * 100)}</text>
      <text x="${x(i)}" y="${h - 7}" font-size="12" text-anchor="middle" opacity=".8">${p.i.date.slice(5).split('-').reverse().join('/')}</text>`).join('')}
  </svg>`;
}

// ---------- plans ----------
// ---------- gestion des projets (admin) ----------
/** Nouvelle version du même plan (photo aérienne plus récente…) : audits, épingles et zones restent à leur place */
async function replacePlanImage(f, plan) {
  if (!await confirmBox('Mettre à jour l’image du plan ?', 'Les audits, épingles et zones restent sur ce plan. La nouvelle image doit montrer exactement le même cadrage (même emprise, même orientation), sinon les épingles seront décalées.', 'Mettre à jour', 'primary')) return null;
  let page = 1;
  if (/pdf/i.test(f.type) || /\.pdf$/i.test(f.name)) {
    const n = await pdfPageCount(f);
    if (n > 1) page = await ask('Quelle page importer ?', `Le PDF contient ${n} pages.`, [...Array(Math.min(n, 12))].map((_, i) => ({ label: 'Page ' + (i + 1), value: i + 1 })));
    if (!page) return null;
  }
  toast('Conversion du plan…', 6000);
  const { blob } = await planFileToBlob(f, page);
  const old = plan.blobId;
  plan.blobId = await db.putBlob(blob); plan.imageDate = todayISO();
  await db.put('plans', plan);
  if (old && old !== plan.blobId) db.deleteBlob(old).catch(() => {});
  toast('Image du plan mise à jour');
  return plan;
}
/** Plan + zones déjà tracées (fichier .json « PRT-HSE-PLAN ») : ajoute un plan sans rien effacer */
async function importPlanPackage(f, projectId) {
  const pk = JSON.parse(await f.text());
  if (pk?.app !== 'PRT-HSE-PLAN' || !pk.image) throw new Error('fichier de plan non reconnu');
  const blob = await (await fetch(pk.image)).blob();
  if (!/^image\//.test(blob.type)) throw new Error('image du plan invalide');
  const blobId = await db.putBlob(blob);
  const zones = (pk.zones || []).filter(z => z?.name && Array.isArray(z.pts) && z.pts.length >= 3)
    .map(z => ({ id: db.uid(), name: String(z.name).slice(0, 60), pts: z.pts.map(q => ({ x: clamp01(+q.x), y: clamp01(+q.y) })) }));
  const plan = await db.put('plans', { name: String(pk.name || 'Plan des zones').slice(0, 80), code: '', blobId, projectId, zones });
  const names = (pk.names || []).map(n => String(n).trim().slice(0, 60)).filter(Boolean);
  let zoneNames;
  if (names.length) {
    const pr = await db.get('projects', projectId);
    if (pr) { zoneNames = pr.zoneNames = [...new Set([...(pr.zoneNames || []), ...names])]; await db.put('projects', pr); if (PROJECT?.id === pr.id) PROJECT.zoneNames = pr.zoneNames; }
  }
  toast(`Plan importé avec ${zones.length} zones`);
  return { ...plan, zoneNames };
}
async function importPlanFile(f, projectId) {
  if (/\.json$/i.test(f.name) || /json/i.test(f.type)) return importPlanPackage(f, projectId);
  let page = 1;
  if (/pdf/i.test(f.type) || /\.pdf$/i.test(f.name)) {
    toast('Lecture du PDF…');
    const n = await pdfPageCount(f);
    if (n > 1) page = await ask('Quelle page importer ?', `Le PDF contient ${n} pages.`, [...Array(Math.min(n, 12))].map((_, i) => ({ label: 'Page ' + (i + 1), value: i + 1 })));
    if (!page) return null;
  }
  toast('Conversion du plan…', 6000);
  const { blob } = await planFileToBlob(f, page);
  const blobId = await db.putBlob(blob);
  const base = f.name.replace(/\.[^.]+$/, '');
  const plan = await db.put('plans', { name: base, code: '', blobId, projectId });
  toast('Plan importé');
  return plan;
}

/** v4.92 : validité d'une RAMS, réglable par projet (90 jours par défaut) */
const ramsDays = () => Math.min(365, Math.max(7, +PROJECT?.ramsDays || 90));
/** Personnes rattachées à un projet (les admins et les comptes « tous les projets » y sont d'office) */
const projPeople = p => Object.entries(DIR).map(([id, x]) => ({ id, ...x })).filter(x => !Array.isArray(x.projects) || !x.projects.length || x.projects.includes(p.id)).sort((a, b) => natural(a.name || '', b.name || ''));
/** v5.14 : admins dédiés au chantier (hors créateurs et admins généraux), présents aujourd'hui ou non */
const siteAdmins = p => Object.entries(DIR).filter(([, x]) => x && x.role === 'admin' && Array.isArray(x.projects) && x.projects.includes(p.id)).map(([id, x]) => ({ id, ...x }));
/** Feux verts d'un projet : ce qu'il faut régler avant de l'ouvrir à l'équipe */
function projLamps(p, plans) {
  const mine = plans.filter(x => pid(x) === p.id), ppl = teamOn() ? projPeople(p) : [];
  const L = [
    ['id', 'Identité', !!(p.name && p.code && p.site), 'Nom, code et site', 'sec-id'],
    ['plan', 'Plan', mine.length > 0, 'Au moins un plan du chantier', 'sec-plans'],
    ['zones', 'Zones', mine.some(x => (x.zones || []).length), 'Zones tracées sur le plan', 'sec-plans'],
    ['comp', 'Entreprises', (p.companyIds || []).length > 0, 'Entreprises qui travaillent ici', 'sec-comp'],
    ['contact', 'Contact HSE', !!p.helpEmail, 'Qui reçoit les demandes d’aide', 'sec-id'],
  ];
  if (teamOn()) {
    const on = k => !(p.modulesOff || []).includes(k), kinds = [on('permit') && 'permit', on('rams') && 'rams', on('lifts') && 'lift'].filter(Boolean);
    const missing = kinds.flatMap(kind => flowIds(kind, p).filter(id => !flowHolders(p, id, ppl).length).map(id => flowStep(id, p).l));
    const sa = siteAdmins(p), here = sa.filter(x => !x.away);
    L.push(['admin', 'Admin', here.length > 0, !sa.length ? 'Personne pour tout gérer sur place en l’absence des créateurs' : here.length ? `${here.map(x => x.name).join(', ')}` : 'Admin absent : nommez un autre admin', 'sec-team']);
    L.push(['flow', 'Validations', !missing.length, missing.length ? `À désigner : ${[...new Set(missing)].slice(0, 3).join(', ')}` : 'Chaque étape a une personne', 'sec-flow']);
  }
  return L.map(([k, l, ok, hint, sec]) => ({ k, l, ok, hint, sec }));
}
/** Les trois circuits d'approbation du projet, avec les personnes qui tiennent chaque étape ; `edit` = réglable (créateurs) */
const FLOW_KINDS = [['permit', 'permit', 'Permis de travail'], ['rams', 'rams', 'RAMS'], ['lift', 'crane', 'Plan de levage']];
function flowHolders(p, id, ppl) { return id === '@lift' ? ppl.filter(x => (p.liftDirectors || []).includes(x.id)) : id === '@client' ? ppl.filter(x => CLIENT_JOBS.includes(x.job)) : ppl.filter(x => x.job === id); }
function flowsHTML(p, edit = false) {
  const ppl = teamOn() ? projPeople(p) : [];
  const step = (kind, id, k, n) => { const S = flowStep(id, p), who = flowHolders(p, id, ppl).map(x => (x.name || '').split(' ')[0]).filter(Boolean);
    return `<li class="${!teamOn() || who.length ? 'ok' : 'todo'}"><span>${esc(S.l)}</span>${teamOn() ? `<small>${who.length ? esc(who.slice(0, 3).join(', ') + (who.length > 3 ? ` +${who.length - 3}` : '')) : 'À désigner'}</small>` : ''}${edit && n > 1 ? `<button type="button" class="fl-x" data-fdel="${kind}:${k}" aria-label="Retirer l’étape ${esc(S.l)}">${ic('x', 14)}</button>` : ''}</li>`; };
  return `<div class="card flows">${FLOW_KINDS.map(([kind, icon, t]) => { const ids = flowIds(kind, p), custom = Array.isArray(p.flows?.[kind]) && p.flows[kind].length;
    const d = kind === 'rams' ? `${ids.length} signature${ids.length > 1 ? 's' : ''} · valable ${Math.min(365, Math.max(7, +p.ramsDays || 90))} jours` : `${ids.length} signature${ids.length > 1 ? 's' : ''}, dans cet ordre`;
    return `<div class="fl"><div class="fl-h"><span class="set-ic">${ic(icon, 20)}</span><span class="grow"><b>${t}</b><small>${d}</small></span>${edit && custom ? `<button type="button" class="btn small-btn" data-freset="${kind}">Circuit d’origine</button>` : ''}</div>
      <ol class="fl-steps">${ids.map((id, k) => step(kind, id, k, ids.length)).join('')}</ol>
      ${edit && ids.length < 6 ? `<select class="in fl-add" data-fadd="${kind}" aria-label="Ajouter une étape au circuit ${t}"><option value="">+ Ajouter une étape…</option>${rolesOf(p).map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}<option value="@client">Client (Construction Manager ou HSE Manager du client)</option>${kind === 'lift' ? '<option value="@lift">Lift director du projet</option>' : ''}</select>` : ''}</div>`; }).join('')}</div>`;
}
/** v4.93 : une fonction du projet — nom, niveau, accès par module, aperçu « voir comme » (créateurs de l'app) */
async function vRole(projId, rid) {
  if (!cloud.isOwner()) return vNotFound();
  const p = await db.get('projects', projId); if (!p) return vNotFound();
  p.roles = [...rolesOf(p)];
  const r = p.roles.find(x => x.id === rid); if (!r) return vNotFound();
  view.className = 'v-cfg';
  await loadDir();
  const core = CORE_JOBS.includes(r.id), lv = levelsOf(p);
  const sync = () => { if (PROJECT?.id === p.id) { PROJECT.roles = p.roles; PROJECT.levels = p.levels; } };
  const save = debounce(async () => { await db.put('projects', p); sync(); }, 300); onCleanup(() => save.flush());
  const holders = teamOn() ? Object.entries(DIR).filter(([, x]) => x.job === r.id && x.role !== 'admin').map(([id]) => id) : [];
  const state = { perms: { ...r.perms }, _tpl: (await db.getMeta('roleTemplates')) || [] };
  setTop({ title: r.name || 'Fonction', sub: `Fonction · ${p.name}`, back: '#/project/' + p.id });
  view.innerHTML = `
    <div class="card">
      <label class="f" style="margin-top:0" for="r-name">Nom de la fonction</label>
      <input class="in" id="r-name" value="${esc(r.name)}" maxlength="40" placeholder="ex. Chef d’équipe, Superviseur…" autocomplete="off">
      <label class="f">Niveau dans la hiérarchie</label>
      <div class="r-lv"><button type="button" class="icon-btn" data-d="-1" aria-label="Descendre d’un niveau">${ic('minus', 18)}</button><b class="lv-n" id="r-lvn" style="--lv:${lv[r.id] || 1}">${lv[r.id] || 1}</b><button type="button" class="icon-btn" data-d="1" aria-label="Monter d’un niveau">${ic('plus', 18)}</button>
        <span class="muted small">De 1 (tout en bas) à 9. Un niveau plus haut vérifie et approuve le travail des niveaux plus bas.</span></div>
    </div>
    <div class="card">${accessMatrix(state)}</div>
    <div class="r-acts">
      <button type="button" class="btn primary block" id="r-view">${ic('eye', 18)} Voir l’app comme cette fonction</button>
      ${holders.length ? `<button type="button" class="btn block" id="r-apply">Appliquer ces accès à ${holders.length} personne${holders.length > 1 ? 's' : ''}</button>` : ''}
      ${core ? '' : `<button type="button" class="btn block danger" id="r-del">Supprimer cette fonction</button>`}
    </div>
    <p class="muted small" style="text-align:center">Enregistrement automatique${core ? ' · fonction d’origine : on peut la renommer, pas la supprimer' : ''}</p>`;
  bindAccessMatrix(state, () => { r.perms = { ...state.perms }; save(); });
  $('#r-name').oninput = e => { r.name = e.target.value.trim() || 'Fonction'; const ts = document.querySelector('#title span'); if (ts) ts.textContent = r.name; save(); };
  view.querySelector('.r-lv').onclick = e => { const b = e.target.closest('[data-d]'); if (!b) return; const n = Math.min(9, Math.max(1, (levelsOf(p)[r.id] || 1) + +b.dataset.d)); p.levels = { ...levelsOf(p), [r.id]: n }; const el = $('#r-lvn'); el.textContent = n; el.style.setProperty('--lv', n); save(); };
  $('#r-view').onclick = async () => { save.flush(); await db.put('projects', p); sync(); if (PROJECT?.id !== p.id) await switchProject(p.id);
    cloud.setViewAs({ k: 'role:' + r.id, job: r.id, label: r.name, perms: { ...r.perms } }); toast(`Aperçu : ${r.name}`); location.hash = '#/'; };
  if ($('#r-apply')) $('#r-apply').onclick = async () => {
    if (!await confirmBox(`Appliquer ces accès à ${holders.length} personne${holders.length > 1 ? 's' : ''} ?`, 'Leurs droits actuels seront remplacés par ceux de cette fonction, à leur prochaine ouverture de l’app.', 'Appliquer', 'primary')) return;
    let ok = 0; for (const id of holders) { try { await cloud.setAccess(id, { perms: r.perms }); ok++; } catch { /* compte refusé : on continue */ } }
    toast(`Accès appliqués à ${ok} personne${ok > 1 ? 's' : ''}${ok < holders.length ? ` · ${holders.length - ok} refusée(s)` : ''}`, 4000);
  };
  if ($('#r-del')) $('#r-del').onclick = async () => {
    if (holders.length) return toast(`${holders.length} personne${holders.length > 1 ? 's ont' : ' a'} cette fonction : donnez-leur d’abord une autre fonction.`, 5000);
    if (!await confirmBox(`Supprimer la fonction « ${r.name} » ?`, '', 'Supprimer')) return;
    p.roles = rolesOf(p).filter(x => x.id !== r.id); if (NEW_JOBS.includes(r.id)) p.removedRoles = [...new Set([...(p.removedRoles || []), r.id])]; const { [r.id]: _gone, ...rest } = levelsOf(p); p.levels = rest; save.flush(); await db.put('projects', p); sync(); location.replace('#/project/' + p.id);
  };
}
/** v4.92 : espace créateur — tous les projets, leurs feux verts, et les outils pour tout régler (admins) */
async function vStudio() {
  if (!cloud.isAdmin()) return vNotFound();
  view.className = 'v-studio';
  const own = cloud.isOwner();
  setTop({ title: own ? 'Espace créateur' : 'Configuration des chantiers', sub: 'Projets, équipes et règles', back: '#/settings' });
  const [projects, plans, subs] = await Promise.all([db.all('projects'), db.all('plans'), db.all('subs')]);
  await loadDir();
  const list = projects.sort((a, b) => (a.archived - b.archived) || (b.id === PROJECT?.id) - (a.id === PROJECT?.id) || a.name.localeCompare(b.name));
  const nPeople = Object.keys(DIR).length, nComp = subs.filter(x => !x.deleted && !x.archived).length, nFb = (await db.all('feedback')).filter(f => !f.deleted && ['new', 'kept', 'doing'].includes(f.status || 'new')).length;
  const card = p => {
    const L = projLamps(p, plans), todo = L.filter(x => !x.ok), pl = plans.find(x => pid(x) === p.id && x.blobId), nMod = PROJECT_MODS.length - (p.modulesOff || []).length;
    return `<article class="st-card ${p.archived ? 'archived' : ''}" style="--c:${esc(p.color || '#0B2D5B')}">
      <a class="st-plan" href="#/project/${p.id}" aria-label="Configurer ${esc(p.name)}">${pl ? `<img alt="" data-img="${pl.blobId}">` : `<span>${ic('map', 26)}<small>Pas encore de plan</small></span>`}</a>
      <div class="st-body">
        <div class="st-top"><span class="mono">${esc(p.code && p.code.length <= 4 ? p.code.toUpperCase() : initialsOf(p.name || p.code || ''))}</span>
          <span class="grow"><b>${esc(p.name)}</b><small>${esc([p.site, p.client].filter(Boolean).join(' · ') || 'Site à préciser')}</small></span>
          ${p.archived ? '<span class="chip role insp">Archivé</span>' : p.id === PROJECT?.id ? '<span class="chip role">Ouvert</span>' : ''}</div>
        <div class="st-bar" role="img" aria-label="${L.length - todo.length} réglages faits sur ${L.length}">${L.map((x, k) => `<i class="${x.ok ? 'ok' : ''}" style="--i:${k}" title="${esc(x.l)}"></i>`).join('')}</div>
        <p class="st-state ${todo.length ? '' : 'ok'}">${todo.length ? `<b>${todo.length} réglage${todo.length > 1 ? 's' : ''} à faire</b> ${esc(todo.map(x => x.l).join(', '))}` : `${ic('check', 16)} <b>Prêt pour l’équipe</b>`}</p>
        <p class="st-facts">${(p.companyIds || []).length} entreprise${(p.companyIds || []).length > 1 ? 's' : ''} · ${nMod} module${nMod > 1 ? 's' : ''} sur ${PROJECT_MODS.length}${teamOn() ? ` · ${projPeople(p).length} personne${projPeople(p).length > 1 ? 's' : ''}` : ''}</p>
        <div class="st-acts"><a class="btn primary" href="#/project/${p.id}">Configurer</a>${p.archived || p.id === PROJECT?.id ? '' : `<button type="button" class="btn" data-open="${esc(p.id)}">Ouvrir ce projet</button>`}</div>
      </div></article>`;
  };
  // v5.5 : cockpit du créateur — chiffres clés, ce qui demande une action, chantiers, outils rangés par sujet, état de l'app
  const tool = (attr, icon, t, d) => `<${attr.startsWith('href') ? 'a' : 'button type="button"'} class="ck-tool" ${attr}><span class="set-ic">${ic(icon, 20)}</span><span class="grow"><b>${t}</b><small>${d}</small></span>${ic('chevron', 18)}</${attr.startsWith('href') ? 'a' : 'button'}>`;
  const live = list.filter(p => !p.archived), weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  let nWeek = 0; for (const st of ['observations', 'actions', 'incidents', 'permits', 'inspections', 'rams', 'lifts']) nWeek += (await db.all(st)).filter(x => !x.deleted && (x.createdAt || '') >= weekAgo).length;
  const att = [];
  for (const p of live) { const todo = projLamps(p, plans).filter(x => !x.ok); if (todo.length) att.push(['gear', `${p.name} : ${todo.length} réglage${todo.length > 1 ? 's' : ''} à finir`, todo.map(x => x.l).join(', '), `href="#/project/${p.id}"`]); }
  if (own && nFb) att.push(['bulb', `${nFb} retour${nFb > 1 ? 's' : ''} de l’équipe à lire`, 'Idées et problèmes signalés', 'href="#/feedback"']);
  // v5.13 : absences en cours avec du travail en attente, données d'un chantier clôturé à supprimer
  await loadAbs();
  if (teamOn() && own) for (const p of live) { const sa = siteAdmins(p); if (!sa.length) att.push(['users', `${p.name} : aucun admin de chantier`, 'Nommez quelqu’un qui gère tout sur place quand vous n’êtes pas là', 'href="#/team"']);
    else if (sa.every(x => x.away)) att.push(['clock', `${p.name} : admin absent`, `${sa.map(x => x.name).join(', ')} absent${sa.length > 1 ? 's' : ''} : aucun autre admin sur ce chantier`, 'href="#/team"']); }
  for (const a of ABS.filter(a => a.from <= todayISO() && todayISO() <= a.to)) {
    const n = (await pendingOf(a.uid)).length; if (!n) continue;
    att.push(['clock', `${personFull(a.uid)} absent : ${n} élément${n > 1 ? 's' : ''} en attente`, a.sub ? `À transférer à ${personFull(a.sub)}` : 'Aucun remplaçant désigné', `href="#/member/${esc(a.uid)}"`]);
  }
  for (const p of list.filter(p => p.archived && p.retainUntil && p.retainUntil <= todayISO())) att.push(['trash', `${p.name} : données à supprimer`, `Durée de conservation dépassée depuis le ${dateFR(p.retainUntil)}`, `href="#/project/${esc(p.id)}"`]);
  if (cloud.enabled && !cloud.mfaOn()) att.push(['shield', 'Double authentification désactivée', 'Protégez votre compte : il donne accès à tout', 'href="#/settings"']);
  const bk = await db.getMeta('lastServerBackup');
  if (teamOn() && own && (!bk || Date.now() - new Date(bk).getTime() > 8 * 864e5)) att.push(['download', 'Sauvegarde sur PC à refaire', bk ? `Dernière le ${dateFR(String(bk).slice(0, 10))}` : 'Jamais téléchargée sur cet appareil', 'data-tool="backup"']);
  const first = (cloud.enabled ? cloud.myName() : '').split(/[\s@]/)[0];
  const kpi = (n, l, href) => `<a class="ck-kpi" href="${href}"><b>${n}</b><span>${l}</span></a>`;
  const kv = (k, v, cls = '') => `<div class="ck-kv"><span>${k}</span><b class="${cls}">${v}</b></div>`;
  const pcard = p => {
    const L = projLamps(p, plans), done = L.filter(x => x.ok).length, pl = plans.find(x => pid(x) === p.id && x.blobId), nMod = PROJECT_MODS.length - (p.modulesOff || []).length, nP = teamOn() ? projPeople(p).length : null, nC = (p.companyIds || []).length;
    return `<article class="ck-card ${p.archived ? 'archived' : ''}" style="--c:${esc(p.color || '#0B2D5B')}">
      <a class="ck-plan" href="#/project/${p.id}" aria-label="Configurer ${esc(p.name)}">${pl ? `<img alt="" data-img="${pl.blobId}">` : `<span>${ic('map', 24)}<small>Pas encore de plan</small></span>`}
        ${p.archived ? '<em class="ck-chip off">Archivé</em>' : p.id === PROJECT?.id ? '<em class="ck-chip">Projet ouvert</em>' : ''}</a>
      <div class="ck-body">
        <div class="ck-top"><span class="ck-mono">${esc(p.code && p.code.length <= 4 ? p.code.toUpperCase() : initialsOf(p.name || p.code || ''))}</span>
          <span class="grow"><b>${esc(p.name)}</b><small>${esc([p.site, p.client].filter(Boolean).join(' · ') || 'Site à préciser')}</small></span></div>
        <div class="ck-prog"><div class="st-bar" role="img" aria-label="${done} réglages faits sur ${L.length}">${L.map((x, k) => `<i class="${x.ok ? 'ok' : ''}" style="--i:${k}" title="${esc(x.l)}"></i>`).join('')}</div>
          <span class="${done === L.length ? 'ok' : ''}">${done === L.length ? `${ic('check', 14)} Prêt pour l’équipe` : `${done} / ${L.length} réglages`}</span></div>
        <div class="ck-facts">${nP === null ? '' : `<span>${ic('users', 15)} ${nP}</span>`}<span>${ic('building', 15)} ${nC}</span><span>${ic('grid', 15)} ${nMod} / ${PROJECT_MODS.length}</span></div>
        <div class="ck-acts"><a class="btn primary" href="#/project/${p.id}">Configurer</a>${p.archived || p.id === PROJECT?.id ? '' : `<button type="button" class="btn" data-open="${esc(p.id)}">Ouvrir</button>`}</div>
      </div></article>`;
  };
  view.innerHTML = `
    <section class="ck-hero">
      <div class="ck-hello"><h2>${first ? `Bonjour ${esc(first)}` : 'Bonjour'}</h2><p>${own ? 'Vous préparez chaque chantier avant de l’ouvrir à l’équipe : plan, entreprises, modules, et qui valide quoi.' : 'Vous réglez ici vos chantiers. Créer ou archiver un projet est réservé aux créateurs de l’app.'}</p></div>
      <div class="ck-kpis">${kpi(live.length, live.length > 1 ? 'chantiers actifs' : 'chantier actif', '#/studio')}${teamOn() ? kpi(nPeople, nPeople > 1 ? 'personnes' : 'personne', '#/team') : kpi(nComp, nComp > 1 ? 'entreprises' : 'entreprise', '#/companies')}${kpi(nWeek, 'fiches créées en 7 jours', '#/suivi')}${own ? kpi(nFb, nFb > 1 ? 'retours à lire' : 'retour à lire', '#/feedback') : ''}</div>
    </section>
    <div class="ck-cols">
      <div class="ck-main">
        <div class="ck-head"><h3>Chantiers</h3>${own ? `<a class="btn primary" href="#/project/new">${ic('plus', 18)} Nouveau projet</a>` : ''}</div>
        <div class="ck-grid">${list.map(pcard).join('') || '<div class="card empty-state"><b>Aucun projet pour le moment</b><span class="muted">Créez le premier chantier pour commencer.</span></div>'}</div>
      </div>
      <aside class="ck-aside">
        <div class="ck-panel"><h3>À régler <span class="ck-n ${att.length ? 'warn' : ''}">${att.length}</span></h3>
          ${att.length ? att.map(([i, t, d, at]) => `<${at.startsWith('href') ? 'a' : 'button type="button"'} class="ck-att" ${at}><span class="ck-dot">${ic(i, 16)}</span><span class="grow"><b>${esc(t)}</b><small>${esc(d)}</small></span>${ic('chevron', 16)}</${at.startsWith('href') ? 'a' : 'button'}>`).join('')
            : `<p class="ck-ok">${ic('check', 18)} Tout est en ordre.</p>`}</div>
        <div class="ck-panel"><h3>État de l’app</h3>
          ${kv('Version', APP_VERSION)}${kv('Données', cloud.enabled ? 'Serveur de l’équipe' : 'Sur cet appareil')}${kv('Connexion', navigator.onLine ? 'En ligne' : 'Hors ligne', navigator.onLine ? 'ok' : 'warn')}
          ${cloud.enabled ? kv('Double authentification', cloud.mfaOn() ? 'Activée' : 'Désactivée', cloud.mfaOn() ? 'ok' : 'warn') : ''}${cloud.enabled ? kv('Sauvegarde serveur', 'Chaque dimanche') : ''}${kv('Assistant IA', PROJECT?.aiOff ? 'Coupé sur ce projet' : 'Actif')}</div>
      </aside>
    </div>
    <div class="ck-head"><h3>Outils</h3></div>
    <div class="ck-tools">
      <div class="ck-tg"><h4>Équipe</h4>
        ${tool('href="#/team"', 'users', 'Personnes et droits', teamOn() ? `${nPeople} compte${nPeople > 1 ? 's' : ''} · inviter, fonctions, projets` : 'Disponible en mode équipe')}
        ${teamOn() ? tool('data-tool="viewas"', 'eye', 'Voir comme…', 'L’écran d’un conducteur, d’un client, d’un HSE') : ''}
        ${own ? tool('href="#/feedback"', 'bulb', 'Retours et idées', nFb ? `${nFb} à traiter` : 'Ce que l’équipe propose ou signale') : ''}</div>
      <div class="ck-tg"><h4>Chantier</h4>
        ${tool('href="#/companies"', 'building', 'Annuaire des entreprises', `${nComp} entreprise${nComp > 1 ? 's' : ''} · à cocher projet par projet`)}
        ${tool('data-tool="rules"', 'permit', 'Qui valide quoi', 'Permis, RAMS et plans de levage')}</div>
      <div class="ck-tg"><h4>Application</h4>
        ${teamOn() && own ? tool('data-tool="backup"', 'download', 'Sauvegarde complète', 'Toutes les données et les photos') : ''}
        ${tool('href="#/settings"', 'gear', 'Réglages de l’app', 'Nom, logo, langue, sécurité')}</div>
    </div>
    ${teamOn() ? `<div class="ck-head"><h3>Créateurs et admins</h3></div>
    <p class="muted small" style="margin:-6px 2px 10px;max-width:70ch">Un créateur gère toute l’app : projets, admins, sauvegardes. Un admin de chantier gère l’équipe et les réglages des chantiers, sans pouvoir créer ni archiver un projet.</p>
    <div class="card st-lv" id="st-lv"><p class="muted small" style="margin:0">Chargement…</p></div>` : ''}`;
  // v4.92 : qui est créateur, qui est admin de chantier (seul un créateur peut nommer ou retirer)
  const drawLevels = async () => {
    const box = $('#st-lv'); if (!box) return;
    let profs; try { profs = (await cloud.team()).profiles; } catch { box.innerHTML = '<p class="muted small" style="margin:0">Liste disponible avec une connexion internet.</p>'; return; }
    if (!document.body.contains(box)) return;
    const adm = profs.filter(x => x.role === 'admin' && x.active).sort((a, b) => (b.owner === true) - (a.owner === true) || natural(a.name || a.email, b.name || b.email));
    // v5.13 : un seul créateur = personne pour reprendre la main s'il est absent ou s'il quitte l'entreprise
    if (adm.filter(x => x.owner !== false).length < 2 && !document.getElementById('att-own')) {
      const panel = document.querySelector('.ck-aside .ck-panel'); const n = panel?.querySelector('.ck-n');
      panel?.querySelector('.ck-ok')?.remove();
      panel?.insertAdjacentHTML('beforeend', `<a class="ck-att" id="att-own" href="#st-lv"><span class="ck-dot">${ic('users', 16)}</span><span class="grow"><b>Un seul créateur</b><small>Nommez un deuxième créateur : sans lui, personne ne peut reprendre la main</small></span>${ic('chevron', 16)}</a>`);
      if (n) { n.textContent = String((+n.textContent || 0) + 1); n.classList.add('warn'); }
    }
    box.innerHTML = adm.map(x => `<div class="lv-row"><span class="p-av">${initialsOf(x.name || x.email)}</span>
        <span class="grow"><b>${esc(x.name || x.email)}${x.id === cloud.uid() ? ' <span class="muted">(moi)</span>' : ''}</b><small>${x.owner !== false ? 'Créateur' : 'Admin de chantier'}</small></span>
        ${own && x.id !== cloud.uid() ? (x.owner !== false ? `<button type="button" class="btn small-btn" data-lv="unown" data-id="${esc(x.id)}">Retirer créateur</button>`
          : `<button type="button" class="btn small-btn" data-lv="own" data-id="${esc(x.id)}">Nommer créateur</button><button type="button" class="btn small-btn" data-lv="unadmin" data-id="${esc(x.id)}">Retirer admin</button>`) : ''}</div>`).join('')
      + (own ? `<button type="button" class="btn block" data-lv="add" style="margin-top:10px">${ic('plus', 18)} Nommer un admin de chantier</button>` : '');
    box.onclick = async e => {
      const b = e.target.closest('[data-lv]'); if (!b) return;
      const op = b.dataset.lv, id = b.dataset.id, who = profs.find(x => x.id === id), nm = who ? (who.name || who.email) : '';
      const run = async patch => { try { await cloud.setAccess(patch.id, patch.v); await cloud.refreshDirectory().catch(() => {}); toast('Enregistré'); drawLevels(); } catch (err) { toast(/not allowed|créateur/i.test(err.message) ? 'Réservé aux créateurs de l’app' : 'Impossible : ' + err.message, 4500); } };
      if (op === 'add') return personSheet({ title: 'Nommer un admin de chantier', hint: 'Cette personne verra tout et gérera l’équipe. Elle ne pourra pas créer ni archiver un projet.', only: x => x.role !== 'admin',
        onPick: async pid => { if (pid && await confirmBox(`Nommer ${personFull(pid)} admin de chantier ?`, 'Cette personne aura accès à toutes les fiches de l’app.', 'Nommer admin', 'primary')) run({ id: pid, v: { role: 'admin' } }); } });
      if (op === 'own' && await confirmBox(`Nommer ${nm} créateur ?`, 'Un créateur peut tout faire, y compris retirer les autres créateurs.', 'Nommer créateur', 'primary')) return run({ id, v: { owner: true } });
      if (op === 'unown' && await confirmBox(`Retirer ${nm} des créateurs ?`, 'Cette personne restera admin de chantier.', 'Retirer')) return run({ id, v: { owner: false } });
      if (op === 'unadmin' && await confirmBox(`Retirer les droits d’admin de ${nm} ?`, 'Elle redevient un utilisateur normal : pensez à lui donner une fonction dans Personnes et droits.', 'Retirer')) return run({ id, v: { role: 'inspector' } });
    };
  };
  if (teamOn() && navigator.onLine) drawLevels();
  view.querySelectorAll('[data-img]').forEach(async im => { const u = await db.blobURL(im.dataset.img); if (u) im.src = u; });
  view.addEventListener('click', async e => {
    const o = e.target.closest('[data-open]');
    if (o) { await switchProject(o.dataset.open); toast('Projet ouvert'); location.hash = '#/'; return; }
    const t = e.target.closest('[data-tool]')?.dataset.tool;
    if (t === 'viewas') return viewAsSheet();
    if (t === 'backup') return serverBackupNow();
    if (t === 'rules') return openSheet(`<h3>Qui valide quoi</h3><p class="muted small" style="margin-top:0">Ces règles sont contrôlées par le serveur : personne ne peut sauter une étape.</p>${flowsHTML(PROJECT || {})}<button class="btn block" data-close style="margin-top:12px">Fermer</button>`);
  });
}

async function vProjects() {
  if (!cloud.isAdmin()) return vNotFound();
  setTop({ title: 'Projets', sub: 'Chantiers et plans', back: '#/settings', actions: [{ icon: 'plus', aria: 'Nouveau projet', onClick: () => location.hash = '#/project/new' }] });
  const [projects, insps, plans] = await Promise.all([db.all('projects'), db.all('inspections'), db.all('plans')]);
  const list = projects.sort((a, b) => (a.archived - b.archived) || a.name.localeCompare(b.name));
  view.innerHTML = `
    <a class="btn primary big" href="#/project/new">${ic('plus')} Nouveau projet</a>
    <div class="section-head"><span>Projets</span><span class="muted small">${list.filter(p => !p.archived).length} actif${list.length > 1 ? 's' : ''}</span></div>
    ${list.map(p => {
      const n = insps.filter(i => pid(i) === p.id).length, np = plans.filter(x => pid(x) === p.id).length;
      return `<a class="card link proj-card ${p.archived ? 'archived' : ''}" href="#/project/${p.id}" style="--c:${esc(p.color || '#0B2D5B')}">
        <span class="mono">${esc(p.code && p.code.length <= 4 ? p.code.toUpperCase() : initialsOf(p.name || p.code || ''))}</span>
        <span class="grow"><b>${esc(p.name)}</b>${p.id === PROJECT?.id ? ' <span class="chip role">Actif</span>' : ''}${p.archived ? ' <span class="chip role insp">Archivé</span>' : ''}
          <span class="muted small">${esc(p.site || '—')}</span>
          <span class="proj-stats">${n} audit${n > 1 ? 's' : ''} · ${(p.companyIds || []).length} entreprises · ${np} plan${np > 1 ? 's' : ''}</span></span>
        ${ic('chevron')}</a>`;
    }).join('')}`;
}

/** Zones d'un plan (admin HSE) : tracer, renommer, supprimer — utilisées ensuite par toute l'équipe pendant les audits */
async function vZones(id) {
  if (!cloud.isAdmin()) return vNotFound();
  const plan = await db.get('plans', id);
  if (!plan) return vNotFound();
  plan.zones ||= [];
  setTop({ title: 'Zones du plan', sub: plan.name, back: '#/project/' + pid(plan) });
  const save = async () => { await db.put('plans', plan); };
  view.innerHTML = `
    <p class="muted small" style="margin:0 2px 8px">Tracez les zones du chantier une fois pour toutes : pendant un audit, un toucher sur la zone la sélectionne et remplit son nom.</p>
    <div id="zmap" class="pv zones-map"></div>
    <div class="plan-tools ztools" id="ztools"></div>
    <div class="section-head"><span>Zones</span><span class="muted small" id="zcount"></span></div>
    <div id="zlist"></div>
    <label class="btn block" style="margin-top:12px">${ic('upload')} Importer des zones (fichier .json)<input type="file" accept="application/json,.json" class="hidden-input" id="z-imp"></label>
    <p class="muted small" style="margin:6px 2px 0">Le fichier doit correspondre à cette image de plan (même page, entière). Les zones déjà présentes portant le même nom sont gardées.</p>`;
  let mode = '', nPts = 0, editing = null;
  const areas = () => mode === 'rect' || mode === 'poly' || mode.startsWith('cal') ? [] : plan.zones.filter(z => z !== editing).map(z => ({ id: z.id, pts: z.pts, kind: 'zone', label: z.name }));
  const B = (zt, icon, label, cls = '') => `<button type="button" class="btn ${cls}" data-zt="${zt}" ${cls === 'disabled' ? 'disabled' : ''}>${ic(icon, 18)} ${label}</button>`;
  const tools = () => { $('#ztools').innerHTML =
      mode === 'choose' ? `${B('rect', 'fit', 'Rectangle')}${B('poly', 'edit', 'Forme libre')}${B('cancel', 'x', 'Annuler')}`
      : mode === 'rect' ? `<p class="zhint">Glissez le doigt sur le plan pour tracer le rectangle.</p>${B('cancel', 'x', 'Annuler')}`
      : mode === 'poly' ? `<p class="zhint">Touchez les coins un par un (${nPts} posé${nPts > 1 ? 's' : ''}). Touchez le 1er coin ou « Terminer ».</p>${B('undo', 'back', 'Retour', nPts ? '' : 'disabled')}${B('finish', 'check', 'Terminer', nPts >= 3 ? 'primary' : 'disabled')}${B('cancel', 'x', 'Annuler')}`
      : mode === 'edit' ? `<p class="zhint">${esc(editing?.name || '')} : glissez un coin, un point jaune pour ajouter un coin, ou l’intérieur pour déplacer.</p>${B('done', 'check', 'Terminer', 'primary')}`
      : mode === 'cal1' ? `<p class="zhint"><b>1/2</b> Touchez le <b>coin en haut à gauche du bâtiment</b> (début de FSA, juste sous la bande UTI.13).</p>${B('cancel', 'x', 'Annuler')}`
      : mode === 'cal2' ? `<p class="zhint"><b>2/2</b> Touchez maintenant le <b>coin en bas à droite du bâtiment</b> (fin de DCH4).</p>${B('cancel', 'x', 'Annuler')}`
      : B('draw', 'edit', 'Tracer une nouvelle zone', 'primary') + (plan.zones.length ? B('cal', 'fit', 'Caler les zones sur cette image') : ''); };
  let c1 = null;
  // caler toutes les zones d'un coup : 2 coins du bâtiment touchés sur l'image → échelle et décalage appliqués aux 43 zones
  const calibrate = async c2 => {
    plan.zoneSrc ||= Object.fromEntries(plan.zones.map(z => [z.id, z.pts.map(q => ({ ...q }))]));
    const ref = plan.zones.filter(z => /^(FSA|DCH\d)/i.test(z.name) && plan.zoneSrc[z.id]);
    const pts = (ref.length ? ref : plan.zones.filter(z => plan.zoneSrc[z.id])).flatMap(z => plan.zoneSrc[z.id]);
    const x0 = Math.min(...pts.map(q => q.x)), x1 = Math.max(...pts.map(q => q.x)), y0 = Math.min(...pts.map(q => q.y)), y1 = Math.max(...pts.map(q => q.y));
    const sx = (c2.x - c1.x) / (x1 - x0), sy = (c2.y - c1.y) / (y1 - y0);
    if (!(sx > 0.05 && sy > 0.05)) { toast('Touchez d’abord le coin en haut à gauche, puis celui en bas à droite'); setMode(''); return; }
    const tx = c1.x - sx * x0, ty = c1.y - sy * y0;
    for (const z of plan.zones) if (plan.zoneSrc[z.id]) z.pts = plan.zoneSrc[z.id].map(q => ({ x: +(q.x * sx + tx).toFixed(4), y: +(q.y * sy + ty).toFixed(4) }));
    await save(); setMode(''); pv.setPins([]); drawList(); toast('Zones calées sur l’image. Vérifiez ; recommencez si besoin.', 3500);
  };
  const setMode = m => { mode = m; nPts = 0; pv.setDrawMode(m === 'rect' || m === 'poly', onDrawn, m === 'poly' ? 'poly' : 'rect', n => { nPts = n; tools(); }); if (m !== 'edit') { pv.setEditArea(null); editing = null; } pv.setAreas(areas()); tools(); };
  let pv = null;
  const drawList = () => {
    $('#zcount').textContent = plan.zones.length;
    $('#zlist').innerHTML = plan.zones.length ? [...plan.zones].sort((a, b) => natural(a.name, b.name)).map(z => `<div class="card row zone-row" data-zid="${z.id}">
      <span class="ic-round">${ic('map', 18)}</span><input class="in grow" data-zn="${z.id}" value="${esc(z.name)}">
      <button class="btn small-btn" data-zfocus="${z.id}" aria-label="Voir">${ic('pin', 18)}</button>
      <button class="btn danger small-btn" data-zdel="${z.id}" aria-label="Supprimer">${ic('trash', 18)}</button></div>`).join('')
      : '<div class="empty">Aucune zone pour le moment.<br>Touchez « Tracer une nouvelle zone ».</div>';
    pv?.setAreas(areas());
    if (!mode && pv) tools();
  };
  const startEdit = z => { setMode('edit'); editing = z; pv.setAreas(areas()); pv.focusArea(z.pts); pv.setEditArea(z.pts, async pts => { z.pts = pts; await save(); }); tools(); };
  const editZone = z => openSheet(`<h3>Zone</h3><label class="f" style="margin-top:0">Nom</label><input class="in" id="zr" value="${esc(z.name)}">
    <label class="f">Secteur <span class="muted small">(regroupe les zones pour les choisir en 2 touchers)</span></label><input class="in" id="zsec" list="zsecs" value="${esc(z.sector || '')}" placeholder="ex. Bâtiment, Nord, Utilities…" autocomplete="off"><datalist id="zsecs">${[...new Set(plan.zones.map(q => q.sector).filter(Boolean))].map(q => `<option value="${esc(q)}">`).join('')}</datalist>
    <button class="btn block" id="zshape" style="margin-top:12px">${ic('fit', 18)} Modifier la forme</button>
    <div class="btns" style="margin-top:14px"><button class="btn danger" id="zd">${ic('trash', 18)} Supprimer</button><button class="btn primary" id="zo">Enregistrer</button></div>`,
  (el, close) => {
    el.querySelector('#zshape').onclick = () => { close(); startEdit(z); };
    el.querySelector('#zo').onclick = async () => { z.name = el.querySelector('#zr').value.trim() || z.name; z.sector = el.querySelector('#zsec').value.trim() || null; await save(); close(); drawList(); };
    el.querySelector('#zd').onclick = async () => { if (!await confirmBox(`Supprimer la zone ${z.name} ?`, 'Les audits déjà faits gardent leur zone.', 'Supprimer')) return; plan.zones = plan.zones.filter(x => x !== z); await save(); close(); drawList(); };
  });
  pv = createPlanViewer($('#zmap'), {
    imageURL: await db.blobURL(plan.blobId), pins: [], areas: areas(), cover: 2.4,
    onZoneTap: a => { if (mode) return; const z = plan.zones.find(x => x.id === a.id); if (z) editZone(z); },
    onTap: (x, y) => {
      if (mode === 'cal1') { c1 = { x, y }; pv.setPins([{ id: 'c1', x, y, color: '#C62828', label: '1' }]); setMode('cal2'); pv.setPins([{ id: 'c1', x, y, color: '#C62828', label: '1' }]); navigator.vibrate?.(15); }
      else if (mode === 'cal2') calibrate({ x, y });
    },
  });
  onCleanup(() => pv.destroy());
  const onDrawn = pts => {
    setMode('');
    openSheet(`<h3>Nouvelle zone</h3><label class="f" style="margin-top:0">Nom de la zone</label><input class="in" id="zn" placeholder="ex. Bâtiment A nord, Zone 3…" autocomplete="off">
      <div class="btns" style="margin-top:14px"><button class="btn" data-close>Annuler</button><button class="btn primary" id="zok">Ajouter</button></div>`,
    (el, close) => {
      setTimeout(() => el.querySelector('#zn').focus(), 50);
      el.querySelector('#zok').onclick = async () => {
        const name = el.querySelector('#zn').value.trim(); if (!name) return toast('Donnez un nom à la zone');
        plan.zones.push({ id: db.uid(), name, pts }); await save(); close(); drawList(); toast('Zone ajoutée');
      };
    });
  };
  $('#ztools').addEventListener('click', e => {
    const t = e.target.closest('[data-zt]:not([disabled])')?.dataset.zt; if (!t) return;
    if (t === 'draw') setMode('choose');
    else if (t === 'rect' || t === 'poly') setMode(t);
    else if (t === 'undo') pv.undoPoly();
    else if (t === 'finish') pv.finishPoly();
    else if (t === 'cal') { c1 = null; setMode('cal1'); pv.setPins([]); }
    else if (t === 'cancel' || t === 'done') { setMode(''); pv.setPins([]); drawList(); }
  });
  tools();
  $('#z-imp').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const data = JSON.parse(await f.text()), list = Array.isArray(data) ? data : data.zones;
      const ok = z => typeof z?.name === 'string' && z.name.trim() && Array.isArray(z.pts) && z.pts.length > 2 && z.pts.every(q => Number.isFinite(q?.x) && Number.isFinite(q?.y) && q.x >= -0.01 && q.x <= 1.01 && q.y >= -0.01 && q.y <= 1.01);
      const names = new Set(plan.zones.map(z => z.name)), add = (list || []).filter(ok).filter(z => !names.has(z.name.trim())).slice(0, 300);
      if (!add.length) { toast('Aucune nouvelle zone dans ce fichier'); return; }
      if (!await confirmBox(`Importer ${add.length} zone${add.length > 1 ? 's' : ''} ?`, 'Elles s’ajoutent à ce plan et seront proposées dans tous les formulaires.', 'Importer')) return;
      plan.zones.push(...add.map(z => ({ id: db.uid(), name: z.name.trim().slice(0, 60), sector: typeof z.sector === 'string' ? z.sector.trim().slice(0, 40) || null : null, pts: z.pts.map(q => ({ x: Math.min(1, Math.max(0, +q.x)), y: Math.min(1, Math.max(0, +q.y)) })) })));
      await save(); pv.setAreas(areas()); drawList(); toast(`${add.length} zones importées`);
    } catch { toast('Fichier de zones illisible'); }
  };
  $('#zlist').addEventListener('change', async e => { const z = plan.zones.find(x => x.id === e.target.dataset.zn); if (z) { z.name = e.target.value.trim() || z.name; await save(); pv.setAreas(areas()); } });
  $('#zlist').addEventListener('click', async e => {
    const f = e.target.closest('[data-zfocus]'); if (f) { const z = plan.zones.find(x => x.id === f.dataset.zfocus); pv.focusArea(z.pts); $('#zmap').scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    const d = e.target.closest('[data-zdel]'); if (!d) return;
    const z = plan.zones.find(x => x.id === d.dataset.zdel);
    if (!await confirmBox(`Supprimer la zone ${z.name} ?`, 'Les audits déjà faits gardent leur zone.', 'Supprimer')) return;
    plan.zones = plan.zones.filter(x => x !== z); await save(); drawList();
  });
  drawList();
}
// v5.10 : équipe du projet par famille — rôles clés nommés, terrain en chiffres (comptes + personnel des entreprises sans compte)
const FIELD_KW = [['foreman', /chef d.?[ée]quipe|brigadier|contrema[iî]tre|foreman|ploegbaas|meestergast/i], ['crane', /grutier|crane|kraan/i],
  ['operator', /op[ée]rateur|machiniste|conducteur d.?engin|engin|machinist/i], ['rigger', /[ée]lingu|signal|rigger|banksman|seiner/i],
  ['store', /magasin|store|magazijn/i], ['firstaid', /secouris|first.?aid|EHBO/i]];
const fieldJob = txt => (FIELD_KW.find(([, re]) => re.test(txt || '')) || ['worker'])[0];
const FAM_L = { dir: 'Direction', safe: 'Sécurité', field: 'Terrain', ext: 'Client et extérieurs' };
const FIELD_PL = { foreman: ['chef d’équipe', 'chefs d’équipe'], worker: ['ouvrier', 'ouvriers'], crane: ['grutier', 'grutiers'], operator: ['opérateur d’engins', 'opérateurs d’engins'], rigger: ['élingueur / signaleur', 'élingueurs / signaleurs'], store: ['magasinier', 'magasiniers'], firstaid: ['secouriste', 'secouristes'], sub: ['responsable sous-traitant', 'responsables sous-traitants'] };
function projFieldPeople(p) {
  const subs = new Set(p.companyIds || []), out = [];
  for (const x of projPeople(p)) if (cloud.JOB_FAM.field.includes(x.job) || x.job === 'firstaid') out.push({ name: x.name, company: x.company || '', job: x.job, account: true });
  const known = new Set(Object.values(DIR).map(x => normTxt(x?.name))); // v5.15 : une personne qui a créé son compte n'est pas comptée deux fois
  for (const [subId, list] of Object.entries(STAFF)) if (!subs.size || subs.has(subId)) for (const w of list) if (!w.archived && !w.uid && !(w.login && known.has(normTxt(w.name))) && (!(w.projects || []).length || w.projects.includes(p.id))) out.push({ name: w.name, company: SUBNAME[subId] || '', job: fieldJob(w.job), jobTxt: w.job || '', account: false, noInd: !w.induction });
  return out;
}
let SUBNAME = {};
function projTeamCard(p) {
  const ppl = projPeople(p), lvq = levelsOf(p), roles = rolesOf(p);
  const need = id => ['permit', 'rams', 'lift'].some(kind => flowIds(kind, p).some(f => f === id || (f === '@client' && CLIENT_JOBS.includes(id))));
  const custom = roles.filter(r => !Object.values(cloud.JOB_FAM).flat().includes(r.id)).map(r => r.id);
  const famRows = fam => [...(fam === 'ext' ? [...cloud.JOB_FAM.ext, ...custom] : cloud.JOB_FAM[fam])].filter(id => roles.some(r => r.id === id) && id !== 'firstaid')
    .sort((a, b) => (lvq[b] || 1) - (lvq[a] || 1)).map(id => [id, jobName(id, p), need(id)]).filter(([id, , nd]) => nd || ppl.some(x => x.job === id));
  const cell = ([j, l, nd]) => { const who = ppl.filter(x => x.job === j); return `<div class="tf ${who.length ? '' : nd ? 'todo' : 'none'}"><span>${esc(l)}</span><b>${who.length ? esc(who.slice(0, 3).map(x => x.name).join(', ')) + (who.length > 3 ? ` <small class="muted">+${who.length - 3}</small>` : '') : nd ? 'À désigner' : '—'}</b></div>`; };
  const field = projFieldPeople(p), byJob = {};
  for (const x of field) (byJob[x.job] ||= []).push(x);
  const order = ['foreman', 'worker', 'crane', 'operator', 'rigger', 'store', 'firstaid', 'sub'];
  const chips = order.filter(k => byJob[k]?.length).map(k => `<button type="button" class="tm-chip" data-fj="${k}"><b>${byJob[k].length}</b> ${byJob[k].length > 1 ? FIELD_PL[k][1] : FIELD_PL[k][0]}</button>`).join('');
  const nComp = new Set(field.map(x => x.company).filter(Boolean)).size, noInd = field.filter(x => x.noInd).length;
  const fam = k => { const rows = famRows(k); return rows.length ? `<div class="tm-fam"><h4>${FAM_L[k]}</h4><div class="team-fn">${rows.map(cell).join('')}</div></div>` : ''; };
  return `<div class="section-head" id="sec-team"><span>Équipe du projet</span><span class="muted small">${ppl.length} compte${ppl.length > 1 ? 's' : ''}${field.length ? ` · ${field.length} sur le terrain` : ''}</span></div>
    <div class="card tm-card">${fam('dir')}${fam('safe')}
      <div class="tm-fam"><h4>${FAM_L.field}</h4>${chips ? `<div class="tm-chips">${chips}</div><p class="muted small tm-note">${nComp ? `${nComp} entreprise${nComp > 1 ? 's' : ''} · ` : ''}touchez un chiffre pour voir les noms. Les personnes sans compte viennent du personnel déclaré par entreprise.</p>${noInd ? `<p class="tm-warn">${ic('alert', 16)} ${noInd} personne${noInd > 1 ? 's' : ''} sans accueil sécurité noté</p>` : ''}`
        : `<p class="muted small tm-note">Personne pour l’instant. Ajoutez le personnel de chaque entreprise dans <a href="#/subs">Sous-traitants</a> : chefs d’équipe, ouvriers, grutiers… même sans compte.</p>`}</div>
      ${fam('ext')}</div>
    <a class="btn block" href="#/team">${ic('users', 18)} Inviter et gérer les personnes</a>`;
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-fj]'); if (!b || !PROJECT) return;
  const k = b.dataset.fj; db.get('projects', location.hash.split('/')[2] || PROJECT.id).then(p => {
    const list = projFieldPeople(p || PROJECT).filter(x => x.job === k).sort((a, c) => natural(a.company + a.name, c.company + c.name)), by = {};
    for (const x of list) (by[x.company || 'Sans entreprise'] ||= []).push(x);
    openSheet(`<h3>${list.length} ${list.length > 1 ? FIELD_PL[k][1] : FIELD_PL[k][0]}</h3>${Object.entries(by).map(([c, l]) => `<div class="section-head"><span>${esc(c)}</span><span class="muted small">${l.length}</span></div>
      <div class="card tm-list">${l.map(x => `<div class="tm-row"><span class="p-av">${initialsOf(x.name)}</span><span class="grow"><b>${esc(x.name || '—')}</b>${x.jobTxt || x.noInd ? `<small class="muted">${esc([x.jobTxt, x.noInd ? 'accueil sécurité non noté' : ''].filter(Boolean).join(' · '))}</small>` : ''}</span>${x.account ? '<span class="sm-tag">Compte</span>' : ''}</div>`).join('')}</div>`).join('')}
      <button class="btn block" data-close style="margin-top:12px">Fermer</button>`);
  });
});
async function vProject(id) {
  if (!cloud.isAdmin()) return vNotFound();
  const isNew = id === 'new';
  if (isNew && !cloud.isOwner()) return vNotFound();
  const others = isNew ? (await db.all('projects')).filter(x => !x.archived).sort((a, b) => a.name.localeCompare(b.name)) : [];
  const p = isNew ? { name: '', code: '', site: '', color: PALETTE[(await db.all('projects')).length % PALETTE.length], companyIds: [], archived: false } : await db.get('projects', id);
  if (!p) return vNotFound();
  if (!isNew && teamOn()) { await loadStaff(); SUBNAME = Object.fromEntries((await db.all('subs')).map(x => [x.id, x.name || ''])); } // v5.10 : personnel des entreprises compté dans l'équipe du projet
  setTop({ title: isNew ? 'Nouveau projet' : p.name, sub: isNew ? 'Donnez-lui un nom : vous réglerez le reste juste après' : 'Configuration du projet', back: '#/studio' });
  view.className = 'v-cfg';
  const { allSubs } = await maps();
  const plans = isNew ? [] : (await db.all('plans')).filter(x => pid(x) === p.id);
  // v5.13 : journal des modifications de la configuration (qui, quand, quoi) avec retour en arrière
  const LOGSKIP = new Set(['log', 'updatedAt', 'owner', 'deleted', 'id']);
  const snapOf = o => Object.fromEntries(Object.entries(o).filter(([k]) => !LOGSKIP.has(k)).map(([k, v]) => [k, JSON.stringify(v ?? null)]));
  let snap = snapOf(p);
  const save = debounce(() => {
    if (isNew) return;
    const now = snapOf(p), keys = [...new Set([...Object.keys(now), ...Object.keys(snap)])].filter(k => now[k] !== snap[k]);
    if (keys.length) {
      const by = cloud.enabled ? cloud.uid() : null, at = new Date().toISOString(), log = p.log || [], last = log[log.length - 1];
      const same = last && last.by === by && Date.now() - new Date(last.at) < 120000 && keys.every(k => (last.keys || []).includes(k));
      if (same) last.at = at;
      else { const before = {}; for (const k of keys) if ((snap[k] || '').length < 6000) before[k] = snap[k] ?? null; log.push({ at, by, byName: cloud.enabled ? cloud.myName() : '', keys, before }); }
      p.log = log.slice(-60); snap = now; drawLog();
    }
    return db.put('projects', p);
  }, 300);
  onCleanup(() => save.flush());
  const types = { entreprise: allSubs.filter(s => (s.type || 'entreprise') === 'entreprise'), sub: allSubs.filter(s => s.type === 'sub') };
  view.innerHTML = `
    <div class="card" id="sec-id">
      <label class="f" style="margin-top:0">Nom du projet *</label><input class="in" data-k="name" value="${esc(p.name)}" placeholder="ex. SAM 3">
      <div class="btns" style="margin-bottom:0">
        <div><label class="f">Code (références)</label><input class="in" data-k="code" value="${esc(p.code)}" placeholder="SAM3" style="text-transform:uppercase"></div>
        <div><label class="f">Site</label><input class="in" data-k="site" value="${esc(p.site)}" placeholder="ex. Ville"></div>
      </div>
      <label class="f">Contact HSE <span class="muted small">(reçoit les emails du bouton Aide et les idées)</span></label><input class="in" data-k="helpEmail" type="email" inputmode="email" autocomplete="off" value="${esc(p.helpEmail || '')}" placeholder="ex. responsable.hse@entreprise.com">
      <label class="f">Logos du rapport PDF <span class="muted small">(2 maximum)</span></label>
      <div class="logo-slots">${[['logoId', 'Logo 1'], ['logo2Id', 'Logo 2']].map(([k, l]) => `<div class="logo-slot">
        <div class="logo-box" data-lbox="${k}">${p[k] ? '<img alt="">' : `<span class="muted small">${l}</span>`}</div>
        <div class="row" style="gap:6px"><label class="btn grow small-btn">${p[k] ? 'Changer' : 'Ajouter'}<input type="file" accept="image/*" class="hidden-input" data-lin="${k}"></label>${p[k] ? `<button class="btn danger small-btn" data-ldel="${k}" aria-label="Retirer">${ic('x', 18)}</button>` : ''}</div></div>`).join('')}</div>
      <p class="muted small" style="margin:6px 0 0">Utilisez les fichiers officiels (PNG ou JPG, fond blanc) fournis par votre société.</p>
    </div>
    ${isNew ? `${others.length ? `<div class="card"><label class="f" style="margin-top:0">Reprendre les réglages d’un autre projet</label>
      <select class="in" id="tpl"><option value="">Non, partir de zéro</option>${others.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>
      <p class="muted small" style="margin:8px 0 0">Modules, entreprises, lift director, logos, contact HSE et durée des RAMS sont copiés. Le plan et les fiches ne le sont pas.</p></div>` : ''}
    <button class="btn primary big" id="create">Créer le projet</button>` : `
    <div class="section-head" id="sec-plans"><span>Plans et zones</span><span class="muted small">${plans.length}</span></div>
    ${plans.map(x => `<div class="card row plan-row" data-plan="${x.id}"><img class="plan-thumb" alt="Aperçu du plan" data-img="${x.blobId}">
      <input class="in grow" data-pn="${x.id}" value="${esc(x.name)}"><a class="btn small-btn" href="#/plan/${x.id}/zones">${ic('map', 18)} Zones${(x.zones || []).length ? ` (${x.zones.length})` : ''}</a>
      <label class="btn small-btn" title="Nouvelle image du même plan (épingles et zones conservées)" aria-label="Mettre à jour l’image">${ic('upload', 18)}<input type="file" accept="image/*,application/pdf,.pdf" class="hidden-input" data-prep="${x.id}"></label>
      <button class="btn danger small-btn" data-pdel="${x.id}" aria-label="Supprimer">${ic('trash', 18)}</button></div>`).join('')}
    ${plans.length ? '<p class="muted small" style="margin:-2px 2px 8px">' + ic('upload', 14) + ' = nouvelle image du même plan : audits, épingles et zones restent en place.</p>' : ''}
    <label class="btn block">${ic('upload')} Ajouter un plan (image, PDF ou plan avec zones)<input type="file" accept="image/*,application/pdf,.pdf,.json,application/json" class="hidden-input" id="p-in"></label>
    <div class="section-head" id="sec-comp"><span>Entreprises du projet</span><span class="muted small" id="ncomp">${(p.companyIds || []).length} sélectionnée(s)</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">Cochez les entreprises qui travaillent sur ce projet. <a href="#/companies">Gérer l’annuaire</a></p>
    ${[['entreprise', COMPANY_TYPES.entreprise.plural], ['sub', COMPANY_TYPES.sub.plural]].map(([t, label]) => types[t].length ? `
      <div class="muted small" style="margin:10px 2px 6px;font-weight:700">${label}</div>
      <div class="check-grid">${types[t].map(s => `<label class="check-item" style="--c:${esc(s.color)}"><input type="checkbox" data-comp="${s.id}" ${(p.companyIds || []).includes(s.id) ? 'checked' : ''}><span class="mono">${esc(abbr(s.name))}</span><b>${esc(s.name)}</b></label>`).join('')}</div>` : '').join('')}
    ${teamOn() ? projTeamCard(p) : ''}
    ${(() => { const own = cloud.isOwner(), lv = levelsOf(p), ppl = teamOn() ? projPeople(p) : [], roles = [...rolesOf(p)].sort((a, b) => (lv[b.id] || 1) - (lv[a.id] || 1) || natural(a.name, b.name));
      return `<div class="section-head" id="sec-roles"><span>Fonctions et hiérarchie</span><span class="muted small">${roles.length} fonctions</span></div>
      <p class="muted small" style="margin:-4px 2px 8px">Chaque fonction a un nom, un niveau et des accès. Un niveau plus haut peut vérifier et approuver le travail des niveaux plus bas.${own ? '' : ' Seuls les créateurs de l’app peuvent les modifier.'}</p>
      <div class="card rl-list">${roles.map(r => { const n = ppl.filter(x => x.job === r.id).length, nm = ACC_MODS.filter(m => accLv(r.perms, m.k) !== 'false').length;
        return `<div class="rl-row"><span class="lv-n" style="--lv:${lv[r.id] || 1}">${lv[r.id] || 1}</span>
          <span class="grow"><b>${esc(r.name)}</b><small>${teamOn() ? `${n} personne${n > 1 ? 's' : ''} · ` : ''}accès à ${nm} module${nm > 1 ? 's' : ''} sur ${ACC_MODS.length}</small></span>
          ${own ? `<span class="lv-step"><button type="button" class="icon-btn" data-rl="${esc(r.id)}" data-d="-1" aria-label="Descendre d’un niveau" ${(lv[r.id] || 1) <= 1 ? 'disabled' : ''}>${ic('minus', 18)}</button><button type="button" class="icon-btn" data-rl="${esc(r.id)}" data-d="1" aria-label="Monter d’un niveau" ${(lv[r.id] || 1) >= 9 ? 'disabled' : ''}>${ic('plus', 18)}</button></span>
          <a class="btn small-btn" href="#/project/${p.id}/role/${esc(r.id)}">Régler</a>` : ''}</div>`; }).join('')}
        ${own ? `<button type="button" class="btn block" id="rl-add">${ic('plus', 18)} Ajouter une fonction</button>` : ''}</div>`; })()}
    <div class="section-head" id="sec-flow"><span>Qui valide quoi</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">${cloud.isOwner() ? 'Ajoutez ou retirez des étapes : chaque étape est une fonction du projet. La dernière signature est toujours donnée par une personne de cette fonction.' : 'Les circuits sont réglés par les créateurs de l’app.'}</p>
    ${flowsHTML(p, cloud.isOwner())}
    ${teamOn() ? `<div class="section-head"><span>Lift director du projet</span><span class="muted small">${(p.liftDirectors || []).length || 'aucun'}</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">Il valide chaque plan de levage avant le client. Sans lift director, seul un administrateur peut valider.</p>
    <div class="card" id="ld-box">${(p.liftDirectors || []).map(id => `<div class="row" style="gap:10px;padding:6px 0"><span class="p-av">${initialsOf(personFull(id, '?'))}</span><b class="grow">${esc(personFull(id, 'Personne inconnue'))}</b><button class="btn small-btn" data-ldx="${esc(id)}" aria-label="Retirer">${ic('x', 16)}</button></div>`).join('') || '<p class="muted small" style="margin:0">Personne pour le moment.</p>'}
      <button class="btn block" id="ld-add" style="margin-top:8px">${ic('plus', 18)} Ajouter un lift director</button></div>` : ''}
    <div class="section-head" id="sec-mods"><span>Modules du projet</span><span class="muted small" id="nmods">${PROJECT_MODS.length - (p.modulesOff || []).length} / ${PROJECT_MODS.length} actifs</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">Décochez ce dont ce chantier n’a pas besoin : le module disparaît pour tout le monde sur ce projet (menu, accueil, plan). Les données déjà saisies sont conservées.</p>
    <div class="check-grid" data-srch="1">${PROJECT_MODS.map(([k, l]) => `<label class="check-item"><input type="checkbox" data-pmod="${k}" ${(p.modulesOff || []).includes(k) ? '' : 'checked'}><span>${esc(l)}</span></label>`).join('')}</div>
    <div class="section-head"><span>Noms des modules</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">Donnez à un module le nom utilisé sur ce chantier (menu, accueil, titres). Laissez vide pour garder le nom d’origine.</p>
    <div class="card nm-grid">${PROJECT_MODS.map(([k, l]) => `<label class="nm"><span>${esc(l)}</span><input class="in" data-lbl="${k}" value="${esc(p.labels?.[k] || '')}" placeholder="${esc(l)}" maxlength="28" autocomplete="off"></label>`).join('')}</div>
    <div class="section-head" id="sec-look"><span>Apparence</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Couleur du projet</label>
      <div class="sw-row" role="radiogroup" aria-label="Couleur du projet">${LOOK_BANDS.map(([c, l]) => `<button type="button" role="radio" aria-checked="${(p.look?.band || LOOK_BANDS[0][0]) === c}" class="sw ${(p.look?.band || LOOK_BANDS[0][0]) === c ? 'on' : ''}" data-look="band" data-c="${c}" style="--sw:${c}" aria-label="${l}" title="${l}">${ic('check', 18)}</button>`).join('')}</div>
      <label class="f">Couleur d’accent</label>
      <div class="sw-row" role="radiogroup" aria-label="Couleur d’accent">${LOOK_ACCENTS.map(([c, l]) => `<button type="button" role="radio" aria-checked="${(p.look?.accent || LOOK_ACCENTS[0][0]) === c}" class="sw ${(p.look?.accent || LOOK_ACCENTS[0][0]) === c ? 'on' : ''}" data-look="accent" data-c="${c}" style="--sw:${c}" aria-label="${l}" title="${l}">${ic('check', 18)}</button>`).join('')}</div>
      <p class="muted small" style="margin:10px 0 0">En-tête, boutons et icônes prennent ces couleurs pour toute l’équipe du projet.${p.id === PROJECT?.id ? '' : ' Ouvrez ce projet pour voir le résultat.'}</p>
    </div>
    <div class="section-head" id="sec-sos"><span>Urgence</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">Affiché en haut de l’onglet Aide de toute l’équipe, avec le 112. Un toucher lance l’appel.</p>
    <div class="card">${[0, 1, 2].map(k => { const x = (p.emergency || [])[k] || {}; return `<div class="btns" style="margin:${k ? 10 : 0}px 0 0"><div><label class="f" style="margin-top:0">${k ? 'Autre contact' : 'Contact du chantier'}</label><input class="in" data-em="${k}:l" value="${esc(x.l || '')}" placeholder="${['Poste de garde', 'Secouriste', 'HSE de garde'][k]}" maxlength="30" autocomplete="off"></div>
        <div><label class="f" style="margin-top:0">Numéro</label><input class="in" data-em="${k}:n" value="${esc(x.n || '')}" type="tel" inputmode="tel" placeholder="Numéro de téléphone" maxlength="20" autocomplete="off"></div></div>`; }).join('')}
      <label class="f">Point de rassemblement</label><input class="in" data-k="assembly" value="${esc(p.assembly || '')}" placeholder="ex. Parking visiteurs, entrée nord" maxlength="80" autocomplete="off">
      <div class="btns" style="margin:0"><div><label class="f">Astreinte cette semaine</label><input class="in" data-k="onCallName" value="${esc(p.onCallName || '')}" placeholder="ex. Marc, HSE" maxlength="60" autocomplete="off"></div>
        <div><label class="f">Téléphone d’astreinte</label><input class="in" data-k="onCallPhone" value="${esc(p.onCallPhone || '')}" type="tel" inputmode="tel" placeholder="Numéro" maxlength="20" autocomplete="off"></div></div>
      <p class="muted small" style="margin:6px 2px 0">La personne à prévenir en premier en dehors des heures (soir, week-end). Affichée dans l’onglet Aide.</p>
    </div>
    <div class="section-head" id="sec-set"><span>Réglages du projet</span></div>
    <div class="card">
      <div class="btns" style="margin-top:0">
        <div><label class="f" style="margin-top:0">Client (maître d’ouvrage)</label><input class="in" data-k="client" value="${esc(p.client || '')}" placeholder="Nom du client" autocomplete="off"></div>
        <div><label class="f" style="margin-top:0">Entreprise générale</label><input class="in" data-k="mainCompany" value="${esc(p.mainCompany || '')}" placeholder="Nom affiché quand aucune entreprise n’est choisie" autocomplete="off"></div>
        <div><label class="f" style="margin-top:0">Validité d’une RAMS (jours)</label><input class="in" data-k="ramsDays" type="number" inputmode="numeric" min="7" max="365" value="${esc(p.ramsDays || '')}" placeholder="90"></div>
      </div>
      <div class="btns" style="margin-bottom:12px">
        <div><label class="f">Début du chantier</label><input class="in" data-k="startDate" type="date" value="${esc(p.startDate || '')}"></div>
        <div><label class="f">Fin prévue</label><input class="in" data-k="endDate" type="date" value="${esc(p.endDate || '')}"></div>
      </div>
      <label class="check-item cfg-flag"><input type="checkbox" data-pflag="aiOff" ${p.aiOff ? '' : 'checked'}><span><b>Assistant IA sur ce projet</b><small>Photo → observation, lecture des FDS et des plans de levage. Un humain valide toujours.</small></span></label>
    </div>
    <div class="section-head" id="sec-log"><span>Dossier et historique</span></div>
    <div class="menu-list set-list"><button type="button" id="p-dossier">${ic('download')}<span class="grow"><b>Dossier du chantier (Excel)</b><small>Actions, observations, incidents, permis, RAMS, levages, formations, équipements, personnel et certificats : prêt pour un contrôle</small></span>${ic('chevron')}</button></div>
    <div class="card cfg-log" id="p-log"></div>
    ${p.retainUntil ? `<p class="muted small" style="margin:8px 2px 0">${ic('clock', 14)} Données conservées jusqu’au ${esc(dateFR(p.retainUntil))}, puis à supprimer.</p>` : ''}
    ${cloud.isOwner() ? `<button class="btn block" id="parch" style="margin-top:20px">${p.archived ? 'Réactiver le projet' : 'Clôturer et archiver le chantier'}</button>` : ''}
    <p class="muted small" style="text-align:center">Enregistrement automatique</p>`}`;
  // v4.92 : colonne des feux verts (à gauche sur PC, en bandeau sur téléphone) — un toucher mène au réglage à faire
  let drawRail = () => {};
  if (!isNew) {
    const main = document.createElement('div'); main.className = 'cfg-main'; main.append(...view.childNodes);
    const rail = document.createElement('aside'); rail.className = 'cfg-rail first';
    const wrap = document.createElement('div'); wrap.className = 'cfg'; wrap.append(rail, main); view.append(wrap);
    drawRail = () => { const L = projLamps(p, plans), todo = L.filter(x => !x.ok).length;
      rail.innerHTML = `<div class="cfg-id" style="--c:${esc(p.color || '#0B2D5B')}"><span class="mono big">${esc(p.code && p.code.length <= 4 ? p.code.toUpperCase() : initialsOf(p.name || p.code || ''))}</span><span><b>${esc(p.name || 'Projet')}</b><small class="${todo ? '' : 'ok'}">${todo ? `${todo} réglage${todo > 1 ? 's' : ''} à faire` : 'Prêt pour l’équipe'}</small></span></div>
        <ol class="lamps">${L.map((x, k) => `<li><button type="button" class="${x.ok ? 'ok' : 'todo'}" data-go="${x.sec}" style="--i:${k}"><i>${x.ok ? ic('check', 12) : ''}</i><span><b>${x.l}</b><small>${x.hint}</small></span></button></li>`).join('')}</ol>
        <div class="cfg-more"><button type="button" data-go="sec-roles">Fonctions</button><button type="button" data-go="sec-flow">Qui valide quoi</button><button type="button" data-go="sec-mods">Modules</button><button type="button" data-go="sec-look">Apparence</button><button type="button" data-go="sec-sos">Urgence</button><button type="button" data-go="sec-set">Réglages</button></div>
        ${p.id !== PROJECT?.id && !p.archived ? `<button type="button" class="btn block" id="cfg-open">Ouvrir ce projet</button>` : ''}`; };
    drawRail(); setTimeout(() => rail.classList.remove('first'), 900);
    rail.addEventListener('click', async e => {
      if (e.target.closest('#cfg-open')) { save.flush(); await switchProject(p.id); toast('Projet ouvert'); location.hash = '#/'; return; }
      const g = e.target.closest('[data-go]'); if (g) document.getElementById(g.dataset.go)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    });
  }
  for (const k of ['logoId', 'logo2Id']) if (p[k]) { const im = view.querySelector(`[data-lbox="${k}"] img`); if (im) { const u = await db.blobURL(p[k]); if (u) im.src = u; } }
  view.querySelectorAll('[data-img]').forEach(async im => { { const u = await db.blobURL(im.dataset.img); if (u) im.src = u; } });
  view.addEventListener('input', e => {
    const k = e.target.dataset.k;
    if (k) { p[k] = k === 'code' ? e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') : k === 'ramsDays' ? (e.target.value ? Math.min(365, Math.max(1, parseInt(e.target.value, 10) || 90)) : null) : e.target.value; if (PROJECT?.id === p.id) PROJECT[k] = p[k]; save(); drawRail(); }
    const em = e.target.dataset.em;
    if (em) { const [k, f] = em.split(':'); const list = [0, 1, 2].map(n => ({ ...((p.emergency || [])[n] || {}) })); list[+k][f] = e.target.value.trim(); p.emergency = list; if (PROJECT?.id === p.id) PROJECT.emergency = list; save(); }
    const lb = e.target.dataset.lbl;
    if (lb) { p.labels = { ...(p.labels || {}), [lb]: e.target.value.trim() }; if (PROJECT?.id === p.id) PROJECT.labels = p.labels; save(); applyNavAccess(); }
    const pn = e.target.dataset.pn;
    if (pn) { const pl = plans.find(x => x.id === pn); pl.name = e.target.value; db.put('plans', pl); }
  });
  view.addEventListener('change', e => {
    const fa = e.target.dataset.fadd;
    if (fa && e.target.value) { p.flows = { ...(p.flows || {}), [fa]: [...flowIds(fa, p), e.target.value] }; if (PROJECT?.id === p.id) PROJECT.flows = p.flows; save.flush(); render(); return; }
    const pf = e.target.dataset.pflag;
    if (pf) { p[pf] = !e.target.checked; if (PROJECT?.id === p.id) PROJECT[pf] = p[pf]; save.flush(); toast(p[pf] ? 'Assistant IA désactivé sur ce projet' : 'Assistant IA activé sur ce projet'); return; }
    const pm = e.target.dataset.pmod;
    if (pm) { const off = new Set(p.modulesOff || []); e.target.checked ? off.delete(pm) : off.add(pm); p.modulesOff = [...off]; $('#nmods').textContent = `${PROJECT_MODS.length - off.size} / ${PROJECT_MODS.length} actifs`; save.flush(); if (PROJECT?.id === p.id) PROJECT.modulesOff = p.modulesOff; applyNavAccess(); return; }
    const c = e.target.dataset.comp; if (!c) return;
    p.companyIds = e.target.checked ? [...new Set([...(p.companyIds || []), c])] : (p.companyIds || []).filter(x => x !== c);
    $('#ncomp').textContent = p.companyIds.length + ' sélectionnée(s)'; save.flush(); drawRail();
  });
  view.querySelectorAll('[data-lin]').forEach(inp => inp.onchange = async e => {
    const f = e.target.files[0]; if (!f) return; const k = inp.dataset.lin;
    p[k] = await db.putBlob(await compressImage(f, 600, 0.92)); save.flush(); toast('Logo ajouté');
    if (isNew) view.querySelector(`[data-lbox="${k}"]`).innerHTML = `<img alt="" src="${await db.blobURL(p[k])}">`; else render();
  });
  view.querySelectorAll('[data-ldel]').forEach(b => b.onclick = () => { p[b.dataset.ldel] = null; save.flush(); render(); });
  // v4.93 : hiérarchie des fonctions, nouvelle fonction, couleurs du projet
  view.addEventListener('click', async e => {
    const st = e.target.closest('[data-rl]');
    if (st) { const lv = levelsOf(p), k = st.dataset.rl; p.levels = { ...lv, [k]: Math.min(9, Math.max(1, (lv[k] || 1) + +st.dataset.d)) }; if (PROJECT?.id === p.id) PROJECT.levels = p.levels; save.flush(); render(); return; }
    if (e.target.closest('#rl-add')) { p.roles = [...rolesOf(p)]; const id = 'r-' + Math.random().toString(36).slice(2, 8); p.roles.push({ id, name: 'Nouvelle fonction', perms: { ...cloud.JOB_PERMS.other } }); p.levels = { ...levelsOf(p), [id]: 2 };
      await db.put('projects', p); if (PROJECT?.id === p.id) { PROJECT.roles = p.roles; PROJECT.levels = p.levels; } location.hash = `#/project/${p.id}/role/${id}`; return; }
    const fd = e.target.closest('[data-fdel]'), fr = e.target.closest('[data-freset]');
    if (fd || fr) { const [kind, k] = (fd ? fd.dataset.fdel : fr.dataset.freset).split(':'); const ids = fr ? null : flowIds(kind, p).filter((_, n) => n !== +k);
      p.flows = { ...(p.flows || {}) }; if (ids) p.flows[kind] = ids; else delete p.flows[kind]; if (PROJECT?.id === p.id) PROJECT.flows = p.flows; save.flush(); render(); return; }
    const sw = e.target.closest('[data-look]');
    if (sw) { p.look = { ...(p.look || {}), [sw.dataset.look]: sw.dataset.c }; save.flush(); sw.parentElement.querySelectorAll('.sw').forEach(x => { x.classList.toggle('on', x === sw); x.setAttribute('aria-checked', x === sw); });
      if (PROJECT?.id === p.id) { PROJECT.look = p.look; applyLook(); } }
  });
  // v4.91 : lift directors du projet (valident les lifting plans avant le client)
  $('#ld-add')?.addEventListener('click', () => personSheet({ title: 'Lift director du projet', hint: 'Cette personne validera les plans de levage de ce projet avant le client.', only: x => !(p.liftDirectors || []).includes(x.id),
    onPick: id => { if (!id) return; p.liftDirectors = [...new Set([...(p.liftDirectors || []), id])]; save.flush(); if (PROJECT?.id === p.id) PROJECT.liftDirectors = p.liftDirectors; render(); } }));
  view.querySelectorAll('[data-ldx]').forEach(b => b.onclick = () => { p.liftDirectors = (p.liftDirectors || []).filter(x => x !== b.dataset.ldx); save.flush(); if (PROJECT?.id === p.id) PROJECT.liftDirectors = p.liftDirectors; render(); });
  if (isNew) {
    $('#create').onclick = async () => {
      if (!p.name.trim()) return toast('Indiquez le nom du projet');
      p.code ||= p.name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      const tpl = others.find(x => x.id === $('#tpl')?.value);
      if (tpl) for (const k of ['modulesOff', 'companyIds', 'liftDirectors', 'ramsDays', 'aiOff', 'helpEmail', 'client', 'mainCompany']) if (tpl[k] !== undefined && tpl[k] !== null) p[k] = Array.isArray(tpl[k]) ? [...tpl[k]] : tpl[k];
      if (tpl) for (const k of ['logoId', 'logo2Id']) p[k] ||= tpl[k] || null;
      const created = await db.put('projects', p);
      toast('Projet créé'); location.replace('#/project/' + created.id);
    };
    return;
  }
  view.querySelectorAll('[data-prep]').forEach(inp => inp.onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { if (await replacePlanImage(f, plans.find(x => x.id === inp.dataset.prep))) render(); } catch (err) { toast('Import impossible : ' + err.message, 4000); }
  });
  $('#p-in').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { const r = await importPlanFile(f, p.id); if (r?.zoneNames) p.zoneNames = r.zoneNames; render(); } catch (err) { toast('Import impossible : ' + err.message, 4000); } };
  view.addEventListener('click', async e => {
    const d = e.target.closest('[data-pdel]'); if (!d) return;
    if (await confirmBox('Supprimer ce plan ?', 'Les audits restent, mais leurs épingles ne seront plus visibles.')) {
      const pl = await db.get('plans', d.dataset.pdel);
      await db.remove('plans', d.dataset.pdel); if (pl?.blobId) db.deleteBlob(pl.blobId).catch(() => {});
      if (await db.getMeta('lastPlan') === d.dataset.pdel) await db.setMeta('lastPlan', null);
      render();
    }
  });
  $('#p-dossier')?.addEventListener('click', () => projDossier(p).catch(e => toast('Export impossible : ' + (e?.message || e), 5000)));
  const LOGL = { name: 'Nom', code: 'Code', site: 'Site', client: 'Client', helpEmail: 'Contact HSE', companyIds: 'Entreprises', modulesOff: 'Modules', roles: 'Fonctions', removedRoles: 'Fonctions', levels: 'Hiérarchie', flows: 'Qui valide quoi',
    emergency: 'Numéros d’urgence', assembly: 'Point de rassemblement', onCallName: 'Astreinte', onCallPhone: 'Astreinte', look: 'Apparence', labels: 'Noms des modules', liftDirectors: 'Lift directors', archived: 'Archivage', jobs: 'Fonction par projet',
    mainCompany: 'Entreprise générale', aiOff: 'Assistant IA', retainUntil: 'Conservation des données', ramsDays: 'Durée des RAMS', logoId: 'Logo', logo2Id: 'Logo', appName: 'Nom de l’app', appLogoId: 'Logo de l’app', color: 'Couleur' };
  const drawLog = () => {
    const box = $('#p-log'); if (!box) return;
    const log = [...(p.log || [])].reverse().slice(0, 12);
    box.innerHTML = log.length ? `<ol class="cfg-hist">${log.map((h, k) => `<li><span class="grow"><b>${esc([...new Set(h.keys.map(x => LOGL[x] || x))].join(', '))}</b><small>${esc([h.byName || (h.by ? personFull(h.by) : ''), dtFR(h.at)].filter(Boolean).join(' · '))}</small></span>${k === 0 && h.before && Object.keys(h.before).length ? '<button type="button" class="btn small-btn" id="log-undo">Annuler</button>' : ''}</li>`).join('')}</ol>`
      : '<p class="muted small" style="margin:0">Chaque modification de la configuration sera notée ici : qui, quand et quoi.</p>';
    box.querySelector('#log-undo')?.addEventListener('click', async () => {
      const h = p.log[p.log.length - 1]; if (!await confirmBox('Annuler la dernière modification ?', `${[...new Set(h.keys.map(x => LOGL[x] || x))].join(', ')} reviennent comme avant.`, 'Annuler la modification', 'primary')) return;
      for (const [k, v] of Object.entries(h.before)) { const val = v === null ? undefined : JSON.parse(v); if (val === undefined) delete p[k]; else p[k] = val; if (PROJECT?.id === p.id) PROJECT[k] = p[k]; }
      p.log.pop(); snap = snapOf(p); await db.put('projects', p); toast('Modification annulée'); render();
    });
  };
  drawLog();
  if ($('#parch')) $('#parch').onclick = async () => {
    if (!p.archived && p.id === PROJECT?.id && (await allowedProjects()).length < 2) return toast('Créez d’abord un autre projet');
    if (!p.archived) return closeProject(p, () => { save.flush(); render(); });
    p.archived = !p.archived; save.flush(); toast(p.archived ? 'Projet archivé' : 'Projet réactivé');
    if (p.archived && p.id === PROJECT?.id) { await db.setMeta('project', null); await loadProject(); }
    render();
  };
}

// ---------- annuaire des entreprises ----------
let compFilter = '';
async function vCompanies() {
  if (!cloud.isAdmin()) return vNotFound();
  setTop({ title: 'Annuaire des entreprises', sub: `${COMPANY_TYPES.entreprise.plural} et ${COMPANY_TYPES.sub.plural.toLowerCase()}`, back: '#/settings', actions: [{ icon: 'plus', aria: 'Ajouter', onClick: () => newSub() }] });
  const { allSubs } = await maps();
  const projects = await db.all('projects');
  const draw = () => {
    const list = allSubs.filter(s => !compFilter || (s.type || 'entreprise') === compFilter).sort((a, b) => a.name.localeCompare(b.name));
    $('#clist').innerHTML = list.map(s => {
      const inP = projects.filter(p => !p.archived && (p.companyIds || []).includes(s.id)).map(p => p.code || p.name);
      return `<a class="card link comp-row" href="#/sub/${s.id}/edit" style="--c:${esc(s.color)};${s.archived ? 'opacity:.5' : ''}">
        <span class="mono">${esc(abbr(s.name))}</span>
        <span class="grow"><b>${esc(s.name)}</b><span class="muted small">${typeOf(s).label}${inP.length ? ' · ' + esc(inP.join(', ')) : ' · aucun projet'}</span></span>
        ${ic('chevron')}</a>`;
    }).join('') || '<div class="empty">Aucune entreprise</div>';
    view.querySelectorAll('[data-cf]').forEach(b => b.classList.toggle('on', b.dataset.cf === compFilter));
  };
  view.innerHTML = `
    <div class="seg obs-filter" id="c-f"><button data-cf="">Toutes</button><button data-cf="entreprise">${COMPANY_TYPES.entreprise.plural}</button><button data-cf="sub">${COMPANY_TYPES.sub.plural}</button></div>
    <div id="clist"></div>
    <button class="link-btn" id="bulk" style="display:block;margin:10px auto">Import rapide</button>`;
  draw();
  $('#c-f').onclick = e => { const b = e.target.closest('[data-cf]'); if (b) { compFilter = b.dataset.cf; draw(); } };
  $('#bulk').onclick = () => openSheet(`<h3>Import rapide</h3>
    <p class="muted small">Un nom par ligne (copier-coller depuis Excel possible). Elles sont ajoutées au projet en cours.</p>
    <textarea class="in" id="bulk-t" style="min-height:180px" placeholder="Entreprise A&#10;Entreprise B"></textarea>
    <div class="btns"><button class="btn" data-close>Annuler</button><button class="btn primary" id="bulk-go">Importer</button></div>`,
    (el, close) => el.querySelector('#bulk-go').onclick = async () => {
      const existing = await db.all('subs', { includeDeleted: true });
      const lines = el.querySelector('#bulk-t').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const added = [];
      for (const l of lines) {
        const [name, contact = '', phone = ''] = l.split(/\t|;/).map(x => x.trim());
        if (!name || existing.some(e => (e.name || '').toLowerCase() === name.toLowerCase())) continue;
        added.push((await db.put('subs', { name, contact, phone, type: 'entreprise', color: PALETTE[(existing.length + added.length) % PALETTE.length], archived: false })).id);
      }
      if (PROJECT && added.length) { PROJECT.companyIds = [...new Set([...(PROJECT.companyIds || []), ...added])]; await db.put('projects', PROJECT); }
      close(); toast(`${added.length} entreprise(s) ajoutée(s)`); render();
    });
}

// ---------- réglages ----------
const PUSH_READY = true;
/** Accueil : proposer d'activer les notifications tant qu'elles ne le sont pas sur ce téléphone */
async function homePush() {
  const box = $('#home-push'); if (!box || !cloud.enabled || !PUSH_READY) return;
  if (cloud.pushNeedsInstall()) { box.innerHTML = `<div class="card push-cta"><span class="help-ic">${ic('megaphone', 20)}</span><span class="grow"><b>Recevoir les notifications</b><small>Ajoutez d’abord l’app à l’écran d’accueil : Partager → « Sur l’écran d’accueil », puis ouvrez-la depuis son icône.</small></span></div>`; return; }
  const st = await cloud.pushState().catch(() => 'unsupported');
  if (st === 'on' || st === 'unsupported') return;
  box.innerHTML = `<div class="card push-cta"><span class="help-ic">${ic('megaphone', 20)}</span><span class="grow"><b>${st === 'denied' ? 'Notifications bloquées' : 'Activer les notifications'}</b><small>${st === 'denied' ? 'Autorisez-les : Réglages de l’iPhone → Notifications → Atlas.' : 'Incident à valider, permis à approuver, action assignée…'}</small></span>${st === 'denied' ? '' : '<button class="btn primary" id="hp-on">Activer</button>'}</div>`;
  $('#hp-on')?.addEventListener('click', async () => {
    try { await cloud.pushEnable(); toast('Notifications activées sur ce téléphone'); box.innerHTML = ''; }
    catch (err) { toast('Notifications : ' + (err?.message || err), 7000); homePush(); }
  });
}
/** Réglages : notifications sur ce téléphone (Web Push) */
async function pushCard() {
  const box = $('#push-card'); if (!box) return;
  const st = await cloud.pushState().catch(() => 'unsupported');
  const install = cloud.pushNeedsInstall();
  box.innerHTML = install ? `<p style="margin:0"><b>Installez d’abord l’app</b> sur l’écran d’accueil : bouton Partager de Safari → « Sur l’écran d’accueil ». Ouvrez-la ensuite depuis son icône pour activer les notifications.</p>`
    : st === 'unsupported' ? '<p class="muted" style="margin:0">Ce navigateur ne permet pas les notifications.</p>'
    : st === 'denied' ? '<p style="margin:0">Notifications bloquées. Autorisez-les dans les réglages du téléphone (Notifications → Atlas).</p>'
    : `<div class="push-head"><span class="push-ic ${st === 'on' ? 'on' : ''}">${ic('bell', 22)}</span><span class="grow"><b>${st === 'on' ? 'Activées sur ce téléphone' : 'Désactivées'}</b><small>${st === 'on' ? 'Vous êtes prévenu même app fermée' : 'Soyez prévenu quand on a besoin de vous'}</small></span>
      <button class="btn ${st === 'on' ? 'ghost-sm' : 'primary'}" id="push-tg">${st === 'on' ? 'Couper' : 'Activer'}</button></div>`;
  if (st === 'on') {
    const pr = await cloud.pushPrefs().catch(() => ({})) || {};
    const C = [['inc', 'siren', '#C62828', 'Incidents graves', 'Majeurs et sérieux, enquêtes'], ['perm', 'permit', '#B45309', 'Permis et RAMS', 'À approuver, approuvés, refusés'], ['act', 'check', '#2E7D32', 'Actions', 'Assignées, à vérifier, refusées'], ['late', 'clock', '#0B2D5B', 'Rappel du matin', 'Levages du jour à 7h, mes actions en retard à 7h30'], ['ev', 'megaphone', '#6A1B9A', 'Invitations', 'Formations et réunions'], ['cert', 'shield', '#0B7285', 'Mes certificats', 'Avant qu’ils n’expirent'],
      ...(cloud.isAdmin() ? [['eq', 'extinguisher', '#AD1457', 'Contrôles d’équipement', 'Le jour J et 7 jours avant'], ['doc', 'file', '#6D4C41', 'Documents d’entreprise', '30 j, 7 j et le jour de l’expiration']] : []), ['met', 'chart', '#0B7285', 'Indicateurs HSE', 'À valider ou renvoyées']];
    box.insertAdjacentHTML('beforeend', `<div class="push-prefs"><p class="push-sub">Ce que je reçois</p>${C.map(([k, icn, c, t, sub]) => `<label class="pp-row"><span class="help-ic" style="--mc:${c}">${ic(icn, 18)}</span><span class="grow"><b>${t}</b><small>${sub}</small></span><input type="checkbox" class="switch" data-pp="${k}" ${pr[k] === false ? '' : 'checked'} aria-label="${esc(t)}"></label>`).join('')}</div>`);
    box.querySelectorAll('[data-pp]').forEach(c => c.onchange = async () => { pr[c.dataset.pp] = c.checked; try { await cloud.setPushPrefs(pr); toast('Choix enregistré'); } catch (err) { toast('Enregistrement impossible : ' + (err?.message || err)); } });
  }
  $('#push-tg')?.addEventListener('click', async () => {
    try { st === 'on' ? await cloud.pushDisable() : await cloud.pushEnable(); toast(st === 'on' ? 'Notifications désactivées' : 'Notifications activées'); }
    catch (err) { toast('Notifications : ' + (err?.message || err), 7000); }
    pushCard();
  });
}
const PW_RULE = '10 caractères minimum, avec majuscule, minuscule et chiffre.';
const strongPw = (p, simple = false) => simple ? p.length >= 8 && /\d/.test(p) && /\D/.test(p) && !/^(.)\1+$/.test(p) : p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);
/** v5.17 : compte sans e-mail (ouvrier) → mot de passe plus simple, compensé par le code à 4 chiffres et la limite d'essais */
const PW_SIMPLE = '8 caractères minimum, avec au moins un chiffre et une lettre.';
const isSimpleAcc = (mail = cloud.profile?.email) => String(mail || '').endsWith(cloud.NO_MAIL) && cloud.profile?.role !== 'admin';
/** v5.5 : met en forme les Réglages — carte profil, rubriques dans un ordre logique, sommaire à gauche sur PC */
function settingsLayout() {
  // v5.14 : trois groupes fixes. Pour moi (colonne 1), Pour le chantier (colonne 2, admins), puis légal et zone sensible en bas
  const ORDER = [['Mon compte', 'compte', 'me', 'A'], ['Préférences', 'pref', 'gear', 'A'], ['Notifications', 'notif', 'megaphone', 'A'],
    ['Administration', 'admin', 'shield', 'B'], ['Apparence de l’app', 'look', 'edit', 'B'], ['Audits PRT', 'prt', 'clipboard', 'B'], ['Données et sauvegarde', 'data', 'download', 'B'], ['Aide', 'help', 'lifebuoy', 'A'],
    ['Informations légales', 'legal', 'book', 'C'], ['Zone sensible', 'danger', 'trash', 'C']];
  const kids = [...view.children], secs = []; let cur = null; const before = [], after = [];
  for (const el of kids) {
    if (el.classList.contains('section-head')) { cur = { title: el.querySelector('span')?.textContent.trim() || '', els: [el] }; secs.push(cur); }
    else if (el.classList.contains('set-foot')) { after.push(el); cur = null; }
    else if (cur) cur.els.push(el); else (secs.length ? after : before).push(el);
  }
  if (!secs.length) return;
  const rank = t => { const k = ORDER.findIndex(o => o[0] === t); return k < 0 ? 50 : k; };
  secs.sort((a, b) => rank(a.title) - rank(b.title));
  const nm = cloud.enabled ? cloud.myName() : '', mail = cloud.enabled ? cloud.shownId(cloud.profile?.email || '') : '';
  const role = !cloud.enabled ? 'Données sur cet appareil' : cloud.isOwner() ? 'Créateur de l’app' : cloud.isAdmin() ? 'Administrateur' : (jobName(cloud.profile?.job) || 'Compte');
  const wrap = document.createElement('div'); wrap.className = 'set-wrap';
  const rail = document.createElement('nav'); rail.className = 'set-rail'; rail.setAttribute('aria-label', 'Rubriques des réglages');
  const body = document.createElement('div'); body.className = 'set-body';
  const me = document.createElement('div'); me.className = 'set-me card';
  me.innerHTML = `<span class="sm-av">${nm ? esc(initialsOf(nm)) : ic('me', 26)}</span>
      <span class="sm-t"><b>${esc(nm || 'Mon compte')}</b><small>${esc([role, mail && mail !== nm ? mail : ''].filter(Boolean).join(' · '))}</small></span>
      <span class="sm-tags">${PROJECT ? `<span class="sm-tag">${esc(PROJECT.name)}</span>` : ''}<span class="sm-tag soft">Version ${APP_VERSION}</span></span>`;
  // v5.6 : une seule carte de profil (l'ancienne carte du compte faisait doublon) ; le bouton de synchronisation y est repris
  before.forEach(el => { if (el.classList.contains('member')) { const sp = el.querySelector('#sync-now'); if (sp) me.querySelector('.sm-tags').append(sp); el.remove(); } else body.append(el); });
  // v5.14 : sur PC, une rubrique à la fois (comme les réglages d'un logiciel pro) ; sur téléphone, tout se lit en défilant
  const PAGES = [['compte', 'Mon compte', ['compte'], 'Mot de passe, double authentification et session.', 'me', 'Personnel'],
    ['pref', 'Préférences', ['pref', 'notif'], 'Langue, affichage, taille du texte et notifications de cet appareil.', 'gear', 'Personnel'],
    ['admin', 'Administration', ['admin'], 'Chantiers, entreprises, équipe et accès.', 'shield', 'Chantier'],
    ['look', 'Apparence', ['look'], 'Nom et logo de l’app, visibles par toute l’équipe.', 'edit', 'Chantier'],
    ['prt', 'Audits PRT', ['prt'], 'Barème de notation et export des audits.', 'clipboard', 'Chantier'],
    ['data', 'Données', ['data', 'danger'], 'Sauvegardes et effacement des données.', 'download', 'Chantier'],
    ['help', 'Aide et informations', ['help', 'legal'], 'Guide de démarrage, confidentialité et mentions légales.', 'lifebuoy', 'Autres']];
  const list = document.createElement('div'); list.className = 'set-secs';
  const pageOf = {}, boxes = {};
  for (const sec of secs) {
    const o = ORDER.find(x => x[0] === sec.title), k = o?.[1] || 'x' + rank(sec.title);
    const box = document.createElement('section'); box.className = 'set-sec' + (k === 'danger' ? ' is-danger' : ''); box.id = 'set-' + k;
    sec.els.forEach(el => box.append(el)); list.append(box); boxes[k] = box;
  }
  const pages = PAGES.filter(pg => pg[2].some(k => boxes[k]));
  // rubriques inconnues : rangées avec l'administration
  for (const k of Object.keys(boxes)) if (!PAGES.some(pg => pg[2].includes(k))) (pages.find(pg => pg[0] === 'admin') || pages[0])[2].push(k);
  pages.forEach(pg => pg[2].forEach(k => { pageOf[k] = pg[0]; }));
  body.append(list); after.forEach(el => body.append(el));
  let lastG = '';
  for (const pg of pages) {
    if (pg[5] !== lastG) { const h = document.createElement('span'); h.className = 'set-rail-g'; h.textContent = pg[5]; rail.append(h); lastG = pg[5]; }
    const b = document.createElement('button'); b.type = 'button'; b.dataset.page = pg[0]; if (pg[0] === 'data' && boxes.danger) b.classList.add('has-danger');
    b.innerHTML = `${ic(pg[4], 18)}<span>${esc(pg[1])}</span>`; rail.append(b);
  }
  wrap.append(body); view.append(me, wrap); view.classList.add('v-settings');
  // v5.14 : une seule colonne lisible, titres de rubrique clairs, sans sommaire (inspiré des réglages simples et pros)
  view.classList.add('set-linear');
}
async function vSettings() {
  setTimeout(pushCard, 200);
  setTop({ title: 'Réglages', back: '#/' });
  setTimeout(pushCard, 0);
  const st = await getSettings();
  let est = '';
  try { const e = await navigator.storage?.estimate?.(); if (e) est = `${(e.usage / 1048576).toFixed(1)} Mo utilisés`; } catch { /* ignore */ }
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  view.innerHTML = `
    ${cloud.enabled ? `<div class="card row member">
      <span class="avatar">${esc((cloud.myName() || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>
      <div class="grow"><b>${esc(cloud.myName())}</b> ${cloud.isAdmin() ? '<span class="chip role">Admin</span>' : '<span class="chip role insp">Inspecteur</span>'}
        <div class="muted small ellip">${esc(cloud.profile?.email || '')}</div></div><button class="sync-pill" id="sync-now" hidden></button></div>
` : ''}
    <div class="section-head"><span>Préférences</span></div>
    <div class="card set-prefs">
      ${cloud.enabled ? '' : `<label class="f" style="margin-top:0">Inspecteur par défaut</label><input class="in" data-s="inspector" list="hse-list" value="${esc(st.inspector)}" autocomplete="off">`}
      <label class="f" style="margin-top:0">Langue</label><select class="in" id="ui-lang" data-noi18n>${LANGS.map(([v, l]) => `<option value="${v}" ${langPref() === v ? 'selected' : ''}>${v === 'auto' ? ({ fr: 'Automatique (langue du téléphone)', nl: 'Automatisch (taal van de telefoon)', pt: 'Automático (língua do telemóvel)', pl: 'Automatycznie (język telefonu)', ro: 'Automat (limba telefonului)', tr: 'Otomatik (telefon dili)', es: 'Automático (idioma del móvil)', it: 'Automatico (lingua del telefono)', uk: 'Автоматично (мова телефону)', bg: 'Автоматично (езикът на телефона)', ar: 'تلقائي (لغة الهاتف)' }[lang()] || 'Automatic (phone language)') : l}</option>`).join('')}</select>
      <label class="f">Affichage</label><div class="seg" id="theme">${[['auto', 'Auto'], ['light', 'Clair'], ['dark', 'Sombre']].map(([v, l]) => `<button data-val="${v}" class="${(st.theme || 'auto') === v ? 'on' : ''}" aria-pressed="${(st.theme || 'auto') === v}">${l}</button>`).join('')}</div>
      <label class="f set-ts-l">Taille du texte</label><div class="seg set-ts" id="tsize">${[['1', 'Normale'], ['1.15', 'Grande'], ['1.3', 'Très grande']].map(([v, l]) => `<button data-val="${v}" class="${textSize() === v ? 'on' : ''}" aria-pressed="${textSize() === v}">${l}</button>`).join('')}</div>
      <label class="row check-line perm-row" style="margin-top:12px"><span class="grow"><b>Joindre les photos aux actions envoyées</b><small>« Envoyer à l’entreprise » : décochez si le client interdit de diffuser les photos du site</small></span>
        <input type="checkbox" class="switch" id="share-ph" ${st.sharePhotos === false ? '' : 'checked'}></label>
    </div>
    ${cloud.enabled && PUSH_READY ? `<div class="section-head"><span>Notifications</span></div><div class="card set-push"><span class="set-ic">${ic('bell', 20)}</span><div class="grow" id="push-card"><span class="muted small">Vérification…</span></div></div>` : ''}
    ${cloud.isAdmin() ? `<div class="section-head"><span>Apparence de l’app</span></div>
    <div class="card brand-card">
      <div class="logo-box brand-logo" id="b-logo"><img alt="" src="${esc(BRAND.logo)}"></div>
      <div class="grow">
        <label class="f" style="margin-top:0">Nom de l’app</label><input class="in" id="b-name" value="${esc(BRAND.name)}" maxlength="24" autocomplete="off">
        <div class="row" style="gap:6px;margin-top:8px"><label class="btn grow small-btn">${ic('upload', 18)} Changer le logo<input type="file" accept="image/*" class="hidden-input" id="b-in"></label>
          ${BRAND.logoId ? `<button class="btn small-btn" id="b-reset">Logo d’origine</button>` : ''}</div>
      </div>
      <p class="muted small" style="margin:8px 0 0;flex-basis:100%">Visible par toute l’équipe. L’icône de l’écran d’accueil se met à jour quand on réinstalle l’app.</p>
    </div>
    <div class="section-head"><span>Administration</span></div>
    <div class="menu-list set-list">

      <a href="#/studio">${ic('shield')}<span class="grow"><b>${cloud.isOwner() ? 'Espace créateur' : 'Configuration des chantiers'}</b><small>Projets, équipes, modules et règles de validation</small></span>${ic('chevron')}</a>
      <a href="#/companies">${ic('building')}<span class="grow"><b>Annuaire des entreprises</b><small>Sous-traitants et prestataires</small></span>${ic('chevron')}</a>
      ${cloud.enabled ? `<a href="#/team">${ic('list')}<span class="grow"><b>Équipe et accès</b><small>Invitations, droits, projets autorisés</small></span>${ic('chevron')}</a>` : ''}
      <a href="#" id="set-viewas">${ic('eye')}<span class="grow"><b>Voir l’app comme…</b><small>Conducteur, magasinier, HSE, sous-traitant : aperçu de leur écran</small></span>${ic('chevron')}</a>
    </div>` : ''}
    <div class="section-head"><span>Aide</span></div>
    <div class="menu-list set-list">
      <button type="button" id="guide">${ic('lifebuoy')}<span class="grow"><b>Guide de démarrage</b><small>Les 4 onglets de l’app en 30 secondes</small></span>${ic('chevron')}</button>
    </div>
    <div class="section-head"><span>Audits PRT</span></div>
    <div class="menu-list set-list">
      <button type="button" id="scale">${ic('list')}<span class="grow"><b>Barème de notation</b><small>Notes et couleurs du PRT</small></span>${ic('chevron')}</button>
      ${cloud.can('export') ? `<button type="button" id="x-all">${ic('download')}<span class="grow"><b>Exporter tous les audits</b><small>Excel au format PRT · projet ${esc(PROJECT?.name || '')}</small></span>${ic('chevron')}</button>` : ''}
    </div>
    <div class="section-head"><span>Données et sauvegarde</span></div>
    <div class="menu-list set-list">
      ${cloud.enabled && cloud.isAdmin() ? `<button type="button" id="bk-srv">${ic('download')}<span class="grow"><b>Sauvegarde complète du serveur</b><small>Toutes les fiches, les comptes et les photos · à ranger sur OneDrive ou SharePoint, une fois par semaine</small></span>${ic('chevron')}</button>` : ''}
      <button type="button" id="bk">${ic('download')}<span class="grow"><b>${cloud.enabled ? 'Sauvegarde de cet appareil' : 'Sauvegarde complète'}</b><small>Fichier JSON des données de cet appareil</small></span>${ic('chevron')}</button>
      ${cloud.enabled ? '' : `<label>${ic('upload')}<span class="grow"><b>Restaurer une sauvegarde</b><small>Remplace les données de cet appareil</small></span>${ic('chevron')}<input type="file" accept="application/json,.json" class="hidden-input" id="rs"></label>`}
    </div>
    <div class="section-head"><span>Informations légales</span></div>
    <div class="menu-list set-list">
      <a href="#/privacy?s=data">${ic('shield')}<span class="grow"><b>Confidentialité</b><small>Vos données et vos droits</small></span>${ic('chevron')}</a>
      <a href="#/privacy?s=legal">${ic('building')}<span class="grow"><b>Mentions légales</b><small>Éditeur et hébergement</small></span>${ic('chevron')}</a>
      <a href="#/privacy?s=terms">${ic('clipboard')}<span class="grow"><b>Conditions d’utilisation</b><small>Les règles d’usage de l’app</small></span>${ic('chevron')}</a>
      <a href="#/privacy?s=lic">${ic('book')}<span class="grow"><b>Licences open source</b><small>Bibliothèques utilisées</small></span>${ic('chevron')}</a>
    </div>
    ${cloud.enabled ? `<div class="section-head"><span>Mon compte</span></div>
    <div class="menu-list set-list">
      <button type="button" id="pw">${ic('lock')}<span class="grow"><b>Changer mon mot de passe</b></span>${ic('chevron')}</button>
      <button type="button" id="mfa">${ic('shield')}<span class="grow"><b>Double authentification</b><small>${cloud.mfaOn() ? 'Activée · code demandé à chaque nouvelle connexion' : isDesktop() ? 'Obligatoire sur ordinateur' : 'Désactivée · recommandée'}</small></span>${cloud.mfaOn() ? '<span class="set-on">Activée</span>' : ic('chevron')}</button>
      <button type="button" id="lockset" hidden>${ic('lock')}<span class="grow"><b>Verrouiller avec Face ID</b><small>${lockCfg()?.id ? 'Activé · demandé à l’ouverture et après 5 min' : 'Face ID ou empreinte à chaque ouverture de l’app'}</small></span><span class="set-on">${lockCfg()?.id ? 'Activé' : ''}</span></button>
      ${isDesktop() ? '' : `<button type="button" id="pinset">${ic('lock')}<span class="grow"><b>Code à 4 chiffres</b><small>${lockCfg()?.pin ? 'Activé · ouvre l’app, aussi si Face ID ne marche pas' : 'Pour rouvrir l’app sans retaper le mot de passe'}</small></span>${lockCfg()?.pin ? '<span class="set-on">Activé</span>' : ic('chevron')}</button>`}
      <button type="button" id="logout" class="is-danger">${ic('logout')}<span class="grow"><b>Se déconnecter</b></span></button>
    </div>` : ''}
    <div class="section-head"><span>Zone sensible</span></div>
    <div class="menu-list set-list">
      <button type="button" id="reset" class="is-danger">${ic('trash')}<span class="grow"><b>Effacer tous les audits</b><small>Action définitive, demande une confirmation</small></span></button>
    </div>
    <p class="muted small set-foot">${cloud.enabled ? 'Données envoyées automatiquement au serveur HSE' : 'Données stockées uniquement sur cet appareil'}${est ? ' · ' + est : ''}${cloud.enabled ? '' : ` · stockage ${persisted ? 'persistant' : 'non garanti — faites des sauvegardes régulières'}`}.<br>
    Version ${APP_VERSION} · fonctionne hors ligne.</p>
    ${'serviceWorker' in navigator ? `<button type="button" class="btn ghost set-upd" id="upd">${ic('undo', 16)} Vérifier les mises à jour</button>` : ''}`;
  drawSync();
  $('#sync-now')?.addEventListener('click', () => cloud.sync());
  $('#upd')?.addEventListener('click', async e => { const b = e.currentTarget; b.disabled = true; b.lastChild.textContent = ' Recherche…'; const r = await checkForUpdate(); if (r !== 'apply') { b.disabled = false; b.lastChild.textContent = ' Vérifier les mises à jour'; toast(r === 'ok' ? `L’app est à jour · version ${APP_VERSION}` : 'Pas de réseau : réessayez plus tard', 3500); } });
  $('#pw')?.addEventListener('click', () => passwordSheet());
  $('#mfa')?.addEventListener('click', async () => {
    if (!cloud.mfaOn()) return showMfaSetup({ done: () => render() });
    if (isDesktop()) return ask('Double authentification', 'Sur ordinateur, elle est obligatoire et ne peut pas être désactivée.');
    if (!await confirmBox('Désactiver la double authentification ?', 'Votre compte ne sera plus protégé par le code à 6 chiffres.', 'Désactiver')) return;
    try { await cloud.mfaDisable(); toast('Double authentification désactivée'); render(); } catch (e) { toast(e.message, 5000); }
  });
  if (!isDesktop()) lockAvailable().then(ok => { const b = $('#lockset'); if (!b || !ok) return; b.hidden = false;
    b.onclick = async () => {
      if (lockCfg()?.id) { if (await confirmBox('Retirer le verrou Face ID ?', lockCfg()?.pin ? 'L’app s’ouvrira avec le code à 4 chiffres.' : 'L’app s’ouvrira sans Face ID sur ce téléphone.', 'Retirer')) { lockSave({ ...lockCfg(), id: null }); toast('Face ID retiré'); render(); } return; }
      try { await lockEnable(); toast('Verrou Face ID activé'); render(); } catch { toast('Face ID n’a pas pu être activé sur ce téléphone', 5000); }
    }; });
  $('#pinset')?.addEventListener('click', async () => {
    if (lockCfg()?.pin) {
      const k = await ask('Code à 4 chiffres', '', [{ label: 'Changer le code', value: 'change' }, { label: 'Retirer le code', value: 'off', cls: 'danger' }, { label: 'Annuler', value: null }]); if (!k) return;
      if (k === 'off') { lockSave({ ...lockCfg(), pin: null }); toast('Code retiré'); return render(); }
    }
    if (await pinSetup()) { toast('Code à 4 chiffres activé'); render(); }
  });
  $('#logout')?.addEventListener('click', async () => {
    if (!await confirmBox('Se déconnecter ?', 'Les données de ce téléphone seront effacées après envoi au serveur.', 'Se déconnecter')) return;
    try { await cloud.signOut(); location.hash = '#/'; location.reload(); } catch (e) { toast(e.message, 5000); }
  });
  const save = debounce(() => saveSettings(st), 300);
  onCleanup(() => save.flush());
  view.addEventListener('input', e => { const k = e.target.dataset.s; if (k) { st[k] = e.target.value; save(); } });
  $('#share-ph').onchange = e => { st.sharePhotos = e.target.checked; save.flush(); toast(e.target.checked ? 'Les photos seront jointes' : 'Seul le texte sera envoyé'); };
  $('#ui-lang').onchange = e => { setLangPref(e.target.value); location.reload(); };
  $('#tsize').onclick = e => { const b = e.target.closest('[data-val]'); if (!b) return; try { localStorage.setItem('atlas-text', b.dataset.val); } catch { /* stockage refusé */ } applyTextSize(); render(); };
  $('#theme').onclick = e => { const b = e.target.closest('[data-val]'); if (!b) return; st.theme = b.dataset.val; save.flush(); applyTheme(st.theme); render(); };
  $('#scale').onclick = showScale;
  $('#reset').onclick = async () => {
    const insps = await pAll('inspections');
    if (!insps.length) return toast('Aucun audit à effacer');
    if (!await confirmBox(`Effacer les ${insps.length} audit${insps.length > 1 ? 's' : ''} ?`, 'Tous les audits, actions et photos de ce téléphone seront supprimés. Les entreprises, projets et plans sont conservés.', 'Tout effacer')) return;
    if (!await confirmBox('Vraiment tout effacer ?', 'Cette opération est définitive.', 'Oui, tout effacer')) return;
    for (const i of insps) await deleteInspection(i.id);
    for (const a of await pAll('actions')) await db.remove('actions', a.id);
    toast('Tous les audits ont été effacés'); location.hash = '#/';
  };
  if ($('#x-bi')) $('#x-bi').onclick = () => exportPowerBI().catch(e => toast('Erreur export : ' + e.message, 4000));
  if ($('#x-all')) $('#x-all').onclick = async () => { const all = (await pAll('inspections')).sort((a, b) => a.date.localeCompare(b.date)); if (!all.length) return toast('Aucune inspection'); exportSheet(all, { allActions: true }); };
  // apparence : nom et logo appliqués à tous les projets (donc à toute l'équipe en mode équipe)
  const setBrand = async (patch) => {
    for (const pr of await db.all('projects')) { Object.assign(pr, patch); await db.put('projects', pr); }
    BRAND.applied = false; await loadProject(); await applyBrand();
  };
  $('#b-name')?.addEventListener('change', async e => { await setBrand({ appName: e.target.value.trim() || 'Atlas' }); toast('Nom de l’app enregistré'); });
  $('#b-in')?.addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    const id = await db.putBlob(await compressImage(f, 512, 0.92)); await setBrand({ appLogoId: id }); toast('Logo enregistré'); render();
  });
  $('#b-reset')?.addEventListener('click', async () => { await setBrand({ appLogoId: null }); toast('Logo d’origine'); render(); });
  $('#bk').onclick = backupNow;
  $('#bk-srv')?.addEventListener('click', serverBackupNow);
  if ($('#rs')) $('#rs').onchange = e => restoreFile(e.target.files[0]);
  $('#guide')?.addEventListener('click', guideSheet);
  settingsLayout();
}
/** Restaure une sauvegarde ou un kit de démarrage (.json) */
async function restoreFile(f, kit = false) {
  if (!f) return;
  if (!await confirmBox(kit ? 'Importer ce kit de démarrage ?' : 'Restaurer cette sauvegarde ?', kit ? 'Le projet, le plan et les entreprises du kit seront chargés dans l’app.' : 'Toutes les données actuelles de l’app seront <b>remplacées</b>.', kit ? 'Importer' : 'Remplacer mes données')) return;
  try { await db.importAll(JSON.parse(await f.text())); toast(kit ? 'Kit importé' : 'Restauration terminée'); location.hash = '#/'; render(); }
  catch (err) { toast('Fichier non reconnu : ' + err.message, 4000); }
}

// ---------- équipe et accès (admin) ----------
const PERM_HINTS = {
  incident: 'Déclarer un incident depuis le chantier',
  permit: 'Faire les demandes de permis et de RAMS',
  event: 'Toolbox, briefings, formations avec les présences',
  registers: 'Ajouter et contrôler les équipements, les produits dangereux',
  audit: 'Lancer des audits et noter les critères',
  details: 'Rouvrir ses audits passés (sinon : uniquement ses chiffres)',
  export: 'Générer les rapports PDF et Excel',
  actions: 'Créer, déplacer et clôturer les actions',
  team: 'Date, zone, entreprise et score des audits des autres — sans le détail ni les photos',
  teamActions: 'Sur l’entreprise qu’il audite : les actions encore ouvertes relevées par les autres',
};
const permSummary = p => {
  if (p.role === 'admin') return p.owner ? 'Créateur · gère toute l’app' : 'Admin de chantier · accès complet';
  const parts = ACC_MODS.map(m => { const v = accLv(p.perms, m.k); return v === 'false' ? '' : `${m.l.split(' ')[0]} ${v === 'view' ? '(voir)' : v === 'all' ? '(tout)' : ''}`.trim(); }).filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Aucun module';
};
const projSummary = (ids, projects) => !ids || !ids.length ? 'Tous les projets' : ids.map(id => projects.find(p => p.id === id)?.name || '?').join(', ');
const inviteLink = (email, name, code) => `${location.origin}${location.pathname}#/join?e=${encodeURIComponent(email)}&n=${encodeURIComponent(name || '')}${code ? '&c=' + encodeURIComponent(code) : ''}`;
async function shareInvite(email, name, code) {
  // le code d'invitation protège le compte : sans lui, personne d'autre ne peut créer le compte à cette adresse
  if (!code) code = (await cloud.inviteCode(email).catch(() => null)) || '';
  const link = inviteLink(email, name, code), noMail = email.endsWith(cloud.NO_MAIL), idTxt = cloud.shownId(email);
  if (noMail) {
    const qr = await qrCanvas(link, 640).catch(() => null);
    openSheet(`<h3>Accès de ${esc(name || idTxt)}</h3>
      <p class="muted">Faites scanner ce QR code avec l’appareil photo de son téléphone. Son compte se crée avec les bonnes informations : il choisit seulement son mot de passe.</p>
      <div class="inv-qr" id="inv-qr"></div>
      <div class="card inv-id"><p><span class="muted small">Identifiant</span><b>${esc(idTxt)}</b></p>${code ? `<p><span class="muted small">Code d’invitation</span><b>${esc(code)}</b></p>` : ''}</div>
      <p class="muted small">À noter pour la personne : elle se connectera ensuite avec cet identifiant. Le QR code ne sert qu’une fois.</p>
      <div style="display:grid;gap:10px;margin-top:12px">${navigator.share ? `<button class="btn block" data-s>${ic('share')} Envoyer le lien à la place</button>` : ''}<button class="btn primary block" data-close>Terminé</button></div>`, (el, close) => {
      if (qr) { qr.setAttribute('role', 'img'); qr.setAttribute('aria-label', 'QR code d’accès'); el.querySelector('#inv-qr').append(qr); }
      el.querySelector('[data-s]')?.addEventListener('click', async () => { try { await navigator.share({ title: 'Accès ' + BRAND.name, text: `Ton accès à ${BRAND.name} : ${link}\nIdentifiant : ${idTxt}` }); close(); } catch { /* annulé */ } });
    });
    return;
  }
  const text = `Bonjour${name ? ' ' + name.split(' ')[0] : ''}, voici ton accès à l’application ${BRAND.name} : ${link}\n1. Ouvre le lien dans Safari\n2. « Créer mon compte » avec ${email}${code ? ` (code d’invitation : ${code})` : ''}\n3. Partager → « Sur l’écran d’accueil »\n4. Ouvre l’app depuis l’écran d’accueil → « Se connecter » (même email et mot de passe)\nCe lien est personnel : ne le transfère pas.`;
  openSheet(`<h3>Invitation prête</h3>
    <p class="muted">Envoyez ce lien à <b>${esc(name || email)}</b> uniquement : il contient son code d’invitation personnel${code ? ` (<b>${esc(code)}</b>)` : ''}.</p>
    <div class="invite-link">${esc(link)}</div>
    <div style="display:grid;gap:10px;margin-top:12px">
      ${navigator.share ? `<button class="btn primary block" data-s>${ic('share')} Envoyer (WhatsApp, mail, Teams…)</button>` : ''}
      <button class="btn block" data-c>Copier le message</button>
      <button class="btn block" data-close>Fermer</button></div>`,
  (el, close) => {
    el.querySelector('[data-s]')?.addEventListener('click', async () => { try { await navigator.share({ title: 'Accès ' + BRAND.name, text }); close(); } catch { /* annulé */ } });
    el.querySelector('[data-c]').onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Message copié'); } catch { toast('Copie impossible'); } };
  });
}
function passwordSheet() {
  openSheet(`<h3>Changer mon mot de passe</h3>
    <form id="pwf"><label class="f" for="pw1">Nouveau mot de passe</label><input class="in" id="pw1" type="password" autocomplete="new-password" minlength="10" required>
    <label class="f" for="pw2">Confirmer</label><input class="in" id="pw2" type="password" autocomplete="new-password" minlength="10" required>
    <p class="login-err" id="pwe"></p>
    <div style="display:grid;gap:10px"><button class="btn primary block">Enregistrer</button><button type="button" class="btn block" data-close>Annuler</button></div></form>`, (el, close) => {
    el.querySelector('#pwf').onsubmit = async e => {
      e.preventDefault();
      const a = el.querySelector('#pw1').value, b = el.querySelector('#pw2').value, err = el.querySelector('#pwe');
      if (!strongPw(a, isSimpleAcc())) { err.textContent = isSimpleAcc() ? PW_SIMPLE : PW_RULE; return; }
      if (a !== b) { err.textContent = 'Les deux mots de passe sont différents.'; return; }
      if (!navigator.onLine) { err.textContent = 'Connexion internet nécessaire.'; return; }
      try { await cloud.changePassword(a); close(); toast('Mot de passe changé'); } catch (x) { err.textContent = x.message; }
    };
  });
}
/** Fonction et entreprise : servent à choisir qui traite, vérifie ou approuve (actions, permis…) */
function jobForm(state, companies = []) {
  return `<label class="f" for="a-job" style="margin-top:0">Fonction</label>
    <select class="in" id="a-job"><option value="">— Choisir —</option>${Object.entries(jobsMap()).map(([k, l]) => `<option value="${esc(k)}" ${state.job === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
    <label class="f" for="a-comp">Entreprise</label>
    <input class="in" id="a-comp" list="comp-list" value="${esc(state.company || '')}" placeholder="ex. entreprise générale, client, sous-traitant…" autocomplete="off">
    <datalist id="comp-list">${[...new Set(companies.filter(Boolean))].sort(natural).map(c => `<option value="${esc(c)}">`).join('')}</datalist>`;
}
function bindJobForm(state, onChange) {
  $('#a-job').onchange = e => {
    state.job = e.target.value;
    const pre = jobPerms(state.job);
    if (pre) { state.perms = { ...state.perms, ...pre }; redrawAccessMatrix(state); toast('Droits proposés pour cette fonction'); }
    onChange();
  };
  $('#a-comp').oninput = e => { state.company = e.target.value; onChange(); };
}
async function companyNames() {
  const [{ allSubs }, dir] = await Promise.all([maps(), cloud.directory().catch(() => ({}))]);
  return [mainCo(), ...allSubs.map(x => x.name), ...Object.values(dir).map(p => p.company)];
}
// ---- v4.49 : droits par module (Aucun · Voir · Créer · Tout) + modèles + aperçu ----
const ACC_MODS = [
  { k: 'obs', l: 'Observations', icon: 'eye', c: '#1565C0' },
  { k: 'audit', l: 'Audits PRT', icon: 'clipboard', c: '#0B2D5B' },
  { k: 'actions', l: 'Actions', icon: 'check', c: '#2E7D32' },
  { k: 'incident', l: 'Incidents', icon: 'siren', c: '#C62828' },
  { k: 'permit', l: 'Permis et RAMS', icon: 'permit', c: '#B45309' },
  { k: 'event', l: 'Communication', icon: 'megaphone', c: '#6A1B9A', shared: true },
  { k: 'registers', l: 'Équipements et produits dangereux', icon: 'extinguisher', c: '#AD1457', shared: true },
  { k: 'subs', l: 'Sous-traitants', icon: 'users', c: '#00695C', vis: true },
  { k: 'metrics', l: 'Indicateurs HSE', icon: 'clock', c: '#0B7285', vis: true },
  { k: 'stats', l: 'Pilotage', icon: 'chart', c: '#37474F', vis: true },
  { k: 'kb', l: 'Base documentaire', icon: 'book', c: '#6A1B9A', vis: true },
];
const ACC_VIS = [['false', 'Aucun'], ['true', 'Voir']];
const ACC_LV = [['false', 'Aucun'], ['view', 'Voir'], ['true', 'Créer'], ['all', 'Tout']];
const ACC_OPTS = [['store', 'Magasinier : gère le stock et attribue le matériel'], ['eqEhs', 'Valide la mise en service des équipements (feux verts 1 et 3)'], ['export', 'Générer les rapports PDF et Excel'], ['details', 'Voir le détail et les photos de ses audits'], ['team', 'Aperçu des audits des autres (score, date, zone)'], ['teamActions', 'Actions ouvertes des autres sur ses entreprises']];
const accLv = (perms, k) => { const v = perms?.[k]; return v === false ? 'false' : v === 'view' ? 'view' : v === 'all' ? 'all' : 'true'; };
const accVal = v => v === 'false' ? false : v === 'true' ? true : v;
function accessPreview(perms) {
  const lines = ACC_MODS.map(m => { const v = accLv(perms, m.k);
    const t = v === 'false' ? null : m.vis ? 'consulte' : m.shared ? (v === 'view' ? 'consulte' : 'consulte et met à jour') : { view: 'voit tout, sans rien créer', true: 'crée et suit les siens', all: 'crée et voit tout le chantier' }[v];
    return t ? `<li><b>${esc(m.l)}</b> : ${t}</li>` : ''; }).join('');
  const no = ACC_MODS.filter(m => accLv(perms, m.k) === 'false').map(m => m.l);
  const opt = ACC_OPTS.filter(([k]) => cloud.OPT_IN.includes(k) ? perms?.[k] === true : perms?.[k] !== false).map(([, l]) => l.toLowerCase());
  return `<div class="acc-prev"><b>${ic('eye', 16)} Ce que la personne aura</b><ul>${lines || '<li>Aucun module : elle ne verra que l’accueil et ses réglages.</li>'}</ul>
    ${no.length ? `<p class="small muted">N’apparaît pas : ${no.map(esc).join(', ')}.</p>` : ''}${opt.length ? `<p class="small muted">Options : ${opt.map(esc).join(' · ')}.</p>` : ''}</div>`;
}
function accessMatrix(state) {
  const tpl = state._tpl || [];
  return `<div class="acc-head"><label class="f" style="margin:0">Droits</label>
      <select class="in acc-tpl" id="a-tpl" aria-label="Appliquer un modèle"><option value="">Appliquer un modèle…</option>${tpl.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join('')}</select></div>
    <div class="acc-grid" id="a-grid">${ACC_MODS.map(m => { const v = accLv(state.perms, m.k); return `<div class="acc-row">
        <span class="acc-l"><span class="ib-dot" style="--c:${m.c}">${ic(m.icon, 16)}</span>${esc(m.l)}</span>
        <span class="seg acc-seg" role="radiogroup" aria-label="${esc(m.l)}">${(m.vis ? ACC_VIS : ACC_LV.filter(([k]) => !(m.shared && k === 'all'))).map(([k, l]) => `<button type="button" role="radio" aria-checked="${v === k || (m.shared && k === 'true' && v === 'all') || (m.vis && k === 'true' && v !== 'false')}" class="${v === k || (m.shared && k === 'true' && v === 'all') || (m.vis && k === 'true' && v !== 'false') ? 'on' : ''}" data-acc="${m.k}" data-lv="${k}">${m.shared && k === 'true' ? 'Modifier' : l}</button>`).join('')}</span></div>`; }).join('')}</div>
    <p class="small muted acc-leg"><b>Voir</b> : consulte tout le chantier sans rien créer · <b>Créer</b> : crée et suit ses propres fiches · <b>Tout</b> : crée et voit tout le chantier</p>
    <div class="perm-list">${ACC_OPTS.map(([k, l]) => `<label class="perm-row"><span class="grow"><b>${esc(l)}</b></span><input type="checkbox" class="switch" data-opt="${k}" ${(cloud.OPT_IN.includes(k) ? state.perms?.[k] === true : state.perms?.[k] !== false) ? 'checked' : ''}></label>`).join('')}</div>
    <div id="a-prev">${accessPreview(state.perms)}</div>
    <button type="button" class="btn block" id="a-savetpl" style="margin-top:8px">${ic('plus', 18)} Enregistrer comme modèle</button>`;
}
function redrawAccessMatrix(state) {
  const box = document.querySelector('#a-grid')?.parentElement; if (!box) return;
  const keep = state._onChange;
  const html = accessMatrix(state), tmp = document.createElement('div'); tmp.innerHTML = html;
  ['.acc-head', '#a-grid', '.perm-list', '#a-prev'].forEach(sel => { const a = box.querySelector(sel), b = tmp.querySelector(sel); if (a && b) a.replaceWith(b); });
  bindAccessMatrix(state, keep);
}
function bindAccessMatrix(state, onChange) {
  state._onChange = onChange;
  const prev = () => { const p = $('#a-prev'); if (p) p.innerHTML = accessPreview(state.perms); onChange(); };
  $('#a-grid').onclick = e => { const b = e.target.closest('[data-acc]'); if (!b) return; state.perms = { ...state.perms, [b.dataset.acc]: accVal(b.dataset.lv) };
    b.parentElement.querySelectorAll('button').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); }); prev(); };
  view.querySelectorAll('[data-opt]').forEach(i => i.onchange = () => { state.perms = { ...state.perms, [i.dataset.opt]: i.checked }; prev(); });
  $('#a-tpl').onchange = e => { const t = (state._tpl || [])[+e.target.value]; if (!t) return; state.perms = { ...state.perms, ...t.perms }; redrawAccessMatrix(state); onChange(); toast(`Modèle « ${t.name} » appliqué`); };
  $('#a-savetpl').onclick = () => openSheet(`<h3>Nouveau modèle de droits</h3><label class="f" for="tpl-n">Nom du modèle</label><input class="in" id="tpl-n" placeholder="ex. Sous-traitant, Client, Chef d’équipe…" autocomplete="off">
    <div style="display:grid;gap:10px;margin-top:14px"><button class="btn primary block" id="tpl-ok">Enregistrer</button><button class="btn block" data-close>Annuler</button></div>`, (el, close) => {
    el.querySelector('#tpl-ok').onclick = async () => {
      const name = el.querySelector('#tpl-n').value.trim(); if (!name) return el.querySelector('#tpl-n').focus();
      const perms = Object.fromEntries([...ACC_MODS.map(m => m.k), ...ACC_OPTS.map(([k]) => k)].map(k => [k, state.perms?.[k] ?? (cloud.OPT_IN.includes(k) ? false : true)]));
      const list = [...(state._tpl || []).filter(t => t.name.toLowerCase() !== name.toLowerCase()), { name, perms }].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      try { if (cloud.enabled) await cloud.putRoleTemplates(list); else await db.setMeta('roleTemplates', list); state._tpl = list; close(); redrawAccessMatrix(state); toast(`Modèle « ${name} » enregistré`); } catch (x) { toast(x.message, 4000); }
    };
    setTimeout(() => el.querySelector('#tpl-n').focus(), 60);
  });
}
/** v5.14 : un admin de chantier ne gère que les comptes dont tous les chantiers sont les siens */
function canManage(p) {
  if (cloud.isOwner()) return true; if (!p) return false;
  const sc = cloud.myScope(); if (p.role === 'admin' || p.owner) return false; if (!sc) return true;
  return Array.isArray(p.projects) && p.projects.length > 0 && p.projects.every(x => sc.includes(x));
}
function accessForm(state, projects) {
  return `
    <label class="f">Rôle</label>
    <div class="seg type-seg" id="a-role">
      <button type="button" data-role="inspector" class="${state.role !== 'admin' ? 'on' : ''}">Utilisateur<small>droits selon sa fonction</small></button>
      ${cloud.isOwner() ? `<button type="button" data-role="admin" class="${state.role === 'admin' ? 'on' : ''}">Admin de chantier<small>gère tout sur ses chantiers</small></button>` : ''}</div>
    <div id="a-hse" ${state.role === 'admin' ? 'hidden' : ''}>
      ${accessMatrix(state)}
    </div>
    ${(() => { const sc = cloud.myScope(); if (sc && !(state.projects || []).length) state.projects = PROJECT && sc.includes(PROJECT.id) ? [PROJECT.id] : [sc[0]];
      const adm = state.role === 'admin';
      return `<label class="f" id="a-scope-l">${adm ? 'Chantiers qu’il gère' : 'Projets autorisés'}</label>
      <div class="perm-list">
        ${sc ? '' : `<label class="perm-row"><span class="grow"><b id="a-all-b">${adm ? 'Tous les chantiers' : 'Tous les projets'}</b><small id="a-all-s">${adm ? 'admin général, y compris les futurs chantiers' : 'y compris les futurs projets'}</small></span>
          <input type="checkbox" class="switch" id="a-all" ${!state.projects || !state.projects.length ? 'checked' : ''}></label>`}
        <div id="a-projs" class="chips-wrap" ${!sc && (!state.projects || !state.projects.length) ? 'hidden' : ''}>${projects.filter(p => !p.archived && (!sc || sc.includes(p.id))).map(p => `<button type="button" class="pchip ${(state.projects || []).includes(p.id) ? 'on' : ''}" data-proj="${p.id}">${esc(p.name)}</button>`).join('')}</div>
      </div>
      <p class="muted small" id="a-scope-h" style="margin:6px 2px 0" ${adm ? '' : 'hidden'}>Il gère l’équipe, les accès, les absences, les réglages et les validations de ces chantiers, sans voir les autres. Seuls les créateurs nomment les admins.</p>`; })()}
    <div id="a-hse2" ${state.role === 'admin' ? 'hidden' : ''}>
      ${state._subs?.length ? `<label class="f">Limité à une entreprise</label>
      <select class="in" id="a-sub"><option value="">Non : voit selon sa fonction</option>${state._subs.map(x => `<option value="${esc(x.id)}" ${state.perms.ownSub === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <p class="muted small" style="margin:6px 2px 0">Pour un compte de sous-traitant : il ne voit que les fiches de son entreprise et celles qui le concernent.</p>` : ''}
    </div>`;
}
function bindAccessForm(state, onChange) {
  $('#a-role').onclick = e => { const b = e.target.closest('[data-role]'); if (!b) return; state.role = b.dataset.role; $('#a-role').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    const adm = state.role === 'admin'; $('#a-hse').hidden = adm; if ($('#a-hse2')) $('#a-hse2').hidden = adm; $('#a-scope-h').hidden = !adm;
    $('#a-scope-l').textContent = adm ? 'Chantiers qu’il gère' : 'Projets autorisés';
    if ($('#a-all-b')) { $('#a-all-b').textContent = adm ? 'Tous les chantiers' : 'Tous les projets'; $('#a-all-s').textContent = adm ? 'admin général, y compris les futurs chantiers' : 'y compris les futurs projets'; }
    onChange(); };
  bindAccessMatrix(state, onChange);
  $('#a-sub')?.addEventListener('change', e => { if (e.target.value) state.perms.ownSub = e.target.value; else delete state.perms.ownSub; onChange(); });
  if ($('#a-all')) $('#a-all').onchange = e => { $('#a-projs').hidden = e.target.checked; if (e.target.checked) state.projects = null; else state.projects = PROJECT ? [PROJECT.id] : []; view.querySelectorAll('[data-proj]').forEach(b => b.classList.toggle('on', (state.projects || []).includes(b.dataset.proj))); onChange(); };
  $('#a-projs').onclick = e => { const b = e.target.closest('[data-proj]'); if (!b) return; const id = b.dataset.proj; const cur = new Set(state.projects || []); cur.has(id) ? cur.delete(id) : cur.add(id);
    if (!cur.size && cloud.myScope()) { toast('Au moins un de vos chantiers'); return; } state.projects = [...cur]; b.classList.toggle('on', cur.has(id)); onChange(); };
}

async function vTeam() {
  if (!cloud.isAdmin()) return vNotFound();
  setTop({ title: 'Équipe et accès', sub: 'Qui peut utiliser l’application', back: '#/settings', actions: [{ icon: 'plus', aria: 'Inviter', onClick: () => location.hash = '#/invite' }] });
  view.innerHTML = '<div class="empty">Chargement…</div>';
  let t;
  try { t = await cloud.team(); } catch (e) { console.error('team', e); view.innerHTML = `<div class="card empty-state">${ic('users', 32)}<b>Connexion nécessaire</b><span class="small">La gestion de l’équipe se fait en ligne. Vérifiez la connexion puis rouvrez cet écran.</span></div>`; return; }
  const [insps, projects] = await Promise.all([db.all('inspections'), db.all('projects')]);
  const pending = t.invites.filter(i => !t.profiles.some(p => p.email === i.email));
  const initials = n => esc((n || '?').split(/[\s.@]+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase());
  // v5.7 : équipe nombreuse — audits rangés par personne une seule fois, liste par 50 avec recherche
  const byOwner = new Map(); insps.forEach(i => { if (!byOwner.has(i.owner)) byOwner.set(i.owner, []); byOwner.get(i.owner).push(i); });
  view.innerHTML = `
    <a class="btn primary big" href="#/invite">${ic('plus')} Inviter une personne</a>
    <a class="card link levels-link" href="#/levels"><span class="help-ic" style="--mc:#4C2FA8">${ic('shield', 22)}</span><span class="grow"><b>Hiérarchie d’approbation</b><small class="muted">Qui est au-dessus de qui pour vérifier et approuver</small></span>${ic('chevron', 18)}</a>
    <div class="section-head"><span>Membres</span><span class="muted small">${t.profiles.length}</span></div>
    ${t.profiles.length > 12 ? `<div class="a-search tm-search">${ic('search', 18)}<input class="in" id="tm-q" type="search" placeholder="Rechercher un nom, une fonction, une entreprise…" aria-label="Rechercher un membre" autocomplete="off" enterkeyhint="search"></div>` : ''}
    <div id="tm-list">${t.profiles.map(p => {
      const mine = byOwner.get(p.id) || [];
      const last = mine.sort((a, b) => b.date.localeCompare(a.date))[0];
      return `<a class="card link member-card ${p.active ? '' : 'off'}" href="#/member/${p.id}">
        <span class="avatar ${p.role === 'admin' ? 'admin' : ''}">${initials(p.name || p.email)}</span>
        <span class="grow"><b>${esc(p.name || cloud.shownId(p.email))}</b>${p.role === 'admin' ? ` <span class="chip role">${p.owner ? 'Créateur' : 'Admin'}</span>` : ''}${p.active ? '' : ' <span class="chip role danger-chip">Bloqué</span>'}
          ${p.job || p.company ? `<span class="small ellip member-job">${esc(jobLabel(p))}</span>` : ''}
          <span class="muted small ellip">${esc(permSummary(p))}</span>
          <span class="member-meta">${mine.length} audit${mine.length > 1 ? 's' : ''}${last ? ' · dernier ' + dateFR(last.date) : ''} · ${esc(projSummary(p.projects, projects))}</span></span>
        ${ic('chevron')}</a>`;
    }).join('')}</div>
    <button type="button" class="btn block lt-more" id="tm-more" hidden>Afficher 50 de plus</button>
    ${pending.length ? `<div class="section-head"><span>Invitations en attente</span><span class="muted small">${pending.length}</span></div>
      ${pending.map(i => `<div class="card member-card"><span class="avatar pending">${ic('clock', 18)}</span>
        <span class="grow"><b>${esc(i.name || i.email)}</b><span class="muted small ellip">${esc(cloud.shownId(i.email))}</span><span class="member-meta">${esc(permSummary(i))} · ${esc(projSummary(i.projects, projects))}</span></span>
        <span class="col-btns"><button class="btn small-btn" data-resend="${esc(i.email)}" data-name="${esc(i.name || '')}" data-code="${esc(i.code || '')}">${ic('share', 18)}</button>
        <button class="btn small-btn danger" data-del="${esc(i.email)}" aria-label="Annuler">${ic('x', 18)}</button></span></div>`).join('')}` : ''}`;
  { const norm = x => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const cards = [...view.querySelectorAll('#tm-list .member-card')], keys = cards.map(c => norm(c.textContent)); let max = 50;
    const drawM = () => { const q = norm($('#tm-q')?.value).split(/\s+/).filter(Boolean); let n = 0, rest = 0; cards.forEach((c, k) => { const ok = q.every(w => keys[k].includes(w)); c.hidden = !(ok && n < max); if (ok) { n++; if (n > max) rest++; } }); const b = $('#tm-more'); if (b) b.hidden = !rest; };
    let qt; $('#tm-q')?.addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { max = 50; drawM(); }, 150); });
    $('#tm-more').onclick = () => { max += 50; drawM(); };
    drawM(); }
  view.addEventListener('click', async e => {
    const r = e.target.closest('[data-resend]'); if (r) return shareInvite(r.dataset.resend, r.dataset.name, r.dataset.code);
    const d = e.target.closest('[data-del]');
    if (d && await confirmBox('Annuler cette invitation ?', esc(d.dataset.del), 'Annuler l’invitation')) {
      try { await cloud.removeInvite(d.dataset.del); render(); } catch (err) { toast(err.message, 4000); }
    }
  });
}

/** Hiérarchie d'approbation du projet : un niveau par fonction (plus haut = peut approuver les niveaux en dessous) */
async function vLevels() {
  if (!cloud.isOwner()) return vNotFound();
  setTop({ title: 'Hiérarchie d’approbation', sub: PROJECT?.name || '', back: '#/team' });
  const p = await db.get('projects', PROJECT.id);
  const lv = levelsOf(p); for (const k of Object.keys(jobsMap(p))) lv[k] ||= 1;
  const people = Object.entries(DIR);
  const draw = () => {
    const rows = Object.entries(jobsMap(p)).sort((a, b) => (lv[b[0]] || 1) - (lv[a[0]] || 1) || natural(a[1], b[1]));
    view.innerHTML = `
      <p class="muted" style="margin:4px 4px 14px">Une personne peut vérifier ou approuver le travail des fonctions <b>en dessous</b> d’elle. Le supérieur direct (N+1), réglé sur la fiche de chaque personne, le peut toujours aussi.</p>
      <div class="card levels">${rows.map(([k, l]) => {
        const n = people.filter(([, x]) => x.job === k).length;
        return `<div class="lv-row"><span class="lv-n" style="--lv:${lv[k]}">${lv[k]}</span><span class="grow"><b>${esc(l)}</b><small>${n} personne${n > 1 ? 's' : ''}</small></span>
          <span class="lv-step"><button type="button" class="icon-btn" data-k="${k}" data-d="-1" aria-label="Descendre" ${lv[k] <= 1 ? 'disabled' : ''}>${ic('minus', 18)}</button><button type="button" class="icon-btn" data-k="${k}" data-d="1" aria-label="Monter" ${lv[k] >= 9 ? 'disabled' : ''}>${ic('plus', 18)}</button></span></div>`;
      }).join('')}</div>
      <p class="muted small" style="text-align:center">Même chiffre = même niveau : ces personnes ne se vérifient pas entre elles.<br>Les administrateurs peuvent toujours approuver.</p>
      <button class="btn block" id="lv-reset">Revenir aux niveaux par défaut</button>`;
  };
  const save = async () => { p.levels = { ...lv }; await db.put('projects', p); PROJECT.levels = p.levels; };
  draw();
  view.addEventListener('click', async e => {
    const b = e.target.closest('[data-k]');
    if (b) { lv[b.dataset.k] = Math.min(9, Math.max(1, lv[b.dataset.k] + +b.dataset.d)); await save(); draw(); return; }
    if (e.target.closest('#lv-reset') && await confirmBox('Revenir aux niveaux par défaut ?', '', 'Rétablir', 'primary')) { Object.assign(lv, DEFAULT_LEVELS); await save(); draw(); toast('Niveaux par défaut rétablis'); }
  });
}
async function vInvite() {
  if (!cloud.isAdmin()) return vNotFound();
  setTop({ title: 'Inviter une personne', back: '#/team' });
  const projects = await db.all('projects');
  const state = { role: 'inspector', perms: { audit: true, details: false, export: true, actions: true }, projects: null, job: '', company: '', manager: null };
  view.innerHTML = `
    <div class="card">
      <label class="f" style="margin-top:0">Nom et prénom</label><input class="in" id="t-name" autocomplete="off" placeholder="ex. Jan Peeters">
      <label class="f">Email <span class="muted small">(facultatif)</span></label><input class="in" id="t-mail" type="email" inputmode="email" autocomplete="off" placeholder="prenom.nom@…">
      <p class="muted small" style="margin:6px 2px 0">Sans e-mail, l’app crée un identifiant (ex. jan.peeters.4821) et un QR code à montrer à la personne.</p>
    </div>
    <div class="card">${jobForm(state, await companyNames())}
      <label class="f">Supérieur direct (N+1)</label>
      <div class="who-box" style="margin-top:0" id="i-mgr-box"></div></div>
    <div class="card">${(state._tpl = (await db.getMeta('roleTemplates')) || [], accessForm(state, projects))}</div>
    <button class="btn primary big" id="t-go">${ic('share')} Créer l’invitation et envoyer le lien</button>`;
  bindAccessForm(state, () => {}); bindJobForm(state, () => {});
  const drawMgr = () => { $('#i-mgr-box').innerHTML = `<button type="button" class="who-row" id="i-mgr"><span class="p-av ${state.manager ? '' : 'none'}">${state.manager ? initialsOf(personFull(state.manager)) : ic('user', 18)}</span>
    <span class="grow"><b>${state.manager ? esc(personFull(state.manager)) : '<span class="muted">Aucun</span>'}</b><small>${state.manager ? esc(jobLabel(DIR[state.manager])) : 'Pourra vérifier ce que fait cette personne'}</small></span><span class="who-edit">${state.manager ? 'Changer' : 'Choisir'}</span></button>`;
    $('#i-mgr').onclick = () => personSheet({ title: 'Supérieur direct (N+1)', current: state.manager, noneLabel: 'Aucun supérieur direct', onPick: id => { state.manager = id; drawMgr(); } }); };
  drawMgr();
  $('#t-go').onclick = async () => {
    let mail = $('#t-mail').value.trim(); const name = $('#t-name').value.trim();
    if (!mail) { // v5.15 : pas d'e-mail → identifiant
      if (name.length < 3) return toast('Indiquez le nom et prénom');
      mail = newLogin(name);
    } else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return toast('Adresse email invalide');
    try {
      await cloud.invite(mail, name, state.role, state.role === 'admin' ? null : state.perms, state.role === 'admin' ? null : state.projects, state.job, state.company, state.manager);
      history.replaceState(null, '', '#/team'); render();
      shareInvite(mail.toLowerCase(), name);
    } catch (e) { toast(e.message, 4000); }
  };
}

// v5.13 : ce qui attend une personne (actions à faire ou à vérifier, validations, enquêtes) et transfert à une autre
async function pendingOf(uid) {
  const out = [], all = st => db.all(st).then(l => l.filter(x => !x.deleted));
  for (const a of await all('actions')) if (a.status !== 'Closed' && (a.assignee === uid || (a.verifier === uid && a.status === 'To verify'))) out.push({ st: 'actions', d: a, k: a.assignee === uid ? 'assignee' : 'verifier', l: 'Action' });
  for (const [st, l] of [['permits', 'Permis'], ['rams', 'RAMS'], ['lifts', 'Plan de levage']]) for (const d of await all(st)) if (d.status === 'pending' && d.approver === uid) out.push({ st, d, k: 'approver', l });
  for (const m of await all('metrics')) if (m.status === 'submitted' && m.validator === uid) out.push({ st: 'metrics', d: m, k: 'validator', l: 'Indicateurs' });
  for (const i of await all('incidents')) if (i.stage === 'investigation' && i.leader === uid) out.push({ st: 'incidents', d: i, k: 'leader', l: 'Enquête' });
  return out;
}
const pendSummary = list => { const c = {}; list.forEach(x => { c[x.l] = (c[x.l] || 0) + 1; }); return Object.entries(c).map(([l, n]) => `${n} ${/^[A-Z]{3,}/.test(l) ? l : l.toLowerCase()}${n > 1 && !/s$/.test(l) ? 's' : ''}`).join(' · '); };
async function handover(from, to) {
  let n = 0;
  for (const x of await pendingOf(from)) {
    const d = await db.get(x.st, x.d.id); if (!d) continue;
    d[x.k] = to; d.participants = [...new Set([...(d.participants || []), to])];
    (d.history ||= []).push({ at: new Date().toISOString(), by: cloud.uid(), what: `Transféré de ${personFull(from)} à ${personFull(to)}` });
    await db.put(x.st, d); n++;
  }
  cloud.syncSoon?.(0); return n;
}
// v5.13 : dossier complet d'un chantier en un fichier Excel (contrôle client, inspection, audit externe)
async function projDossier(p) {
  toast('Préparation du dossier…');
  const XLSX = await lib('xlsx'), wb = XLSX.utils.book_new();
  const inP = r => !r.deleted && (r.projectId || DEFAULT_PROJECT) === p.id;
  const get = async st => (await db.all(st)).filter(inP);
  const subsAll = Object.fromEntries((await db.all('subs')).map(x => [x.id, x]));
  const co = r => subsAll[r.subId]?.name || r.company || '';
  const D = iso => iso ? dateFR(String(iso).slice(0, 10)) : '';
  const add = (name, head, rows, w) => { const sh = XLSX.utils.aoa_to_sheet([[`${p.name} — ${name}`], [`Édité le ${dateFR(todayISO())} · ${rows.length} ligne${rows.length > 1 ? 's' : ''}`], [], head, ...rows]); sh['!cols'] = head.map((_, i) => ({ wch: w?.[i] || 18 })); XLSX.utils.book_append_sheet(wb, sh, name.slice(0, 31)); };
  const acts = await get('actions');
  add('Actions', ['Constat', 'Entreprise', 'Zone', 'Priorité', 'Statut', 'Échéance', 'Assignée à', 'Clôturée le'], acts.map(a => [a.observation || '', co(a), a.zone || '', PRIO_FR[a.priority] || '', STATUS_FR[a.status || 'Open'] || '', D(a.dueDate), personFull(a.assignee, ''), D(a.closedAt)]), [44, 22, 10, 10, 12, 12, 22, 12]);
  const obs = await get('observations');
  add('Observations', ['Date', 'Type', 'Description', 'Entreprise', 'Zone', 'Mesure immédiate'], obs.map(o => [D(o.date), { good: 'Bonne pratique', act: 'Acte dangereux', condition: 'Condition dangereuse' }[o.type] || o.type || '', o.description || '', co(o), o.zone || '', o.immediate || '']), [12, 20, 44, 22, 10, 34]);
  const incs = await get('incidents');
  add('Incidents', ['Référence', 'Date', 'Titre', 'Gravité', 'Étape', 'Entreprise', 'Zone'], incs.map(i => [i.ref || '', D(i.date), i.title || '', SEV[i.severity]?.fr || i.severity || '', INC_STAGE_FR[i.stage] || i.stage || '', co(i), i.zone || '']), [16, 12, 40, 12, 16, 22, 10]);
  const perms = await get('permits');
  add('Permis', ['Référence', 'Type', 'Statut', 'Début', 'Fin', 'Entreprise', 'Zone', 'Description'], perms.map(x => [x.ref || '', PERMIT_TYPES[x.type]?.fr || x.type || '', PERM_ST_FR?.[x.status] || x.status || '', D(x.startDate), D(x.endDate), co(x), x.zone || '', x.description || '']), [18, 20, 14, 12, 12, 22, 10, 40]);
  const rams = await get('rams');
  add('RAMS', ['Référence', 'Nom', 'Statut', 'Début', 'Valable jusqu’au', 'Entreprise'], rams.map(r => [r.ref || '', r.name || '', r.status || '', D(r.startDate), D(r.validUntil), co(r)]), [18, 40, 14, 12, 14, 22]);
  const lifts = await get('lifts');
  add('Levages', ['Référence', 'Titre', 'Statut', 'Début', 'Fin', 'Grue', 'Charge (t)', 'Rayon (m)'], lifts.map(l => [l.ref || '', l.title || '', l.status || '', D(l.startDate), D(l.endDate), l.crane?.model || '', l.maxLoad ?? '', l.radius ?? '']), [12, 34, 12, 12, 12, 18, 10, 10]);
  const evs = (await get('events')).map(evNorm);
  add('Formations et toolbox', ['Date', 'Type', 'Sujet', 'Animé par', 'Participants', 'Zone'], evs.map(e => [D(e.date), (EVENT_TYPES[e.type] || EVENT_TYPES.comm).l, e.title || '', e.presenter || '', (e.attendees || []).length || e.headcount || '', e.zone || '']), [12, 18, 40, 20, 12, 10]);
  const eqs = await get('equipment');
  add('Équipements', ['Nom', 'Type', 'État', 'Prochain contrôle', 'Zone', 'Entreprise'], eqs.map(e => [e.name || '', EQ_FR[e.sub] || e.sub || '', EQ_ST[eqState(e)]?.fr || '', D(eqNext(e)), e.zone || '', co(e)]), [24, 24, 18, 16, 10, 22]);
  const chems = await get('chemicals');
  add('Produits dangereux', ['Produit', 'Fabricant', 'Entreprise', 'Zone'], chems.map(c => [c.name || '', c.manufacturer || '', co(c), c.zone || '']), [30, 22, 22, 10]);
  await loadStaff();
  const pers = [], docs = [];
  for (const sid of p.companyIds || []) {
    const sb = subsAll[sid]; if (!sb) continue;
    for (const w of staffList(sid).filter(w => !Array.isArray(w.projects) || !w.projects.length || w.projects.includes(p.id))) {
      const certs = w.certs || [];
      if (!certs.length) pers.push([sb.name, w.name, w.job || '', D(w.induction), '', '', '', '']);
      for (const c of certs) pers.push([sb.name, w.name, w.job || '', D(w.induction), c.type, D(c.obtained), D(c.expiry), docState(c).fr]);
    }
    for (const d of sb.docs || []) docs.push([sb.name, d.type || '', D(d.expiry), docState(d).fr]);
  }
  add('Personnel et certificats', ['Entreprise', 'Nom', 'Fonction', 'Accueil sécurité', 'Formation', 'Obtenue le', 'Valable jusqu’au', 'État'], pers, [22, 24, 18, 14, 28, 12, 14, 12]);
  add('Documents des entreprises', ['Entreprise', 'Document', 'Expire le', 'État'], docs, [24, 34, 12, 12]);
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  download(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Dossier ${p.code || p.name} ${todayISO()}.xlsx`.replace(/[^\w .-]/g, ''));
  toast('Dossier du chantier téléchargé');
}
// v5.13 : clôture guidée — dossier final, comptes réservés à ce chantier bloqués, durée de conservation des données
async function closeProject(p, done) {
  let team = []; try { team = cloud.enabled ? (await cloud.team()).profiles : []; } catch { /* hors ligne */ }
  const only = team.filter(x => x.active && x.role !== 'admin' && Array.isArray(x.projects) && x.projects.length === 1 && x.projects[0] === p.id);
  const y = n => { const d = new Date(); d.setFullYear(d.getFullYear() + n); return d.toISOString().slice(0, 10); };
  openSheet(`<h3>Clôturer ${esc(p.name)}</h3><p class="muted">Trois étapes, puis le chantier passe dans les archives (il reste consultable par les créateurs).</p>
    <ol class="close-steps">
      <li><b>Dossier final</b><span class="muted small">Toutes les fiches du chantier dans un fichier Excel, à ranger sur SharePoint ou OneDrive.</span><button type="button" class="btn block" id="cl-dos">${ic('download', 18)} Télécharger le dossier</button></li>
      <li><b>Comptes réservés à ce chantier</b>${only.length ? `<span class="muted small">Ces personnes n’ont accès qu’à ce chantier : leur accès sera bloqué (leurs fiches restent).</span><div class="check-grid">${only.map(x => `<label class="check-item"><input type="checkbox" data-cl="${esc(x.id)}" checked><b>${esc(x.name || x.email)}</b></label>`).join('')}</div>` : '<span class="muted small">Aucun compte n’est limité à ce seul chantier.</span>'}</li>
      <li><b>Conservation des données</b><span class="muted small">Après cette date, les données personnelles du chantier sont à supprimer (RGPD). Choisissez selon les règles de votre entreprise.</span>
        <select class="in" id="cl-ret"><option value="${y(5)}">5 ans (jusqu’au ${dateFR(y(5))})</option><option value="${y(10)}" selected>10 ans (jusqu’au ${dateFR(y(10))})</option><option value="${y(30)}">30 ans (jusqu’au ${dateFR(y(30))})</option></select></li>
    </ol>
    <div style="display:grid;gap:10px;margin-top:12px"><button class="btn primary block" id="cl-go">Clôturer et archiver</button><button class="btn block" data-close>Annuler</button></div>`,
  (el, close) => {
    el.querySelector('#cl-dos').onclick = () => projDossier(p).catch(e => toast('Export impossible : ' + (e?.message || e), 5000));
    el.querySelector('#cl-go').onclick = async () => {
      const ids = [...el.querySelectorAll('[data-cl]:checked')].map(c => c.dataset.cl); let ko = 0;
      for (const id of ids) { try { await cloud.setActive(id, false); } catch { ko++; } }
      p.retainUntil = el.querySelector('#cl-ret').value; p.archived = true; p.closedAt = new Date().toISOString();
      if (p.id === PROJECT?.id) { await db.setMeta('project', null); }
      close(); done(); if (p.id === PROJECT?.id) await loadProject();
      toast(`Chantier clôturé${ids.length ? ` · ${ids.length - ko} accès bloqué${ids.length - ko > 1 ? 's' : ''}` : ''}${ko ? ` · ${ko} refusé(s)` : ''}`, 4500);
    };
  });
}
async function vMember(id) {
  if (!cloud.isAdmin()) return vNotFound();
  view.innerHTML = '<div class="empty">Chargement…</div>';
  let t; try { t = await cloud.team(); } catch (e) { view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const p = t.profiles.find(x => x.id === id); if (!p) return vNotFound();
  const [projects, insps] = await Promise.all([db.all('projects'), db.all('inspections')]);
  setTop({ title: p.name || cloud.shownId(p.email), sub: cloud.shownId(p.email), back: '#/team' });
  const mine = insps.filter(i => i.owner === id);
  const state = { role: p.role, perms: { audit: true, details: true, export: true, actions: true, ...(p.perms || {}) }, projects: p.projects, job: p.job || '', company: p.company || '' };
  view.innerHTML = `
    <div class="kpi-row">
      <div><b>${mine.length}</b><span>Audits</span></div>
      <div><b>${mine.length ? Math.round(mine.map(i => overallScore(i.scores, i.bonus, i.penalty).pct).filter(x => x !== null).reduce((a, b, _, arr) => a + b / arr.length, 0) * 100) + '%' : '—'}</b><span>Score moyen</span></div>
      <div><b>${mine[0] ? dateFR(mine.sort((a, b) => b.date.localeCompare(a.date))[0].date).slice(0, 5) : '—'}</b><span>Dernier audit</span></div>
    </div>
    <div class="card">${jobForm(state, await companyNames())}
      <label class="f">Supérieur direct (N+1)</label>
      <div class="who-box" style="margin-top:0"><button type="button" class="who-row" id="m-mgr"><span class="p-av ${p.manager ? '' : 'none'}">${p.manager ? initialsOf(personFull(p.manager)) : ic('user', 18)}</span>
        <span class="grow"><b>${p.manager ? esc(personFull(p.manager)) : '<span class="muted">Aucun</span>'}</b><small>${p.manager ? esc(jobLabel(DIR[p.manager])) : 'Il pourra vérifier ce que fait cette personne'}</small></span><span class="who-edit">${p.manager ? 'Changer' : 'Choisir'}</span></button></div>
      <p class="muted small" style="margin:8px 2px 0">Peuvent vérifier ou approuver le travail de ${esc((p.name || p.email).split(' ')[0])} : son N+1 et les fonctions plus hautes. <a href="#/levels">Hiérarchie d’approbation</a></p>
    </div>
    ${(() => { const ps = projects.filter(x => !x.archived && (p.role === 'admin' || !Array.isArray(p.projects) || !p.projects.length || p.projects.includes(x.id))); return ps.length < 2 ? '' : `<div class="section-head"><span>Fonction par projet</span></div>
      <p class="muted small" style="margin:-4px 2px 8px">Si ${esc((p.name || p.email).split(' ')[0])} n’a pas la même fonction partout (conducteur ici, HSE là-bas).</p>
      <div class="card">${ps.map((x, k) => `<label class="f" ${k ? '' : 'style="margin-top:0"'}>${esc(x.name)}</label><select class="in" data-pj="${esc(x.id)}"><option value="">Comme partout : ${esc(jobName(p.job, x) || 'non renseignée')}</option>${rolesOf(x).map(r => `<option value="${esc(r.id)}" ${(x.jobs || {})[id] === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`).join('')}</div>`; })()}
    <div class="section-head"><span>Absences et remplacement</span></div>
    <p class="muted small" style="margin:-4px 2px 8px">Pendant une absence, ce qu’on veut confier à ${esc((p.name || p.email).split(' ')[0])} est proposé à son remplaçant. Le motif n’est jamais noté.</p>
    <div class="card" id="m-abs"></div>
    ${p.id === cloud.uid() ? '<div class="card small">C’est votre compte : vos droits d’administrateur ne peuvent pas être modifiés ici.</div>' : !canManage(p) ? `<div class="card small">${p.role === 'admin' ? 'Ce compte est administrateur : seul un créateur de l’app peut le modifier.' : 'Cette personne travaille aussi sur d’autres chantiers : seul un créateur ou un admin général peut modifier son accès.'}</div>` : `
    <div class="card">${(state._tpl = (await db.getMeta('roleTemplates')) || [], state._subs = (await db.all('subs')).filter(x => !x.deleted && !x.archived && x.name).sort((a, b) => a.name.localeCompare(b.name)), accessForm(state, projects))}</div>
    <p class="muted small" style="text-align:center;margin:8px 0 4px">${ic('check', 14)} Enregistré automatiquement · effet à la prochaine ouverture de l’app</p>
    <div class="section-head"><span>Accès au compte</span></div>
    <div class="menu-list set-list">
      ${!canManage(p) || id === cloud.uid() ? '' : `<button type="button" id="m-pw">${ic('lock')}<span class="grow"><b>Mot de passe provisoire</b><small>Si la personne a oublié le sien</small></span>${ic('chevron')}</button>`}
      ${!canManage(p) || id === cloud.uid() ? '' : `<button type="button" id="m-mfa">${ic('shield')}<span class="grow"><b>Retirer la double authentification</b><small>Si la personne a perdu ou changé de téléphone</small></span>${ic('chevron')}</button>`}
      <button type="button" id="m-act" class="${p.active ? 'is-danger' : ''}">${ic(p.active ? 'lock' : 'check')}<span class="grow"><b>${p.active ? 'Bloquer l’accès' : 'Réactiver l’accès'}</b><small>${p.active ? 'Déconnectée de tous ses appareils, plus aucune connexion possible. Ses fiches restent.' : 'Compte bloqué : connexion impossible pour le moment.'}</small></span></button>
    </div>
    <div class="section-head"><span>Zone sensible</span></div>
    <div class="menu-list set-list">
      <button type="button" id="m-del" class="is-danger">${ic('trash')}<span class="grow"><b>Supprimer définitivement le compte</b><small>Droit à l’effacement (RGPD) · ses fiches HSE sont conservées</small></span></button>
    </div>`}`;
  const saveJob = debounce(async () => {
    try { await cloud.setAccess(id, { job: state.job, company: state.company, ...(p.role !== 'admin' && p.id !== cloud.uid() ? { perms: state.perms } : {}) }); await cloud.refreshDirectory().catch(() => {}); toast('Fonction et droits mis à jour'); } catch (e) { toast(e.message, 4000); }
  }, 700);
  onCleanup(() => pendingSaves.has(saveJob) && saveJob.flush());
  bindJobForm(state, saveJob);
  view.querySelectorAll('[data-pj]').forEach(sel => sel.onchange = async () => {
    const pr = await db.get('projects', sel.dataset.pj); if (!pr) return;
    pr.jobs = { ...(pr.jobs || {}) }; if (sel.value) pr.jobs[id] = sel.value; else delete pr.jobs[id];
    await db.put('projects', pr); if (PROJECT?.id === pr.id) PROJECT.jobs = pr.jobs; cloud.syncSoon?.(0);
    toast(sel.value ? `${pr.name} : ${jobName(sel.value, pr)}` : `${pr.name} : fonction habituelle`);
  });
  const drawAbs = async () => {
    const box = $('#m-abs'); if (!box) return; await loadAbs();
    const mine = ABS.filter(a => a.uid === id && a.to >= todayISO()).sort((a, b) => a.from.localeCompare(b.from));
    box.innerHTML = `${mine.map(a => `<div class="abs-row"><span class="ib-dot" style="--c:${a.from <= todayISO() ? '#B45309' : '#0B2D5B'}">${ic('clock', 16)}</span><span class="grow"><b>Du ${esc(dateFR(a.from))} au ${esc(dateFR(a.to))}${a.from <= todayISO() ? ' · en cours' : ''}</b><small>${a.sub ? 'Remplacé par ' + esc(personFull(a.sub)) : 'Pas de remplaçant'}</small></span><button type="button" class="icon-btn" data-abs-del="${esc(a.id)}" aria-label="Retirer cette absence">${ic('trash', 18)}</button></div>`).join('') || '<p class="muted small" style="margin:0 0 10px">Aucune absence prévue.</p>'}
      <div class="btns" style="margin:0"><div><label class="f">Du</label><input class="in" type="date" id="ab-f" value="${todayISO()}"></div><div><label class="f">Au</label><input class="in" type="date" id="ab-t"></div></div>
      <button type="button" class="btn block" id="ab-add" style="margin-top:10px">${ic('plus', 18)} Ajouter l’absence et choisir le remplaçant</button>`;
    box.querySelector('#ab-add').onclick = () => {
      const from = box.querySelector('#ab-f').value, to = box.querySelector('#ab-t').value;
      if (!from || !to || to < from) return toast('Indiquez les deux dates (la fin après le début)');
      personSheet({ title: `Remplaçant de ${p.name || p.email}`, hint: `Du ${dateFR(from)} au ${dateFR(to)}.`, exclude: id, noneLabel: 'Pas de remplaçant', current: '_',
        onPick: async sub => {
          try { await saveAbs([...ABS.filter(a => a.to >= todayISO()), { id: crypto.randomUUID(), uid: id, from, to, sub: sub || null }]); await loadDir(); drawAbs(); toast('Absence enregistrée');
            if (sub && from <= todayISO()) { const n = (await pendingOf(id)).length; if (n && await confirmBox(`Transférer ${n} élément${n > 1 ? 's' : ''} en attente à ${personFull(sub)} ?`, 'Actions et validations qui attendent déjà cette personne.', 'Transférer', 'primary')) { const k = await handover(id, sub); toast(`${k} élément${k > 1 ? 's' : ''} transféré${k > 1 ? 's' : ''}`); } }
          } catch (e) { toast('Enregistrement impossible : ' + (e?.message || e), 5000); }
        } });
    };
    box.querySelectorAll('[data-abs-del]').forEach(b => b.onclick = async () => { await saveAbs(ABS.filter(a => a.id !== b.dataset.absDel)); await loadDir(); drawAbs(); toast('Absence retirée'); });
  };
  drawAbs();
  $('#m-mgr').onclick = () => personSheet({ title: `Supérieur direct de ${p.name || p.email}`, current: p.manager, exclude: id, noneLabel: 'Aucun supérieur direct',
    onPick: async mid => {
      if (mid && managersOf(mid).includes(id)) { toast('Impossible : cette personne est déjà sous ' + (p.name || p.email), 3500); return; }
      try { await cloud.setAccess(id, { manager: mid }); await cloud.refreshDirectory().catch(() => {}); toast(mid ? `N+1 : ${personFull(mid)}` : 'Supérieur retiré'); render(); } catch (e) { toast(e.message, 4000); }
    } });
  if (p.id === cloud.uid()) return;
  const save = debounce(async () => {
    try { await cloud.setAccess(id, { role: state.role, perms: state.perms, projects: state.projects }); toast('Accès mis à jour'); } catch (e) { toast(e.message, 4000); }
  }, 600);
  onCleanup(() => save.flush && pendingSaves.has(save) && save.flush());
  if ($('#a-role')) bindAccessForm(state, save);
  if (!canManage(p) && id !== cloud.uid()) view.querySelectorAll('#m-act, #m-del').forEach(e => { e.hidden = true; });
  $('#m-pw')?.addEventListener('click', async () => {
    const pw = 'HSE-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('');
    if (!await confirmBox('Créer un mot de passe provisoire ?', `${esc(p.name || p.email)} ne pourra plus utiliser son ancien mot de passe.`, 'Créer', 'primary')) return;
    try { await cloud.adminSetPassword(id, pw); } catch (e) { toast(e.message, 5000); return; }
    const text = `Ton mot de passe provisoire pour ${BRAND.name} : ${pw}\nConnecte-toi avec ${p.email}, puis Réglages → « Changer mon mot de passe ».`;
    openSheet(`<h3>Mot de passe provisoire</h3><p class="muted">À transmettre à <b>${esc(p.name || p.email)}</b> uniquement.</p>
      <div class="invite-link" style="font-size:1.3rem;text-align:center;letter-spacing:.06em">${esc(pw)}</div>
      <div style="display:grid;gap:10px;margin-top:12px">${navigator.share ? `<button class="btn primary block" data-s>${ic('share')} Envoyer</button>` : ''}
      <button class="btn block" data-c>Copier le message</button><button class="btn block" data-close>Fermer</button></div>`, (el, close) => {
      el.querySelector('[data-s]')?.addEventListener('click', async () => { try { await navigator.share({ text }); close(); } catch { /* annulé */ } });
      el.querySelector('[data-c]').onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Message copié'); } catch { toast('Copie impossible'); } };
    });
  });
  $('#m-mfa')?.addEventListener('click', async () => {
    if (!await confirmBox('Retirer la double authentification ?', `${esc(p.name || p.email)} pourra se reconnecter avec son seul mot de passe, puis la réactiver avec son nouveau téléphone. Ses sessions ouvertes sont fermées.`, 'Retirer')) return;
    try { await cloud.adminResetMfa(id); toast('Double authentification retirée'); } catch (e) { toast(e.message, 5000); }
  });
  $('#m-del')?.addEventListener('click', async () => {
    if (!await confirmBox('Supprimer définitivement ce compte ?', 'Le compte, son profil et ses abonnements aux notifications sont supprimés. Ses audits, incidents, permis et actions restent conservés (obligation légale) et vous sont rattachés. Action irréversible.', 'Supprimer')) return;
    try { await cloud.deleteUser(id); toast('Compte supprimé'); location.hash = '#/team'; } catch (e) { toast('Suppression impossible : ' + e.message, 5000); }
  });
  if ($('#m-act')) $('#m-act').onclick = async () => {
    if (p.active) { // v5.13 : rien ne doit rester bloqué chez une personne qui part
      const pend = await pendingOf(id);
      if (pend.length) {
        const how = await ask(`${pend.length} élément${pend.length > 1 ? 's attendent' : ' attend'} ${p.name || p.email}`, pendSummary(pend), [{ label: 'Transférer à quelqu’un puis bloquer', value: 'move', cls: 'primary' }, { label: 'Bloquer sans transférer', value: 'keep' }, { label: 'Annuler', value: null }]);
        if (!how) return;
        if (how === 'move') return personSheet({ title: `Qui reprend le travail de ${p.name || p.email} ?`, exclude: id, onPick: async to => {
          if (!to) return; const k = await handover(id, to); toast(`${k} élément${k > 1 ? 's' : ''} transféré${k > 1 ? 's' : ''} à ${personFull(to)}`);
          try { await cloud.setActive(id, false); render(); } catch (e) { toast(e.message, 4000); } } });
      }
    }
    if (p.active && !await confirmBox('Bloquer cet accès ?', 'Elle est déconnectée tout de suite de tous ses appareils et ne pourra plus se connecter. Ses fiches restent dans l’app. Vous pourrez la réactiver à tout moment.', 'Bloquer')) return;
    try { await cloud.setActive(id, !p.active); render(); } catch (e) { toast(e.message, 4000); }
  };
}

// ---------- pilotage (admin) : statistiques par HSE, entreprise, période ----------
const statsF = { period: 30, scope: 'project' };
async function vStats() {
  if (!cloud.isAdmin()) return vNotFound();
  const [allInsps, allActs, { subs }, projects] = await Promise.all([db.all('inspections'), db.all('actions'), maps(), db.all('projects')]);
  // périmètre : un projet au choix, ou tous
  const pList = projects.filter(p => !p.archived).sort((a, b) => a.name.localeCompare(b.name));
  if (statsF.scope === 'project' || (statsF.scope !== 'all' && !pList.some(p => p.id === statsF.scope))) statsF.scope = PROJECT?.id || 'all';
  const scopeName = statsF.scope === 'all' ? 'Tous les projets' : (pList.find(p => p.id === statsF.scope)?.name || '');
  setTop({ title: 'Pilotage', sub: scopeName });
  const names = cloud.enabled ? await cloud.names() : {};
  const since = statsF.period ? todayISO(-statsF.period) : '0000';
  const scope = r => statsF.scope === 'all' || pid(r) === statsF.scope;
  const insps = allInsps.filter(i => scope(i) && i.date >= since);
  const acts = allActs.filter(a => scope(a) && !a.deleted);
  const pctOf = i => overallScore(i.scores, i.bonus, i.penalty).pct;
  const avg = l => { const v = l.map(pctOf).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const who = i => (cloud.enabled && names[i.owner]?.name) || i.inspectors || 'Non renseigné';
  const group = (l, key) => { const m = new Map(); l.forEach(x => { const k = key(x); m.set(k, [...(m.get(k) || []), x]); }); return [...m.entries()]; };
  // un audit fait à deux compte pour chacun des deux HSE
  const people = i => (cloud.enabled && names[i.owner]?.name) ? [names[i.owner].name] : (i.inspectors || 'Non renseigné').split(/\s*(?:,|;|\/|&|\bet\b)\s*/i).map(x => x.trim()).filter(Boolean);
  const byHse = hseNames(insps, people).map(x => {
    const ids = new Set(x.l.map(i => i.id)), mineActs = acts.filter(a => ids.has(a.inspectionId) && a.status !== 'Closed');
    return { ...x, avg: avg(x.l), open: mineActs.length, late: mineActs.filter(isLate).length, last: x.l.reduce((m, i) => i.date > m ? i.date : m, '') };
  }).sort((a, b) => b.l.length - a.l.length || a.n.localeCompare(b.n));
  const bySub = [...new Set(insps.flatMap(subIdsOf))].map(id => [id, insps.filter(i => hasSub(i, id))]).map(([id, l]) => ({ s: subs[id], l, avg: avg(l), open: acts.filter(a => a.subId === id && a.status !== 'Closed').length })).sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));
  const open = acts.filter(a => a.status !== 'Closed'), late = acts.filter(isLate);
  // ---- v4.43 : tableau de bord HSE façon Intelex (tendances par mois, retards par entreprise, classement) ----
  const [allIncs, allObs] = await Promise.all([db.all('incidents'), db.all('observations')]);
  const incs = allIncs.filter(i => scope(i) && !i.deleted && i.stage !== 'draft'), obsA = allObs.filter(o => scope(o) && !o.deleted);
  const nMonths = statsF.period && statsF.period <= 90 ? 6 : 12, mNow = new Date();
  const months = [...Array(nMonths)].map((_, k) => { const d = new Date(mNow.getFullYear(), mNow.getMonth() - (nMonths - 1 - k), 1); return { key: d.toISOString().slice(0, 7), l: d.toLocaleDateString(locale(), { month: 'short' }).replace('.', '') }; });
  const inM = (l, f) => months.map(m => l.filter(x => (f(x) || '').slice(0, 7) === m.key).length);
  const trend = { inc: inM(incs, i => i.date), bad: inM(obsA.filter(o => o.type !== 'good'), o => o.date), good: inM(obsA.filter(o => o.type === 'good'), o => o.date) };
  const incP = incs.filter(i => (i.date || '') >= since), obsP = obsA.filter(o => (o.date || '') >= since);
  const lateBySub = group(late.filter(a => a.subId && subs[a.subId]), a => a.subId).map(([id, l]) => ({ s: subs[id], n: l.length })).sort((x, y) => y.n - x.n).slice(0, 8);
  const rankIds = [...new Set([...insps.flatMap(subIdsOf), ...obsP.map(o => o.subId), ...acts.map(a => a.subId)].filter(id => id && subs[id]))];
  const ranking = rankIds.map(id => { const l = insps.filter(i => hasSub(i, id)), sc = avg(l);
    const bad = obsP.filter(o => o.subId === id && o.type !== 'good').length, good = obsP.filter(o => o.subId === id && o.type === 'good').length, lt = late.filter(a => a.subId === id).length;
    return { s: subs[id], sc, n: l.length, bad, good, lt, k: (sc ?? .7) * 100 - lt * 5 - bad * 2 + good }; }).sort((x, y) => y.k - x.k);
  const eqAllK = (await pAll('equipment')).filter(e => !e.deleted && !e.bulk).map(eqNorm).filter(e => e.stock !== 'scrap');
  const eqKpi = { n: eqAllK.length, ok: eqAllK.filter(eqUsable).length }; eqKpi.pct = eqKpi.n ? Math.round(eqKpi.ok / eqKpi.n * 100) : null;
  const dashHTML = () => {
    const maxT = Math.max(1, ...months.map((_, k) => trend.inc[k] + trend.bad[k] + trend.good[k])), maxL = Math.max(1, ...lateBySub.map(x => x.n));
    const any = trend.inc.some(Boolean) || trend.bad.some(Boolean) || trend.good.some(Boolean);
    return `<div class="dash-kpi">
        <a href="#/incidents"><b class="${incP.some(incGrave) ? 'red' : ''}">${incP.length}</b><span>Incidents</span><small>${incP.filter(incGrave).length} grave${incP.filter(incGrave).length > 1 ? 's' : ''}</small></a>
        <a href="#/observations"><b>${obsP.length}</b><span>Observations</span><small>${obsP.filter(o => o.type === 'good').length} bonnes pratiques</small></a>
        <a href="#/actions"><b class="${late.length ? 'red' : ''}">${late.length}</b><span>Actions en retard</span><small>sur ${open.length} ouvertes</small></a>
        <a href="#/audits"><b>${avg(insps) === null ? '—' : Math.round(avg(insps) * 100) + ' %'}</b><span>Score PRT moyen</span><small>${insps.length} audit${insps.length > 1 ? 's' : ''}</small></a>
        <a href="#/equipment"><b class="${eqKpi.pct !== null && eqKpi.pct < 90 ? 'red' : ''}">${eqKpi.pct === null ? '—' : eqKpi.pct + ' %'}</b><span>Équipements conformes</span><small>${eqKpi.ok}/${eqKpi.n} · feux verts et contrôles à jour</small></a>
      </div>
      <div class="dash-grid">
        <div class="card dash-card"><div class="dash-h"><b>Tendance par mois</b><span class="dash-leg"><i class="l-inc"></i>Incidents<i class="l-bad"></i>Écarts<i class="l-good"></i>Bonnes pratiques</span></div>
          ${any ? `<div class="trend">${months.map((m, k) => { const t = trend.inc[k] + trend.bad[k] + trend.good[k]; return `<div class="tcol" title="${esc(m.l)} : ${trend.inc[k]} incident(s), ${trend.bad[k]} écart(s), ${trend.good[k]} bonne(s) pratique(s)"><span class="tn">${t || ''}</span><div class="tbar" style="height:${t / maxT * 100}%"><i class="l-good" style="flex:${trend.good[k]}"></i><i class="l-bad" style="flex:${trend.bad[k]}"></i><i class="l-inc" style="flex:${trend.inc[k]}"></i></div><small>${esc(m.l)}</small></div>`; }).join('')}</div>`
            : `<div class="empty-state">${ic('chart', 32)}<b>Pas encore de données</b><span class="small">Les incidents et observations s’afficheront ici mois par mois.</span></div>`}</div>
        <div class="card dash-card"><div class="dash-h"><b>Actions en retard par entreprise</b><a class="small" href="#/actions">Voir</a></div>
          ${lateBySub.length ? `<div class="hbars">${lateBySub.map(x => `<div class="hb"><span class="hb-l">${esc(x.s.name)}</span><span class="hb-t"><i style="width:${x.n / maxL * 100}%"></i></span><b>${x.n}</b></div>`).join('')}</div>`
            : `<div class="empty-state">${ic('check', 32)}<b>Aucune action en retard</b></div>`}</div>
      </div>
      <div class="card dash-card"><div class="dash-h"><b>Classement des sous-traitants</b><span class="muted small">score PRT, écarts et retards sur la période</span></div>
        ${ranking.length ? `<table class="dash-rank"><thead><tr><th>#</th><th>Entreprise</th><th>Score PRT</th><th>Audits</th><th>Écarts</th><th>Bonnes pratiques</th><th>Retards</th></tr></thead><tbody>${ranking.map((x, k) => `<tr data-href="#/sub/${x.s.id}"><td class="rk">${k + 1}</td><td><b>${esc(x.s.name)}</b></td><td>${x.sc === null ? '<span class="muted">—</span>' : `<span class="sc" style="--c:${rating(x.sc).color}">${Math.round(x.sc * 100)} %</span>`}</td><td>${x.n}</td><td class="${x.bad ? 'warn' : ''}">${x.bad}</td><td>${x.good}</td><td class="${x.lt ? 'red' : ''}">${x.lt}</td></tr>`).join('')}</tbody></table>`
          : `<div class="empty-state">${ic('users', 32)}<b>Aucune entreprise sur la période</b></div>`}</div>`;
  };
  // infractions = critères notés 0, 1 ou 2 (comme les « constats prioritaires » du rapport), audits d'entreprise uniquement
  const compAudits = insps.filter(i => subIdsOf(i).length);
  const infr = (list) => {
    const m = new Map();
    for (const i of list) for (const [ref, sc] of Object.entries(i.scores || {})) {
      if (!criterionOfRef(ref) || sc?.v === null || sc?.v === undefined || sc.v === NA) continue;
      const e = m.get(ref) || { ref, n: 0, rated: 0, subs: new Map() };
      e.rated++;
      if (typeof sc.v === 'number' && sc.v <= 2) { e.n++; subIdsOf(i).forEach(id => e.subs.set(id, (e.subs.get(id) || 0) + 1)); }
      m.set(ref, e);
    }
    return [...m.values()].filter(e => e.n).sort((a, b) => b.n - a.n || b.n / b.rated - a.n / a.rated || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  };
  const topAll = infr(compAudits);
  const infSubs = [...new Set(compAudits.flatMap(subIdsOf))].map(id => ({ id, s: subs[id], l: compAudits.filter(i => hasSub(i, id)) }))
    .map(x => ({ ...x, top: infr(x.l) })).filter(x => x.s).sort((a, b) => b.top.reduce((t, e) => t + e.n, 0) - a.top.reduce((t, e) => t + e.n, 0));
  if (statsF.infSub && !infSubs.some(x => x.id === statsF.infSub)) statsF.infSub = '';
  const critName = ref => CRIT_FR[ref] || criterionOfRef(ref)?.name || ref;
  const themeName = ref => { const t = themeOfRef(ref); return t ? (THEME_FR[t.ref] || t.name) : ''; };
  // ---- tableau de bord infractions : 3 chiffres clés + top 10 en barres (noms entiers) ----
  const infCur = () => statsF.infSub ? (infSubs.find(x => x.id === statsF.infSub)?.top || []) : topAll;
  const isLSR = ref => /LSR/.test(themeOfRef(ref)?.name || '');
  const prevAudits = statsF.period ? allInsps.filter(i => scope(i) && subIdsOf(i).length && i.date >= todayISO(-2 * statsF.period) && i.date < since) : null;
  const sum = l => l.reduce((t, e) => t + e.n, 0);
  const subRank = infSubs.map(x => ({ id: x.id, t: sum(x.top) })).sort((a, b) => b.t - a.t);
  const infDash = () => {
    const list = infCur(), tot = sum(list), lsr = sum(list.filter(e => isLSR(e.ref))), pctL = tot ? Math.round(lsr / tot * 100) : 0;
    const prev = prevAudits ? sum(infr(prevAudits.filter(i => !statsF.infSub || hasSub(i, statsF.infSub)))) : null, d = prev === null ? null : tot - prev;
    const r = statsF.infSub ? subRank.findIndex(x => x.id === statsF.infSub) + 1 : 0, first = subRank[0] && subs[subRank[0].id];
    const top = list.slice(0, 10), max = Math.max(1, ...top.map(e => e.n));
    return `<div class="idash-kpi">
        <div class="ik"><b class="red">${tot}</b><span>infractions</span>${d === null ? '' : `<small class="${d > 0 ? 'bad' : d < 0 ? 'good' : ''}">${d > 0 ? '▲ +' + d : d < 0 ? '▼ ' + d : '='} vs période préc.</small>`}</div>
        <div class="ik ring-k"><span class="ring" style="--p:${pctL}"><b>${pctL}%</b></span><span>règles vitales (LSR)<small>${lsr} sur ${tot}</small></span></div>
        <div class="ik">${statsF.infSub ? `<b>${r}<sup>${r === 1 ? 're' : 'e'}</sup></b><span>sur ${subRank.length} entreprises</span><small>(1re = la plus concernée)</small>`
          : `<b class="nm">${esc(first?.name || '—')}</b><span>la plus concernée</span><small>${subRank[0]?.t || 0} infractions</small>`}</div>
      </div>
      <div class="ihead">Top 10 des infractions${statsF.infSub ? ' · ' + esc(subs[statsF.infSub]?.name || '') : ''}</div>
      ${top.map((e, k) => `<div class="ibar ${k < 3 ? 'hot' : ''}"><span class="ibar-l">${esc(critName(e.ref))}${isLSR(e.ref) ? ' <span class="lsr">LSR</span>' : ''}</span>
        <span class="ibar-r"><span class="ibar-b"><i style="width:${Math.max(3, e.n / max * 100)}%"></i></span><b>${e.n}</b></span></div>`).join('') || '<div class="empty">Aucune infraction sur la période 👍</div>'}`;
  };
  // activité : audits par semaine (8 dernières)
  const weeks = [...Array(8)].map((_, k) => { const end = todayISO(-7 * k), start = todayISO(-7 * k - 6); return { start, end, n: allInsps.filter(i => scope(i) && i.date >= start && i.date <= end).length }; }).reverse();
  const maxW = Math.max(1, ...weeks.map(w => w.n));
  const st = Object.fromEntries(STATUSES.map(k => [k, acts.filter(a => (a.status || 'Open') === k).length]));
  const tot = Math.max(1, Object.values(st).reduce((x, y) => x + y, 0));

  view.innerHTML = `
    <div class="tabs3 four">${[[7, '7 j'], [30, '30 j'], [90, '3 mois'], [0, 'Tout']].map(([v, l]) => `<button data-per="${v}" class="${statsF.period === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${pList.length > 1 ? `<div class="chips-bar flush scope-bar"><button data-scope="all" class="${statsF.scope === 'all' ? 'on' : ''}">Tous les projets</button>${pList.map(p => `<button data-scope="${p.id}" class="${statsF.scope === p.id ? 'on' : ''}" style="--c:${esc(p.color || '#1A56A8')}"><i></i>${esc(p.name)}</button>`).join('')}</div>` : ''}
    <div class="section-head"><span>Tableau de bord HSE</span></div>
    ${dashHTML()}
    <div class="section-head"><span>Audits PRT</span></div>
    <div class="kpi-grid">
      <div><b>${insps.length}</b><span>Audits</span></div>
      <div><b style="color:${rating(avg(insps)).color === '#9E9E9E' ? 'inherit' : textTone(rating(avg(insps)).color)}">${avg(insps) === null ? '—' : Math.round(avg(insps) * 100) + '%'}</b><span>Score moyen</span></div>
      <div><b>${open.length}</b><span>Actions ouvertes</span></div>
      <div class="${late.length ? 'late' : ''}"><b>${late.length}</b><span>En retard</span></div>
    </div>

    <div class="section-head"><span>Audits par HSE</span><span class="muted small">${byHse.length} personne${byHse.length > 1 ? 's' : ''}</span></div>
    <p class="muted small" style="margin:-4px 4px 10px">Touchez un nom pour voir ses audits.</p>
    <div class="card stat-list hse-list">${byHse.map((x, k) => `
      <a class="stat-row hse-row ${k >= 5 ? 'more' : ''}" href="#/audits?hse=${encodeURIComponent(x.k)}"><span class="avatar sm">${esc(x.n.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>
        <span class="grow"><b>${esc(x.n)}</b><small class="muted">${x.l.length} audit${x.l.length > 1 ? 's' : ''} · dernier le ${dateFR(x.last).slice(0, 5)}${x.open ? ` · <span class="${x.late ? 'late' : ''}">${x.open} action${x.open > 1 ? 's' : ''} ouverte${x.open > 1 ? 's' : ''}${x.late ? ` (${x.late} en retard)` : ''}</span>` : ''}</small></span>
        ${x.avg === null ? '<span class="badge none">—</span>' : badge(x.avg)}</a>`).join('') || '<div class="empty">Aucun audit sur la période</div>'}
      ${byHse.length > 5 ? `<button type="button" class="link-btn hse-more" id="hse-more">Voir les ${byHse.length - 5} autres</button>` : ''}</div>

    <div class="section-head"><span>Activité</span><span class="muted small">audits par semaine</span></div>
    ${weeks.some(w => w.n) ? `<div class="card week-chart">${weeks.map(w => `<div class="wcol"><span class="wn">${w.n || ''}</span><i style="height:${w.n / maxW * 100}%"></i><small>${w.start.slice(8, 10)}/${w.start.slice(5, 7)}</small></div>`).join('')}</div>` : `<div class="card empty-state">${ic('chart', 32)}<b>Aucun audit sur les 8 dernières semaines</b><span class="small">Le graphique apparaîtra dès le premier audit.</span></div>`}

    <div class="section-head"><span>Entreprises</span><span class="muted small">score moyen sur la période</span></div>
    <div class="card stat-list">${bySub.map(x => `
      <a class="stat-row" href="#/sub/${x.s?.id}"><span class="mono xs" style="--c:${esc(x.s?.color || '#9E9E9E')}">${esc(abbr(x.s?.name))}</span>
        <span class="grow"><b>${esc(x.s?.name || '—')}</b><small class="muted">${typeOf(x.s).label} · ${x.l.length} audit${x.l.length > 1 ? 's' : ''}${x.open ? ` · <span class="${acts.some(a => a.subId === x.s?.id && isLate(a)) ? 'late' : ''}">${x.open} action${x.open > 1 ? 's' : ''}</span>` : ''}</small></span>
        ${x.avg === null ? '<span class="badge none">—</span>' : badge(x.avg)}</a>`).join('') || '<div class="empty">Aucun audit sur la période</div>'}</div>

    <div class="section-head"><span>Actions</span><span class="muted small">${acts.length} au total</span></div>
    <div class="card">
      <div class="stack">${STATUSES.map(k => st[k] ? `<i class="st-${k.replace(' ', '')}" style="width:${st[k] / tot * 100}%"></i>` : '').join('')}</div>
      <div class="stack-legend">${STATUSES.filter(k => k !== 'To verify' || st[k]).map(k => `<span><i class="kdot st-${k.replace(' ', '')}"></i>${STATUS_COL[k]} <b>${st[k]}</b></span>`).join('')}</div>
      <div class="stack-legend">${PRIOS.map(p => `<span class="prio-txt p-${p}">${PRIO_FR[p]} <b>${open.filter(a => a.priority === p).length}</b></span>`).join('')}<span class="muted small">(ouvertes)</span></div>
    </div>


    <div class="section-head"><span>Infractions</span><span class="muted small">critères notés 0 à 2</span></div>
    <div class="card idash">
      <select class="in f-sel ${statsF.infSub ? 'set' : ''}" id="inf-sub"><option value="">Toutes les entreprises</option>${infSubs.map(x => `<option value="${x.id}" ${x.id === statsF.infSub ? 'selected' : ''}>${esc(x.s.name)}</option>`).join('')}</select>
      <div id="inf-rows">${infDash()}</div>
    </div>

    <button class="btn block primary" id="st-x" style="margin-top:12px">${ic('download')} Exporter ces statistiques (Excel)</button>
    <button class="btn block" id="st-bi" style="margin-top:8px">${ic('download')} Excel données (Power BI) — une ligne par audit</button>`;
  view.addEventListener('click', e => {
    const p = e.target.closest('[data-per]'); if (p) { statsF.period = +p.dataset.per; render(); return; }
    const sc = e.target.closest('[data-scope]'); if (sc) { statsF.scope = sc.dataset.scope; render(); return; }
    if (e.target.closest('#hse-more')) { view.querySelector('.hse-list').classList.add('all'); e.target.closest('#hse-more').remove(); return; }
  });
  $('#inf-sub')?.addEventListener('change', e => { statsF.infSub = e.target.value; e.target.classList.toggle('set', !!statsF.infSub); $('#inf-rows').innerHTML = infDash(); });
  $('#st-bi').onclick = () => exportPowerBI().catch(e => toast('Erreur export : ' + e.message, 4000));
  $('#st-x').onclick = async () => {
    const XLSX = await lib('xlsx'), wb = XLSX.utils.book_new();
    const period = statsF.period ? `${statsF.period} derniers jours` : 'toute la période';
    const head = [[BRAND.name + ' — Pilotage'], [`Périmètre : ${scopeName} · ${period} · édité le ${dateFR(todayISO())}`], []];
    const sh1 = XLSX.utils.aoa_to_sheet([...head, ['HSE', 'Audits', 'Score moyen', 'Actions ouvertes', 'Dernier audit'], ...byHse.map(x => [x.n, x.l.length, x.avg === null ? '' : Math.round(x.avg * 1000) / 10 + ' %', x.open, dateFR(x.last)])]);
    const sh2 = XLSX.utils.aoa_to_sheet([...head, ['Entreprise', 'Type', 'Audits', 'Score moyen', 'Actions ouvertes'], ...bySub.map(x => [x.s?.name, typeOf(x.s).label, x.l.length, x.avg === null ? '' : Math.round(x.avg * 1000) / 10 + ' %', x.open])]);
    const sh3 = XLSX.utils.aoa_to_sheet([...head, ['Date', 'Projet', 'Entreprise', 'HSE', 'Référence', 'Score'], ...insps.sort((a, b) => a.date.localeCompare(b.date)).map(i => [dateFR(i.date), projects.find(p => p.id === pid(i))?.name || '', auditLabel(i, subs), who(i), i.ref, pctOf(i) === null ? '' : Math.round(pctOf(i) * 1000) / 10 + ' %'])]);
    [sh1, sh2, sh3].forEach(sh => { sh['!cols'] = [{ wch: 28 }, { wch: 18 }, { wch: 22 }, { wch: 18 }, { wch: 34 }, { wch: 10 }]; });
    const infLine = (e, k) => [k + 1, e.ref, critName(e.ref), themeName(e.ref), e.n, e.rated, Math.round(e.n / e.rated * 1000) / 10 + ' %'];
    const sh4 = XLSX.utils.aoa_to_sheet([...head, ['Rang', 'Réf.', 'Critère', 'Thème', 'Infractions (note 0–2)', 'Fois noté', 'Taux', 'Entreprises concernées'], ...topAll.slice(0, 10).map((e, k) => [...infLine(e, k), [...e.subs.keys()].map(id => subs[id]?.name).join(', ')])]);
    const sh5 = XLSX.utils.aoa_to_sheet([...head, ['Entreprise', 'Rang', 'Réf.', 'Critère', 'Thème', 'Infractions (note 0–2)', 'Fois noté', 'Taux', 'Objectif (à remplir)'], ...infSubs.flatMap(x => x.top.slice(0, 10).map((e, k) => [x.s.name, ...infLine(e, k), '']))]);
    sh4['!cols'] = [{ wch: 6 }, { wch: 7 }, { wch: 40 }, { wch: 30 }, { wch: 12 }, { wch: 10 }, { wch: 9 }, { wch: 40 }];
    sh5['!cols'] = [{ wch: 22 }, { wch: 6 }, { wch: 7 }, { wch: 40 }, { wch: 30 }, { wch: 12 }, { wch: 10 }, { wch: 9 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, sh1, 'Par HSE'); XLSX.utils.book_append_sheet(wb, sh2, 'Par entreprise'); XLSX.utils.book_append_sheet(wb, sh3, 'Audits');
    XLSX.utils.book_append_sheet(wb, sh4, 'Top 10 infractions'); XLSX.utils.book_append_sheet(wb, sh5, 'Infractions par entreprise');
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    readySheet(new File([out], `PRT-pilotage-${todayISO()}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  };
}

// ---------- personnalisation du rapport PDF (page de garde) ----------
const SECTION_LABELS = {
  findings: ['Constats prioritaires', 'critères notés 0 à 2'], actions: ['Actions correctives', 'tableau à suivre par l’entreprise'],
  plan: ['Localisation sur le plan', 'plan + zoom sur la zone'], details: ['Détail des constats', 'tous les critères évalués'],
  photos: ['Photos', 'avec légendes'], guide: ['Guide de lecture', 'barème et méthode de calcul'],
};
async function vReport(id) {
  const insp = await db.get('inspections', id);
  if (!insp || isLocked(insp) || !cloud.can('export')) return vNotFound();
  const { subs } = await maps();
  setTop({ title: 'Rapport PDF', sub: auditLabel(insp, subs), back: '#/insp/' + id });
  const lastLang = await db.getMeta('reportLang');
  const fresh0 = !insp.report?.lang;
  insp.report = { ...REPORT_DEFAULTS, ...(insp.report || {}), sections: { ...REPORT_DEFAULTS.sections, ...(insp.report?.sections || {}) } };
  const R = insp.report;
  // nouvelle langue par défaut = la dernière utilisée
  if (fresh0 && lastLang && lastLang !== R.lang) { if (R.title === REPORT_TITLES[R.lang]) R.title = REPORT_TITLES[lastLang]; R.lang = lastLang; }
  // mention au-dessus du nom de l'entreprise (« SOUS-TRAITANT », « PRESTATAIRE »…) : automatique selon la langue, ou personnalisée
  const ids = subIdsOf(insp);
  const kindKey = ids.length === 1 ? (subs[insp.subId]?.type === 'sub' ? 'sub' : 'entreprise') : ids.length ? 'multi' : 'zone';
  const kindAuto = () => (RTXT[R.lang] || RTXT.en).type[kindKey];
  const kindOf = () => (R.kind || '').trim() ? R.kind.trim().toUpperCase() : kindAuto();
  const save = debounce(() => db.put('inspections', insp), 300);
  onCleanup(() => save.flush());
  view.innerHTML = `
    <div class="report-preview">
      <div class="rp-band">${esc(R.title)}</div>
      <div class="rp-body"><small id="rp-kind">${esc(kindOf())}</small><b>${esc(auditLabel(insp, subs))}</b>
        <span>${dateFR(insp.date)} · ${esc(insp.inspectors || '')}</span></div>
    </div>
    <div class="section-head"><span>Page de garde</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Langue du rapport</label>
      <div class="seg" id="r-lang"><button type="button" data-lang="en" class="${R.lang !== 'fr' ? 'on' : ''}">English</button><button type="button" data-lang="fr" class="${R.lang === 'fr' ? 'on' : ''}">Français</button></div>
      <label class="f">Titre du rapport</label><input class="in" data-r="title" value="${esc(R.title)}">
      <label class="f">Mention au-dessus du nom</label><input class="in" data-r="kind" value="${esc(R.kind || '')}" placeholder="${esc(kindAuto())} (automatique)">
      <label class="f">À l’attention de</label><input class="in" data-r="to" value="${esc(R.to)}" placeholder="ex. Direction de chantier ${esc(subIdsOf(insp).length === 1 ? subs[insp.subId]?.name || '' : '')}">
      <label class="f">Synthèse</label><textarea class="in" data-r="summary" rows="5" placeholder="Message d’introduction : contexte de la visite, points forts, priorités…">${esc(R.summary)}</textarea>
    </div>
    <div class="section-head"><span>Informations de l’audit</span></div>
    <div class="card">
      <label class="f" style="margin-top:0">Projet / chantier</label><input class="in" data-i="site" value="${esc(insp.site || '')}">
      <label class="f">Zone</label><input class="in" data-i="zone" autocomplete="off" value="${esc(insp.zone || '')}">
      <div class="btns" style="margin-bottom:0"><div><label class="f">Inspecteur(s)</label><input class="in" data-i="inspectors" list="hse-list" value="${esc(insp.inspectors || '')}" autocomplete="off"></div>
      <div><label class="f">Date</label><input class="in" type="date" data-i="date" value="${esc(insp.date)}"></div></div>
    </div>
    <div class="section-head"><span>Contenu du rapport</span></div>
    <div class="perm-list">${Object.entries(SECTION_LABELS).map(([k, [l, h]]) => `<label class="perm-row"><span class="grow"><b>${l}</b><small>${h}</small></span><input type="checkbox" class="switch" data-sec="${k}" ${R.sections[k] ? 'checked' : ''}></label>`).join('')}</div>
    <button class="btn primary big" id="gen" style="margin-top:14px">${ic('file')} Générer le PDF</button>
    <button class="link-btn" id="reset-r" style="display:block;margin:8px auto">Rétablir les textes par défaut</button>`;
  zonePicker(view.querySelector('[data-i=zone]'));
  view.addEventListener('input', e => {
    const r = e.target.dataset.r, i = e.target.dataset.i;
    if (r) { R[r] = e.target.value; if (r === 'title') view.querySelector('.rp-band').textContent = e.target.value; if (r === 'kind') $('#rp-kind').textContent = kindOf(); save(); }
    if (i) { insp[i] = e.target.value; save(); }
  });
  view.addEventListener('change', e => { const k = e.target.dataset.sec; if (k) { R.sections[k] = e.target.checked; save(); } });
  $('#r-lang').onclick = e => {
    const b = e.target.closest('[data-lang]'); if (!b || b.dataset.lang === R.lang) return;
    if (!R.title || R.title === REPORT_TITLES[R.lang]) { R.title = REPORT_TITLES[b.dataset.lang]; view.querySelector('[data-r=title]').value = R.title; view.querySelector('.rp-band').textContent = R.title; }
    R.lang = b.dataset.lang; db.setMeta('reportLang', R.lang);
    $('#rp-kind').textContent = kindOf(); view.querySelector('[data-r=kind]').placeholder = kindAuto() + ' (automatique)';
    $('#r-lang').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); save.flush();
  };
  $('#reset-r').onclick = () => { const lang = R.lang || 'en'; insp.report = { ...REPORT_DEFAULTS, lang, title: REPORT_TITLES[lang], sections: { ...REPORT_DEFAULTS.sections } }; save.flush(); render(); };
  $('#gen').onclick = async () => {
    save.flush();
    const btn = $('#gen'); btn.disabled = true; btn.textContent = 'Génération…';
    try { const blob = await buildPDF(insp); readySheet(new File([blob], `${insp.ref}.pdf`, { type: 'application/pdf' })); }
    catch (err) { console.error(err); toast('Erreur : ' + err.message, 4000); }
    btn.disabled = false; btn.innerHTML = `${ic('file')} Générer le PDF`;
  };
}

/** Confidentialité (RGPD) : ce que l'app enregistre, pourquoi, qui le voit, combien de temps, vos droits */
async function vPrivacy(q) {
  // v5.0 : quatre rubriques séparées (Réglages → Informations légales) ; sans rubrique demandée, la page complète
  const sec = q?.get('s') || '', TT = { legal: 'Mentions légales', terms: 'Conditions d’utilisation', lic: 'Licences open source' };
  setTop({ title: TT[sec] || 'Confidentialité', sub: TT[sec] ? 'Informations légales' : sec === 'data' ? 'Vos données et vos droits' : 'Vos données · mentions légales', back: '#/settings' });
  const to = await helpTo();
  view.innerHTML = `<div class="card prose" data-sec="data">
    <h3 style="margin-top:0">Ce que l’app enregistre</h3><p>Votre nom, votre adresse email, votre fonction, votre entreprise et votre supérieur direct ; ce que vous saisissez (observations, audits, incidents, permis, actions…) avec les photos et signatures ; la date de chaque saisie. Si vous activez les notifications : l’adresse technique de votre téléphone pour vous les envoyer.</p>
    <h3>Pourquoi</h3><p>Uniquement pour la gestion HSE du chantier : suivi de la sécurité, des actions et des approbations. Aucune publicité, aucune revente, aucun suivi de localisation.</p>
    <h3>Qui les voit</h3><p>Selon vos droits : vos propres éléments, ceux qui vous sont assignés et les registres du projet. Les administrateurs du projet voient tout. Les données sont hébergées chez Supabase (serveur en Union européenne, Paris).</p>
    <h3>Combien de temps</h3><p>Les enregistrements HSE (incidents, permis, audits, actions) sont conservés aussi longtemps que l’exigent les obligations légales et contractuelles du chantier. Un compte supprimé n’est plus conservé ; ses enregistrements HSE restent, rattachés à un administrateur.</p>
    <h3>Vos droits</h3><p>Vous pouvez demander à consulter, corriger ou supprimer vos données personnelles, ou la suppression de votre compte${to ? ` : écrivez à <a href="mailto:${esc(to)}">${esc(to)}</a>` : ' auprès de l’administrateur de l’app'}.</p>
    <p class="muted small">Vous pouvez couper les notifications à tout moment dans Réglages → Notifications.</p>
    <h3>Stockage sur le téléphone, pas de cookies</h3><p>L’app n’utilise ni cookies publicitaires, ni outil de statistiques, ni traceur. Elle garde seulement sur l’appareil ce qui lui est nécessaire pour fonctionner, même hors ligne (votre session et une copie de vos données de chantier). Ce stockage est strictement technique : aucun bandeau de consentement n’est donc requis.</p>
    <h3>Services utilisés</h3><ul>
      <li><b>Supabase</b> (Union européenne, Paris) : base de données, photos et comptes.</li>
      <li><b>GitHub Pages</b> (GitHub Inc., États-Unis) : diffusion du code de l’application uniquement ; aucune donnée de chantier n’y est stockée.</li>
      <li><b>Notifications</b> : transmises chiffrées par le service de votre téléphone (Apple ou Google) si vous les activez.</li>
      <li><b>Suivi des pannes</b> (Sentry, serveur en Allemagne) : si l’app rencontre une erreur, l’erreur, l’écran concerné et le type d’appareil sont envoyés pour la corriger. Ni votre nom, ni votre email, ni ce que vous avez saisi.</li>
      <li><b>Assistant IA</b> (facultatif, Google Gemini) : seulement quand vous touchez un bouton « IA », la photo ou le PDF choisi est envoyé pour analyse. L’IA propose, vous validez toujours. N’y envoyez ni visage reconnaissable ni document confidentiel. L’assistant peut être coupé pour tout un projet.</li></ul>
    <h3>Données sensibles</h3><p>Les informations sur une personne blessée lors d’un incident sont des données de santé : seuls les administrateurs et les personnes chargées de l’incident y ont accès.</p></div>
  <div class="card prose" id="legal" data-sec="legal">
    <h3 style="margin-top:0">Mentions légales</h3>
    <p><b>Éditeur</b> : Axel Girard${to ? ` — contact : <a href="mailto:${esc(to)}">${esc(to)}</a>` : ''}.<br><b>Hébergement de l’application</b> : GitHub Pages, GitHub Inc., 88 Colin P. Kelly Jr. Street, San Francisco, CA 94107, États-Unis.<br><b>Hébergement des données</b> : Supabase, serveurs dans l’Union européenne (Paris).<br>Version ${APP_VERSION}.</p>
</div><div class="card prose" data-sec="terms">
    <h3 style="margin-top:0">Conditions d’utilisation</h3><ul>
      <li>L’app est un outil professionnel de gestion HSE du chantier, accessible uniquement sur invitation.</li>
      <li>Votre compte est personnel : ne partagez pas votre mot de passe.</li>
      <li>N’enregistrez que des informations utiles à la sécurité du chantier ; pas de photo sans rapport ni de propos injurieux.</li>
      <li>Ce qui est saisi doit être exact : les fiches servent au suivi HSE et peuvent être exportées pour les rapports du chantier.</li>
      <li>Un administrateur peut modifier vos droits, bloquer ou supprimer un compte, notamment en cas d’usage contraire à ces règles ou à la fin de votre mission.</li>
      <li>L’app est fournie telle quelle ; elle ne remplace ni les procédures HSE du chantier ni l’alerte des secours en cas d’urgence.</li></ul>
</div><div class="card prose" data-sec="lic">
    <h3 style="margin-top:0">Licences open source</h3><p class="small">L’app utilise ces bibliothèques libres, chacune sous sa licence :</p>
    <ul class="small"><li>Supabase JS — MIT</li><li>jsPDF et jspdf-autotable — MIT</li><li>ExcelJS — MIT</li><li>SheetJS — Apache 2.0</li><li>PDF.js — Apache 2.0</li><li>jsQR — Apache 2.0</li><li>qrcode-generator — MIT</li><li>Sentry SDK — MIT</li></ul>
    <p class="small">Police système de l’appareil. Icônes et illustrations créées pour l’application.</p></div>
    <p class="muted small" style="text-align:center;margin:12px 0 4px">${esc(BRAND.name)} · version ${APP_VERSION}</p>`;
  if (sec) view.querySelectorAll('[data-sec]').forEach(c => { c.hidden = c.dataset.sec !== sec; });
}
// ---------- Lifting plans (v4.61) ----------
// Le document complet reste sur SharePoint (lien) ; l'app garde l'essentiel du terrain : grue, charge / rayon / capacité,
// période, équipe, et la position de la grue avec sa portée sur le plan. Créé par un conducteur, validé par la personne choisie (ex. Icham).
const LIFT_CRANES = { mobile: 'Grue mobile', tower: 'Grue à tour', self: 'Grue automotrice / montage rapide', crawler: 'Grue sur chenilles', telehandler: 'Chariot télescopique', other: 'Autre engin' };
const LIFT_ST = { draft: ['Brouillon', '#9AA6B8'], pending: ['En validation', '#F5B400'], approved: ['Validé', '#2E7D32'], refused: ['Refusé', '#C62828'], closed: ['Terminé', '#607D8B'], cancelled: ['Annulé', '#9E9E9E'] };
const liftState = l => l.status === 'approved' && l.endDate && l.endDate < todayISO() ? 'closed' : l.status;
const liftActive = (l, d = todayISO()) => l.status === 'approved' && !l.deleted && (!l.startDate || l.startDate <= d) && (!l.endDate || l.endDate >= d);
const liftChip = l => { const [fr, c] = LIFT_ST[liftState(l)] || LIFT_ST.draft; return `<span class="stage-chip" style="--sc:${c}">${fr}</span>`; };
/** taux d'utilisation de la grue au rayon prévu (charge brute / capacité) */
const liftUse = l => l.maxLoad > 0 && l.capacity > 0 ? l.maxLoad / l.capacity : null;
const liftReach = (l, plan) => plan?.scale?.mPerW && l.radius > 0 ? l.radius / plan.scale.mPerW : l.reach || null;
const liftUseHTML = l => { const u = liftUse(l); if (u === null) return '<span class="muted">—</span>'; const p = Math.round(u * 100), c = u > 1 ? 'var(--red-tx)' : u > .9 ? 'var(--orange-tx)' : 'var(--green-tx)'; return `<b style="color:${c}">${p} %</b>`; };
const LIFT_COLORS = ['#1565C0', '#C62828', '#6A1B9A', '#00838F', '#EF6C00', '#2E7D32'];
const liftColor = l => LIFT_COLORS[[...String(l.crane?.model || l.id)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % LIFT_COLORS.length];
/** problèmes qui empêchent le levage (affichés sur la fiche et dans le permis de levage) */
function liftIssues(l, d = todayISO()) {
  const out = [];
  if (l.status !== 'approved') out.push('Plan de levage pas encore validé');
  if (l.startDate && d < l.startDate) out.push('Pas encore commencé (début le ' + dateFR(l.startDate) + ')');
  if (l.endDate && d > l.endDate) out.push('Période terminée (fin le ' + dateFR(l.endDate) + ')');
  if (l.crane?.inspection && l.crane.inspection < d) out.push('Contrôle de la grue expiré (' + dateFR(l.crane.inspection) + ')');
  else if (l.crane?.inspection && l.endDate && l.crane.inspection < l.endDate) out.push('Le contrôle de la grue expire avant la fin (' + dateFR(l.crane.inspection) + ')');
  const u = liftUse(l); if (u !== null && u > 1) out.push('Charge supérieure à la capacité de la grue au rayon prévu');
  return out;
}
async function newLift() {
  const l = await db.put('lifts', { ref: '', rev: 'R0', title: '', owner: cloud.uid(), projectId: PROJECT?.id || DEFAULT_PROJECT, status: 'draft', approver: null,
    subId: null, company: '', startDate: todayISO(), endDate: todayISO(7), link: '', crane: { type: 'mobile', model: '', supplier: '', serial: '', inspection: '' },
    maxLoad: null, radius: null, capacity: null, windMax: null, supName: '', supPhone: '', opName: '', interference: '', planId: null, pin: null, reach: null, notes: '' });
  markFresh(l); location.hash = '#/lift/' + l.id;
}
async function vLiftList() {
  setTop({ title: 'Plans de levage', sub: PROJECT?.name || '' });
  await loadDir();
  const { subs } = await maps();
  const canNew = !cloud.enabled || cloud.canEdit('permit');
  const all = (await pAll('lifts')).filter(l => !l.deleted && (l.status !== 'draft' || isMine(l))).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  const F = { today: ['Aujourd’hui', l => liftActive(l)], todo: ['En validation', l => l.status === 'pending'], draft: ['Brouillons / refusés', l => ['draft', 'refused'].includes(l.status)], all: ['Tous', () => true] };
  if (!liftF.st) liftF.st = all.some(l => liftActive(l)) ? 'today' : 'all';
  const card = l => `<a class="card link inc-card" href="#/lift/${l.id}">
    <div class="row" style="gap:8px">${liftChip(l)}<span class="grow"></span><span class="muted small">${dateFR(l.startDate)} → ${dateFR(l.endDate)}</span></div>
    <div class="act-title">${esc(l.title || 'Plan de levage à compléter')}</div>
    <div class="muted small act-meta"><span class="ellip">${esc([l.ref ? l.ref + (l.rev ? ' ' + l.rev : '') : '', l.crane?.model || LIFT_CRANES[l.crane?.type] || '', subs[l.subId]?.name || l.company, l.maxLoad ? l.maxLoad + ' t' + (l.radius ? ' à ' + l.radius + ' m' : '') : ''].filter(Boolean).join(' · '))}</span>${liftUse(l) !== null ? ' · ' + liftUseHTML(l) : ''}</div></a>`;
  const draw = () => {
    const list = all.filter(F[liftF.st][1]);
    $('#lbody').innerHTML = `<div class="seg obs-filter">${Object.entries(F).map(([k, [lb, f]]) => `<button type="button" data-ls="${k}" class="${liftF.st === k ? 'on' : ''}">${lb}<b>${all.filter(f).length}</b></button>`).join('')}</div>
      ${list.length ? list.map(card).join('') : `<div class="empty-state card">${ic('crane', 32)}<b>${liftF.st === 'today' ? 'Aucun levage prévu aujourd’hui' : 'Aucun plan de levage'}</b><span>Le conducteur crée le plan de levage (lien vers le PDF SharePoint), la personne choisie le valide, puis la grue apparaît sur le plan avec sa portée.</span></div>`}`;
  };
  view.innerHTML = `${canNew ? `<button class="btn primary big mod-new" id="l-new">${ic('plus')} Nouveau plan de levage</button>` : ''}
    <a class="card link set-row" href="#/map?view=lift" style="display:flex;align-items:center;gap:12px;margin-bottom:12px">${ic('map', 20)}<span class="grow"><b>Levages du jour sur le plan</b><small class="muted" style="display:block">Grues, portées et croisements</small></span>${ic('chevron', 18)}</a>
    <div id="lbody"></div>`;
  draw();
  $('#l-new')?.addEventListener('click', newLift);
  view.addEventListener('click', e => { const b = e.target.closest('[data-ls]'); if (b) { liftF.st = b.dataset.ls; draw(); } });
}
const liftF = { st: null };
let MAP_PV = null; // visionneuse du plan général (taille de l'image pour les croisements de grues)
async function vLift(id) {
  const l = await db.get('lifts', id);
  if (!l || l.deleted) return vNotFound();
  ghost('lifts', l);
  l.crane ||= {};
  await loadDir();
  const { subs, subList, plans, planList } = await maps();
  const owner = !teamOn() || !l.owner || l.owner === cloud.uid(), admin = cloud.enabled && cloud.isAdmin();
  const edit = ['draft', 'refused'].includes(l.status) && (owner || admin) && (!cloud.enabled || cloud.canEdit('permit'));
  const myTurn = l.status === 'pending' && (l.approver === cloud.uid() || admin);
  // v4.86 : lifting plan validé → permis de levage (lifting plan + RAMS) → permis approuvé = levage autorisé
  const lperm = (await pAll('permits')).filter(p => !p.deleted && p.liftId === l.id && !['cancelled', 'refused'].includes(p.status)).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0] || null;
  const lpRams = lperm?.ramsId ? await db.get('rams', lperm.ramsId) : null;
  const permOK = lperm && ['approved', 'closed'].includes(lperm.status);
  setTop({ title: l.ref ? `Plan de levage ${l.ref}` : 'Nouveau plan de levage', sub: l.title || '', back: '#/lifts' });
  const save = debounce(() => db.put('lifts', l), 300); onCleanup(() => save.flush());
  const plan = plans[l.planId] || planList[0];
  const issues = liftIssues(l);
  const comp = subs[l.subId]?.name || l.company || '—';
  const head = `<div class="card inc-head">
    <div class="row wrap" style="gap:8px">${liftChip(l)}${l.rev ? `<span class="stage-chip draft">${esc(l.rev)}</span>` : ''}<span class="grow"></span><span class="muted small">${dateFR(l.startDate)} → ${dateFR(l.endDate)}</span></div>
    <div class="act-head-title">${esc(l.title || 'Plan de levage à compléter')}</div>
    <div class="muted small">${esc([l.ref, comp].filter(x => x && x !== '—').join(' · '))}</div>
    ${l.status === 'refused' ? `<div class="flow-refused">${ic('x', 18)}<span><b>Refusé par ${esc(personFull(l.refusal?.by))}</b><small>${esc(l.refusal?.note || '')}</small></span></div>` : ''}
    ${l.status === 'approved' && issues.length ? `<div class="flow-refused">${ic('alert', 18)}<span><b>Levage non autorisé aujourd’hui</b><small>${issues.map(esc).join(' · ')}</small></span></div>` : ''}
    ${l.status === 'approved' && !issues.length && permOK ? `<div class="lift-ok">${ic('check', 18)}<span><b>Levage autorisé aujourd’hui</b><small>Validé par ${esc(personFull(l.approval?.by, '—'))}${l.approval?.at ? ' le ' + dateFR(l.approval.at.slice(0, 10)) : ''}</small></span></div>` : ''}
    ${l.status === 'approved' ? `<div class="lp-perm ${permOK ? 'ok' : ''}"><span class="lp-step">${ic('permit', 18)}</span><span class="grow"><b>${lperm ? `Permis de levage ${esc(lperm.ref || '')}` : 'Étape suivante : le permis de levage'}</b>
      <small>${lperm ? esc([PSTATUS[lperm.status]?.fr, lpRams ? 'RAMS ' + (lpRams.ref || lpRams.name) : 'RAMS à choisir'].filter(Boolean).join(' · ')) : 'Levage autorisé seulement quand le permis (plan de levage + RAMS) est approuvé.'}</small></span>
      ${lperm ? `<a class="btn small-btn" href="#/permit/${lperm.id}">Ouvrir</a>` : (!cloud.enabled || cloud.can('permit')) ? `<button class="btn primary small-btn" id="l-mkperm">${ic('plus', 16)} Créer le permis</button>` : ''}</div>` : ''}
    ${teamOn() && (l.approvals || l.status === 'pending') ? permitStepper(l, flowOf('lift')) : ''}
    <div class="flow-btns">${edit ? `<button class="btn primary block" data-lgo="submit">${ic('check', 18)} Envoyer pour validation</button>`
      : myTurn ? `<div class="flow-2"><button class="btn danger" data-lgo="refuse">${ic('x', 18)} Refuser</button><button class="btn primary" data-lgo="approve">${ic('check', 18)} Valider</button></div>`
      : l.status === 'pending' ? `<p class="flow-wait">${ic('clock', 18)}<span>En attente de <b>${esc(personFull(l.approver, '—'))}</b> · étape ${(l.step || 0) + 1} / ${flowOf('lift').length} (${esc(flowL('lift', l.step || 0))})</span></p>`
      : l.status === 'approved' && owner ? `<div class="flow-2"><button class="btn" data-lgo="revise">${ic('edit', 18)} Nouvelle révision</button><button class="btn" data-lgo="close">Terminer</button></div>` : ''}</div>
    ${l.link ? `<a class="btn block" href="${esc(l.link)}" target="_blank" rel="noopener" style="margin-top:8px">${ic('file', 18)} Ouvrir le plan de levage complet (SharePoint)</a>` : ''}
  </div>`;
  const kv = (k, v) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;
  const sum = `<div class="section-head"><span>Grue et charge</span></div><div class="card">
      ${kv('Engin', esc([LIFT_CRANES[l.crane.type] || '', l.crane.model].filter(Boolean).join(' · ') || '—'))}
      ${kv('Loueur / propriétaire', esc(l.crane.supplier || '—'))}
      ${kv('Contrôle de la grue valable jusqu’au', l.crane.inspection ? dateFR(l.crane.inspection) : '—')}
      ${kv('Charge brute max (pire cas)', l.maxLoad ? l.maxLoad + ' t' : '—')}
      ${kv('Rayon', l.radius ? l.radius + ' m' : '—')}
      ${kv('Capacité à ce rayon', l.capacity ? l.capacity + ' t' : '—')}
      ${kv('Utilisation', liftUseHTML(l))}
      ${kv('Vent maximum', l.windMax ? l.windMax + ' km/h' : '—')}
    </div>
    <div class="section-head"><span>Équipe</span></div><div class="card">
      ${kv('Lifting supervisor', esc(l.supName || '—') + (l.supPhone ? ` · <a href="tel:${esc(l.supPhone.replace(/\s/g, ''))}">${esc(l.supPhone)}</a>` : ''))}
      ${kv('Grutier', esc(l.opName || '—'))}
      ${(l.approvals || []).length ? flowOf('lift').map((S, k) => { const a = l.approvals.find(x => x.step === k); return kv(S.l, esc(a ? personFull(a.by, '—') : k === (l.step || 0) && l.status === 'pending' ? 'en attente de ' + personFull(l.approver, '—') : '—')); }).join('') : kv('Validé par', esc(personFull(l.approval?.by || l.approver, '—')))}
    </div>
    ${l.interference || l.notes ? `<div class="section-head"><span>Consignes</span></div><div class="card">${l.interference ? `<p style="margin-top:0"><b>Interférences / rotation :</b> ${esc(l.interference)}</p>` : ''}${l.notes ? `<p style="margin-bottom:0">${esc(l.notes)}</p>` : ''}</div>` : ''}`;
  const f = (lab, k, type = 'text', extra = '') => `<label class="f">${lab}</label><input class="in" data-x="${k}" type="${type}" value="${esc(l[k] ?? '')}" ${extra}>`;
  const cf = (lab, k, type = 'text', extra = '') => `<label class="f">${lab}</label><input class="in" data-c="${k}" type="${type}" value="${esc(l.crane[k] ?? '')}" ${extra}>`;
  const form = `<div class="card ai-card"><span class="set-ic">${ic('bulb', 20)}</span><div class="grow"><b>Remplir avec l’IA</b><small>Déposez le PDF du plan de levage (téléchargé depuis SharePoint) : l’IA remplit les champs, vous vérifiez. Le PDF n’est pas conservé.</small></div><label class="btn">${ic('upload', 18)} Choisir le PDF<input type="file" accept="application/pdf,.pdf" class="hidden-input" id="l-ai"></label></div>
    <div class="section-head"><span>Le plan de levage</span></div><div class="card" id="l-form">
      <div class="btns" style="margin:0"><div>${f('N° <span class="req">*</span>', 'ref', 'text', 'placeholder="ex. LP-016"')}</div><div>${f('Révision', 'rev', 'text', 'placeholder="R0"')}</div></div>
      ${f('Opération <span class="req">*</span>', 'title', 'text', 'placeholder="ex. Pose des chambres fibre VKE"')}
      <label class="f">Entreprise</label><select class="in" data-x="subId"><option value="">${esc(mainCo())} / autre</option>${subList.filter(s => !s.archived).sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="${s.id}" ${s.id === l.subId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      <div class="btns" style="margin:0"><div>${f('Début <span class="req">*</span>', 'startDate', 'date')}</div><div>${f('Fin <span class="req">*</span>', 'endDate', 'date')}</div></div>
      ${f('Lien SharePoint du PDF complet <span class="muted small">(facultatif)</span>', 'link', 'url', 'placeholder="https://…sharepoint.com/…" inputmode="url" autocomplete="off"')}
    </div>
    <div class="section-head"><span>Grue et charge</span></div><div class="card">
      <label class="f">Engin <span class="req">*</span></label><select class="in" data-c="type">${Object.entries(LIFT_CRANES).map(([k, v]) => `<option value="${k}" ${l.crane.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      ${cf('Modèle <span class="req">*</span>', 'model', 'text', 'placeholder="ex. Liebherr LTM 1250-5.1, MK140"')}
      ${cf('Loueur / propriétaire', 'supplier')}
      ${cf('Contrôle de la grue valable jusqu’au (VGP / Vinçotte) <span class="req">*</span>', 'inspection', 'date')}
      <div class="btns" style="margin:0"><div>${f('Charge brute max (t) <span class="req">*</span>', 'maxLoad', 'number', 'inputmode="decimal" step="0.1" placeholder="pièce + accessoires"')}</div><div>${f('Rayon (m) <span class="req">*</span>', 'radius', 'number', 'inputmode="decimal" step="0.1"')}</div></div>
      <div class="btns" style="margin:0"><div>${f('Capacité à ce rayon (t) <span class="req">*</span>', 'capacity', 'number', 'inputmode="decimal" step="0.1" placeholder="abaque de la grue"')}</div><div>${f('Vent max (km/h)', 'windMax', 'number', 'inputmode="numeric"')}</div></div>
      <p class="muted small" id="l-use" style="margin:8px 0 0">Utilisation : ${liftUseHTML(l)}</p>
    </div>
    <div class="section-head"><span>Équipe et consignes</span></div><div class="card">
      <div class="btns" style="margin:0"><div>${f('Lifting supervisor <span class="req">*</span>', 'supName')}</div><div>${f('Téléphone', 'supPhone', 'tel', 'inputmode="tel"')}</div></div>
      ${f('Grutier', 'opName')}
      <label class="f">Interférences, rotation interdite, autre grue</label><textarea class="in" data-x="interference" rows="2" placeholder="ex. Rotation interdite vers DCH1 (grue Borgel), la MK140 reste plus haute">${esc(l.interference || '')}</textarea>
      <label class="f">Remarques</label><textarea class="in" data-x="notes" rows="2">${esc(l.notes || '')}</textarea>
    </div>`;
  const canCal = !cloud.enabled || cloud.isAdmin();
  const where = plan ? `<div class="section-head"><span>Grue sur le plan <span class="muted small">(facultatif)</span></span><span class="muted small">${esc(plan.name || '')}</span></div>
    <div class="card"><div id="l-plan" class="pv plan-box" style="height:44vh"></div>
      <p class="muted small" id="l-scale" style="margin:8px 0 0"></p>
      ${edit || canCal ? `<div class="lift-tools">${edit ? `<button class="btn" id="l-pin">${ic('pin', 18)} <span>${l.pin ? 'Déplacer la grue' : 'Placer la grue'}</span></button>` : ''}${edit && !plan.scale ? `<button class="btn" id="l-reach" ${l.pin ? '' : 'disabled'}>${ic('target', 18)} Portée max</button>` : ''}${canCal ? `<button class="btn" id="l-cal">${ic('fit', 18)} ${plan.scale ? 'Recalibrer l’échelle' : 'Régler l’échelle du plan'}</button>` : ''}</div>` : ''}
      <p class="muted small" id="l-hint" style="margin:8px 0 0"></p>
    </div>` : '';
  view.innerHTML = head + (edit ? form : sum) + where + (edit ? `<div class="done-bar ph-only"><button class="btn primary block" data-lgo="submit">${ic('check', 20)} Envoyer pour validation</button></div>` : '');
  // champs
  if (edit) {
    const root = $('#l-form').parentElement;
    const useRedraw = () => { const u = $('#l-use'); if (u) u.innerHTML = 'Utilisation : ' + liftUseHTML(l); };
    root.addEventListener('input', e => { const k = e.target.dataset.x, c = e.target.dataset.c; if (k) { l[k] = e.target.type === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value; useRedraw(); save(); } if (c) { l.crane[c] = e.target.value; save(); } });
    // v4.87 : PDF du lifting plan → champs préremplis par l'IA (après relecture)
    $('#l-ai')?.addEventListener('change', async e => {
      const file = e.target.files[0]; e.target.value = ''; if (!file || !aiReady()) return;
      if (file.size > 8e6 || !/pdf$/i.test(file.type || file.name)) return toast(AI_ERR.file, 5000);
      save.flush();
      const wait = aiWait('Lecture du plan de levage…', 'L’IA lit le document : 10 à 40 secondes. Gardez l’app ouverte.');
      const res = await aiCall('lift', { pdf: await blobB64(file) }); wait();
      if (!res?.ok) return toast(AI_ERR[res?.error] || 'L’IA n’a pas pu lire ce document. Remplissez la fiche à la main.', 6000);
      const p = res.lift, c = p.crane || {};
      const rows = [['N°', [p.ref, p.rev].filter(Boolean).join(' ')], ['Opération', p.title], ['Dates', [p.startDate && dateFR(p.startDate), p.endDate && dateFR(p.endDate)].filter(Boolean).join(' → ')], ['Entreprise', p.company],
        ['Engin', [LIFT_CRANES[c.type], c.model].filter(Boolean).join(' · ')], ['Loueur', c.supplier], ['Contrôle grue jusqu’au', c.inspection && dateFR(c.inspection)],
        ['Charge brute max', p.maxLoad && p.maxLoad + ' t'], ['Rayon', p.radius && p.radius + ' m'], ['Capacité au rayon', p.capacity && p.capacity + ' t'], ['Vent max', p.windMax && p.windMax + ' km/h'],
        ['Lifting supervisor', [p.supName, p.supPhone].filter(Boolean).join(' · ')], ['Grutier', p.opName], ['Interférences', p.interference], ['Consignes', p.notes]].filter(r => r[1]);
      const use = p.maxLoad && p.capacity ? p.maxLoad / p.capacity : null;
      openSheet(`<h3>Proposition de l’IA</h3>
        ${use > .9 ? `<div class="flow-refused">${ic('alert', 18)}<span><b>Utilisation de la grue : ${Math.round(use * 100)} %</b><small>Au-dessus de 90 % : à vérifier avec le lifting supervisor.</small></span></div>` : ''}
        ${c.inspection && c.inspection < todayISO() ? `<div class="flow-refused">${ic('alert', 18)}<span><b>Contrôle de la grue expiré</b><small>Valable jusqu’au ${dateFR(c.inspection)}.</small></span></div>` : ''}
        <div class="ai-rows">${rows.map(([l, v]) => `<div class="kv ${String(v).length > 40 ? 'kv-long' : ''}"><span>${l}</span><b>${esc(String(v))}</b></div>`).join('') || '<p class="muted">Rien trouvé dans le document.</p>'}</div>
        <p class="muted small">L’IA peut se tromper : comparez avec le PDF avant d’envoyer pour validation.</p>
        <div class="flow-2"><button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" id="ai-ok">${ic('check', 18)} Remplir la fiche</button></div>`, (el, close) => {
        el.querySelector('#ai-ok').onclick = () => {
          for (const k of ['ref', 'rev', 'title', 'startDate', 'endDate', 'supName', 'supPhone', 'opName', 'interference', 'notes']) if (p[k]) l[k] = p[k];
          for (const k of ['maxLoad', 'radius', 'capacity', 'windMax']) if (p[k]) l[k] = p[k];
          for (const k of ['type', 'model', 'supplier', 'inspection']) if (c[k]) l.crane[k] = c[k];
          if (p.company && !l.subId) { const m = subList.find(x => !x.archived && x.name.toLowerCase().includes(p.company.toLowerCase().split(/\s+/)[0])); if (m) l.subId = m.id; else l.company = p.company; }
          l.ai = { at: new Date().toISOString(), by: cloud.uid() };
          save.flush(); close(); render(); toast('Fiche remplie : vérifiez puis envoyez pour validation');
        };
      });
    });
    root.addEventListener('change', e => { const k = e.target.dataset.x, c = e.target.dataset.c; if (e.target.tagName === 'SELECT') { if (k) l[k] = e.target.value || null; if (c) l.crane[c] = e.target.value; save.flush(); } });
    reqProgress(root);
  }
  // plan : grue + cercle de portée. Avec l'échelle du plan réglée, le cercle suit exactement le rayon du lifting plan (en mètres)
  if (plan) {
    let mode = null, calA = null;
    const reachNow = () => liftReach(l, plan);
    const pinOf = () => l.pin && l.planId === plan.id ? [{ id: 'crane', ...l.pin, color: liftColor(l), icon: 'crane' }, ...(calA ? [{ id: 'calA', ...calA, color: '#0B2D5B', label: 'A' }] : [])] : calA ? [{ id: 'calA', ...calA, color: '#0B2D5B', label: 'A' }] : [];
    const areaOf = () => l.pin && reachNow() && l.planId === plan.id ? [{ id: 'reach', circle: { x: l.pin.x, y: l.pin.y, r: reachNow() }, kind: 'lift', color: liftColor(l), label: (l.crane.model || 'Grue') + (l.radius ? ' · ' + l.radius + ' m' : '') }] : [];
    const zones = planZonesOf(plan).map(z => ({ id: 'z:' + z.id, pts: z.pts, kind: 'zone', label: z.name, color: '#FFFFFF' }));
    const info = () => {
      const sc = $('#l-scale'), h = $('#l-hint');
      if (sc) sc.innerHTML = plan.scale ? `${ic('check', 14)} Échelle du plan réglée${plan.scale.m ? ` (mesure de ${plan.scale.m} m)` : ''} : le cercle correspond au rayon saisi${l.radius ? ` (${l.radius} m)` : ''}.` : `${ic('alert', 14)} Échelle du plan pas encore réglée : le cercle est indicatif. ${canCal ? 'Réglez-la une fois pour toutes avec « Régler l’échelle du plan ».' : 'Demandez à l’admin HSE de la régler.'}`;
      if (h) h.textContent = mode === 'pin' ? 'Touchez l’emplacement de la grue sur le plan.' : mode === 'reach' ? 'Touchez le point le plus éloigné que la flèche peut atteindre.' : mode === 'calA' ? 'Échelle : touchez un premier point dont vous connaissez la distance (ex. un coin de bâtiment).' : mode === 'calB' ? 'Touchez maintenant le second point.' : edit ? (!l.pin ? 'Touchez « Placer la grue », puis son emplacement sur le plan.' : plan.scale ? (l.radius ? 'Le cercle suit le rayon saisi dans la fiche.' : 'Saisissez le rayon (m) dans la fiche : le cercle se dessine à la bonne taille.') : (l.reach ? 'Le cercle montre la portée de la grue.' : 'Touchez « Portée max », puis l’endroit le plus loin que la flèche peut atteindre.')) : '';
      const pb = $('#l-pin span'); if (pb) pb.textContent = l.pin ? 'Déplacer la grue' : 'Placer la grue';
      const rb = $('#l-reach'); if (rb) { rb.disabled = !l.pin; rb.hidden = !!plan.scale; }
      const cb = $('#l-cal'); if (cb) cb.lastChild.textContent = plan.scale ? ' Recalibrer l’échelle' : ' Régler l’échelle du plan';
    };
    const pv = createPlanViewer($('#l-plan'), { imageURL: await db.blobURL(plan.blobId), pins: pinOf(), areas: [...zones, ...areaOf()],
      onTap: async (x, y) => {
        if (!mode) return;
        if (mode === 'pin') { l.planId = plan.id; l.pin = { x, y }; mode = null; toast('Grue placée'); }
        else if (mode === 'reach') { const sz = pv.size(); l.reach = Math.hypot(x - l.pin.x, (y - l.pin.y) * sz.h / sz.w); mode = null; toast('Portée enregistrée'); }
        else if (mode === 'calA') { calA = { x, y }; mode = 'calB'; }
        else if (mode === 'calB') {
          const sz = pv.size(), d = Math.hypot(x - calA.x, (y - calA.y) * sz.h / sz.w); calA = null; mode = null;
          await new Promise(r => setTimeout(r, 380)); // le « clic » qui suit le toucher fermerait la fenêtre aussitôt
          const m = await promptNumber('Distance réelle entre les 2 points', 'En mètres, lue sur le plan d’implantation (ex. longueur d’un bâtiment).');
          if (m > 0 && d > 0) { plan.scale = { mPerW: m / d, m }; await db.put('plans', plan); toast('Échelle du plan enregistrée'); }
        }
        if (plan.scale && l.radius) l.reach = reachNow();
        save.flush(); pv.setPins(pinOf()); pv.setAreas([...zones, ...areaOf()]); info();
      } });
    if (l.pin && reachNow()) setTimeout(() => pv.focusArea?.(areaOf()[0]?.pts || [l.pin]), 300);
    onCleanup(() => pv.destroy());
    info();
    $('#l-pin')?.addEventListener('click', () => { mode = 'pin'; info(); });
    $('#l-reach')?.addEventListener('click', () => { mode = 'reach'; info(); });
    $('#l-cal')?.addEventListener('click', () => { mode = 'calA'; calA = null; info(); });
    // le rayon tapé dans la fiche redessine le cercle tout de suite (sans recharger la page)
    view.addEventListener('input', e => { if (e.target.dataset.x === 'radius' || e.target.dataset.c === 'model') { if (plan.scale && l.radius) l.reach = reachNow(); pv.setAreas([...zones, ...areaOf()]); info(); } });
  }
  view.addEventListener('click', async e => {
    if (e.target.closest('#l-mkperm')) { save.flush(); return newLiftPermit(l); }
    const g = e.target.closest('[data-lgo]'); if (!g) return;
    save.flush(); const op = g.dataset.lgo;
    if (op === 'submit') {
      if (flagRequired(view)) { toast('Complétez les champs obligatoires'); return; }
      if (l.endDate < l.startDate) { toast('La fin est avant le début'); return; }
      if (!teamOn()) { l.status = 'approved'; l.approval = { by: null, at: new Date().toISOString() }; await db.put('lifts', l); render(); return; }
      return stepPicker(0, l.owner || cloud.uid(), async pid => { if (!pid) return; l.status = 'pending'; l.step = 0; l.approvals = []; l.approver = pid; l.refusal = null; l.participants = [...new Set([l.owner || cloud.uid(), pid])]; l.submittedAt = new Date().toISOString(); await db.put('lifts', l); toast(`Envoyé à ${personFull(pid)} pour validation`); render(); }, flowOf('lift'), 'ce plan de levage');
    }
    if (op === 'approve') {
      const stp = l.step || 0, mark = () => { l.approvals = [...(l.approvals || []).filter(a => a.step !== stp), { step: stp, by: cloud.uid(), at: new Date().toISOString() }]; };
      // v4.91 : 1) lift director → 2) client ; le levage n'est validé qu'après le client
      if (stp < flowOf('lift').length - 1) return stepPicker(stp + 1, l.owner, async id => { if (!id) return; mark(); l.step = stp + 1; l.approver = id; l.participants = [...new Set([...(l.participants || []), id])]; await db.put('lifts', l); toast(`Validé · envoyé à ${personFull(id)}`); render(); }, flowOf('lift'), 'ce plan de levage');
      mark(); l.status = 'approved'; l.approver = null; l.approval = { by: cloud.uid(), at: new Date().toISOString() }; await db.put('lifts', l); toast('Plan de levage validé'); render();
    }
    if (op === 'refuse') openSheet(`<h3>Refuser le plan de levage</h3><p class="muted small">Le conducteur verra votre raison et pourra corriger puis renvoyer.</p><textarea class="in" id="lr-n" rows="3" placeholder="ex. Capacité au rayon à vérifier, contrôle de la grue expiré…"></textarea><div class="btns" style="margin-top:10px"><button class="btn" data-close>Annuler</button><button class="btn danger" id="lr-ok">Refuser</button></div>`,
      (el, close) => { el.querySelector('#lr-ok').onclick = async () => { const note = el.querySelector('#lr-n').value.trim(); if (!note) { toast('Indiquez la raison du refus'); return; } l.status = 'refused'; l.refusal = { by: cloud.uid(), at: new Date().toISOString(), note, step: l.step || 0 }; await db.put('lifts', l); close(); render(); }; });
    if (op === 'close') { l.status = 'closed'; await db.put('lifts', l); toast('Plan de levage terminé'); render(); }
    if (op === 'revise') {
      const n = (String(l.rev || 'R0').match(/\d+/) || [0])[0];
      const copy = await db.put('lifts', { ...l, id: undefined, rev: 'R' + (+n + 1), status: 'draft', step: 0, approvals: [], approver: null, approval: null, refusal: null, participants: [], owner: cloud.uid(), createdAt: undefined, updatedAt: undefined });
      if (l.status === 'approved') { l.status = 'closed'; await db.put('lifts', l); }
      toast('Nouvelle révision ' + copy.rev + ' — l’ancienne est terminée'); location.hash = '#/lift/' + copy.id;
    }
  });
}
function vNotFound() { setTop({ title: 'Introuvable', back: '#/' }); view.innerHTML = '<div class="empty">Élément introuvable ou supprimé.</div>'; }

// =====================================================================
// ROUTEUR
// =====================================================================
const routes = [
  [/^\/privacy$/, (q) => vPrivacy(q), 'more'],
  [/^\/?$/, vHome, 'home'],
  [/^\/new$/, vNew, 'home'],
  [/^\/join$/, () => { location.replace('#/'); }, 'home'],
  [/^\/start\/([^/]+)$/, vStart, 'home'],
  [/^\/start$/, () => vStart(null), 'home'],
  [/^\/audits$/, vAudits, 'audits'],
  [/^\/audits-team$/, vTeamAudits, 'audits'],
  [/^\/insp\/([^/]+)$/, vInsp, 'audits'],
  [/^\/insp\/([^/]+)\/edit$/, vInspEdit, 'audits'],
  [/^\/insp\/([^/]+)\/sum$/, vSummary, 'audits'],
  [/^\/insp\/([^/]+)\/report$/, vReport, 'audits'],
  [/^\/insp\/([^/]+)\/t\/([\d.]+)$/, vTheme, 'audits'],
  [/^\/actions$/, vActions, 'actions'],
  [/^\/stats$/, vStats, 'stats'],
  [/^\/action\/([^/]+)$/, vAction, 'actions'],
  [/^\/map$/, vMap, 'map'],
  [/^\/subs$/, vSubs, 'subs'],
  [/^\/sub\/([^/]+)$/, vSub, 'subs'],
  [/^\/sub\/([^/]+)\/edit$/, vSubEdit, 'subs'],
  [/^\/plans$/, vStudio, 'studio'],
  [/^\/studio$/, vStudio, 'studio'],
  [/^\/settings$/, vSettings, 'more'],
  [/^\/help$/, vHelp, 'home'],
  [/^\/feedback$/, vFeedback, 'studio'],
  [/^\/projects$/, vStudio, 'studio'],
  [/^\/project\/([^/]+)\/role\/([^/]+)$/, vRole, 'studio'],
  [/^\/project\/([^/]+)$/, vProject, 'studio'],
  [/^\/plan\/([^/]+)\/zones$/, vZones, 'home'],
  [/^\/companies$/, vCompanies, 'more'],
  [/^\/team$/, vTeam, 'more'],
  [/^\/invite$/, vInvite, 'home'],
  [/^\/member\/([^/]+)$/, vMember, 'home'],
  [/^\/levels$/, vLevels, 'home'],
  [/^\/observations$/, vObservations, 'obs'],
  [/^\/incidents$/, vIncidents, 'inc'],
  [/^\/equipment$/, vEquipList, 'equip'],
  [/^\/scan$/, vScan, 'equip'],
  [/^\/equip\/([^/]+)$/, vEquip, 'equip'],
  [/^\/eqreqs$/, vEqReqList, 'equip'],
  [/^\/stock\/([^/]+)$/, vStockItem, 'equip'],
  [/^\/eqreq\/([^/]+)$/, vEqReq, 'equip'],
  [/^\/chemicals$/, () => vRegList('chemical'), 'chem'],
  [/^\/chem\/([^/]+)$/, id => vRegItem('chemical', id), 'chem'],
  [/^\/todo$/, vTodo, 'todo'],
  [/^\/menu$/, vMenu, 'menu'],
  [/^\/suivi$/, vMenu, 'menu'],
  [/^\/metrics$/, vMetrics, 'metrics'],
  [/^\/kb$/, vKb, 'kb'],
  [/^\/kb\/([^/]+)$/, vArticle, 'kb'],
  [/^\/metric\/([^/]+)$/, vMetric, 'metrics'],
  [/^\/events$/, vEvents, 'events'],
  [/^\/event\/([^/]+)$/, vEvent, 'events'],
  [/^\/permits$/, vPermits, 'perm'],
  [/^\/permit\/([^/]+)$/, vPermit, 'perm'],
  [/^\/rams$/, vRamsList, 'rams'],
  [/^\/rams\/([^/]+)$/, vRams, 'rams'],
  [/^\/lifts$/, vLiftList, 'lifts'],
  [/^\/lift\/([^/]+)$/, vLift, 'lifts'],
  [/^\/incident\/([^/]+)$/, vIncident, 'inc'],
  [/^\/obs\/([^/]+)$/, vObs, 'obs'],
];

let renderSeq = 0;
/** Suggestions du champ « Inspecteur » : les noms déjà utilisés, écrits proprement (évite « jean » / « Jean ») */
async function fillHseList() {
  let dl = document.getElementById('hse-list');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'hse-list'; document.body.appendChild(dl); }
  const names = hseNames(await db.all('inspections'), i => hseSplit(i.inspectors)).map(x => x.n);
  if (cloud.enabled && cloud.myName()) names.unshift(cloud.myName());
  dl.innerHTML = [...new Set(names)].sort((a, b) => a.localeCompare(b)).map(n => `<option value="${esc(n)}">`).join('');
}
/** Menu latéral (écran large) : projet actif en bas, cliquable pour en changer */
function drawSideFoot() {
  const f = document.getElementById('side-foot'); if (!f) return;
  f.innerHTML = PROJECT ? `<button type="button" class="side-proj"><span class="side-dot" style="background:${esc(PROJECT.color || '#1A56A8')}">${esc(abbr(PROJECT.name))}</span>
    <span class="side-pname"><small class="side-lbl">Projet actif</small><b>${esc(PROJECT.name)}</b><small>${esc(PROJECT.site || 'Changer de projet')}</small></span>${ic('chevron', 18)}</button>
    <span class="side-ver">${esc(BRAND.name)} · version ${APP_VERSION}</span>` : '';
  f.querySelector('.side-proj')?.addEventListener('click', () => projectSheet());
  // v5.5 : en bas du menu (PC), la personne connectée et l'accès aux réglages
  let u = document.getElementById('side-user');
  if (!u) { u = document.createElement('a'); u.id = 'side-user'; u.href = '#/settings'; u.className = 'pc-only'; document.getElementById('tabbar')?.append(u); }
  const nm = cloud.enabled ? cloud.myName() : '', role = !cloud.enabled ? 'Cet appareil' : cloud.isOwner() ? 'Créateur' : cloud.isAdmin() ? 'Administrateur' : (jobName(cloud.profile?.job) || 'Compte');
  u.innerHTML = `<span class="su-av">${nm ? esc(initialsOf(nm)) : ic('me', 20)}</span><span class="su-t"><b>${esc(nm || 'Mon compte')}</b><small>${esc(role)}</small></span>${ic('gear', 18)}`;
  u.setAttribute('aria-label', 'Mon compte et réglages');
}
let lastPath = null, staleRedraw = false;
async function render() {
  const seq = ++renderSeq;
  cleanups.forEach(f => { try { f(); } catch { /* ignore */ } }); cleanups = [];
  document.querySelectorAll('.sheet-bg, .kghost, .pviewer, .annot').forEach(s => s.remove());
  if (PROJECT) await loadProject(); // projet actif relu à chaque écran (entreprises cochées, nom, plans…)
  await applyBrand(); drawSideFoot(); viewAsBar(); await loadDir(); applyNavAccess(); applyLook(); document.body.classList.toggle('no-ai', !!PROJECT?.aiOff);
  ROLE_NAMES = Object.fromEntries((await db.all('projects')).flatMap(x => (Array.isArray(x.roles) ? x.roles : []).map(r => [r.id, r.name])));
  // nouveau nœud pour supprimer les écouteurs de l'écran précédent
  const fresh = view.cloneNode(false); view.replaceWith(fresh); view = fresh;
  fresh.className = ''; // chaque écran repart d'une mise en page neutre (sinon le mode « plan » restait actif)
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const q = new URLSearchParams(qs || '');
  for (const [re, fn, tab] of routes) {
    const m = path.match(re);
    if (!m) continue;
    document.querySelectorAll('#tabbar a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
    tabLens();
    document.body.classList.toggle('is-fiche', /^\/(obs|action|incident|permit|rams|event|equip|chem|metric|lift|eqreq|start)\/[^/]+$|^\/(settings|privacy|start|projects|companies|team)$/.test(path));
    lateBadge();
    try {
      const args = m.slice(1), perm = routePerm(path), lvl = perm ? cloud.level(perm) : 'all';
      const offMod = ROUTE_MOD.find(([re]) => re.test(path))?.[1];
      if (offMod && modOff(offMod)) { setTop({ title: 'Module non activé', back: '#/' }); fresh.innerHTML = `<div class="card empty-state">${ic('lock', 32)}<b>Ce module n’est pas utilisé sur le projet ${esc(PROJECT?.name || '')}</b><span class="muted">${cloud.isAdmin() ? `Vous pouvez l’activer dans <a href="#/project/${esc(PROJECT.id)}">les paramètres du projet</a>.` : 'Demandez à l’administrateur HSE de l’activer si besoin.'}</span></div>`; return; }
      if (lvl === 'false') { setTop({ title: 'Accès non autorisé', back: '#/' }); fresh.innerHTML = `<div class="card empty-state">${ic('lock', 32)}<b>Ce module n’est pas ouvert pour votre compte</b><span class="small">Demandez l’accès à un administrateur.</span></div>`; lastPath = path; window.scrollTo(0, 0); return; }
      await (args.length ? fn(...args, q) : fn(q));
      // v4.93 : un écran lent qui se termine après un changement de page a pu écrire dans le nouvel écran → on redessine l'écran courant
      if (seq !== renderSeq) { if (!staleRedraw) { staleRedraw = true; setTimeout(() => { staleRedraw = false; render(); }, 0); } return; }
      if (seq === renderSeq && lvl === 'view') readOnlyView(fresh, args.length > 0);
      if (seq === renderSeq && fresh.querySelector('[list="hse-list"]')) fillHseList();
      if (seq === renderSeq && path !== lastPath && !matchMedia('(prefers-reduced-motion: reduce)').matches) fresh.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: 170, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
      if (path !== '/help') lastScreen = path.replace(/\/[0-9a-f-]{8,}.*$/i, '/…');
      lastPath = path;
    } catch (err) { console.error(err); if (seq === renderSeq) fresh.innerHTML = `<div class="empty">Erreur : ${esc(err.message)}</div>`; }
    window.scrollTo(0, 0);
    return;
  }
  vNotFound();
}

// v4.49 : module en « Voir » → pas de bouton de création, fiches en lecture seule (le serveur refuse de toute façon l'écriture)
function routePerm(path) {
  const P = [[/^\/(observations|obs\/)/, 'obs'], [/^\/(audits|insp\/)/, 'audit'], [/^\/(actions|action\/)/, 'actions'], [/^\/(incidents|incident\/)/, 'incident'],
    [/^\/(permits|permit\/|rams)/, 'permit'], [/^\/(events|event\/)/, 'event'], [/^\/(equipment|equip\/|chemicals|chem\/|scan|eqreq|stock\/)/, 'registers'],
    [/^\/subs$/, 'subs'], [/^\/(metrics|metric\/)/, 'metrics'], [/^\/stats/, 'stats'], [/^\/kb/, 'kb']];
  return P.find(([re]) => re.test(path))?.[1] || null;
}
function readOnlyView(root, detail) {
  const strip = () => {
    root.querySelectorAll('.mod-new, #q-new, [data-here]').forEach(b => b.remove());
    if (!detail) return;
    root.querySelectorAll('input, textarea, select').forEach(el => { if (!el.closest('.lt-bar') && !el.disabled) el.disabled = true; });
    root.querySelectorAll('label.btn, .flow-btns, .mic-btn, .ph-add, [data-del], .danger').forEach(el => { if (!el.closest('.flow-2') && !el.querySelector?.('.flow-2 [data-pgo="approve"], .flow-2 [data-rgo="approve"], .flow-2 [data-lgo="approve"]')) el.remove(); });
    root.querySelectorAll('button:not(:disabled)').forEach(b => { if (!b.closest('.flow-2') && !b.closest('.inc-tabs, .seg-tabs, .tabs, [role="tablist"]') && !b.matches('[data-photo], [aria-label*="PDF"], [data-tab], .tab, [data-pdf], [data-x]')) b.disabled = true; });
  };
  document.getElementById('thumb-new')?.classList.remove('on');
  if (detail) { const turn = root.querySelector('.flow-2 [data-pgo="approve"], .flow-2 [data-rgo="approve"], .flow-2 [data-lgo="approve"]');
    root.insertAdjacentHTML('afterbegin', `<div class="ro-banner">${ic('eye', 16)} ${turn ? 'À vous d’approuver ou de refuser — le reste de la fiche est en lecture seule.' : 'Lecture seule — vous pouvez consulter cette fiche sans la modifier.'}</div>`); root.classList.add('ro'); }
  strip();
  // les onglets redessinent leur contenu : on remet la lecture seule à chaque changement
  let t; const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(strip, 0); }); mo.observe(root, { childList: true, subtree: true }); onCleanup(() => mo.disconnect());
}
window.addEventListener('hashchange', render);
// app mise en arrière-plan : on écrit immédiatement les saisies en attente
document.addEventListener('visibilitychange', () => { if (document.hidden) [...pendingSaves].forEach(d => d.flush()); });
window.addEventListener('pagehide', () => [...pendingSaves].forEach(d => d.flush()));

const seedId = name => 'sub-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const SEED_PLAN_ID = 'plan-sam2a', SEED_PLAN_BLOB = 'blob-plan-sam2a';

/** Anciennes installations : les sous-traitants / le plan de départ reçoivent leur identifiant fixe */
async function migrateSeedIds() {
  if (await db.getMeta('ids-v3')) return;
  const remap = {};
  for (const s of await db.all('subs', { includeDeleted: true })) {
    const seedSub = SEED_SUBS.find(x => x.name.toLowerCase() === (s.name || '').toLowerCase());
    if (!seedSub || s.id === seedId(seedSub.name)) continue;
    remap[s.id] = seedId(seedSub.name);
    await db.putRaw('subs', { ...s, id: remap[s.id] }); await db.purge('subs', s.id);
  }
  for (const p of await db.all('plans', { includeDeleted: true })) {
    if (!SEED_PLAN || p.code !== SEED_PLAN.code || p.id === SEED_PLAN_ID) continue;
    remap[p.id] = SEED_PLAN_ID;
    await db.putRaw('plans', { ...p, id: SEED_PLAN_ID }); await db.purge('plans', p.id);
    if (await db.getMeta('lastPlan') === p.id) await db.setMeta('lastPlan', SEED_PLAN_ID);
  }
  if (Object.keys(remap).length) {
    for (const store of ['inspections', 'actions']) for (const r of await db.all(store, { includeDeleted: true })) {
      if (remap[r.subId] || remap[r.planId]) await db.putRaw(store, { ...r, subId: remap[r.subId] || r.subId, planId: remap[r.planId] || r.planId });
    }
  }
  await db.setMeta('ids-v3', true);
}

/** Couleurs distinctes pour les sous-traitants de départ + nettoyage des fiches vides */
async function fixSubs() {
  if (await db.getMeta('subs-v4')) return;
  for (const s of await db.all('subs')) {
    const seedSub = SEED_SUBS.find(x => x.name.toLowerCase() === (s.name || '').toLowerCase());
    if (seedSub && s.color !== seedSub.color) await db.put('subs', { ...s, color: seedSub.color });
    if (!(s.name || '').trim()) {
      const used = (await db.byIndex('inspections', 'subId', s.id)).length + (await db.byIndex('actions', 'subId', s.id)).length;
      if (!used) await db.remove('subs', s.id);
    }
  }
  await db.setMeta('subs-v4', true);
}

async function seed() {
  await migrateSeedIds();
  await fixSubs();
  if (SEED_LOCATIONS.length && !(await db.getMeta('locations'))) await db.setMeta('locations', SEED_LOCATIONS); // noms de zones suggérés (gardés après le 1er démarrage)
  if (await db.getMeta('seeded-v3')) return;
  const existing = await db.all('subs', { includeDeleted: true });
  for (const s of SEED_SUBS) {
    if (!existing.some(e => (e.name || '').toLowerCase() === s.name.toLowerCase())) await db.put('subs', { ...s, id: seedId(s.name), contact: '', phone: '', archived: false });
  }
  const plans = await db.all('plans');
  if (SEED_PLAN && !plans.some(p => p.code === SEED_PLAN.code)) {
    // le plan de départ est facultatif : s'il n'est plus publié (confidentialité), on l'importe depuis Réglages → Projets et plans
    const res = await fetch(SEED_PLAN.file).catch(() => null);
    const blob = res?.ok ? await res.blob() : null;
    if (blob && /^image\//.test(blob.type)) {
      await db.putBlob(blob, SEED_PLAN_BLOB);
      await db.put('plans', { id: SEED_PLAN_ID, name: SEED_PLAN.name, code: SEED_PLAN.code, blobId: SEED_PLAN_BLOB });
      await db.setMeta('lastPlan', SEED_PLAN_ID);
    }
  }
  await db.setMeta('seeded-v3', true);
}

// couleurs lisibles partout, y compris sur ce qui s'affiche après coup (épingles, listes…)
new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
  if (n.nodeType !== 1) return;
  applyInk(n);
}))).observe(document.body, { childList: true, subtree: true });
// v4.44 : retire l'écran d'ouverture dès le premier affichage (sécurité : au plus tard après 5 s)
function hideBoot() { requestAnimationFrame(() => { const bt = document.getElementById('boot'); if (!bt || bt.classList.contains('out')) return; bt.classList.add('out'); setTimeout(() => bt.remove(), 260); }); }
setTimeout(hideBoot, 5000);
(async function boot() {
  navigator.storage?.persist?.().catch(() => {}); // demande au navigateur de ne pas effacer les audits
  await initI18n(); // langue : téléphone ou choix dans Réglages
  applyTheme((await getSettings()).theme);
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', async () => applyTheme((await getSettings()).theme));
  if ('serviceWorker' in navigator) watchUpdates();
  if (!(await db.getMeta('seeded-v3')) || !(await db.getMeta('ids-v3'))) await loadSeed(); // données de départ privées : premier démarrage (ou très ancienne installation)
  try { await cloud.init(); } catch (e) { console.error('cloud', e); }
  await applyBrand().catch(() => {});
  if (cloud.enabled && !cloud.session) { hideBoot(); return showLogin(); }
  hideBoot(); await afterAuth();
  if (cloud.enabled && 'Notification' in window && Notification.permission === 'granted') setTimeout(() => cloud.syncPushLang(lang()), 4000);
})();

/** Mise à jour automatique : la nouvelle version se télécharge en arrière-plan et s'installe toute seule
 *  à un moment sans risque (au démarrage, sur un écran de consultation, ou quand l'app passe en arrière-plan) */
function watchUpdates() {
  let applying = false, waiting = null;
  const busy = () => {
    const h = location.hash;
    return /\/t\/|\/edit|\/start|\/action\/|\/sub\/|\/project\/|\/plan\/|invite|member|\/sum/.test(h)
      || !!document.querySelector('.sheet') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  };
  const apply = () => {
    if (!waiting || applying) return;
    applying = true;
    [...pendingSaves].forEach(d => d.flush());
    try { sessionStorage.setItem('justUpdated', '1'); } catch { /* stockage indisponible */ }
    waiting.postMessage('skipWaiting');
  };
  const tryApply = () => { if (waiting && (document.hidden || !busy())) apply(); };
  // v5.16 : bouton « Vérifier les mises à jour » (Réglages)
  checkForUpdate = async () => {
    try { const reg = await navigator.serviceWorker.getRegistration(); if (!reg) return 'ok'; await reg.update();
      const w = reg.waiting || await new Promise(ok => { const i = reg.installing; if (!i) return ok(null); i.addEventListener('statechange', () => { if (i.state === 'installed') ok(i); else if (i.state === 'redundant') ok(null); }); setTimeout(() => ok(null), 20000); });
      if (w && navigator.serviceWorker.controller) { waiting = w; toast('Nouvelle version trouvée : installation…'); apply(); return 'apply'; }
      return 'ok'; } catch { return 'offline'; }
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (applying) location.reload(); });
  const got = (w, atStart) => {
    if (!w || !navigator.serviceWorker.controller) return;
    waiting = w;
    if (atStart) apply(); else tryApply();
  };
  window.addEventListener('hashchange', () => setTimeout(tryApply, 400));
  document.addEventListener('visibilitychange', tryApply);
  // dès qu'une nouvelle version prend la main : recharger une fois
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && navigator.serviceWorker.controller) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    got(reg.waiting, true);
    reg.addEventListener('updatefound', () => { const w = reg.installing; w?.addEventListener('statechange', () => { if (w.state === 'installed') got(w, false); }); });
    // vérifie s'il y a du neuf au retour dans l'app (au plus une fois par minute) et toutes les 30 minutes
    let last = Date.now();
    const check = () => { if (Date.now() - last > 60000) { last = Date.now(); reg.update().catch(() => {}); } };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(check, 30 * 60000);
  }).catch(e => console.warn('SW', e));
  try { if (sessionStorage.getItem('justUpdated')) { sessionStorage.removeItem('justUpdated'); setTimeout(() => toast(`App mise à jour · version ${APP_VERSION}`), 1200); } } catch { /* rien */ }
}

async function startApp() {
  document.body.classList.remove('login-mode');
  document.body.classList.toggle('role-hse', !cloud.isAdmin());
  // sous-traitants et plan de départ avec identifiants fixes, identiques sur tous les téléphones
  // (seul l'admin les envoie au serveur, voir cloud.push)
  try { await seed(); await migrateProjects(); } catch (e) { console.error('seed', e); }
  await loadProject();
  cloud.onStatus(drawSync); preloadLibs();
  // v4.43 : dictée vocale dans les champs texte (pratique avec des gants) ; sans reconnaissance vocale, le micro du clavier reste disponible
  (() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return;
    // iPhone / iPad : la reconnaissance vocale web reste bloquée dans l'app installée → on laisse le micro du clavier, qui marche très bien
    if (/iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return;
    let rec = null, cur = null;
    const stop = () => { try { rec?.stop(); } catch { /* déjà arrêtée */ } };
    const enhance = () => document.querySelectorAll('#view textarea:not([data-mic]):not([readonly]):not([disabled])').forEach(ta => {
      ta.dataset.mic = '1';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'mic-btn'; b.setAttribute('aria-label', 'Dicter le texte'); b.innerHTML = ic('mic', 20);
      ta.insertAdjacentElement('afterend', b); ta.parentElement.classList.add('has-mic');
      b.addEventListener('click', () => {
        if (cur === b) { stop(); return; }
        stop(); rec = new SR(); rec.lang = locale(); rec.interimResults = false; rec.continuous = true; cur = b; b.classList.add('on'); b.setAttribute('aria-label', 'Arrêter la dictée');
        rec.onresult = e => { const t = [...e.results].slice(e.resultIndex).filter(r => r.isFinal).map(r => r[0].transcript).join(' ').trim(); if (!t) return;
          ta.value = (ta.value ? ta.value.replace(/\s*$/, ' ') : '') + t.charAt(0).toUpperCase() + t.slice(1); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.dispatchEvent(new Event('change', { bubbles: true })); };
        rec.onerror = e => { if (e.error === 'not-allowed') toast('Autorisez le micro dans les réglages du téléphone'); else if (e.error !== 'aborted' && e.error !== 'no-speech') toast('Dictée interrompue'); };
        rec.onend = () => { b.classList.remove('on'); b.setAttribute('aria-label', 'Dicter le texte'); if (cur === b) { cur = null; rec = null; } };
        let heard = false; const wd = setTimeout(() => { if (!heard && cur === b) { stop(); toast('Dictée indisponible ici : utilisez le micro du clavier'); } }, 9000);
        rec.addEventListener('result', () => { heard = true; }); rec.addEventListener('end', () => clearTimeout(wd));
        try { rec.start(); toast('Parlez… touchez le micro pour arrêter'); } catch { clearTimeout(wd); b.classList.remove('on'); cur = null; }
      });
    });
    let t; new MutationObserver(() => { clearTimeout(t); t = setTimeout(enhance, 80); }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', stop); enhance();
  })();
  // v4.42 : action principale toujours à portée de pouce sur téléphone (reprend le bouton « Nouvelle … » de la liste quand il sort de l'écran)
  (() => {
    const fab = document.createElement('button'); fab.id = 'thumb-new'; fab.type = 'button'; fab.tabIndex = -1; fab.setAttribute('aria-label', 'Nouvel élément'); fab.setAttribute('aria-hidden', 'true'); document.body.append(fab);
    let src;
    const setup = () => {
      fab.classList.remove('on'); fab.tabIndex = -1; fab.setAttribute('aria-hidden', 'true'); src = document.querySelector('#view .mod-new');
      if (!src || matchMedia('(min-width: 1024px)').matches) return;
      fab.innerHTML = src.innerHTML; fab.setAttribute('aria-label', src.textContent.trim());
      fab.classList.add('on'); fab.tabIndex = 0; fab.setAttribute('aria-hidden', 'false');
    };
    fab.onclick = () => src?.click();
    let t; new MutationObserver(() => { if (src && src.isConnected) return; clearTimeout(t); t = setTimeout(setup, 50); }).observe(document.body, { childList: true, subtree: true });
    setup();
  })();
  cloud.syncSoon(0);
  Promise.resolve(render()).finally(hideBoot);
}

// ---------- v5.3 : double authentification et verrou Face ID ----------
/** Ordinateur (souris, grand écran) : la double authentification y est obligatoire */
const isDesktop = () => innerWidth >= 1024 && !(navigator.maxTouchPoints > 1); // tablette tactile = comme un téléphone
/** Après le mot de passe : code à 6 chiffres si le compte en a un, activation obligatoire sur ordinateur, puis l'app */
async function afterAuth() {
  if (!cloud.enabled) { await maybeLock(); return startApp(); }
  if (cloud.mfaPending()) return showMfaGate();
  if (isDesktop() && !cloud.mfaOn()) return showMfaSetup({ forced: true });
  await maybeLock(); await startApp(); offerPin();
}
/** v5.17 : sur téléphone, proposer une fois de choisir un code à 4 chiffres (ou Face ID reste possible dans Réglages) */
function offerPin() {
  if (isDesktop() || lockCfg()?.pin) return; try { if (localStorage.getItem('atlas-pin-asked')) return; localStorage.setItem('atlas-pin-asked', '1'); } catch { return; }
  setTimeout(async () => { if (document.querySelector('.sheet')) return;
    if (await ask('Rouvrir l’app plus vite ?', 'Choisissez un code à 4 chiffres : vous n’aurez plus à retaper votre mot de passe sur ce téléphone. Face ID peut aussi s’activer dans Réglages.', [{ label: 'Choisir un code', value: true, cls: 'primary' }, { label: 'Plus tard', value: false }])) { if (await pinSetup()) toast('Code à 4 chiffres activé'); }
  }, 1500);
}
const authShell = (title, sub, body) => `<div class="login auth2"><div class="login-logo"><img src="icons/icon-192.png" alt=""></div><h1>${title}</h1><p class="muted">${sub}</p>${body}</div>`;
function showMfaGate() {
  document.body.classList.add('login-mode'); setTop({ title: '' });
  view.innerHTML = authShell('Code de vérification', 'Ouvrez votre app d’authentification et tapez le code à 6 chiffres affiché pour Atlas.',
    `<form id="mf" autocomplete="off"><label class="f" for="mf-code">Code à 6 chiffres</label>
      <input class="in otp" id="mf-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" enterkeyhint="done" required>
      <p class="login-err" id="mf-err" role="alert"></p>
      <button class="btn primary big" id="mf-go">Valider</button></form>
    <button type="button" class="btn ghost small" id="mf-lost" style="margin-top:16px">Je n’ai plus mon téléphone</button>
    <button type="button" class="btn ghost small" id="mf-out">Utiliser un autre compte</button>`);
  const inp = $('#mf-code'); inp.focus();
  inp.addEventListener('input', () => { if (inp.value.replace(/\D/g, '').length === 6) $('#mf').requestSubmit(); });
  $('#mf').onsubmit = async e => {
    e.preventDefault(); const b = $('#mf-go'); b.disabled = true; b.textContent = 'Vérification…'; $('#mf-err').textContent = '';
    try { await cloud.mfaVerify(inp.value); await cloud.finishLogin(); history.replaceState(null, '', '#/'); await afterAuth(); }
    catch (err) { $('#mf-err').textContent = err.message; b.disabled = false; b.textContent = 'Valider'; inp.select(); }
  };
  $('#mf-lost').onclick = () => ask('Plus de téléphone ?', 'Demandez à un administrateur HSE : depuis <b>Équipe et accès</b>, il retire la double authentification de votre compte. Vous la réactivez ensuite avec votre nouveau téléphone.');
  $('#mf-out').onclick = async () => { try { await cloud.signOut(); } catch { /* rien à envoyer */ } showLogin(); };
}
/** Activation : QR code à scanner, puis premier code. Obligatoire sur ordinateur (forced), facultative ailleurs. */
async function showMfaSetup({ forced = false, done = null } = {}) {
  let en, closeFn = null;
  const page = (body) => {
    if (forced) { document.body.classList.add('login-mode'); setTop({ title: '' }); view.innerHTML = authShell('Sécuriser ce compte', 'Sur ordinateur, Atlas demande un code à 6 chiffres en plus du mot de passe. Cela prend une minute.', body); }
    else openSheet(`<h3>Activer la double authentification</h3>${body}`, (el, close) => { closeFn = close; bind(el); });
    if (forced) bind(view);
  };
  const bind = el => {
    const inp = el.querySelector('#ms-code'); if (!inp) return;
    inp.addEventListener('input', () => { if (inp.value.replace(/\D/g, '').length === 6) el.querySelector('#ms-form').requestSubmit(); });
    el.querySelector('#ms-copy')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(en.secret); toast('Clé copiée'); } catch { toast('Copie impossible'); } });
    el.querySelector('#ms-later')?.addEventListener('click', async () => { try { await cloud.signOut(); } catch { /* rien à envoyer */ } showLogin(); });
    el.querySelector('#ms-form').onsubmit = async e => {
      e.preventDefault(); const b = el.querySelector('#ms-go'); b.disabled = true; b.textContent = 'Vérification…'; el.querySelector('#ms-err').textContent = '';
      try {
        await cloud.mfaConfirm(en.id, inp.value); toast('Double authentification activée');
        if (forced) { history.replaceState(null, '', '#/'); await afterAuth(); } else { closeFn?.(); done?.(); }
      } catch (err) { el.querySelector('#ms-err').textContent = err.message; b.disabled = false; b.textContent = 'Activer'; inp.select(); }
    };
  };
  try { en = await cloud.mfaEnroll(); }
  catch (e) {
    if (!forced) { toast(e.message, 5000); return; }
    // serveur pas prêt (réglage Supabase) : on n'enferme personne dehors, on prévient et on laisse entrer
    window.Sentry?.captureMessage?.('2FA indisponible : ' + e.message);
    view.innerHTML = authShell('Sécuriser ce compte', 'La double authentification n’est pas disponible pour le moment.', `<p class="login-err">${esc(e.message)}</p><button class="btn primary big" id="ms-skip">Continuer</button><button type="button" class="btn ghost small" id="ms-retry" style="margin-top:12px">Réessayer</button>`);
    $('#ms-skip').onclick = async () => { await maybeLock(); await startApp(); offerPin(); };
    $('#ms-retry').onclick = () => showMfaSetup({ forced: true });
    return;
  }
  const key = en.secret.replace(/(.{4})/g, '$1 ').trim();
  // QR code dessiné par l'app à partir du lien otpauth (plus fiable que l'image fournie par le serveur)
  let qrSrc = en.qr;
  try { if (en.uri) { const qrcode = await lib('qr'); const q = qrcode(0, 'M'); q.addData(en.uri); q.make(); qrSrc = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(q.createSvgTag({ cellSize: 6, margin: 2, scalable: true })); } } catch { /* on garde l'image du serveur */ }
  page(`<ol class="mfa-steps">
      <li><b>Ouvrez une app d’authentification</b> sur votre téléphone : Mots de passe (iPhone), Google Authenticator ou Microsoft Authenticator.</li>
      <li><b>Scannez ce code</b> avec elle.<div class="mfa-qr"><img src="${esc(qrSrc)}" alt="QR code à scanner avec l’app d’authentification" width="180" height="180"></div>
        <span class="muted small">Pas de caméra ? Tapez cette clé dans l’app :</span><div class="mfa-keyrow"><span class="mfa-key" data-noi18n>${esc(key)}</span><button type="button" class="btn small" id="ms-copy">Copier</button></div></li>
      <li><b>Tapez le code à 6 chiffres</b> affiché pour Atlas.</li></ol>
    <form id="ms-form" autocomplete="off"><input class="in otp" id="ms-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" enterkeyhint="done" required aria-label="Code à 6 chiffres">
      <p class="login-err" id="ms-err" role="alert"></p><button class="btn primary big" id="ms-go">Activer</button></form>
    ${forced ? '<button type="button" class="btn ghost small" id="ms-later" style="margin-top:12px">Se déconnecter</button>' : ''}`);
}

/** Verrou Face ID / empreinte (téléphone) : clé enregistrée sur cet appareil, demandée à l'ouverture et au retour après 5 min */
const LOCK_KEY = 'atlas-lock';
const lockCfg = () => { try { return JSON.parse(localStorage.getItem(LOCK_KEY) || 'null'); } catch { return null; } };
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function lockAvailable() { try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; } }
/** v5.17 : code à 4 chiffres. Gardé uniquement sur ce téléphone (empreinte PBKDF2 salée, jamais le code lui-même) ; 5 erreurs = déconnexion */
const lockSave = c => { const v = c && (c.id || c.pin) ? JSON.stringify(c) : null; if (v) localStorage.setItem(LOCK_KEY, v); else localStorage.removeItem(LOCK_KEY); };
async function pinHash(pin, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64u(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unb64u(salt), iterations: 210000, hash: 'SHA-256' }, key, 256));
}
const PIN_WEAK = ['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '0123', '1212', '2580'];
function pinPad(title, sub) {
  return new Promise(resolve => {
    let v = '';
    openSheet(`<div class="pin-sh"><h3>${esc(title)}</h3><p class="muted">${esc(sub)}</p>
      <div class="pin-dots" aria-live="polite" aria-label="0 chiffre sur 4">${'<i></i>'.repeat(4)}</div><p class="al-err pin-err" role="alert"></p>
      <div class="pin-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, '⌫'].map(k => k === '' ? '<span></span>' : `<button type="button" data-k="${k}" aria-label="${k === '⌫' ? 'Effacer' : k}">${k}</button>`).join('')}</div></div>`, (el, close) => {
      const dots = el.querySelector('.pin-dots'); let done = false;
      const draw = () => { dots.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < v.length)); dots.setAttribute('aria-label', `${v.length} chiffre${v.length > 1 ? 's' : ''} sur 4`); };
      el.querySelector('.pin-keys').onclick = e => { const b = e.target.closest('[data-k]'); if (!b) return; const k = b.dataset.k;
        if (k === '⌫') v = v.slice(0, -1); else if (v.length < 4) v += k; draw();
        if (v.length === 4) { done = true; setTimeout(() => { close(); resolve(v); }, 120); } };
      const mo = new MutationObserver(() => { if (!el.isConnected) { mo.disconnect(); if (!done) resolve(null); } }); mo.observe($('#sheet-root'), { childList: true });
    });
  });
}
async function pinSetup() {
  const a = await pinPad('Choisissez un code', '4 chiffres, pour rouvrir l’app sur ce téléphone.'); if (!a) return false;
  if (PIN_WEAK.includes(a)) { toast('Code trop facile à deviner : choisissez-en un autre', 4000); return false; }
  const b = await pinPad('Confirmez le code', 'Tapez le même code une deuxième fois.'); if (!b) return false;
  if (a !== b) { toast('Les deux codes sont différents', 3500); return false; }
  const salt = b64u(crypto.getRandomValues(new Uint8Array(16)));
  lockSave({ ...(lockCfg() || {}), pin: { s: salt, h: await pinHash(a, salt) }, fails: 0 });
  return true;
}
async function lockEnable() {
  const user = crypto.getRandomValues(new Uint8Array(16));
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Atlas HSE' }, user: { id: user, name: cloud.myName?.() || 'Atlas', displayName: cloud.myName?.() || 'Atlas' },
    challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000, attestation: 'none' } });
  lockSave({ ...(lockCfg() || {}), id: b64u(cred.rawId) });
}
async function lockCheck() {
  const c = lockCfg(); if (!c?.id) throw new Error('pas de Face ID');
  await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64u(c.id) }], userVerification: 'required', timeout: 60000 } });
  return true;
}
let lockedAt = 0;
function showLock() {
  return new Promise(resolve => {
    if (document.getElementById('app-lock')) return;
    const cfg = lockCfg() || {};
    const el = document.createElement('div'); el.id = 'app-lock'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Atlas verrouillé');
    el.innerHTML = `<div class="al-in"><div class="login-logo"><img src="icons/icon-192.png" alt=""></div><h1>${esc(BRAND.name)}</h1><p>Application verrouillée</p>
      ${cfg.pin ? `<div class="pin-dots al-dots" aria-live="polite" aria-label="Code à 4 chiffres">${'<i></i>'.repeat(4)}</div>
      <div class="pin-keys al-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, cfg.id ? 'id' : '', 0, '⌫'].map(k => k === '' ? '<span></span>' : k === 'id' ? `<button type="button" class="al-go" aria-label="Face ID">${ic('lock', 22)}</button>` : `<button type="button" data-k="${k}" aria-label="${k === '⌫' ? 'Effacer' : k}">${k}</button>`).join('')}</div>`
      : `<button type="button" class="btn big al-go">${ic('lock', 20)} Déverrouiller</button>`}<p class="al-err" role="alert"></p>
      <button type="button" class="btn ghost small al-pw">Utiliser mon mot de passe</button></div>`;
    document.body.append(el); document.body.classList.add('is-locked');
    const open = () => { el.remove(); document.body.classList.remove('is-locked'); resolve(); };
    const go = async () => { if (!cfg.id) return; try { await lockCheck(); open(); } catch { el.querySelector('.al-err').textContent = cfg.pin ? 'Non reconnu. Tapez votre code.' : 'Non reconnu. Réessayez, ou utilisez votre mot de passe.'; } };
    el.querySelector('.al-go')?.addEventListener('click', go);
    let v = '';
    el.querySelector('.al-keys')?.addEventListener('click', async e => { const b = e.target.closest('[data-k]'); if (!b) return; const k = b.dataset.k;
      if (k === '⌫') v = v.slice(0, -1); else if (v.length < 4) v += k;
      el.querySelectorAll('.al-dots i').forEach((d, i) => d.classList.toggle('on', i < v.length));
      if (v.length < 4) return;
      const ok = await pinHash(v, cfg.pin.s) === cfg.pin.h; v = '';
      if (ok) { lockSave({ ...lockCfg(), fails: 0 }); return open(); }
      const fails = (lockCfg()?.fails || 0) + 1; lockSave({ ...lockCfg(), fails });
      el.querySelectorAll('.al-dots i').forEach(d => d.classList.remove('on')); el.querySelector('.al-dots').classList.add('shake'); setTimeout(() => el.querySelector('.al-dots')?.classList.remove('shake'), 400);
      if (fails >= 5) { el.querySelector('.al-err').textContent = 'Trop d’essais : reconnectez-vous avec votre mot de passe.'; setTimeout(() => el.querySelector('.al-pw').click(), 1200); }
      else el.querySelector('.al-err').textContent = `Code incorrect. Encore ${5 - fails} essai${5 - fails > 1 ? 's' : ''}.`;
    });
    el.querySelector('.al-pw').onclick = async () => { localStorage.removeItem(LOCK_KEY); try { await cloud.signOut(); } catch { /* données pas encore envoyées : on garde la session */ el.remove(); document.body.classList.remove('is-locked'); toast('Données pas encore envoyées : verrou retiré, reconnectez-vous plus tard', 5000); return resolve(); } el.remove(); document.body.classList.remove('is-locked'); showLogin(); };
    if (cfg.id) setTimeout(go, 250); // iPhone : Face ID se lance tout seul ; le code reste disponible
  });
}
async function maybeLock() { if (lockCfg()) await showLock(); }
document.addEventListener('visibilitychange', () => {
  if (!lockCfg()) return;
  if (document.hidden) lockedAt = Date.now();
  else if (lockedAt && Date.now() - lockedAt > 5 * 60_000) { lockedAt = 0; showLock(); }
});

// ---------- écran de connexion ----------
function showLogin() {
  document.body.classList.add('login-mode');
  const join = location.hash.startsWith('#/join') ? new URLSearchParams(location.hash.split('?')[1] || '') : null;
  let mode = join ? 'up' : 'in';
  let invited = !!join?.get('c');
  const noMailJoin = String(join?.get('e') || '').endsWith(cloud.NO_MAIL); // v5.17 : mot de passe simplifié pour les comptes sans e-mail   // le code ne s'affiche que pour les invités (lien reçu) ; les admins créent juste un mot de passe
  const label = () => mode === 'up' ? 'Créer mon compte' : 'Se connecter';
  const draw = () => {
    view.innerHTML = `
      <div class="login">
        <div class="login-logo"><img src="icons/icon-192.png" alt=""></div>
        <h1>${esc(BRAND.name)}</h1>
        <p class="muted">La sécurité du chantier, dans la poche</p>
        <div class="tabs3 two"><button type="button" data-m="in" class="${mode === 'in' ? 'on' : ''}">Se connecter</button><button type="button" data-m="up" class="${mode === 'up' ? 'on' : ''}">Créer mon compte</button></div>
        <form id="lf" autocomplete="on">
          ${mode === 'up' ? `<div id="l-inv"${invited ? '' : ' hidden'}><label class="f" for="l-name">Nom et prénom</label><input class="in" id="l-name" autocomplete="name">
          <label class="f" for="l-code">Code d’invitation <span class="muted small">(dans le message reçu)</span></label><input class="in" id="l-code" autocomplete="off" autocapitalize="characters" spellcheck="false"></div>` : ''}
          <label class="f">Email ou identifiant</label><input class="in" id="l-mail" type="text" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="username" required>
          <label class="f">${mode === 'up' ? 'Choisissez un mot de passe' : 'Mot de passe'}</label><input class="in" id="l-pass" type="password" autocomplete="${mode === 'up' ? 'new-password' : 'current-password'}" minlength="${mode === 'up' ? (noMailJoin ? 8 : 10) : 6}" required>${mode === 'up' ? '<small class="muted">' + (noMailJoin ? PW_SIMPLE : PW_RULE) + '</small>' : ''}
          <p class="login-err" id="l-err"></p>
          <button class="btn primary big" id="l-go">${label()}</button>
        </form>
        ${mode === 'up' && !invited ? '<button type="button" class="btn ghost small" id="l-hascode" style="margin-top:16px">J’ai reçu un code d’invitation</button>' : ''}
        ${mode === 'in' ? '<button type="button" class="btn ghost small" id="l-forgot" style="margin-top:16px">Mot de passe oublié ?</button>' : ''}
        <p class="muted small login-foot">${mode === 'up' ? 'Réservé aux adresses autorisées par l’administrateur HSE.' : 'Accès sur invitation · une seule connexion par téléphone.'}</p>
      </div>`;
    view.querySelector('.tabs3').onclick = e => { const b = e.target.closest('[data-m]'); if (b) { mode = b.dataset.m; draw(); } };
    if ($('#l-forgot')) $('#l-forgot').onclick = () => ask('Mot de passe oublié', 'Demandez à l’administrateur HSE : il vous crée un <b>mot de passe provisoire</b> depuis l’app (Équipe et accès). Connectez-vous avec, puis changez-le dans <b>Réglages → Changer mon mot de passe</b>.<br><br>Vous êtes administrateur ? Un créateur de l’app vous le crée de la même façon.', [{ label: 'Compris', value: true, cls: 'primary' }]);
    if ($('#l-hascode')) $('#l-hascode').onclick = () => { invited = true; $('#l-inv').hidden = false; $('#l-hascode').remove(); $('#l-name').focus(); };
    $('#lf').onsubmit = async e => {
      e.preventDefault();
      const btn = $('#l-go'); btn.disabled = true; btn.textContent = 'Connexion…'; $('#l-err').textContent = '';
      try {
        const simple = mode === 'up' && String(join?.get('e') || '').endsWith(cloud.NO_MAIL);
        if (mode === 'up' && !strongPw($('#l-pass').value, simple)) throw new Error(simple ? PW_SIMPLE : PW_RULE);
        if (mode === 'up') await cloud.signUp($('#l-mail').value, $('#l-pass').value, $('#l-name').value, $('#l-code').value);
        else if ((await cloud.signIn($('#l-mail').value, $('#l-pass').value)).mfa) { history.replaceState(null, '', '#/'); return showMfaGate(); }
        history.replaceState(null, '', '#/'); await afterAuth();
      } catch (err) { $('#l-err').textContent = err.message; btn.disabled = false; btn.textContent = label(); }
    };
  };
  setTop({ title: '' });
  draw();
  if (join) { $('#l-mail').value = cloud.shownId(join.get('e') || ''); if (String(join.get('e') || '').endsWith(cloud.NO_MAIL)) $('#l-mail').readOnly = true; if ($('#l-name')) $('#l-name').value = join.get('n') || ''; if ($('#l-code')) $('#l-code').value = join.get('c') || ''; $('#l-pass').focus(); }
}

// ---------- indicateur de synchronisation ----------
function syncLabel(st) {
  if (!cloud.enabled) return null;
  if (st.state === 'offline') return { cls: 'off', txt: st.pending ? `Hors ligne · ${st.pending} en attente` : 'Hors ligne' };
  if (st.state === 'syncing') return { cls: 'run', txt: 'Synchronisation…' };
  if (st.state === 'error') return { cls: 'err', txt: st.pending ? `${st.pending} en attente · réessayer` : 'Erreur · réessayer' };
  if (st.pending) return { cls: 'run', txt: `${st.pending} en attente d’envoi` };
  return { cls: 'ok', txt: 'Synchronisé' };
}
function drawSync(st = cloud.status) {
  // v4.42 : bandeau discret visible partout quand on est hors ligne ou que des saisies attendent l'envoi
  let nb = document.getElementById('net-bar');
  if (!nb) { nb = document.createElement('button'); nb.id = 'net-bar'; nb.type = 'button'; nb.setAttribute('aria-live', 'polite'); nb.setAttribute('aria-label', 'État de l’envoi'); nb.onclick = () => cloud.sync(); document.body.append(nb); }
  const off = st.state === 'offline', err = st.state === 'error', n = st.pending || 0;
  const show = cloud.enabled && (off || err || (n > 0 && st.state !== 'syncing'));
  nb.className = show ? (off ? 'on off' : err ? 'on err' : 'on run') : ''; nb.setAttribute('aria-hidden', show ? 'false' : 'true'); nb.tabIndex = show ? 0 : -1;
  nb.innerHTML = show ? `<i></i>${esc(off ? (n ? `Hors ligne · ${n} saisie${n > 1 ? 's' : ''} gardée${n > 1 ? 's' : ''} sur le téléphone` : 'Hors ligne · vos saisies restent sur le téléphone') : err ? (n ? `${n} en attente · toucher pour réessayer` : 'Envoi impossible · toucher pour réessayer') : `${n} en attente d’envoi`)}` : '';
  document.querySelectorAll('.sync-pill').forEach(el => {
    const l = syncLabel(st); if (!l) { el.hidden = true; return; }
    el.hidden = false; el.className = 'sync-pill ' + l.cls; el.innerHTML = `<i></i>${esc(l.txt)}`;
  });
}

// iPhone : après la fermeture du clavier, Safari laisse parfois la barre du bas au milieu de l'écran
// (la page garde la hauteur « avec clavier »). On force Safari à recalculer dès que le clavier se ferme.
(() => {
  const vv = window.visualViewport; if (!vv) return;
  // v5.9 : plus de transformation sur <body> (elle décrochait la barre du bas pendant le défilement) ; on ne recale que les barres fixes
  const bars = () => [document.getElementById('tabbar'), document.getElementById('topbar')].filter(Boolean);
  const fix = () => requestAnimationFrame(() => { const y = window.scrollY; window.scrollTo(window.scrollX, y + 1); window.scrollTo(window.scrollX, y); bars().forEach(b => b.classList.add('vv-fix')); requestAnimationFrame(() => bars().forEach(b => b.classList.remove('vv-fix'))); });
  let h = vv.height;
  vv.addEventListener('resize', () => { if (vv.height > h + 80) fix(); h = vv.height; });
  document.addEventListener('focusout', e => { if (e.target.matches?.('input, textarea, select')) setTimeout(fix, 120); });
  // v4.53.2 : même problème au retour d'une autre app (Mail, appareil photo, dictée) ou quand l'iPhone se rallume
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { setTimeout(fix, 60); setTimeout(fix, 400); } });
  window.addEventListener('pageshow', () => setTimeout(fix, 60));
  window.addEventListener('orientationchange', () => setTimeout(fix, 300));
  // filet de sécurité : la zone visible est décalée alors qu'aucun clavier n'est ouvert → on recale
  // v5.9 : seulement une fois le défilement arrêté (sinon on recalait en plein geste : saccades et rebonds)
  let vt; const settle = () => { clearTimeout(vt); vt = setTimeout(() => { if (vv.offsetTop > 2 && !document.activeElement?.matches?.('input, textarea, select')) fix(); }, 350); };
  vv.addEventListener('scroll', settle); window.addEventListener('scroll', () => clearTimeout(vt), { passive: true });
})();
