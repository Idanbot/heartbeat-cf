import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { resolveTarget, powershellCommand, probeSettings } from './fleet.mjs';

const run = promisify(execFile);
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');

export function expectedClient(device) {
  const linux = device.client !== 'windows';
  return {
    ...probeSettings(device),
    script: sha(linux ? 'src/heartbeat.sh' : 'src/heartbeat.ps1'),
    ...(device.client === 'systemd' ? {
      service: sha('systemd/device-heartbeat.service'), timer: sha('systemd/device-heartbeat.timer'),
    } : {}),
    active: 'yes', enabled: 'yes', interval: '5min', last_run: 'ok', entrypoint: 'ok',
  };
}

function linuxCheck(existing) {
  const unit = existing ? 'heartbeat' : 'device-heartbeat';
  const config = existing ? '"$HOME/scripts/heartbeat.env"' : '/etc/device-heartbeat.env';
  const script = existing ? '"$HOME/scripts/heartbeat.sh"' : '/opt/device-heartbeat/heartbeat.sh';
  // Emit only non-secret configuration keys. Do not source a remote environment file.
  return [
    'set -eu',
    'emit_file_sha256() { printf "%s=" "$1"; sha256sum "$2" | cut -d " " -f1; }',
    'emit_file_sha256 script ' + script,
    ...(existing ? [] : [
      'emit_file_sha256 service /etc/systemd/system/device-heartbeat.service',
      'emit_file_sha256 timer /etc/systemd/system/device-heartbeat.timer',
    ]),
    'unit=' + unit,
    'if systemctl is-active --quiet "$unit.timer"; then echo active=yes; fi',
    'if systemctl is-enabled --quiet "$unit.timer"; then echo enabled=yes; fi',
    'if systemctl show "$unit.timer" -p TimersMonotonic --value | grep -Eq "OnUnit(Active|Inactive)USec=5min[ ;]"; then echo interval=5min; fi',
    'if test "$(systemctl show "$unit.service" -p Result --value)" = success && test -n "$(systemctl show "$unit.timer" -p LastTriggerUSec --value)"; then echo last_run=ok; fi',
    'if systemctl show "$unit.service" -p ExecStart --value | grep -Fq ' + script +
      ' && systemctl show "$unit.service" -p EnvironmentFiles --value | grep -Fq ' + config + '; then echo entrypoint=ok; fi',
    (existing ? '' : 'sudo -n ') + "grep -E '^(HEARTBEAT_DEVICE_ID|HEARTBEAT_DEVICE_NAME|HEALTHCHECK_MODE|HEARTBEAT_SERVICES)=' " + config,
  ].join('\n');
}

function windowsCheck() {
  return powershellCommand([
    "$dir = Join-Path $env:ProgramData 'DeviceHeartbeat'",
    "$file = Join-Path $dir 'heartbeat.ps1'",
    "$config = Get-Content -LiteralPath (Join-Path $dir 'config.json') -Raw | ConvertFrom-Json",
    "$task = Get-ScheduledTask -TaskName 'DeviceHeartbeat'",
    "$info = Get-ScheduledTaskInfo -TaskName 'DeviceHeartbeat'",
    "Write-Output ('script=' + (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant())",
    "if ($task.State -in @('Ready','Running')) { 'active=yes' }",
    "if ($task.Settings.Enabled) { 'enabled=yes' }",
    "if ($task.Triggers.Repetition.Interval -contains 'PT5M') { 'interval=5min' }",
    "if ($info.LastTaskResult -eq 0) { 'last_run=ok' }",
    "if ($task.Actions.Arguments -like ('*' + $file + '*')) { 'entrypoint=ok' }",
    "foreach ($key in @('HEARTBEAT_DEVICE_ID','HEARTBEAT_DEVICE_NAME','HEALTHCHECK_MODE','HEARTBEAT_SERVICES')) { Write-Output ($key + '=' + $config.$key) }",
  ].join('\n'));
}

export function mismatches(expected, output) {
  const actual = {};
  for (const line of output.split(/\r?\n/)) {
    const i = line.indexOf('=');
    const key = line.slice(0, i);
    if (i < 1 || !Object.hasOwn(expected, key)) continue;
    const value = line.slice(i + 1);
    actual[key] = value.startsWith('"') ? JSON.parse(value) : value;
  }
  return Object.keys(expected).filter(key => actual[key] !== expected[key]);
}

export async function checkClient(settings, target) {
  const device = resolveTarget(settings, target);
  const command = device.client === 'windows' ? windowsCheck() : linuxCheck(device.client === 'existing-linux');
  const { stdout } = await run('ssh', ['-nT', ...device.sshOptions, device.host, command], {
    timeout: 20000, maxBuffer: 16384, killSignal: 'SIGKILL',
  });
  return mismatches(expectedClient(device), stdout);
}
