import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture(t, client = '#!/usr/bin/env bash\n[[ $HEARTBEAT_TOKEN == fixture-only && $HEARTBEAT_DEVICE_ID == t420 && $HEALTHCHECK_MODE == services ]]\n') {
  const root = mkdtempSync(join(tmpdir(), 'heartbeat-existing-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = join(root, 'bundle');
  const directory = join(root, 'existing scripts');
  mkdirSync(bundle);
  mkdirSync(directory);
  const oldScript = '#!/usr/bin/env bash\necho legacy\n';
  const oldEnv = 'HEARTBEAT_TOKEN=fixture-only\nCF_WORKER_URL=https://example.com\nHEALTHCHECK_MODE=tunnel\n';
  writeFileSync(join(directory, 'heartbeat.sh'), oldScript);
  writeFileSync(join(directory, 'heartbeat.env'), oldEnv, { mode: 0o644 });
  writeFileSync(join(bundle, 'heartbeat.sh'), client);
  writeFileSync(join(bundle, 'probe.json'), JSON.stringify({
    HEARTBEAT_DEVICE_ID: 't420', HEARTBEAT_DEVICE_NAME: 'Thinkpad T420',
    HEALTHCHECK_MODE: 'services', HEARTBEAT_SERVICES: 'cloudflared',
  }));
  return { bundle, directory, oldScript, oldEnv, client,
    run: () => spawnSync('bash', ['scripts/update-existing-linux.sh', bundle, directory], { encoding: 'utf8' }) };
}

test('existing Linux update preserves credentials, backs up privately, and restricts the new config', (t) => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(f.directory, 'heartbeat.sh'), 'utf8'), f.client);
  const env = readFileSync(join(f.directory, 'heartbeat.env'), 'utf8');
  assert(env.includes('HEARTBEAT_TOKEN=fixture-only\n'));
  assert(env.includes('CF_WORKER_URL=https://example.com\n'));
  assert.equal((env.match(/^HEALTHCHECK_MODE=/gm) || []).length, 1);
  assert(env.includes('HEALTHCHECK_MODE="services"'));
  assert.equal(statSync(join(f.directory, 'heartbeat.env')).mode & 0o777, 0o600);
  const backup = join(f.directory, readdirSync(f.directory).find(name => name.startsWith('heartbeat-backup.')));
  assert.equal(statSync(backup).mode & 0o777, 0o700);
  assert.equal(statSync(join(backup, 'heartbeat.env')).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(backup, 'heartbeat.env'), 'utf8'), f.oldEnv);
  assert.equal(readFileSync(join(backup, 'heartbeat.sh'), 'utf8'), f.oldScript);
  assert(!result.stdout.includes('fixture-only'));
});

test('failed initial delivery leaves the installed Linux script and config unchanged', (t) => {
  const f = fixture(t, '#!/usr/bin/env bash\nexit 42\n');
  assert.equal(f.run().status, 42);
  assert.equal(readFileSync(join(f.directory, 'heartbeat.sh'), 'utf8'), f.oldScript);
  assert.equal(readFileSync(join(f.directory, 'heartbeat.env'), 'utf8'), f.oldEnv);
});

test('existing Linux update rejects unexpected credential overrides', (t) => {
  const f = fixture(t);
  const path = join(f.bundle, 'probe.json');
  const settings = JSON.parse(readFileSync(path, 'utf8'));
  settings.HEARTBEAT_TOKEN = 'must-not-replace-existing';
  writeFileSync(path, JSON.stringify(settings));
  assert.notEqual(f.run().status, 0);
  assert.equal(readFileSync(join(f.directory, 'heartbeat.env'), 'utf8'), f.oldEnv);
});

test('quoted credentials are literal data and other assignments are never executed', (t) => {
  const f = fixture(t, "#!/usr/bin/env bash\n[[ $HEARTBEAT_TOKEN == 'fixture$LITERAL' ]]\n");
  const envPath = join(f.directory, 'heartbeat.env');
  writeFileSync(envPath, 'HEARTBEAT_TOKEN="fixture$LITERAL"\nCF_WORKER_URL=https://example.com\nOTHER=$(exit 41)\n');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(envPath, 'utf8'), /^HEARTBEAT_TOKEN="fixture\$LITERAL"/);
  assert(!result.stdout.includes('fixture'));
});

test('missing or malformed credentials fail before testing a replacement', (t) => {
  for (const value of ['', 'HEARTBEAT_TOKEN="unterminated']) {
    const f = fixture(t, 'exit 0\n');
    const envPath = join(f.directory, 'heartbeat.env');
    writeFileSync(envPath, 'CF_WORKER_URL=https://example.com\n' + value);
    assert.notEqual(f.run().status, 0);
    assert.equal(readFileSync(join(f.directory, 'heartbeat.sh'), 'utf8'), f.oldScript);
  }
});

test('explicit token rotation validates the existing destination and updates only after delivery', (t) => {
  const token = 'a'.repeat(64);
  const f = fixture(t, '[[ "$HEARTBEAT_TOKEN" == "' + token + '" ]]\n');
  const path = join(f.bundle, 'device-token.json');
  writeFileSync(path, JSON.stringify({ url: 'https://wrong.invalid', token }));
  assert.notEqual(f.run().status, 0);
  assert.equal(readFileSync(join(f.directory, 'heartbeat.env'), 'utf8'), f.oldEnv);
  writeFileSync(path, JSON.stringify({ url: 'https://example.com', token }));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const env = readFileSync(join(f.directory, 'heartbeat.env'), 'utf8');
  assert(env.includes('HEARTBEAT_TOKEN=' + token));
  assert(!env.includes('fixture-only'));
  assert(!result.stdout.includes(token));
});
