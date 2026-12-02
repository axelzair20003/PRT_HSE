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
