// Starts the gateway stub and the Worker (wrangler dev on a fresh local D1), waits until both answer, runs a command,
// then stops them. Used by `npm run screenshots` and `npm run measure`. Nothing here talks to a real gateway.
import { spawn } from 'node:child_process';

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error('usage: node scripts/with-servers.mjs <command> [args]');
  process.exit(2);
}

const children = [];
const start = (script, env = {}) => {
  const c = spawn('npm', ['run', script], { stdio: 'ignore', env: { ...process.env, ...env }, detached: true });
  children.push(c);
};
const stop = () => {
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
};
process.on('SIGINT', () => (stop(), process.exit(130)));

async function waitFor(url, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

start('e2e:stub');
start('e2e:server');
try {
  await waitFor('http://127.0.0.1:8788/v1/health');
  await waitFor('http://localhost:8791/api/health');
  const code = await new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: 'inherit', env: process.env });
    p.on('exit', (c) => resolve(c ?? 1));
  });
  stop();
  process.exit(code);
} catch (e) {
  console.error(String(e));
  stop();
  process.exit(1);
}
