import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDeviceAuth } from '../src/credentials.js';
import { loadSettings } from './fleet.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--dry-run')) throw new Error('Only --dry-run is supported');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD') + (git('status', '--porcelain') ? '-dirty' : '');
const options = ['deploy', '--var', 'GIT_SHA:' + revision, '--tag', revision.slice(0, 12),
  '--message', 'heartbeat-cf ' + revision, ...args];
const dir = mkdtempSync(join(tmpdir(), 'heartbeat-worker-'));
try {
  if (!args.includes('--dry-run')) {
    const settings = loadSettings();
    if (!settings.DEVICE_AUTH) throw new Error('Run node scripts/prepare-deployment.mjs first');
    const DEVICE_AUTH = JSON.stringify(settings.DEVICE_AUTH);
    parseDeviceAuth({ ...settings, DEVICE_AUTH, DEVICE_AUTH_REQUIRED: 'true' });
    const path = join(dir, 'secrets.json');
    // Preserve the existing read, shared write, and Telegram credentials in Cloudflare.
    writeFileSync(path, JSON.stringify({ DEVICE_AUTH }), { mode: 0o600 });
    options.push('--secrets-file', path);
  }
  execFileSync('wrangler', options, { stdio: 'inherit', timeout: 180000 });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
