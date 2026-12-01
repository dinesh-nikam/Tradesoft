#!/usr/bin/env bash
# TradeSoft Host Hardening Runbook (07 §7.9, 06 §17.6, PRG-25)
# Executed once per production/staging host, verified at each release.
set -euo pipefail

BASTION_CIDR="${BASTION_CIDR:-10.0.0.0/16}"

echo "=== [1/6] User & Group Configuration ==="
if ! id -u deploy >/dev/null 2>&1; then
    adduser --disabled-password --gecos "" deploy
fi
usermod -aG docker deploy

echo "=== [2/6] SSH Daemon Hardening ==="
sed -i 's/^#*PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sed -i 's/^#*KbdInteractiveAuthentication.*/KbdInteractiveAuthentication no/' /etc/ssh/sshd_config
if command -v sshd >/dev/null 2>&1; then
    sshd -t
    systemctl reload ssh || systemctl reload sshd
fi

echo "=== [3/6] UFW Firewall Configuration ==="
ufw --force default deny incoming
ufw --force default allow outgoing
ufw --force allow from "$BASTION_CIDR" to any port 22 proto tcp
ufw --force allow 80/tcp
ufw --force allow 443/tcp
ufw --force enable

echo "=== [4/6] Unattended Upgrades (Scheduled for 02:30 IST) ==="
if command -v dpkg-reconfigure >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive dpkg-reconfigure -plow unattended-upgrades
fi
mkdir -p /etc/systemd/system/apt-daily-upgrade.timer.d
cat <<'EOF' > /etc/systemd/system/apt-daily-upgrade.timer.d/override.conf
[Timer]
OnCalendar=
OnCalendar=*-*-* 02:30:00
RandomizedDelaySec=0
EOF
systemctl daemon-reload
systemctl enable --now apt-daily-upgrade.timer

echo "=== [5/6] Docker Daemon Log Rotation & Socket Binding ==="
mkdir -p /etc/docker
cat <<'EOF' > /etc/docker/daemon.json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "50m",
    "max-file": "5"
  },
  "live-restore": true,
  "userland-proxy": false
}
EOF
if systemctl is-active docker >/dev/null 2>&1; then
    systemctl reload docker || systemctl restart docker
fi

echo "=== [6/6] NTP Time Sync & Timezone ==="
timedatectl set-timezone Asia/Kolkata
timedatectl set-ntp true

echo "=== Verification Checks ==="
echo "sshd config check:"
sshd -T | grep -E 'permitrootlogin|passwordauthentication|kbdinteractiveauthentication'
echo "ufw status:"
ufw status verbose
echo "timedatectl:"
timedatectl status | grep -E 'Time zone|NTP service|synchronized'
echo "docker logging driver:"
docker info --format '{{.LoggingDriver}}'

echo "Host hardening completed successfully."
