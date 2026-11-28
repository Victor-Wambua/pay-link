// A small secret scan over every tracked file and the whole git history. It looks for key-shaped strings, private keys
// and assignments of long values to secret-looking names. It is a safety net, not a replacement for not committing
// secrets. The fake values in .dev.vars.example and the test config are allowed by name.
import { execFileSync } from 'node:child_process';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const patterns = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  [/\bsk_live_[A-Za-z0-9]{16,}\b/, 'live secret key'],
  [/\bpk_live_[A-Za-z0-9]{16,}\b/, 'live publishable key'],
  [/\bsk-[A-Za-z0-9]{32,}\b/, 'API key'],
  [/\b(?:cf|CLOUDFLARE)[A-Z_]*TOKEN\s*[=:]\s*["']?[A-Za-z0-9_-]{30,}/, 'Cloudflare token'],
  [/\b(?:consumer_?secret|passkey|client_?secret)\s*[=:]\s*["']?[A-Za-z0-9+/=_-]{20,}/i, 'credential assignment'],
];
// Values that are fake on purpose.
const allowed = [/fake/i, /change-me/i, /test-/i, /dev-/i, /example/i, /pk_sandbox_duka_demo_4f9c2a7e/];

const hits = [];
const revs = git('rev-list', '--all').split('\n').filter(Boolean);
const seen = new Set();
for (const rev of revs) {
  for (const f of git('ls-tree', '-r', '--name-only', rev).split('\n').filter(Boolean)) {
    if (/\.(png|jpg|jpeg|gif|ico|woff2?|lock)$/i.test(f) || f === 'package-lock.json') continue;
    const blob = git('rev-parse', `${rev}:${f}`).trim();
    if (seen.has(blob)) continue;
    seen.add(blob);
    const text = git('cat-file', '-p', blob);
    for (const line of text.split('\n')) {
      for (const [re, name] of patterns) {
        if (re.test(line) && !allowed.some((a) => a.test(line))) hits.push(`${f} (${rev.slice(0, 7)}): ${name}`);
      }
    }
  }
}
console.log(`Scanned ${seen.size} file versions across ${revs.length} commits.`);
if (hits.length) {
  console.error(`Possible secrets:\n${[...new Set(hits)].join('\n')}`);
  process.exit(1);
}
console.log('No secrets found.');
