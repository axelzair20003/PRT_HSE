// Regroupe le code de l'app en un seul fichier minifié (js/app.min.js) : ouverture plus rapide au premier lancement.
// js/config.js reste un fichier à part (adresse du serveur modifiable sans reconstruire).
// Lancer après chaque modification du code : npm run build  (le test GitHub vérifie que c'est fait).
import { build } from 'esbuild';
const keepConfig = { name: 'config-externe', setup(b) { b.onResolve({ filter: /\/config\.js$/ }, () => ({ path: './config.js', external: true })); } };
await build({
  entryPoints: ['js/app.js'], outfile: 'js/app.min.js', bundle: true, format: 'esm', minify: true, target: ['safari15', 'chrome100'],
  legalComments: 'none', charset: 'utf8', plugins: [keepConfig], logLevel: 'warning',
});
console.log('js/app.min.js reconstruit');
// v5.56 : les deux feuilles de style réunies et compressées en une seule (un téléchargement de moins, ~25 % plus léger)
await build({ stdin: { contents: '@import "./app.css";\n@import "./v4.css";', resolveDir: 'css', loader: 'css' }, outfile: 'css/atlas.min.css', bundle: true, minify: true,
  target: ['safari15', 'chrome100'], legalComments: 'none', charset: 'utf8', logLevel: 'warning' });
// v5.36.3 : garde-fou — le service worker (mode hors ligne) ne doit jamais partir vide
{ const { readFileSync } = await import('node:fs'); const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8'); if (!/const CACHE = 'prt-hse-v[\d.]+'/.test(sw) || sw.length < 1000) { console.error('ERREUR : sw.js vide ou sans CACHE'); process.exit(1); } }
// v5.79 : le connecteur Claude (supabase/functions/mcp) lit les mêmes types de permis et les mêmes questions que l'app — copie générée, jamais écrite à la main
{ const { writeFileSync } = await import('node:fs'); const { PERMIT_TYPES } = await import('../js/domain.js');
  writeFileSync(new URL('../supabase/functions/mcp/permit_types.ts', import.meta.url), `// Généré par scripts/build.mjs depuis js/domain.js — ne pas modifier à la main\nexport const PERMIT_TYPES: Record<string, any> = ${JSON.stringify(PERMIT_TYPES)};\n`);
  console.log('supabase/functions/mcp/permit_types.ts reconstruit'); }
