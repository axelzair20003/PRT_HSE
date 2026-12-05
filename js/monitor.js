// Atlas — suivi des erreurs (Sentry, serveur en Europe). Seulement sur le site en ligne, jamais en test.
// Aucune donnée personnelle : pas d'e-mail, pas de nom, pas de saisie, pas de console. Seulement l'erreur, l'écran et le type d'appareil.
(() => {
  const S = window.Sentry;
  if (!S || !/github\.io$|vercel\.app$/.test(location.hostname)) return;
  S.init({
    dsn: 'https://6b3d39ef3b0a5dcdf783b7aa826d3c14@o4512548913414144.ingest.de.sentry.io/4512548950507600',
    environment: 'production',
    defaultIntegrations: false,
    integrations: [S.globalHandlersIntegration(), S.linkedErrorsIntegration(), S.dedupeIntegration(), S.functionToStringIntegration(), S.httpContextIntegration(),
      S.breadcrumbsIntegration({ console: false, dom: true, fetch: false, xhr: false, history: true })],
    sendDefaultPii: false,
    tracesSampleRate: 0,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: b => (b.category === 'ui.input' ? null : b),
    beforeSend: e => { delete e.user; delete e.server_name; if (e.request) { delete e.request.cookies; delete e.request.data; } return e; },
  });
})();
