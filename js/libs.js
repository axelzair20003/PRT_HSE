// Bibliothèques lourdes (Excel, PDF) chargées seulement quand on en a besoin : l'app s'ouvre plus vite.
// Elles restent disponibles hors ligne : le service worker les garde en cache.
const SRC = { xlsx: ['vendor/xlsx.full.min.js'], pdf: ['vendor/jspdf.umd.min.js', 'vendor/jspdf.plugin.autotable.min.js'], pdfjs: ['vendor/pdf.min.js'], qr: ['vendor/qrcode.min.js'], scan: ['vendor/jsQR.min.js'] };
const GLOBAL = { xlsx: () => window.XLSX, pdf: () => window.jspdf?.jsPDF?.API?.autoTable && window.jspdf, pdfjs: () => window.pdfjsLib, qr: () => window.qrcode, scan: () => window.jsQR };
const loading = {};
const script = src => new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src;
  s.onload = res; s.onerror = () => rej(new Error('Module indisponible, vérifiez la connexion puis réessayez'));
  document.head.append(s);
});
export function lib(name) {
  const g = GLOBAL[name]();
  if (g) return Promise.resolve(g);
  return (loading[name] ||= (async () => { for (const src of SRC[name]) await script(src); return GLOBAL[name](); })().catch(e => { loading[name] = null; throw e; }));
}
// préchargement discret quand le téléphone est inactif, pour que le premier export soit instantané
export function preloadLibs() {
  const go = () => ['xlsx', 'pdf'].reduce((p, n) => p.then(() => lib(n)).catch(() => {}), Promise.resolve());
  if ('requestIdleCallback' in window) requestIdleCallback(() => setTimeout(go, 4000)); else setTimeout(go, 6000);
}
