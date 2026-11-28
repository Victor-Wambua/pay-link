// Checks every link in the repository's Markdown files.
//  - relative links must point at a file or folder that exists;
//  - with CHECK_ONLINE=1 (and only then) absolute https links are fetched and must answer 200.
// Run: node scripts/check-links.mjs        (offline, used by CI)
//      CHECK_ONLINE=1 node scripts/check-links.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = process.cwd();
const skip = new Set(['node_modules', '.git', 'dist', '.wrangler', 'coverage', 'test-results', 'playwright-report']);
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.md')) files.push(p);
  }
})(root);

const bad = [];
const online = new Set();
for (const file of files) {
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1])
    .concat([...text.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]));
  for (const t of targets) {
    if (t.startsWith('http://') || t.startsWith('https://')) {
      online.add(t);
      continue;
    }
    if (t.startsWith('mailto:') || t.startsWith('#')) continue;
    const path = decodeURIComponent(t.split('#')[0].split('?')[0]);
    if (!path) continue;
    if (!existsSync(resolve(dirname(file), path))) bad.push(`${relative(root, file)}: ${t}`);
  }
}
if (process.env.CHECK_ONLINE === '1') {
  for (const url of online) {
    try {
      const r = await fetch(url, { redirect: 'follow' });
      if (r.status !== 200) bad.push(`${url} answered ${r.status}`);
    } catch (e) {
      bad.push(`${url} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
}
console.log(
  `${files.length} Markdown files, ${online.size} absolute links${process.env.CHECK_ONLINE === '1' ? ' (fetched)' : ' (not fetched)'}`,
);
if (bad.length) {
  console.error(`Broken links:\n${bad.join('\n')}`);
  process.exit(1);
}
console.log('All checked links resolve.');
