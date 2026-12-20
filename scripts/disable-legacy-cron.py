"""Retire only a standalone five-minute invocation of the Pi's old client."""
import os
import pathlib
import shlex
import subprocess
import tempfile


def is_legacy(line, script):
    fields = line.split(None, 5)
    if len(fields) != 6 or fields[:5] != ["*/5", "*", "*", "*", "*"]:
        return False
    try:
        args = shlex.split(fields[5])
    except ValueError:
        return False
    if args and args[0] in ("bash", "/bin/bash", "/usr/bin/bash"):
        args = args[1:]
    # Leave pipelines, compound jobs, redirections to arbitrary files and lookalikes alone.
    return args in ([script], [script, ">/dev/null", "2>&1"],
                    [script, ">", "/dev/null", "2>&1"])


def main():
    home = pathlib.Path.home()
    original = subprocess.run(["crontab", "-l"], capture_output=True,
                              env={**os.environ, "LC_ALL": "C"})
    if original.returncode:
        if original.returncode == 1 and original.stderr.startswith(b"no crontab for "):
            return
        raise SystemExit("Cannot read crontab. No changes made.")
    script = str(home / "Scripts" / "heartbeat.sh")
    lines = original.stdout.splitlines(keepends=True)
    kept = [line for line in lines if not is_legacy(os.fsdecode(line), script)]
    if lines == kept:
        print("No standalone legacy heartbeat cron job found. Crontab unchanged.")
        return
    with tempfile.NamedTemporaryFile(dir=home / "Scripts", prefix="heartbeat.crontab.before-",
                                     delete=False) as backup:
        backup.write(original.stdout)
    # Avoid overwriting a concurrent edit observed since the backup.
    if subprocess.check_output(["crontab", "-l"]) != original.stdout:
        raise SystemExit("Crontab changed during backup. No changes made.")
    subprocess.run(["crontab", "-"], input=b"".join(kept), check=True)
    print("Legacy heartbeat cron backed up and disabled")


if __name__ == "__main__":
    main()
