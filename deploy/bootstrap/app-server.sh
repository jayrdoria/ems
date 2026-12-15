#!/usr/bin/env bash
# EMS app server setup (<app-ip>, Ubuntu 24.04). Safe to run again: it only changes what differs.
#
# Step 1 (as root, password login still on):
#   bash app-server.sh --admin-user <name> --admin-key "<your ssh-ed25519 public key>" \
#        --deploy-key "<GitHub deploy public key>" [--dry-run]
# Step 2: in a NEW terminal, confirm `ssh <name>@<server>` works with your key, then:
#   bash app-server.sh --lockdown --admin-user <name>          (turns off root + password SSH)
# Weekly reboot window only (servers set up before it existed): bash app-server.sh --auto-reboot
# Optional: bash app-server.sh --generate-secrets              (fills empty secrets in /opt/ems/.env,
#                                                               never prints them)
#
# Run from the copied setup folder (the repo's deploy/ folder), e.g. /root/ems-setup/bootstrap.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"

EMS_ROOT=${EMS_ROOT:-/opt/ems}
ADMIN_USER="" ADMIN_KEY="" DEPLOY_KEY="" LOCKDOWN=0 SECRETS=0 AUTO_REBOOT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --admin-user) ADMIN_USER=$2; shift 2 ;;
    --admin-key) ADMIN_KEY=$2; shift 2 ;;
    --deploy-key) DEPLOY_KEY=$2; shift 2 ;;
    --lockdown) LOCKDOWN=1; shift ;;
    --generate-secrets) SECRETS=1; shift ;;
    --auto-reboot) AUTO_REBOOT=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) sed -n '2,13p' "$0"; exit 0 ;;
    *) fail "unknown option $1 (see --help)" ;;
  esac
done
require_root
check_os
refuse_copied_env "$HERE/.."

# --- secrets: random values for every empty secret in /opt/ems/.env (values never shown) -------
if [ "$SECRETS" = 1 ]; then
  env_file="$EMS_ROOT/.env"
  [ -f "$env_file" ] || fail "$env_file does not exist yet (run step 1 first)"
  fill() { # <key> <value>
    if grep -q "^$1=$" "$env_file"; then
      run sed -i "s|^$1=$|$1=$2|" "$env_file"
      change "$1 generated"
    else
      ok "$1 already set"
    fi
  }
  fill AUTH_SECRET "$(openssl rand -base64 32 | tr -d '\n')"
  fill TOKEN_SIGNING_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
  fill MTA_INJECT_PASSWORD "$(openssl rand -hex 24)"
  fill MTA_WEBHOOK_SECRET "$(openssl rand -hex 32)"
  fill KUMO_PROXY_PASSWORD "$(openssl rand -hex 24)"
  if grep -q '^POSTGRES_PASSWORD=$' "$env_file"; then
    pg=$(openssl rand -hex 24)
    fill POSTGRES_PASSWORD "$pg"
    fill DATABASE_URL "postgresql://ems:$pg@postgres:5432/ems"
  fi
  if grep -q '^REDIS_PASSWORD=$' "$env_file"; then
    rd=$(openssl rand -hex 24)
    fill REDIS_PASSWORD "$rd"
    fill REDIS_URL "redis://:$rd@redis:6379/0"
  fi
  run chmod 600 "$env_file"
  summary
  exit 0
fi

# The app server reboots last in the weekly window (sending servers: Sunday 02:00-02:45 UTC).
APP_REBOOT_WINDOW="Sun *-*-* 03:30:00 UTC"
if [ "$AUTO_REBOOT" = 1 ]; then
  setup_auto_reboot "$APP_REBOOT_WINDOW"
  summary
  exit 0
fi

# --- step 2: lock SSH down -------------------------------------------------------------------
if [ "$LOCKDOWN" = 1 ]; then
  [ -n "$ADMIN_USER" ] || fail "--admin-user is required"
  [ -s "/home/$ADMIN_USER/.ssh/authorized_keys" ] || fail "$ADMIN_USER has no SSH key: run step 1 first"
  [ "$(passwd -S "$ADMIN_USER" | awk '{print $2}')" = P ] || fail "set a password for $ADMIN_USER first (passwd $ADMIN_USER): sudo needs it"
  ssh_lockdown "$ADMIN_USER" deploy
  summary
  echo "Root and password SSH logins are off. Keep this session open until 'ssh $ADMIN_USER@<server>' works in a new terminal."
  exit 0
fi

# --- step 1: base setup ----------------------------------------------------------------------
[ -n "$ADMIN_USER" ] && [ -n "$ADMIN_KEY" ] && [ -n "$DEPLOY_KEY" ] || fail "--admin-user, --admin-key and --deploy-key are required (see --help)"
valid_pubkey "$DEPLOY_KEY" || fail "the deploy key does not look like an SSH public key"

echo "== Packages, time, swap"
apt_install ca-certificates curl gnupg ufw fail2ban unattended-upgrades certbot dnsutils jq openssl
setup_timezone
setup_swap 4G
setup_unattended_upgrades
setup_auto_reboot "$APP_REBOOT_WINDOW"

echo "== Users"
setup_admin_user "$ADMIN_USER" "$ADMIN_KEY"
if id deploy >/dev/null 2>&1; then ok "user deploy"; else change "create user deploy (deploys only)"; run useradd --create-home --shell /bin/bash deploy; fi
# The GitHub Actions key can only run the deploy command (forced command, no shell, no tunnels).
if [ "$DRY_RUN" != 1 ] || id deploy >/dev/null 2>&1; then
  # Create the folder owned by deploy first: write_file would create it owned by root, and sshd
  # then refuses the key (StrictModes), which blocks every GitHub deploy login.
  [ "$DRY_RUN" = 1 ] || install -d -m 0700 -o deploy -g deploy /home/deploy/.ssh
  write_file /home/deploy/.ssh/authorized_keys 0600 deploy:deploy <<EOF || true
command="sudo -n /opt/ems/bin/ems-deploy-ssh",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $DEPLOY_KEY
EOF
fi
write_file /etc/sudoers.d/ems-deploy 0440 root:root <<'EOF' || true
# GitHub Actions deploy key → this one command only (see deploy/bin/ems-deploy-ssh).
Defaults!/opt/ems/bin/ems-deploy-ssh env_keep += "SSH_ORIGINAL_COMMAND"
deploy ALL=(root) NOPASSWD: /opt/ems/bin/ems-deploy-ssh
EOF
[ "$DRY_RUN" = 1 ] || [ "$TEST_MODE" = 1 ] || visudo -cq || fail "sudoers check failed"

echo "== Docker"
install_docker

echo "== EMS folders and commands"
for d in "$EMS_ROOT" "$EMS_ROOT/bin" "$EMS_ROOT/releases" "$EMS_ROOT/backups" "$EMS_ROOT/nginx" "$EMS_ROOT/infra"; do
  if [ -d "$d" ]; then ok "$d"; else change "create $d"; run install -d -m 0750 "$d"; fi
done
# Certificate challenge files: Nginx (its own user inside the container) must be able to read them.
if [ -d /var/www/certbot ] && [ "$(stat -c %a /var/www/certbot)" = 755 ]; then ok /var/www/certbot; else change "create /var/www/certbot (0755)"; run install -d -m 0755 /var/www/certbot; fi
for f in ems ems-deploy ems-deploy-ssh; do
  write_file "$EMS_ROOT/bin/$f" 0755 root:root <"$HERE/../bin/$f" || true
done
if [ -L /usr/local/bin/ems ]; then ok "/usr/local/bin/ems"; else change "link /usr/local/bin/ems"; run ln -sfn "$EMS_ROOT/bin/ems" /usr/local/bin/ems; fi
if [ -f "$EMS_ROOT/.env" ]; then
  ok "$EMS_ROOT/.env exists (not touched)"
else
  change "create $EMS_ROOT/.env from the template (fill it in next)"
  run install -m 0600 "$HERE/../.env.production.example" "$EMS_ROOT/.env"
fi

echo "== Firewall"
# 25 = bounces + complaint reports into KumoMTA; 5000 = this server's KumoProxy, Docker networks only.
# (Docker-published ports 25/80/443 are reachable regardless of ufw; nothing else is published.)
setup_firewall "limit 22/tcp" "allow 80/tcp" "allow 443/tcp" "allow 25/tcp" "allow from 172.16.0.0/12 to any port 5000 proto tcp"
setup_fail2ban

echo "== Certificates + housekeeping"
write_file /etc/letsencrypt/renewal-hooks/deploy/ems-nginx.sh 0755 root:root <<'EOF' || true
#!/bin/sh
# Reload Nginx after certbot renewed a certificate.
/opt/ems/bin/ems nginx-reload >/dev/null 2>&1 || true
EOF
write_file /etc/systemd/system/ems-housekeeping.service 0644 root:root <<'EOF' || true
[Unit]
Description=EMS daily housekeeping (KumoMTA log files, disk space alert)

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'find /var/lib/docker/volumes/ems_kumo_logs/_data -type f -mtime +7 -delete 2>/dev/null || true'
ExecStart=/bin/sh -c 'used=$(df --output=pcent / | tail -1 | tr -dc 0-9); if [ "$used" -ge 75 ]; then echo "Disk is $used%% full on the app server. Check: docker system df, /opt/ems/backups" | /opt/ems/bin/ems alert:send --key disk-$(date +%%F) --severity warning --subject "App server disk $used%% full"; fi'
EOF
write_file /etc/systemd/system/ems-housekeeping.timer 0644 root:root <<'EOF' || true
[Unit]
Description=Run EMS housekeeping daily

[Timer]
OnCalendar=*-*-* 04:15:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
EOF
run_system systemctl daemon-reload
run_system systemctl enable --now ems-housekeeping.timer

summary
cat <<EOF

Next:
  1. passwd $ADMIN_USER                        (you type it; sudo needs it)
  2. New terminal: ssh $ADMIN_USER@<this server>   must work with your key
  3. bash $0 --lockdown --admin-user $ADMIN_USER
  4. bash $0 --generate-secrets, then fill the rest of $EMS_ROOT/.env (docs/runbooks/prod-app-server.md)
EOF
