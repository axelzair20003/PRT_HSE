// Service worker : tout le code de l'app est mis en cache → fonctionnement 100 % hors ligne.
// Pour publier une mise à jour : modifier CACHE (ex. v1.0.1), puis rouvrir l'app 2 fois.
const CACHE = 'prt-hse-v4.44.0';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'css/v4.css',
  'assets/fonts/plex-400.woff2', 'assets/fonts/plex-500.woff2', 'assets/fonts/plex-600.woff2', 'assets/fonts/plex-700.woff2',
  'js/app.js', 'js/domain.js', 'js/calc.js', 'js/db.js', 'js/export.js', 'js/images.js', 'js/plan.js', 'js/prt-data.js', 'js/cloud.js', 'js/config.js', 'js/seed.js', 'js/icons.js', 'js/illus.js', 'js/report-fr.js',
  'vendor/xlsx.full.min.js', 'vendor/exceljs.min.js', 'assets/prt-template.xlsx', 'js/xlsx-template.js', 'js/libs.js', 'vendor/jspdf.umd.min.js', 'vendor/jspdf.plugin.autotable.min.js', 'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/supabase.js',
  'icons/icon-192.png', 'icons/logo-hse.svg', 'icons/icon-512.png', 'icons/icon-512-maskable.png', 'icons/apple-touch-icon.png', 'icons/badge-96.png', 'icons/favicon-32.png', 'icons/shield-white.svg',
];
// Rien de confidentiel dans cette liste : le plan du chantier n'est jamais publié avec l'app.
// ⚠️ Ne lister ici QUE des fichiers présents dans le dépôt : un fichier absent bloque l'installation des mises à jour.
self.addEventListener('install', e => {
  // la nouvelle version s'installe et prend la main tout de suite (plus besoin de rouvrir l'app plusieurs fois)
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
// la page demande l'activation quand l'utilisateur touche « Mettre à jour »
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // page et code de l'app : réseau d'abord (toujours la dernière version), cache si hors ligne
  const u = new URL(e.request.url);
  if (e.request.mode === 'navigate' || /\.(js|css|html|webmanifest)$/.test(u.pathname) && !u.pathname.includes('/vendor/')) {
    // réseau faible sur chantier : si le serveur ne répond pas en 3 s, on ouvre la version gardée sur le téléphone
    const fromCache = () => caches.match(e.request, { ignoreSearch: true }).then(hit => hit || (e.request.mode === 'navigate' ? caches.match('index.html') : null));
    const net = fetch(e.request, { cache: 'no-cache' }).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return res; });
    e.respondWith(Promise.race([net, new Promise(ok => setTimeout(() => fromCache().then(h => h && ok(h)), 3000))]).catch(() => fromCache().then(h => h || Response.error())));
    return;
  }
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok && new URL(e.request.url).origin === location.origin) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))
  );
});

// notifications (Web Push) : affichage et ouverture de l'élément concerné
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch { d = { title: 'Audit HSE', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Audit HSE', { body: d.body || '', tag: d.tag, data: { url: d.url }, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => {
    for (const c of l) { if ('focus' in c) { c.navigate(url); return c.focus(); } }
    return clients.openWindow(url);
  }));
});
