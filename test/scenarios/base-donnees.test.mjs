// Scénario : « Base de données » des créateurs — voir une fiche, corriger une valeur avec une raison, champs verrouillés, journal, annulation — v5.78
import { start, sleep, S } from './_harness.mjs';
const vp = { width: 1280, height: 860 };
// 1. Pas créateur : ni lien ni écran
let t = await start({ viewport: vp });
await t.go('#/studio'); await sleep(800);
t.check('non-créateur : pas de lien « Base de données »', await t.ev(() => !document.querySelector('a[href="#/base"]')));
await t.go('#/base'); await sleep(600);
t.check('non-créateur : écran inaccessible', await t.ev(() => /introuvable/i.test(document.querySelector('main').innerText)));
await t.done('Base de données · accès');

// 2. Créateur avec double authentification
S.owner = true;
t = await start({ viewport: vp });
await t.reload();
await t.go('#/studio'); await sleep(800);
t.check('créateur : lien « Base de données » dans l’espace créateur', await t.ev(() => !!document.querySelector('a[href="#/base"]')));
await t.go('#/base'); await sleep(1200);
t.check('liste des observations du projet', await t.ev(() => !!document.querySelector('[data-rec="o1"]')));
await t.ev(() => document.querySelector('[data-rec="o1"]').click()); await sleep(800);
const f = await t.ev(() => [...document.querySelectorAll('.base-f')].map(r => ({ l: r.querySelector('small').textContent, edit: !!r.querySelector('[data-edit]'), lock: !!r.querySelector('.base-lock') })));
const row = l => f.find(x => x.l === l) || {};
t.check('fiche : la description est modifiable', row('Description').edit === true, f.map(x => x.l));
t.check('fiche : l’auteur est verrouillé et affiché par son nom', row('Auteur').lock === true && !row('Auteur').edit && await t.ev(() => /Thomas Leroy/.test(document.querySelector('.base-fields.locked')?.innerText || '')), row('Auteur'));
t.check('fiche : rien de technique affiché (identifiant, code projet)', !f.some(x => ['Identifiant', 'Projet', 'Supprimée'].includes(x.l)), f.map(x => x.l));
t.check('fiche : codes en clair (« Acte dangereux », date française)', await t.ev(() => /Acte dangereux/.test(document.querySelector('.base-fields').innerText) && /08\/12\/2026/.test(document.querySelector('.base-fields').innerText)));
await t.ev(() => [...document.querySelectorAll('[data-edit]')].find(b => JSON.parse(b.dataset.edit).join() === 'description').click()); await sleep(700);
await t.ev(() => { document.querySelector('#b-val').value = 'Garde-corps manquant niveau 2'; document.querySelector('#b-go').click(); }); await sleep(500);
t.check('sans raison : rien n’est envoyé', S.base.edits.length === 0, S.base.edits);
await t.ev(() => { document.querySelector('#b-why').value = 'Précision du niveau'; document.querySelector('#b-go').click(); }); await sleep(1200);
const e = S.base.edits[0] || {};
t.check('envoyé au serveur : champ, ancienne valeur, nouvelle valeur, raison', e.d === 'o1' && e.p?.join() === 'description' && e.expected === ' garde-corps' && e.val === 'Garde-corps manquant niveau 2' && e.why === 'Précision du niveau', e);
t.check('fiche mise à jour sur l’appareil', (await t.ev(async () => (await (await import('/js/db.js')).get('observations', 'o1')).description)) === 'Garde-corps manquant niveau 2');
await t.ev(() => document.querySelector('[data-btab="log"]').click()); await sleep(1200);
t.check('journal : avant → après, raison et auteur', await t.ev(() => { const x = document.querySelector('.base-ev')?.innerText || ''; return /Description/.test(x) && /garde-corps/.test(x) && /niveau 2/.test(x) && /Précision du niveau/.test(x) && /Marc Dubois/.test(x); }));
await t.ev(() => document.querySelector('[data-undo]').click()); await sleep(600);
await t.ev(() => [...document.querySelectorAll('.sheet button')].find(b => /Annuler la modification/.test(b.textContent)).click()); await sleep(1200);
t.check('annulation envoyée au serveur', S.base.undos[0]?.i === 1, S.base.undos);
t.check('journal : modification marquée « annulée »', await t.ev(() => /Annulée le/.test(document.querySelector('.base-ev')?.innerText || '')));
const over = await t.ev(() => document.documentElement.scrollWidth - innerWidth);
t.check('rien ne déborde', over <= 2, over);
await t.done('Base de données · créateur');
