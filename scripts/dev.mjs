// Lancer Atlas sur son PC : npm run dev  → http://localhost:5173
//   npm run dev            : l'app parle au vrai serveur (vos vraies données, connexion normale)
//   npm run dev -- --local : mode local, sans serveur (données d'exemple sur ce navigateur seulement)
// Rien n'est publié : c'est votre copie de travail. Les clés secrètes ne sont jamais nécessaires ici.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const ROOT = normalize(join(import.meta.dirname, '..'));
const LOCAL = process.argv.includes('--local'), PORT = +(process.env.PORT || 5173);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.pdf': 'application/pdf' };
createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(ROOT) || /[\\/](\.git|\.env|node_modules)([\\/]|$)/.test(file)) { res.writeHead(403).end(); return; }
  try {
    let body = await readFile(file);
    if (LOCAL && p === '/js/config.js') body = Buffer.from(String(body).replace(/url: '[^']*'/, "url: ''"));
    if (p === '/index.html') body = Buffer.from(String(body).replaceAll('js/app.min.js', 'js/app.js')); // code source direct : une modification = un rechargement
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end('Introuvable'); }
}).listen(PORT, () => console.log(`Atlas tourne sur http://localhost:${PORT}/ ${LOCAL ? '(mode local, sans serveur)' : '(vrai serveur)'} · Ctrl+C pour arrêter`));
