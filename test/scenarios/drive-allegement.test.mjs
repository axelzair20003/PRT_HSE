// Scénario : allègement des photos (copie légère envoyée seulement si Drive relié) + « Original (Drive) » — v5.69
import { start, S, sleep } from './_harness.mjs';
const { ev, go, reload, check, done } = await start();
const newPhoto = desc => ev(async desc => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 960; const g = c.getContext('2d');
  for (let i = 0; i < 3000; i++) { g.fillStyle = `hsl(${Math.random() * 360},60%,50%)`; g.fillRect(Math.random() * 1280, Math.random() * 960, 6 + Math.random() * 30, 6 + Math.random() * 30); }
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.72)); const db = await import('/js/db.js'); const id = await db.putBlob(b);
  await db.put('observations', { projectId: 'proj-sam2a', type: 'unsafe_condition', description: desc, date: new Date().toISOString().slice(0, 10), photos: [id], status: 'open' });
  (await import('/js/cloud.js')).syncSoon(50); return id; }, desc);
S.drv.on = true; S.drv.files = 40; S.drv.slim = 12; S.drv.saved = 912000; await reload();
const a = await newPhoto('Avec Drive'); await sleep(6000);
check('avec Drive : original + copie légère envoyés', S.store.some(p => p.endsWith('/' + a) && !p.includes('/slim/')) && S.store.some(p => p.endsWith('/slim/' + a)), S.store);
const sizes = await ev(async id => { const db = await import('/js/db.js'); const { compressImage } = await import('/js/images.js'); const r = await db.blobRecord(id); const s = await compressImage(r.blob, 640, 0.6); return [r.blob.size, s.size]; }, a);
check('copie légère au moins 2× plus petite', sizes[1] * 2 < sizes[0], sizes);
S.drv.on = false; S.store.length = 0; await reload();
const b = await newPhoto('Sans Drive'); await sleep(6000);
check('sans Drive : seulement l’original', S.store.some(p => p.endsWith('/' + b)) && !S.store.some(p => p.includes('/slim/')), S.store);
S.drv.on = true; await reload(); S.freeze = true;
await go('#/project/proj-sam2a/s/projet');
check('carte Drive : place gagnée affichée', /12 photos allégées/.test(await ev(() => [...document.querySelectorAll('.drv-n')].map(x => x.innerText).join(' '))));
const oid = await ev(async () => (await (await import('/js/db.js')).all('observations')).find(o => o.description === 'Avec Drive')?.id);
await go('#/obs/' + oid); await ev(() => document.querySelector('[data-photo]')?.click()); await sleep(1200);
await ev(() => document.querySelector('[data-orig]')?.click()); await sleep(2500);
check('visionneuse : original demandé au serveur par l’id de la photo', S.opened?.photo === a, S.opened);
check('visionneuse : original affiché', (await ev(() => document.querySelector('[data-orig]')?.textContent)) === 'Original affiché');
await done('Allègement des photos');
