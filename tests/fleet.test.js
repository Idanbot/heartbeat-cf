import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fleet, probeSettings, resolveTarget } from '../scripts/fleet.mjs';

test('inventory IDs are unique and every public ID belongs to a configured device', () => {
  const ids = Object.values(fleet).map(device => device.id);
  assert.equal(new Set(ids).size, ids.length);
  const settings = JSON.parse(readFileSync('.env.deploy.example.json', 'utf8'));
  for (const key of Object.keys(fleet)) {
    const device = resolveTarget(settings, key);
    const probe = probeSettings(device);
    assert.equal(probe.HEARTBEAT_DEVICE_ID, fleet[key].id);
    assert(!Object.hasOwn(probe, 'HEARTBEAT_TOKEN'));
    assert(!Object.hasOwn(probe, 'host'));
  }
  const publicIds = readFileSync('wrangler.toml', 'utf8').match(/PUBLIC_DEVICE_IDS = "([^"]+)"/)[1].split(',');
  for (const id of publicIds) assert(ids.includes(id));
  assert.equal(fleet.micro.name, 'OCI Phoenix VPN');
});

test('SSH connections require an explicit private destination and a recognized inventory key', () => {
  for (const host of [undefined, '', '-option', 'two words', 'host;echo']) {
    assert.throws(() => resolveTarget({ SSH_TARGETS: { pi4: host } }, 'pi4'));
  }
  assert.throws(() => resolveTarget({}, 'constructor'));
  assert.throws(() => resolveTarget({}, 'unknown'));
});
