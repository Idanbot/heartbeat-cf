import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('preparation preserves credentials and supports isolated rotation, enforcement and revocation', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'heartbeat-credentials-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, '.env.deploy.json');
  writeFileSync(path, JSON.stringify({
    HEARTBEAT_TOKEN: 'fixture-only', STATUS_TOKEN: 'read-only', CF_WORKER_URL: 'https://monitor.invalid',
  }));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [resolve('scripts/prepare-deployment.mjs'), ...args], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const settings = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(settings.HEARTBEAT_TOKEN, 'fixture-only');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    for (const value of Object.values(settings.DEVICE_AUTH.tokens)) assert(!result.stdout.includes(value));
    return settings.DEVICE_AUTH;
  };
  const first = run();
  assert.deepEqual(run(), first);
  assert.equal(new Set(Object.values(first.tokens)).size, 4);
  const rotated = run('--rotate', 'micro');
  assert.notEqual(rotated.tokens['oci-micro'], first.tokens['oci-micro']);
  assert.equal(rotated.tokens.pi4, first.tokens.pi4);
  const enforced = run('--enforce', 'pi4');
  assert(!enforced.legacyIds.includes('pi4'));
  assert.equal(enforced.tokens.pi4, first.tokens.pi4);
  const revoked = run('--revoke', 'pc1');
  assert(!revoked.legacyIds.includes('pc1'));
  assert(!revoked.tokens.pc1);
  assert.deepEqual(run(), revoked);
});
