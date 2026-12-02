#!/usr/bin/env bash
set -euo pipefail

if [[ $EUID -ne 0 || $# -ne 2 ]]; then
    echo 'Usage: sudo bash Install-Relay.sh "<home public key>" "<phone public key>"' >&2
    exit 2
fi

home_key=$(awk 'NR==1 && $1=="ssh-ed25519" && $2 ~ /^[A-Za-z0-9+\/=]+$/ { print $1, $2 }' <<<"$1")
phone_key=$(awk 'NR==1 && $1=="ecdsa-sha2-nistp256" && $2 ~ /^[A-Za-z0-9+\/=]+$/ { print $1, $2 }' <<<"$2")
test -n "$home_key" && test -n "$phone_key"
ssh-keygen -l -f /dev/stdin <<<"$home_key" >/dev/null
ssh-keygen -l -f /dev/stdin <<<"$phone_key" >/dev/null

for account in rewards-home rewards-phone; do
    home_dir="/var/lib/$account"
    if ! getent passwd "$account" >/dev/null; then
        useradd --system --create-home --home-dir "$home_dir" --shell /sbin/nologin "$account"
    fi
    if [[ $(getent passwd "$account" | cut -d: -f6,7) != "$home_dir:/sbin/nologin" ]]; then
        echo "Existing account $account does not match the dedicated relay account" >&2
        exit 1
    fi
done

policy=/etc/ssh/sshd_config.d/35-family-rewards-relay.conf
staging=$(mktemp)
trap 'rm -f -- "$staging"' EXIT
cat >"$staging" <<'SSH_POLICY'
Match User rewards-home
    AuthenticationMethods publickey
    AllowTcpForwarding remote
    AllowStreamLocalForwarding no
    GatewayPorts no
    PermitListen 127.0.0.1:13210
    PermitOpen none
    PermitTunnel no
    MaxSessions 0

Match User rewards-phone
    AuthenticationMethods publickey
    AllowTcpForwarding local
    AllowStreamLocalForwarding no
    GatewayPorts no
    PermitListen none
    PermitOpen 127.0.0.1:13210
    PermitTunnel no
    MaxSessions 0

Match all
SSH_POLICY

new_policy=0
if [[ ! -e $policy ]]; then
    install -m 0644 "$staging" "$policy"
    new_policy=1
elif ! cmp -s "$staging" "$policy"; then
    echo "Review the existing SSH policy at $policy before changing it." >&2
    exit 1
fi

if ! sshd -t ||
   ! sshd -T -C user=rewards-home,host=localhost,addr=127.0.0.1 | grep -Fx 'allowtcpforwarding remote' >/dev/null ||
   ! sshd -T -C user=rewards-phone,host=localhost,addr=127.0.0.1 | grep -Fx 'permitopen 127.0.0.1:13210' >/dev/null; then
    if [[ $new_policy == 1 ]]; then rm -- "$policy"; fi
    echo 'The dedicated SSH forwarding policy did not pass validation.' >&2
    exit 1
fi

authorize() {
    local account=$1 entry=$2 directory="/var/lib/$1/.ssh"
    install -d -m 0700 -o "$account" "$directory"
    touch "$directory/authorized_keys"
    chown "$account" "$directory/authorized_keys"
    chmod 0600 "$directory/authorized_keys"
    if ! grep -Fxq -- "$entry" "$directory/authorized_keys"; then
        printf '%s\n' "$entry" >>"$directory/authorized_keys"
    fi
}

authorize rewards-home "restrict,port-forwarding,permitlisten=\"127.0.0.1:13210\" $home_key"
authorize rewards-phone "restrict,port-forwarding,permitopen=\"127.0.0.1:13210\" $phone_key"
systemctl reload sshd
echo 'Family Rewards relay accounts are ready.'
