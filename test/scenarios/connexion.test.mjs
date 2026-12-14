// Scénario : connexion — mauvais mot de passe, connexion simple, double authentification, création de compte avec invitation, compte bloqué
import { start, S, ME, jwt, sleep } from './_harness.mjs';
const GOOD = 'Chantier-Securite-2026!';
const exp = () => Math.floor(Date.now() / 1000) + 3600;
const sess = (aal, factors) => ({ access_token: jwt(ME, aal), token_type: 'bearer', expires_in: 3600, expires_at: exp(), refresh_token: 'r' + aal, user: { id: ME, email: 'marc.dubois@example.com', aud: 'authenticated', role: 'authenticated', factors } });
const F = [{ id: 'fac1', factor_type: 'totp', status: 'verified', friendly_name: 'Atlas' }];
let state = { mfa: false, aal: 'aal1' };
S.auth = (path, method, body, u) => {
  if (path === '/auth/v1/token' && u.searchParams.get('grant_type') === 'password') {
    if (body.password !== GOOD) return { __status: 400, body: { error: 'invalid_grant', error_description: 'Invalid login credentials' } };
    state.aal = 'aal1'; return sess('aal1', state.mfa ? F : []);
  }
  if (path === '/auth/v1/token') return sess(state.aal, state.mfa ? F : []);
  if (path === '/auth/v1/signup') return body.data?.code === 'ABC123' ? sess('aal1', []) : { __status: 400, body: { error_code: 'unexpected_failure', msg: 'Code d’invitation invalide' } };
  if (/\/auth\/v1\/factors\/fac1\/challenge$/.test(path)) return { id: 'ch1', type: 'totp', expires_at: exp() };
  if (/\/auth\/v1\/factors\/fac1\/verify$/.test(path)) { if (body.code !== '123456') return { __status: 422, body: { error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' } }; state.aal = 'aal2'; return sess('aal2', F); }
  if (path === '/auth/v1/factors') return { all: F, totp: F };
  if (path.startsWith('/auth/v1/user')) return sess(state.aal, state.mfa ? F : []).user;
  if (path === '/auth/v1/logout') return {};
};
const fill = async (ev, mail, pass) => { await ev(([m, p]) => { document.querySelector('#l-mail').value = m; document.querySelector('#l-pass').value = p; document.querySelector('#l-go').click(); }, [mail, pass]); await sleep(3500); };
const inApp = ev => ev(() => !document.querySelector('#l-go') && !document.querySelector('#mf-code') && /Bonjour/.test(document.body.innerText));

// 1) mauvais mot de passe, puis le bon
let t = await start({ loggedIn: false });
t.check('écran de connexion affiché sans session', await t.ev(() => !!document.querySelector('#l-go')));
await fill(t.ev, 'marc.dubois@example.com', 'mauvais');
t.check('mauvais mot de passe : message d’erreur, reste sur l’écran', !!(await t.ev(() => document.querySelector('#l-err')?.textContent)) && !(await inApp(t.ev)), await t.ev(() => document.querySelector('#l-err')?.textContent));
await fill(t.ev, 'marc.dubois@example.com', GOOD);
t.check('bon mot de passe : l’app s’ouvre', await inApp(t.ev));
await t.done('Connexion simple');

// 2) double authentification
state = { mfa: true, aal: 'aal1' };
t = await start({ loggedIn: false });
await fill(t.ev, 'marc.dubois@example.com', GOOD);
t.check('compte avec double authentification : code demandé', await t.ev(() => !!document.querySelector('#mf-code')) && !(await inApp(t.ev)));
await t.ev(() => { document.querySelector('#mf-code').value = '000000'; document.querySelector('#mf-go').click(); }); await sleep(2500);
t.check('mauvais code : refusé avec un message', !!(await t.ev(() => document.querySelector('#mf-err')?.textContent)) && !(await inApp(t.ev)));
await t.ev(() => { document.querySelector('#mf-code').value = '123456'; document.querySelector('#mf-go').click(); }); await sleep(3500);
t.check('bon code : l’app s’ouvre', await inApp(t.ev));
await t.done('Double authentification');

// 3) création de compte avec code d'invitation (mot de passe faible refusé)
state = { mfa: false, aal: 'aal1' };
t = await start({ loggedIn: false });
await t.ev(() => document.querySelector('[data-m="up"]')?.click()); await sleep(800);
await t.ev(() => document.querySelector('#l-hascode')?.click()); await sleep(300);
await t.ev(() => { document.querySelector('#l-name').value = 'Nouvel Ouvrier'; document.querySelector('#l-code').value = 'abc123'; }); 
await fill(t.ev, 'nouveau@example.com', '1234');
t.check('mot de passe trop faible refusé', !!(await t.ev(() => document.querySelector('#l-err')?.textContent)) && !(await inApp(t.ev)));
await fill(t.ev, 'nouveau@example.com', GOOD);
t.check('compte créé avec le code d’invitation : l’app s’ouvre', await inApp(t.ev));
await t.done('Création de compte sur invitation');

// 4) compte bloqué par l'administrateur
S.inactive = true; S.auth = null;
t = await start();
await t.ev(async () => { const db = await import('/js/db.js'); await db.put('observations', { projectId: 'proj-sam2a', type: 'good', description: 'Test bloqué', date: new Date().toISOString().slice(0, 10) }); (await import('/js/cloud.js')).syncSoon(50); });
await sleep(5000);
const txt = await t.ev(() => document.body.innerText + ' ' + (document.querySelector('#toast')?.textContent || ''));
t.check('compte bloqué : l’app le signale', /bloqué|désactivé/i.test(txt), txt.slice(0, 200));
await t.done('Compte bloqué');
