import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { loadSettings, resolveTarget, probeSettings, powershellCommand } from './fleet.mjs';

const settings = loadSettings();
const device = resolveTarget(settings, process.argv[2]);
const { sshOptions } = device;
const scoped = settings.DEVICE_AUTH?.tokens?.[device.id];
if (settings.DEVICE_AUTH && !scoped) throw new Error('Device token missing or revoked');
const useScoped = device.client !== 'existing-linux' || process.argv[3] === '--use-device-token';
if (!useScoped && settings.DEVICE_AUTH && !settings.DEVICE_AUTH.legacyIds.includes(device.id)) {
  throw new Error('Provide --use-device-token for an enforced device');
}
if (process.argv[3] && (process.argv[3] !== '--use-device-token' || !scoped)) throw new Error('Invalid token option');
const config = {
  CF_WORKER_URL: settings.CF_WORKER_URL,
  HEARTBEAT_TOKEN: useScoped ? scoped ?? settings.HEARTBEAT_TOKEN : settings.HEARTBEAT_TOKEN,
  ...probeSettings(device),
};
if (!config.CF_WORKER_URL?.startsWith('https://') || !config.HEARTBEAT_TOKEN) {
  throw new Error('Missing private Worker settings');
}
function remote(command) { return execFileSync('ssh', [...sshOptions, device.host, command], { encoding: 'utf8', timeout: 300000 }); }
function powershell(script) { return remote(powershellCommand(script)); }
function copy(local, destination) { execFileSync('scp', [...sshOptions, local, `${device.host}:${destination}`], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }); }
const directory = mkdtempSync(join(tmpdir(), 'heartbeat-deploy-'));
let remoteDirectory;
try {
  if (device.client === 'windows') {
    remoteDirectory = powershell(`
      $ErrorActionPreference='Stop'
      $path=Join-Path $env:TEMP ('heartbeat-deploy-' + [Guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $path | Out-Null
      $acl=New-Object Security.AccessControl.DirectorySecurity
      $acl.SetAccessRuleProtection($true,$false)
      foreach ($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
      }
      Set-Acl -LiteralPath $path -AclObject $acl
      Write-Output $path.Replace('\\','/')
    `).trim();
    if (!/^[A-Za-z]:\/[\w./ -]+\/heartbeat-deploy-[a-f0-9]+$/.test(remoteDirectory)) throw new Error('Unexpected Windows staging path');
    const configPath = join(directory, 'config.json');
    writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
    for (const file of ['src/heartbeat.ps1', 'scripts/install-windows.ps1', configPath]) copy(file, `${remoteDirectory}/`);
    process.stdout.write(powershell(`& '${remoteDirectory}/install-windows.ps1' -SourceDirectory '${remoteDirectory}'`));
  } else {
    remoteDirectory = remote('umask 077; mktemp -d /tmp/heartbeat-deploy.XXXXXXXX').trim();
    if (!/^\/tmp\/heartbeat-deploy\.[A-Za-z0-9]+$/.test(remoteDirectory)) throw new Error('Unexpected Linux staging path');
    if (device.client === 'existing-linux') {
      // Existing Arch system timer already reads ~/scripts/heartbeat.env as this user.
      // Keep that schedule and its own credentials instead of installing a second timer.
      const probePath = join(directory, 'probe.json');
      const probe = probeSettings(device);
      writeFileSync(probePath, JSON.stringify(probe), { mode: 0o600 });
      for (const file of ['src/heartbeat.sh', 'scripts/update-existing-linux.sh', probePath]) copy(file, `${remoteDirectory}/`);
      if (useScoped) {
        const path = join(directory, 'device-token.json');
        writeFileSync(path, JSON.stringify({ url: settings.CF_WORKER_URL, token: scoped }), { mode: 0o600 });
        copy(path, `${remoteDirectory}/`);
      }
      process.stdout.write(remote(`bash '${remoteDirectory}/update-existing-linux.sh' '${remoteDirectory}' "$HOME/scripts"`));
    } else {
      const envPath = join(directory, 'heartbeat.env');
      for (const value of Object.values(config)) if (/[\r\n\0]/.test(value)) throw new Error('Control character in configuration');
      writeFileSync(envPath, Object.entries(config).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
      for (const file of ['src/heartbeat.sh', 'scripts/install-linux.sh', 'systemd/device-heartbeat.service', 'systemd/device-heartbeat.timer', envPath]) copy(file, `${remoteDirectory}/`);
      process.stdout.write(remote(`if ! command -v curl >/dev/null || ! command -v jq >/dev/null; then sudo -n apt-get -o Acquire::Retries=5 -o DPkg::Lock::Timeout=300 install -y curl jq >/dev/null || exit; fi; sudo -n bash '${remoteDirectory}/install-linux.sh' '${remoteDirectory}'`));
      if (device.retireCron) {
        // Back up and remove only the exact legacy active heartbeat cron entry.
        copy('scripts/disable-legacy-cron.py', `${remoteDirectory}/`);
        process.stdout.write(remote(`python3 '${remoteDirectory}/disable-legacy-cron.py'`));
      }
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
  if (remoteDirectory) {
    if (device.client === 'windows' && /^[A-Za-z]:\/[\w./ -]+\/heartbeat-deploy-[a-f0-9]+$/.test(remoteDirectory)) powershell(`Remove-Item -LiteralPath '${remoteDirectory}' -Recurse -Force`);
    else if (/^\/tmp\/heartbeat-deploy\.[A-Za-z0-9]+$/.test(remoteDirectory)) remote(`rm -rf '${remoteDirectory}'`);
  }
}
