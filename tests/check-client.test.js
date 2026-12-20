import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectedClient, mismatches } from '../scripts/check-client.mjs';
import { fleet } from '../scripts/fleet.mjs';

test('client comparison handles config quoting, CRLF, missing timers and changed hashes', () => {
  for (const device of Object.values(fleet)) {
    const expected = expectedClient(device);
    const render = (obj) => Object.entries(obj).map(([k,v]) =>
      k + '=' + (k.startsWith('HEARTBEAT') ? JSON.stringify(v) : v)).join('\r\n');
    assert.deepEqual(mismatches(expected, render(expected)), []);
    const actual = { ...expected, script: 'changed', HEARTBEAT_DEVICE_NAME: 'other' };
    delete actual.active;
    assert.deepEqual(mismatches(expected, render(actual)).sort(), ['HEARTBEAT_DEVICE_NAME', 'active', 'script']);
    assert.equal('timer' in expected, device.client === 'systemd');
  }
});
