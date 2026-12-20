import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'heartbeat-cron-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const scripts = join(home, 'Scripts');
  mkdirSync(scripts);
  writeFileSync(join(home, 'crontab'), `#!/bin/sh
case "$1" in
  -l) [ -f "$HOME/current" ] || exit 1
      cat "$HOME/current"
      if [ -e "$HOME/changed" ]; then echo new; fi
      if [ "$CHANGE" = yes ]; then touch "$HOME/changed"; fi ;;
  -) cat > "$HOME/replacement" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  return {
    scripts, line: '*/5 * * * * /bin/bash ' + join(scripts, 'heartbeat.sh'),
    output: join(home, 'replacement'),
    run(input, change = 'no') {
      if (input !== undefined) writeFileSync(join(home, 'current'), input);
      return spawnSync('python3', ['scripts/disable-legacy-cron.py'], {
        env: { ...process.env, HOME: home, PATH: home + ':' + process.env.PATH, CHANGE: change },
      });
    },
  };
}

test('cron migration stops on failed reads or concurrent edits and skips unchanged jobs', (t) => {
  const f = setup(t);
  assert.notEqual(f.run().status, 0);
  assert.equal(f.run('# retained\n').status, 0);
  assert.notEqual(f.run(f.line + '\n', 'yes').status, 0);
  assert(!existsSync(f.output));
});

test('cron migration preserves similar and compound jobs and makes a private backup', (t) => {
  const f = setup(t);
  const preserved = [f.line + '.backup', '# ' + f.line, f.line + ' && other', 'MAILTO=local', ''].join('\n');
  const input = f.line + ' >/dev/null 2>&1\n' + preserved;
  assert.equal(f.run(input).status, 0);
  assert.equal(readFileSync(f.output, 'utf8'), preserved);
  const backup = join(f.scripts, readdirSync(f.scripts)[0]);
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.equal(readFileSync(backup, 'utf8'), input);
});
