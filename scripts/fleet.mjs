import { readFileSync } from 'node:fs';

export const fleet = {
  pi4: {
    id: 'pi4', name: 'Raspberry Pi 4', client: 'systemd', retireCron: true,
    mode: 'services', services: 'cloudflared',
  },
  micro: {
    id: 'oci-micro', name: 'OCI Phoenix VPN', client: 'systemd',
    mode: 'tailscale', services: 'tailscaled wg-quick@wg0',
  },
  pc1: {
    id: 'pc1', name: 'Desktop i7-4770', client: 'windows',
    mode: 'services', services: 'cloudflared',
  },
  t420: {
    id: 't420', name: 'Thinkpad T420', client: 'existing-linux',
    mode: 'services', services: 'cloudflared',
  },
};

export function loadSettings() {
  try {
    return JSON.parse(readFileSync('.env.deploy.json', 'utf8'));
  } catch {
    throw new Error('Expected a valid private .env.deploy.json. See .env.deploy.example.json.');
  }
}

export function resolveTarget(settings, target) {
  if (!Object.hasOwn(fleet, target)) throw new Error('Choose a target from ' + Object.keys(fleet).join(', '));
  const host = settings.SSH_TARGETS?.[target];
  if (typeof host !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9@._-]*$/.test(host)) {
    throw new Error('Configure SSH_TARGETS.' + target + ' in .env.deploy.json');
  }
  const sshOptions = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes'];
  const key = settings.SSH_IDENTITIES?.[target];
  if (key) sshOptions.push('-i', key);
  return { ...fleet[target], host, sshOptions };
}

export function probeSettings(device) {
  return {
    HEARTBEAT_DEVICE_ID: device.id, HEARTBEAT_DEVICE_NAME: device.name,
    HEALTHCHECK_MODE: device.mode, HEARTBEAT_SERVICES: device.services,
  };
}

export function powershellCommand(script) {
  const args = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';\n" + script;
  return 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' +
    Buffer.from(args, 'utf16le').toString('base64');
}
