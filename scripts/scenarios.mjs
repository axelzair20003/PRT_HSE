// Lance tous les scénarios (test/scenarios/*.test.mjs) l'un après l'autre. Lancement : npm run scenarios
// Un seul scénario : node test/scenarios/connexion.test.mjs
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const dir = join(import.meta.dirname, '..', 'test', 'scenarios');
let bad = 0;
for (const f of readdirSync(dir).filter(f => f.endsWith('.test.mjs')).sort()) {
  const r = spawnSync(process.execPath, [join(dir, f)], { stdio: 'inherit', env: process.env, timeout: 300_000 });
  if (r.status !== 0) bad++;
}
console.log(bad ? `\n❌ ${bad} scénario(s) en échec` : '\n✅ Tous les scénarios passent');
process.exit(bad ? 1 : 0);
