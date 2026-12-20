import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { parseEnv, promisify } from 'node:util';
import { fleet, loadSettings } from './fleet.mjs';
import { checkClient } from './check-client.mjs';
import { smokeTest, checkPublicFeed } from './smoke.mjs';

const run = promisify(execFile);
const settings = loadSettings();
const config = readFileSync('wrangler.toml', 'utf8');
const vars = parseEnv(config.split('[vars]')[1].split('\n[')[0]);
const workerName = config.match(/^name = "([^"]+)"/m)[1];
const crons = JSON.parse(config.match(/^crons = (.+)$/m)[1]);
const workerOnly = process.argv.includes('--worker-only');
if (process.argv.slice(2).some(arg => arg !== '--worker-only')) throw new Error('Use --worker-only to skip SSH');

async function command(name, ...args) {
  const { stdout } = await run(name, args, {
    timeout: 45000, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  return stdout.trim();
}
const wrangler = async (...args) => JSON.parse(await command('wrangler', ...args, '--json'));
const git = (...args) => command('git', ...args);
const failures = [];
function check(label, pass, note = '') {
  console.log((pass ? 'PASS  ' : 'CHECK ') + label + (note ? '  ' + note : ''));
  if (!pass) failures.push(label);
}
async function section(label, fn) {
  try { await fn(); }
  catch {
    // SSH, Wrangler and fetch errors may contain private hosts or credentials.
    check(label, false, 'unavailable');
  }
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
const head = await git('rev-parse', 'HEAD');
const clean = !(await git('status', '--porcelain'));
check('Working tree', clean, head.slice(0, 12));
await section('Git remote', async () => {
  const sha = (await git('ls-remote', 'origin', 'HEAD')).split(/\s/)[0];
  check('Git origin HEAD', sha === head, sha.slice(0, 12));
});

async function read(path) {
  const url = new URL(path, settings.CF_WORKER_URL);
  if (url.protocol !== 'https:') throw new Error('Expected HTTPS');
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'x-status-token': settings.STATUS_TOKEN } });
  if (!r.ok) throw new Error('Worker request failed');
  return r.json();
}

let version;
await section('Worker smoke checks', async () => {
  await smokeTest(settings.CF_WORKER_URL, settings.STATUS_TOKEN);
  check('Worker authentication and D1 health', true);
});
await section('Worker metadata', async () => {
  version = await read('/version');
  check('Worker Git revision', version.git_sha === head, version.git_sha?.slice(0, 12));
  check('Worker timing', version.timeout_seconds === Number(vars.HEARTBEAT_TIMEOUT_SECONDS)
    && version.write_interval_seconds === Number(vars.HEARTBEAT_WRITE_INTERVAL_SECONDS));
  const ids = vars.PUBLIC_STATUS_ENABLED === 'true' ? vars.PUBLIC_DEVICE_IDS.split(',').sort() : [];
  check('Public allowlist', same(version.public_ids, ids));
  const policy = settings.DEVICE_AUTH;
  check('Credential scopes', policy && same(version.scoped_ids, Object.keys(policy.tokens).sort())
    && same(version.legacy_ids, [...policy.legacyIds].sort()));
});
await section('Live inventory', async () => {
  const rows = await read('/status?limit=100');
  for (const device of Object.values(fleet)) {
    const row = rows.find(d => d.id === device.id);
    check('Device ' + device.id, row?.name === device.name,
      row ? (row.heartbeat ? 'healthy' : 'down') + '  ' + row.last_timestamp : 'missing');
  }
});
await section('Portfolio endpoints', async () => {
  const expected = vars.PUBLIC_STATUS_ENABLED === 'true' ? vars.PUBLIC_DEVICE_IDS.split(',').filter(Boolean) : null;
  await checkPublicFeed(settings.CF_WORKER_URL, expected);
  check('Portfolio endpoints, fields and CORS', true);
});

await section('Cloudflare deployment', async () => {
  const deployments = await wrangler('deployments', 'list');
  const active = deployments.sort((a,b) => b.created_on.localeCompare(a.created_on))[0].versions;
  check('Cloudflare active version', active.length === 1 && active[0].percentage === 100 &&
    active[0].version_id === version?.version_id, active.map(v => v.version_id + ' ' + v.percentage + '%').join(', '));
});
await section('D1 migrations', async () => {
  const local = readdirSync('migrations').filter(f => f.endsWith('.sql')).sort();
  const [remote] = await wrangler('d1','execute','DB','--remote','--command','SELECT name FROM d1_migrations ORDER BY id');
  check('D1 migrations', same(local, remote.results.map(row => row.name)), remote.results.length + ' applied');
});
await section('Cron schedules', async () => {
  const { accounts } = await wrangler('whoami');
  const account = process.env.CLOUDFLARE_ACCOUNT_ID || (accounts.length === 1 && accounts[0].id);
  if (!account) throw new Error('Set CLOUDFLARE_ACCOUNT_ID');
  const { token } = await wrangler('auth', 'token');
  const path = [account, 'workers', 'scripts', workerName, 'schedules'].map(encodeURIComponent).join('/');
  const result = await fetch('https://api.cloudflare.com/client/v4/accounts/' + path, {
    headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  const schedules = (await result.json()).result.schedules.map(item => item.cron).sort();
  check('Cron schedules', same(schedules, crons.sort()), schedules.join(', '));
});

if (!workerOnly) {
  await Promise.all(Object.keys(fleet).map(target => section('SSH ' + target, async () => {
    const differences = await checkClient(settings, target);
    check('Installed client ' + target, !differences.length, differences.join(', '));
  })));
}
if (failures.length) process.exitCode = 1;
