#!/usr/bin/env bash
set -euo pipefail

[[ $EUID == 0 && $# == 1 && $1 =~ ^ssh-ed25519\ [a-zA-Z0-9+/=]+$ ]]
printf '%s\n' "$1" | ssh-keygen -lf - >/dev/null
getent passwd rewards-home >/dev/null
getent passwd rewards-phone >/dev/null
for tool in python3 sudo visudo journalctl pgrep pkill; do command -v "$tool" >/dev/null; done

state=/var/lib/family-rewards-devices
command=/usr/local/sbin/rewards-device-manager
policy=/etc/ssh/sshd_config.d/36-family-rewards-devices.conf
sudo_policy=/etc/sudoers.d/family-rewards-devices
install -d -m 0755 -o root -g root "$state" "$state/keys" "$state/control"
stage=$(mktemp -d)
new_policy=0
cleanup() {
    if [[ $new_policy == 1 ]]; then rm -f -- "$policy"; fi
    rm -f -- "$stage/manager" "$stage/sshd" "$stage/sudo" "$stage/key"
    rmdir -- "$stage"
}
trap cleanup EXIT

cat >"$stage/manager" <<'REWARDS_MANAGER_SOURCE'
@DEVICE_MANAGER_PY@
REWARDS_MANAGER_SOURCE
python3 -c 'import ast, sys; ast.parse(open(sys.argv[1]).read())' "$stage/manager"

cat >"$stage/sshd" <<'REWARDS_SSHD'
Match User rewards-control
    AuthenticationMethods publickey
    AuthorizedKeysFile /var/lib/family-rewards-devices/control_keys
    AuthorizedKeysCommand none
    TrustedUserCAKeys none
    DisableForwarding yes
    PermitTTY no
    PermitUserRC no
    PasswordAuthentication no
    MaxSessions 1
    ForceCommand /usr/bin/sudo -n /usr/local/sbin/rewards-device-manager

Match User rewards-dev-*
    AuthenticationMethods publickey
    AuthorizedKeysFile /var/lib/family-rewards-devices/keys/%u
    AuthorizedKeysCommand none
    TrustedUserCAKeys none
    PasswordAuthentication no
    AllowTcpForwarding local
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    GatewayPorts no
    PermitListen none
    PermitOpen 127.0.0.1:13210
    PermitTunnel no
    MaxSessions 0
    ClientAliveInterval 30
    ClientAliveCountMax 2
    LogLevel INFO

Match all
REWARDS_SSHD

cat >"$stage/sudo" <<'REWARDS_SUDO'
Defaults:rewards-control !requiretty
rewards-control ALL=(root) NOPASSWD: /usr/local/sbin/rewards-device-manager ""
REWARDS_SUDO
visudo -cf "$stage/sudo" >/dev/null

have_user=0
if getent passwd rewards-control >/dev/null; then
    [[ $(getent passwd rewards-control | cut -d: -f6,7) == "$state/control:/bin/sh" ]]
    have_user=1
fi

if [[ ! -e $policy ]]; then
    install -m 0644 "$stage/sshd" "$policy"
    new_policy=1
else
    cmp -s "$stage/sshd" "$policy"
fi

sshd -t
controller=$(sshd -T -C user=rewards-control,host=localhost,addr=127.0.0.1)
grep -Fxq 'forcecommand /usr/bin/sudo -n /usr/local/sbin/rewards-device-manager' <<<"$controller"
grep -Fxq 'disableforwarding yes' <<<"$controller"
grep -Fxq 'authorizedkeysfile /var/lib/family-rewards-devices/control_keys' <<<"$controller"
grep -Fxq 'authenticationmethods publickey' <<<"$controller"
client=$(sshd -T -C user=rewards-dev-0000000000000000,host=localhost,addr=127.0.0.1)
grep -Fxq 'permitopen 127.0.0.1:13210' <<<"$client"
grep -Fxq 'maxsessions 0' <<<"$client"
grep -Fxq 'authorizedkeysfile /var/lib/family-rewards-devices/keys/%u' <<<"$client"
grep -Fxq 'authenticationmethods publickey' <<<"$client"

printf 'restrict %s\n' "$1" >"$stage/key"
if [[ -e $state/control_keys ]]; then cmp -s "$stage/key" "$state/control_keys"; fi
install -m 0755 -o root -g root "$stage/manager" "$command"
install -m 0440 -o root -g root "$stage/sudo" "$sudo_policy"
install -m 0644 -o root -g root "$stage/key" "$state/control_keys"
systemctl reload sshd
new_policy=0
if [[ $have_user == 0 ]]; then
    useradd --system --no-create-home --home-dir "$state/control" --shell /bin/sh rewards-control
fi
echo '开通码管理已就绪'
