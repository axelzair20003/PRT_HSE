// Atlas — suivi des erreurs (Sentry, serveur en Europe). Seulement sur le site en ligne, jamais en test.
// Aucune donnée personnelle : pas d'e-mail, pas de nom, pas de saisie, pas de console. Seulement l'erreur, l'écran et le type d'appareil.
// v4.97 : chargé après l'affichage du premier écran, pour ne pas ralentir l'ouverture de l'app.
(() => {
  if (!/github\.io$|vercel\.app$/.test(location.hostname)) return;
  const start = () => {
  const S = window.Sentry; if (!S) return;
  S.init({
    dsn: 'https://6b3d39ef3b0a5dcdf783b7aa826d3c14@o4512548913414144.ingest.de.sentry.io/4512548950507600',
    environment: 'production',
    release: window.__atlasV ? 'atlas@' + window.__atlasV : undefined, // v5.50 : chaque erreur rattachée à sa version
    defaultIntegrations: false,
    integrations: [S.globalHandlersIntegration(), S.linkedErrorsIntegration(), S.dedupeIntegration(), S.functionToStringIntegration(), S.httpContextIntegration(),
      S.breadcrumbsIntegration({ console: false, dom: true, fetch: false, xhr: false, history: true })],
    sendDefaultPii: false,
    tracesSampleRate: 0,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: b => (b.category === 'ui.input' ? null : b),
    beforeSend: e => { delete e.user; delete e.server_name; if (e.request) { delete e.request.cookies; delete e.request.data; } return e; },
  });
  if (window.__atlasV) S.setTag('version', window.__atlasV);
  };
  const load = () => { const sc = document.createElement('script'); sc.src = 'vendor/sentry.min.js'; sc.onload = start; document.head.appendChild(sc); };
  if (document.readyState === 'complete') setTimeout(load, 1500); else addEventListener('load', () => setTimeout(load, 1500));
})();
