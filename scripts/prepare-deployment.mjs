import { randomBytes } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { fleet, loadSettings } from './fleet.mjs';
import { parseDeviceAuth } from '../src/credentials.js';

const settings = loadSettings();
if (!settings.CF_WORKER_URL?.startsWith('https://') || settings.CF_WORKER_URL.includes('.example.') ||
    settings.HEARTBEAT_TOKEN?.startsWith('replace-') || !settings.STATUS_TOKEN || settings.STATUS_TOKEN.startsWith('replace-')) {
  throw new Error('Set the Worker URL and private status token before preparing the fleet.');
}
const newToken = () => randomBytes(32).toString('hex');
const ids = Object.values(fleet).map(device => device.id);
const [operation, target, extra] = process.argv.slice(2);
if (!settings.DEVICE_AUTH) {
  if (operation) throw new Error('Prepare the initial credentials before changing a device.');
  settings.DEVICE_AUTH = {
    tokens: Object.fromEntries(ids.map(id => [id, newToken()])),
    legacyIds: settings.HEARTBEAT_TOKEN ? ids : [],
  };
}
const policy = settings.DEVICE_AUTH;
if (operation) {
  if (!['--rotate', '--enforce', '--revoke'].includes(operation) || !Object.hasOwn(fleet, target) || extra) {
    throw new Error('Usage: node scripts/prepare-deployment.mjs [--rotate|--enforce|--revoke <target>]');
  }
  const id = fleet[target].id;
  if (operation === '--rotate') policy.tokens[id] = newToken();
  if (operation === '--enforce' && !Object.hasOwn(policy.tokens, id)) throw new Error('Generate a token first');
  if (operation !== '--rotate') policy.legacyIds = policy.legacyIds.filter(value => value !== id);
  if (operation === '--revoke') delete policy.tokens[id];
}
parseDeviceAuth({ ...settings, DEVICE_AUTH: JSON.stringify(policy) });
const path = '.env.deploy.json';
const staging = path + '.' + randomBytes(8).toString('hex');
writeFileSync(staging, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
renameSync(staging, path);
console.log('Private credentials prepared locally. Deploy the Worker to activate changes.');
