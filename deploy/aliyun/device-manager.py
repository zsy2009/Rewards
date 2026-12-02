#!/usr/bin/python3
import fcntl
import json
import os
import pwd
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path


STATE = Path('/var/lib/family-rewards-devices')
KEYS = STATE / 'keys'
LEGACY = Path('/var/lib/rewards-phone/.ssh/authorized_keys')
BACKUP = STATE / 'legacy-authorized-keys'
DEVICE_ID = re.compile(r'[0-9a-f]{16}')
PHONE_KEY = re.compile(r'ecdsa-sha2-nistp256 [A-Za-z0-9+/=]{1,512}')
PHONE_OPTIONS = 'restrict,port-forwarding,permitopen="127.0.0.1:13210"'
ACCEPTED = re.compile(r'^Accepted publickey for (rewards-dev-[0-9a-f]{16}|rewards-phone) from ')


def run(*arguments, check=True, input=None):
    return subprocess.run(arguments, capture_output=True, text=True, input=input, check=check, timeout=8)


def write_atomic(path, content, mode=0o600):
    fd, temp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='ascii') as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def get_user(name, home):
    try:
        user = pwd.getpwnam(name)
    except KeyError:
        return None
    if user.pw_dir != str(home) or user.pw_shell != '/sbin/nologin' or user.pw_uid == 0:
        raise ValueError('Unexpected relay account')
    return user


def connected(user):
    if user is None:
        return False
    result = run('/usr/bin/pgrep', '-u', str(user.pw_uid), '-x', 'sshd|sshd-session', check=False)
    if result.returncode not in (0, 1):
        raise RuntimeError('Unable to inspect SSH sessions')
    return result.returncode == 0


def disconnect(user):
    if user is None:
        return
    result = run('/usr/bin/pkill', '-KILL', '-u', str(user.pw_uid), '-x', 'sshd|sshd-session', check=False)
    if result.returncode not in (0, 1):
        raise RuntimeError('Unable to stop SSH sessions')


def last_connections():
    cache = STATE / 'last-connections.json'
    previous = json.loads(cache.read_text('ascii')) if cache.exists() else {}
    result = run('/usr/bin/journalctl', '-u', 'sshd.service', '--no-pager', '-o', 'json',
                 '--grep', ACCEPTED.pattern, '--output-fields=MESSAGE,__REALTIME_TIMESTAMP', check=False)
    if result.returncode:
        return previous, False
    latest = previous.copy()
    for line in result.stdout.splitlines():
        event = json.loads(line)
        match = ACCEPTED.match(event.get('MESSAGE', ''))
        if match:
            timestamp = datetime.fromtimestamp(int(event['__REALTIME_TIMESTAMP']) / 1_000_000, timezone.utc).isoformat()
            latest[match[1]] = max(latest.get(match[1], ''), timestamp)
    if latest != previous:
        write_atomic(cache, json.dumps(latest))
    return latest, True


def legacy_keys():
    if LEGACY.is_symlink() or LEGACY.parent.is_symlink() or LEGACY.parent.parent.is_symlink():
        raise ValueError('Unexpected legacy authorized keys path')
    return LEGACY.read_text('ascii') if LEGACY.exists() else ''


def snapshot():
    last, history_available = last_connections()
    devices = []
    for entry in sorted(KEYS.glob('rewards-dev-*')):
        device_id = entry.name.removeprefix('rewards-dev-')
        if not DEVICE_ID.fullmatch(device_id):
            continue
        user = get_user(entry.name, STATE / entry.name)
        devices.append({'id': device_id, 'enabled': not entry.read_text('ascii').startswith('# revoked'),
                        'connected': connected(user), 'lastUsed': last.get(entry.name)})
    legacy_user = get_user('rewards-phone', LEGACY.parent.parent)
    if legacy_user:
        devices.append({'id': 'legacy', 'enabled': any(line.strip() and not line.lstrip().startswith('#')
                        for line in legacy_keys().splitlines()), 'connected': connected(legacy_user),
                        'lastUsed': last.get('rewards-phone')})
    return {'devices': devices, 'historyAvailable': history_available}


def dispatch(request):
    action = request.get('action')
    if action == 'list':
        return snapshot()

    device_id = request.get('id', '')
    if action == 'revoke' and device_id == 'legacy':
        user = get_user('rewards-phone', LEGACY.parent.parent)
        keys = legacy_keys()
        entries = [line for line in keys.splitlines() if line.strip() and not line.lstrip().startswith('#')]
        if any(not line.startswith(PHONE_OPTIONS + ' ecdsa-sha2-nistp256 ') for line in entries):
            raise ValueError('Unknown legacy keys, contact the server administrator')
        if entries:
            write_atomic(BACKUP, keys)
            LEGACY.unlink()
        disconnect(user)
        return {}

    if not isinstance(device_id, str) or not DEVICE_ID.fullmatch(device_id):
        raise ValueError('Invalid device id')
    name = 'rewards-dev-' + device_id
    key_file = KEYS / name
    home = STATE / name
    user = get_user(name, home)

    if action == 'authorize':
        key = request.get('publicKey')
        if not isinstance(key, str) or not PHONE_KEY.fullmatch(key):
            raise ValueError('Invalid public key')
        run('/usr/bin/ssh-keygen', '-l', '-f', '/dev/stdin', input=key + '\n')
        entry = PHONE_OPTIONS + ' ' + key + '\n'
        if key_file.exists():
            if key_file.read_text('ascii') == entry and user is not None:
                return {}
            raise ValueError('An existing or withdrawn device cannot be replaced')
        if user is None:
            run('/usr/sbin/useradd', '--system', '--no-create-home', '--home-dir', str(home), '--shell', '/sbin/nologin', name)
        write_atomic(key_file, entry, 0o644)
        return {}

    if action == 'revoke' and key_file.exists():
        write_atomic(key_file, '# revoked\n', 0o644)
        disconnect(user)
        return {}
    raise ValueError('Unknown operation or device')


def main():
    try:
        data = sys.stdin.buffer.read(8193)
        if len(data) > 8192:
            raise ValueError('Request too large')
        request = json.loads(data)
        if not isinstance(request, dict):
            raise ValueError('Invalid request')
        with (STATE / 'lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            response = dispatch(request)
        print(json.dumps({'ok': True, **response}))
    except (ValueError, KeyError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        # Do not send SSH logs, addresses or device credentials to Windows.
        if isinstance(error, (OSError, subprocess.SubprocessError)):
            error = 'The server could not complete the requested operation'
        print(json.dumps({'ok': False, 'error': str(error)}))


if __name__ == '__main__':
    main()
