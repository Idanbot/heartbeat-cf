#!/usr/bin/env bash
set -euo pipefail
umask 077
bundle=${1:?Bundle directory required}
directory=${2:?Existing client directory required}
[[ -f "$directory/heartbeat.sh" && -f "$directory/heartbeat.env" ]] || { echo 'Existing heartbeat files not found' >&2; exit 1; }
for tool in bash curl jq systemctl python3 flock; do command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }; done
exec 9<"$directory"
flock -n 9 || { echo 'Another update is running' >&2; exit 1; }
backup=$(mktemp -d "$directory/heartbeat-backup.XXXXXXXX")
install -m 0700 "$directory/heartbeat.sh" "$backup/heartbeat.sh"
install -m 0600 "$directory/heartbeat.env" "$backup/heartbeat.env"
python3 - "$directory/heartbeat.env" "$bundle/probe.json" "$bundle/heartbeat.env.updated" "$bundle/heartbeat.sh" <<'PY'
import json, os, pathlib, re, shlex, sys
original, probe, destination, script = map(pathlib.Path, sys.argv[1:])
settings = json.loads(probe.read_text())
allowed = {"HEARTBEAT_DEVICE_ID", "HEARTBEAT_DEVICE_NAME", "HEALTHCHECK_MODE", "HEARTBEAT_SERVICES"}
if set(settings) != allowed or any(not isinstance(v, str) or any(c in v for c in "\r\n\0") for v in settings.values()):
    raise SystemExit("Invalid probe configuration")
lines = []
env = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "LANG")}
for line in original.read_text().splitlines():
    key, sep, value = line.partition("=")
    key = key.strip()
    if key in allowed:
        continue
    lines.append(line)
    if key in {"CF_WORKER_URL", "HEARTBEAT_TOKEN"}:
        try:
            # Accept one literal value per line. Never evaluate shell substitutions.
            values = shlex.split(value, comments=False)
        except ValueError:
            values = []
        if not sep or len(values) != 1 or not values[0]:
            raise SystemExit("Invalid credential assignment")
        env[key] = values[0]
if not {"CF_WORKER_URL", "HEARTBEAT_TOKEN"} <= env.keys():
    raise SystemExit("Missing existing credentials")
rotation = probe.with_name("device-token.json")
if rotation.exists():
    credential = json.loads(rotation.read_text())
    if credential.get("url") != env["CF_WORKER_URL"] or not re.fullmatch("[0-9a-f]{64}", credential.get("token", "")):
        raise SystemExit("Invalid device token or mismatched Worker URL")
    env["HEARTBEAT_TOKEN"] = credential["token"]
    lines = [line for line in lines if line.partition("=")[0].strip() != "HEARTBEAT_TOKEN"]
    lines.append("HEARTBEAT_TOKEN=" + credential["token"])
lines += [key + "=" + json.dumps(value) for key, value in settings.items()]
destination.write_text("\n".join(lines) + "\n")
destination.chmod(0o600)
# Verify delivery in a clean environment before replacing either installed file.
os.execvpe("bash", ["bash", str(script)], {**env, **settings})
PY
stage=$(mktemp -d "$directory/.heartbeat-update.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
install -m 0600 "$bundle/heartbeat.env.updated" "$stage/heartbeat.env"
install -m 0755 "$bundle/heartbeat.sh" "$stage/heartbeat.sh"
mv -fT "$stage/heartbeat.env" "$directory/heartbeat.env"
if ! mv -fT "$stage/heartbeat.sh" "$directory/heartbeat.sh"; then
  install -m 0600 "$backup/heartbeat.env" "$stage/heartbeat.env"
  mv -fT "$stage/heartbeat.env" "$directory/heartbeat.env"
  exit 1
fi
printf 'Updated existing client; schedule unchanged. Private backup: %s\n' "$backup"
