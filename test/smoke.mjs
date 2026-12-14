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
// v5.70 : tablette ajoutée (iPad debout et couché) ; chaque écran ne doit jamais déborder sur le côté
const VPS = [{ name: 'téléphone', width: 390, height: 844, isMobile: true, hasTouch: true }, { name: 'tablette', width: 820, height: 1180, isMobile: true, hasTouch: true },
  { name: 'tablette couchée', width: 1180, height: 820, isMobile: true, hasTouch: true }, { name: 'PC', width: 1440, height: 900 }];
for (const vp of VPS) {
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
    'rams', `rams/${ids.r}`, 'events', `event/${ids.e}`, 'equipment', `equip/${ids.q}`, 'chemicals', `chem/${ids.c}`, 'metrics', `metric/${ids.m}`, 'kb', 'stats', 'settings', 'privacy', 'projects', 'companies', 'team', 'start', 'project/proj-sam2a/org', 'project/proj-sam2a/doctypes', 'project/proj-sam2a/doctype/permit', 'project/proj-sam2a/s/projet', 'project/proj-sam2a/s/org', 'project/proj-sam2a/s/acces', 'project/proj-sam2a/s/modules', 'project/proj-sam2a/s/docs', 'project/proj-sam2a/s/plan', 'project/proj-sam2a/s/controle'];
  for (const r of routes) {
    cur = r; await page.goto(URL0 + '#/' + r, { waitUntil: 'networkidle0' }); await new Promise(x => setTimeout(x, 400));
    await page.waitForFunction(() => (document.querySelector('#view')?.innerText || '').trim().length >= 5, { timeout: 3000 }).catch(() => {}); // premier affichage parfois plus lent (machine de test chargée)
    const txt = await page.evaluate(() => (document.querySelector('#view')?.innerText || '').trim());
    if (txt.length < 5) fails.push(`${vp.name} ${r || 'accueil'} : écran vide`);
    if (/^Erreur\s*:/m.test(txt)) fails.push(`${vp.name} ${r || 'accueil'} : l’écran affiche une erreur → ${txt.slice(0, 120)}`); // v5.76 : un écran planté n'est pas « vide » mais n'est pas bon non plus
    if (/introuvable/i.test(txt.slice(0, 80))) fails.push(`${vp.name} ${r || 'accueil'} : écran introuvable`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 2) fails.push(`${vp.name} ${r || 'accueil'} : déborde de ${over} px sur le côté`);
  }
  await page.close();
}
// ---------- parcours clés (PC) : modifier dans le tableau, sélection multiple, filtres, export ----------
{
  const page = await browser.newPage(); await page.setBypassServiceWorker(true); await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', e => fails.push(`parcours : ${e.message}`));
  await page.goto(URL0, { waitUntil: 'networkidle0' });
  const ids = await page.evaluate(async () => { const db = await import('/js/db.js'), d = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const a = await db.put('actions', { projectId: 'proj-sam2a', observation: 'Garde-corps manquant', priority: 'Low', status: 'Open', dueDate: d(-2) });
    const b = await db.put('actions', { projectId: 'proj-sam2a', observation: 'Balisage incomplet', priority: 'Low', status: 'Open', dueDate: d(5) });
    return [a.id, b.id]; });
  const get = id => page.evaluate(async id => (await (await import('/js/db.js')).get('actions', id)), id);
  const step = async (name, fn) => { try { await fn(); } catch (e) { fails.push(`parcours « ${name} » : ${e.message}`); } };
  await page.goto(URL0 + '#/actions', { waitUntil: 'networkidle0' }); await new Promise(x => setTimeout(x, 600));
  await step('priorité modifiée dans le tableau', async () => {
    await page.select(`select[data-e="priority"][data-id="${ids[0]}"]`, 'High'); await new Promise(x => setTimeout(x, 600));
    if ((await get(ids[0])).priority !== 'High') throw new Error('priorité non enregistrée');
  });
  await step('échéance de plusieurs actions d’un coup', async () => {
    await page.click(`[data-pick-row="${ids[0]}"]`); await new Promise(x => setTimeout(x, 300)); await page.click(`[data-pick-row="${ids[1]}"]`); await new Promise(x => setTimeout(x, 300));
    await page.click('[data-bulk="due"]'); await new Promise(x => setTimeout(x, 500));
    await page.evaluate(() => { const i = document.querySelector('#bd'); i.value = '2030-01-15'; document.querySelector('#bd-ok').click(); }); await new Promise(x => setTimeout(x, 900));
    for (const id of ids) if ((await get(id)).dueDate !== '2030-01-15') throw new Error('échéance non appliquée à toutes les actions');
  });
  await step('recherche dans la liste', async () => {
    await page.type('[data-lt="act"] .lt-q', 'balisage'); await new Promise(x => setTimeout(x, 700));
    const n = await page.$$eval('tr[data-row]', r => r.length); if (n !== 1) throw new Error(`${n} lignes au lieu de 1`);
  });
  await step('export Excel de la liste affichée', async () => {
    await page.click('[data-lt="act"] .lt-x'); await new Promise(x => setTimeout(x, 2500));
    const ok = await page.evaluate(() => /fichier|excel|prêt/i.test(document.body.innerText)); if (!ok) throw new Error('aucun fichier proposé');
  });
  await page.close();
}
await browser.close(); server.close();
if (fails.length) { console.error('ÉCHEC\n' + fails.join('\n')); process.exit(1); }
console.log('Test de fumée OK : 41 écrans × téléphone, tablette (debout et couchée) et PC + 4 parcours clés, aucune erreur ni débordement');
