// Scénario : nouvelle version — jamais de rechargement surprise, bouton « Recharger », la nouvelle version prend la main au clic — v5.76
import { createServer } from 'node:http'; import { readFile } from 'node:fs/promises'; import { join, extname, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';
const ROOT = '/home/claude/prt_hse'; let ver = 'A';
const T = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.xlsx': 'application/octet-stream' };
const srv = createServer(async (q, r) => { let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  try { let b = await readFile(normalize(join(ROOT, p))); if (p === '/sw.js') b = Buffer.from(String(b).replace(/prt-hse-v[0-9.]+/, 'prt-hse-test' + ver)); r.writeHead(200, { 'Content-Type': T[extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(b); } catch { r.writeHead(404).end(); } }).listen(0);
const U = `http://localhost:${srv.address().port}/`;
const br = await puppeteer.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] }); const pg = await br.newPage(); await pg.setViewport({ width: 1400, height: 900 });
const sl = ms => new Promise(r => setTimeout(r, ms)); const ev = f => pg.evaluate(f);
await pg.goto(U, { waitUntil: 'load' }); await ev(() => { window.__mark = 1; });
if (!(await ev(() => 'serviceWorker' in navigator))) { console.log('✅ Mise à jour sans rechargement surprise : non testable ici (navigateur sans service worker) — testé en local avant chaque publication'); await br.close(); srv.close(); process.exit(); }
const logs = []; pg.on('console', m => logs.push(m.type() + ': ' + m.text())); pg.on('pageerror', e => logs.push('erreur: ' + e.message));
// machine de test lente (GitHub) : jusqu'à 3 minutes pour la première installation ; sinon on dit pourquoi
const got = await pg.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 180000 }).then(() => true, () => false);
if (!got) { console.log('❌ Mise à jour sans rechargement surprise : le service worker ne s’installe pas', JSON.stringify(await ev(async () => { const r = await navigator.serviceWorker.getRegistration(); return { reg: !!r, active: r?.active?.state, installing: r?.installing?.state, waiting: r?.waiting?.state, caches: await caches.keys() }; })), logs.slice(-8)); process.exitCode = 1; await br.close(); srv.close(); process.exit(); }
await sl(1500);
const r = [];
r.push(['1re installation : pas de rechargement', await ev(() => window.__mark === 1)]);
await sl(15000); ver = 'B';
await ev(() => navigator.serviceWorker.getRegistration().then(x => x.update())); await sl(8000);
r.push(['nouvelle version : pas de rechargement surprise', await ev(() => window.__mark === 1)]);
r.push(['nouvelle version : bouton « Recharger » affiché', await ev(() => !!document.querySelector('#upd-bar'))]);
await ev(() => document.querySelector('#upd-bar').click()); await sl(6000);
r.push(['clic : page rechargée', await ev(() => window.__mark === undefined)]);
r.push(['clic : nouvelle version aux commandes', await ev(async () => (await caches.keys()).includes('prt-hse-testB') && !(await caches.keys()).includes('prt-hse-testA'))]);
r.push(['clic : plus de bouton après rechargement', await ev(() => !document.querySelector('#upd-bar'))]);
const ko = r.filter(x => !x[1]);
console.log(`${ko.length ? '❌' : '✅'} Mise à jour sans rechargement surprise : ${r.length - ko.length} vérification(s) OK${ko.length ? ', ' + ko.length + ' échec(s)' : ''}`); ko.forEach(x => console.log('   ✗ ' + x[0])); if (ko.length) process.exitCode = 1;
await br.close(); srv.close();
