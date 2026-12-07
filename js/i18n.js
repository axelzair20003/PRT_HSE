// Langues de l'app : français (texte d'origine), anglais, néerlandais.
// Principe : l'app est écrite en français ; à l'affichage, chaque texte connu est remplacé par sa traduction
// (dictionnaires i18n/en.json et i18n/nl.json, clé = texte français). Les données saisies (noms, constats…) ne sont jamais traduites.
// Les intitulés Oasis déjà en anglais restent tels quels.
let LANG = 'fr', D = null, RX = [], obs = null;
const LOCALES = { fr: 'fr-BE', en: 'en-GB', nl: 'nl-BE', pt: 'pt-PT', pl: 'pl-PL', ro: 'ro-RO', tr: 'tr-TR', es: 'es-ES', it: 'it-IT', uk: 'uk-UA', bg: 'bg-BG', ar: 'ar-MA' };
// v5.8 : langues des ouvriers du chantier — un texte pas encore traduit s'affiche en anglais (pas en français)
const PARTIAL = new Set(['pt', 'pl', 'ro', 'tr', 'es', 'it', 'uk', 'bg', 'ar']);
const RTL = new Set(['ar']); // écrit de droite à gauche
export const LANGS = [['auto', 'Automatique'], ['fr', 'Français'], ['nl', 'Nederlands'], ['en', 'English'], ['pt', 'Português'], ['es', 'Español'], ['it', 'Italiano'], ['pl', 'Polski'], ['ro', 'Română'], ['bg', 'Български'], ['uk', 'Українська'], ['tr', 'Türkçe'], ['ar', 'العربية']];
export const lang = () => LANG;
export const locale = () => LOCALES[LANG];

export function langPref() { try { return localStorage.getItem('lang') || 'auto'; } catch { return 'auto'; } }
export function setLangPref(v) { try { localStorage.setItem('lang', v); } catch {} }
function detect() {
  for (const l of navigator.languages || [navigator.language || 'fr']) {
    const c = String(l).slice(0, 2).toLowerCase();
    if (LOCALES[c]) return c;
  }
  return 'en'; // autre langue du téléphone : l'anglais est le plus partagé sur chantier
}

export async function initI18n() {
  const p = langPref();
  LANG = p === 'auto' ? detect() : p;
  document.documentElement.lang = LANG;
  document.documentElement.dir = RTL.has(LANG) ? 'rtl' : 'ltr';
  if (LANG === 'fr') return;
  try {
    if (PARTIAL.has(LANG)) { const [base, own] = await Promise.all(['en', LANG].map(l => fetch(`i18n/${l}.json`).then(r => r.json()))); D = Object.assign(base, own); }
    else D = await (await fetch(`i18n/${LANG}.json`)).json();
  }
  catch { LANG = 'fr'; document.documentElement.lang = 'fr'; document.documentElement.dir = 'ltr'; return; }
  // entrées à trous : « Bonjour {x} » → expression régulière
  RX = Object.entries(D).filter(([k]) => k.includes('{')).map(([k, v]) => {
    const names = [];
    const re = new RegExp('^' + k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, n) => { names.push(n); return '(.+?)'; }) + '$');
    return [re, names, v];
  });
  translateTree(document.body);
  document.title = t(document.title);
  obs = new MutationObserver(muts => {
    for (const m of muts) {
      if (m.type === 'characterData') { tNode(m.target); continue; }
      if (m.type === 'attributes') { tAttr(m.target, m.attributeName); continue; }
      m.addedNodes.forEach(n => n.nodeType === 3 ? tNode(n) : n.nodeType === 1 && translateTree(n));
    }
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

/** Traduit un texte (utilisable dans le code : boîtes de dialogue, exports, notifications) */
export function t(s) {
  if (!D || typeof s !== 'string') return s;
  const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/), core = m[2].replace(/[\u00a0\u202f]/g, ' '); // espace insécable = espace (« 3 j de retard »)
  if (!core) return s;
  let r = D[core];
  if (r === undefined && /\d/.test(core)) {
    // nombres variables : « 3 actions en retard » ↔ « # actions en retard »
    const nums = core.match(/\d+(?:[.,]\d+)?/g), k = core.replace(/\d+(?:[.,]\d+)?/g, '#'), v = D[k];
    if (v !== undefined) { let i = 0; r = v.replace(/#/g, () => nums[i++] ?? '#'); }
  }
  if (r === undefined) for (const [re, names, v] of RX) {
    const g = core.match(re); if (!g) continue;
    r = names.reduce((acc, n, i) => acc.replace(`{${n}}`, t(g[i + 1])), v); break;
  }
  if (r === undefined) {
    // textes composés « A · B » ou « A | B » : chaque morceau est traduit séparément
    for (const sep of [' · ', ' | ', ' → ']) if (core.includes(sep)) {
      const parts = core.split(sep), tr = parts.map(x => tPart(x));
      if (tr.some((x, i) => x !== parts[i])) { r = tr.join(sep); break; }
    }
  }
  return r === undefined ? s : m[1] + r + m[3];
}
function tPart(x) { const r = t(x); if (r !== x) return r; const r2 = t('· ' + x); return r2 !== '· ' + x ? r2.replace(/^·\s*/, '') : x; }

const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'svg']);
function skip(el) { return !el || SKIP.has(el.nodeName) || el.closest?.('[data-noi18n], [contenteditable="true"]'); }
function tNode(n) {
  if (skip(n.parentElement)) return;
  // même mot, sens différent selon l'endroit (« Enregistrer » = onglet « Record » ≠ bouton « Save »)
  const ctx = n.parentElement.closest('[data-i18n-ctx]')?.dataset.i18nCtx, v = n.nodeValue;
  if (ctx && D) { const k = v.trim() + ' @' + ctx; if (D[k] !== undefined) { n.nodeValue = v.replace(v.trim(), D[k]); return; } }
  const r = t(v);
  if (r !== v) n.nodeValue = r;
}
function tAttr(el, a) {
  if (!el.hasAttribute?.(a) || el.closest?.('[data-noi18n]')) return;
  const v = el.getAttribute(a), r = t(v);
  if (r !== v) el.setAttribute(a, r);
}
export function translateTree(root) {
  if (!D || !root || skip(root)) return;
  if (root.nodeType === 3) return tNode(root);
  ATTRS.forEach(a => tAttr(root, a));
  root.querySelectorAll?.('[placeholder], [aria-label], [title], [alt]').forEach(el => ATTRS.forEach(a => tAttr(el, a)));
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (/[A-Za-zÀ-ÿ]/.test(n.nodeValue)) tNode(n);
}
