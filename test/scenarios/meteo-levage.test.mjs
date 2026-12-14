// Scénario : vent prévu d'un permis de levage rempli depuis la météo, comparé à la limite du plan de levage — v5.81
import { start, S, sleep } from './_harness.mjs';
const { page, ev, go, reload, check, done } = await start();
S.freeze = true; // le faux serveur ne renvoie rien : les fiches posées ici restent
const today = new Date().toISOString().slice(0, 10);
const day = (d, gust, w120, peakH = 14) => ({ hourly: { time: Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`),
  wind_gusts_10m: Array.from({ length: 24 }, (_, h) => h === peakH ? gust : 12), wind_speed_120m: Array.from({ length: 24 }, (_, h) => h === peakH ? w120 : 15) } });
S.wx = () => day(today, 38, 42);
// le chantier a une position ; un plan de levage validé (limite 50 km/h) ; un permis de levage en brouillon
const pid = await ev(async today => { const db = await import('/js/db.js');
  const pr = await db.get('projects', 'proj-sam2a'); pr.geo = { lat: 50.43, lon: 4.54 }; await db.put('projects', pr);
  const l = (await db.all('lifts')).find(x => x.projectId === 'proj-sam2a' && !x.deleted);
  Object.assign(l, { status: 'approved', windMax: 50, endDate: '', approvals: [{ step: 0, by: 'x', at: today + 'T08:00:00Z' }] }); await db.put('lifts', l);
  const p = await db.put('permits', { ref: 'PTW-TEST-WX', owner: '11111111-1111-4111-8111-111111111111', projectId: 'proj-sam2a', type: 'lifting', status: 'draft', step: 0, approver: null, approvals: [], holderName: 'Marc Dubois', holderEmail: 'marc.dubois@example.com', description: 'Levage poutres', zone: 'Zone A', startDate: today, startTime: '07:00', endDate: today, endTime: '17:00', liftId: l.id, x: {}, photos: [] });
  return p.id; }, today);
await reload(); await go('#/permit/' + pid); await sleep(1500);
const val = () => ev(() => document.querySelector('#p-type [data-x="windFc"]')?.value);
const box = () => ev(() => document.querySelector('#p-wx')?.innerText || '');
check('rempli tout seul à l’ouverture', await val() === '42', await val());
check('appel météo : position et heures du permis', S.wxUrls.some(u => u.includes('latitude=50.430') && u.includes('wind_gusts_10m') && u.includes('wind_speed_120m') && u.includes('start_date=' + today)), S.wxUrls);
check('le pire des deux est retenu (vent en hauteur)', (await box()).includes('42 km/h') && (await box()).includes('rafales 38 km/h'), await box());
check('sous la limite du plan', (await box()).includes('Sous la limite de 50'), await box());
const saved = () => ev(async id => (await (await import('/js/db.js')).get('permits', id)), pid);
let p = await saved(); check('source et heure de la prévision gardées', p.x.windFc === 42 && p.wx?.src === 'Open-Meteo' && !!p.wx?.at, p.wx);
await page.screenshot({ path: '/tmp/wx-ok.png', fullPage: false, captureBeyondViewport: false }).catch(() => {});
await ev(() => document.querySelector('#p-wx')?.scrollIntoView({ block: 'center' })); await sleep(300); await page.screenshot({ path: '/tmp/wx-ok.png' });
// vent fort : mise à jour, alerte rouge, envoi bloqué
S.wx = () => day(today, 61, 55);
await ev(() => document.querySelector('[data-wx]').click()); await sleep(800);
check('mise à jour : 61 km/h', await val() === '61', await val());
check('alerte rouge', (await box()).includes('Levage interdit'), await box());
await ev(() => document.querySelector('#p-wx')?.scrollIntoView({ block: 'center' })); await sleep(300); await page.screenshot({ path: '/tmp/wx-bad.png' });
await ev(() => document.querySelector('#p-send')?.click()); await sleep(800);
p = await saved(); check('envoi refusé (vent > limite)', p.status === 'draft', p.status);
// correction à la main : notée
await page.evaluate(() => { const i = document.querySelector('#p-type [data-x="windFc"]'); i.value = '45'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(600);
check('correction à la main notée', (await box()).includes('corrigée à la main') && (await box()).includes('Sous la limite'), await box());
// date trop lointaine : message clair, pas de valeur inventée
await go('#/'); await ev(async id => { const db = await import('/js/db.js'); const p = await db.get('permits', id); p.startDate = p.endDate = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10); p.x.windFc = null; delete p.wx; await db.put('permits', p); }, pid);
await go('#/permit/' + pid);
await ev(() => document.querySelector('[data-wx]').click()); await sleep(800);
const t = await ev(() => [...document.querySelectorAll('.toast, #toast')].map(e => e.innerText).join(' '));
check('date lointaine : message « disponible à partir du »', t.includes('disponible à partir du'), t);
check('date lointaine : rien d’inventé', (await val()) === '', await val());
// service météo en panne : message, rien d'inventé
S.wx = null; await go('#/'); await ev(async id => { const db = await import('/js/db.js'); const p = await db.get('permits', id); p.startDate = p.endDate = new Date().toISOString().slice(0, 10); await db.put('permits', p); }, pid);
await go('#/permit/' + pid); await ev(() => document.querySelector('[data-wx]').click()); await sleep(800);
check('panne météo : champ vide', (await val()) === '', await val());
await done('Météo des levages');
