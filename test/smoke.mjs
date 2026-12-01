// Test de fumée : ouvre tous les écrans (téléphone + PC) avec des données d'exemple, en mode local (sans serveur),
// et échoue s'il y a une erreur JavaScript, un écran vide ou « introuvable ». Lancement : npm run smoke
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = normalize(join(import.meta.dirname, '..'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.xlsx': 'application/octet-stream' };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(ROOT, p)); if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  try {
    let body = await readFile(file);
    if (p === '/js/config.js') body = Buffer.from(String(body).replace(/url: '[^']*'/, "url: ''")); // mode local : pas de serveur
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(0);
const URL0 = `http://localhost:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const fails = [];
for (const vp of [{ name: 'téléphone', width: 390, height: 844, isMobile: true, hasTouch: true }, { name: 'PC', width: 1440, height: 900 }]) {
  const page = await browser.newPage(); await page.setBypassServiceWorker(true); await page.setViewport(vp);
  let cur = ''; page.on('pageerror', e => fails.push(`${vp.name} ${cur || 'accueil'} : ${e.message}`));
  await page.goto(URL0, { waitUntil: 'networkidle0' });
  const ids = await page.evaluate(async () => {
    const db = await import('/js/db.js'), t = new Date().toISOString().slice(0, 10), P = 'proj-sam2a';
    const put = (s, r) => db.put(s, { projectId: P, ...r });
    return {
      o: (await put('observations', { type: 'good', date: t, description: 'Test' })).id,
      a: (await put('actions', { observation: 'Test', priority: 'High', status: 'Open', dueDate: t })).id,
      i: (await put('incidents', { stage: 'validate', title: 'Test', date: t, types: ['Injury'], severity: 'Serious', injury: {}, investigation: {} })).id,
      p: (await put('permits', { type: 'hot', status: 'draft', startDate: t, x: {} })).id,
      r: (await put('rams', { name: 'Test', status: 'draft', risks: [] })).id,
      e: (await put('events', { type: 'comm', title: 'Test', date: t })).id,
      q: (await put('equipment', { cat: 'emergency', sub: 'Fire extinguisher', reqs: ['ii'], next: {}, last: {} })).id,
      c: (await put('chemicals', { name: 'Test' })).id,
      m: (await put('metrics', { year: 2026, month: 11 })).id,
    };
  });
  const routes = ['', 'todo', 'menu', 'map', 'audits', 'subs', 'observations', `obs/${ids.o}`, 'actions', `action/${ids.a}`, 'incidents', `incident/${ids.i}`, 'permits', `permit/${ids.p}`,
    'rams', `rams/${ids.r}`, 'events', `event/${ids.e}`, 'equipment', `equip/${ids.q}`, 'chemicals', `chem/${ids.c}`, 'metrics', `metric/${ids.m}`, 'kb', 'stats', 'settings', 'privacy', 'projects', 'companies', 'team', 'start'];
  for (const r of routes) {
    cur = r; await page.goto(URL0 + '#/' + r, { waitUntil: 'networkidle0' }); await new Promise(x => setTimeout(x, 400));
    const txt = await page.evaluate(() => (document.querySelector('#view')?.innerText || '').trim());
    if (txt.length < 5) fails.push(`${vp.name} ${r || 'accueil'} : écran vide`);
    if (/introuvable/i.test(txt.slice(0, 80))) fails.push(`${vp.name} ${r || 'accueil'} : écran introuvable`);
  }
  await page.close();
}
await browser.close(); server.close();
if (fails.length) { console.error('ÉCHEC\n' + fails.join('\n')); process.exit(1); }
console.log('Test de fumée OK : 32 écrans × téléphone et PC, aucune erreur');
