// Lists the licence of every production dependency (from package-lock.json: entries not marked dev-only) and fails on
// one that is not permissive. An "A AND B" licence needs every part to be allowed; "A OR B" needs one.
import { readFileSync } from 'node:fs';

const ok = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'BlueOak-1.0.0', 'Unlicense']);
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));

function allowed(expr) {
  const e = expr.replace(/[()]/g, '');
  return e.split(/\s+OR\s+/).some((alt) => alt.split(/\s+AND\s+/).every((p) => ok.has(p)));
}

const rows = [];
let bad = 0;
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (path === '' || pkg.dev || pkg.devOptional) continue;
  const name = path.replace(/^.*node_modules\//, '');
  const lic = typeof pkg.license === 'string' ? pkg.license : 'UNKNOWN';
  const fine = allowed(lic);
  if (!fine) bad++;
  rows.push(`${fine ? 'ok ' : 'BAD'} ${name}@${pkg.version}  ${lic}`);
}
console.log(rows.sort().join('\n'));
console.log(`${rows.length} production packages, ${bad} with a licence outside the allowed set.`);
process.exit(bad ? 1 : 0);
