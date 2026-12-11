#!/usr/bin/env bash
# EMS sending server setup (<ip1>–<ip9>, Ubuntu 24.04): hardening + KumoProxy only.
# Safe to run again: it only changes what differs.
#
# Step 1 (as root):
#   bash sending-server.sh --ip <ip1> --hostname mail1.<domain1> --app-ip <app-ip> \
#        --admin-user <name> --admin-key "<your ssh-ed25519 public key>" [--dry-run]
# Step 2: set the shared proxy password yourself (typed, never shown):
#   bash /opt/kumo-proxy/set-password.sh
# Step 3: in a NEW terminal confirm `ssh <name>@<server>` works with your key, then:
#   bash sending-server.sh --lockdown --admin-user <name>
#   bash sending-server.sh --check --ip <ip1> --hostname mail1.<domain1>
# Weekly reboot window only (servers set up before it existed):
#   bash sending-server.sh --auto-reboot --ip <ip1>
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"

PROXY_DIR=/opt/kumo-proxy
IMAGE=ghcr.io/kumocorp/kumomta:2026.09.29-b90d8bc1
IP="" HOSTNAME_FQDN="" APP_IP="" ADMIN_USER="" ADMIN_KEY="" LOCKDOWN=0 CHECK=0 AUTO_REBOOT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ip) IP=$2; shift 2 ;;
    --hostname) HOSTNAME_FQDN=$2; shift 2 ;;
    --app-ip) APP_IP=$2; shift 2 ;;
    --admin-user) ADMIN_USER=$2; shift 2 ;;
    --admin-key) ADMIN_KEY=$2; shift 2 ;;
    --lockdown) LOCKDOWN=1; shift ;;
    --check) CHECK=1; shift ;;
    --auto-reboot) AUTO_REBOOT=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) sed -n '2,14p' "$0"; exit 0 ;;
    *) fail "unknown option $1 (see --help)" ;;
  esac
done
require_root
check_os
refuse_copied_env "$HERE/.."
ipv4() { [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

# --- checks: address, reverse DNS, port 25, proxy --------------------------------------------
run_checks() {
  local problems=0
  echo "== Checks for $HOSTNAME_FQDN ($IP)"
  if grep -qw "inet $IP" <<<"$(ip -4 addr show 2>/dev/null)"; then ok "$IP is on this server"; else warn "$IP is not configured on this server: KumoProxy cannot send from it"; problems=$((problems + 1)); fi
  local ptr
  ptr=$(dig +short -x "$IP" 2>/dev/null | sed 's/\.$//' | head -1)
  if [ "$ptr" = "$HOSTNAME_FQDN" ]; then ok "PTR $IP → $ptr"; else warn "PTR of $IP is '${ptr:-none}', must be $HOSTNAME_FQDN (set it in the Leaseweb portal)"; problems=$((problems + 1)); fi
  local fwd
  fwd=$(dig +short A "$HOSTNAME_FQDN" @1.1.1.1 2>/dev/null | head -1)
  if [ "$fwd" = "$IP" ]; then ok "A $HOSTNAME_FQDN → $fwd"; else warn "A record of $HOSTNAME_FQDN is '${fwd:-none}', must be $IP (pnpm dns:apply on the app server)"; problems=$((problems + 1)); fi
  local banner
  # One line: the greeting (~75 chars) is followed by silence, so waiting for more bytes would time out.
  banner=$(timeout 10 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25 && head -n 1 <&3' 2>/dev/null | tr -d '\r' || true)
  if [[ "$banner" == 220* ]]; then ok "outbound port 25 open (gmail: ${banner:0:40}…)"; else warn "no SMTP greeting from Gmail on port 25: outbound port 25 may be blocked"; problems=$((problems + 1)); fi
  if timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/5000' 2>/dev/null; then ok "KumoProxy listening on :5000"; else warn "KumoProxy is not listening on :5000 (docker compose -f $PROXY_DIR/compose.yml logs)"; problems=$((problems + 1)); fi
  if grep -q "Status: active" <<<"$(ufw status 2>/dev/null)"; then ok "firewall active"; else warn "firewall not active"; problems=$((problems + 1)); fi
  echo
  if [ "$problems" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "$problems check(s) need attention (see WARNING lines)"; fi
}

if [ "$CHECK" = 1 ]; then
  if ! ipv4 "$IP" || [ -z "$HOSTNAME_FQDN" ]; then fail "--ip and --hostname are required"; fi
  run_checks
  exit 0
fi

# Sunday from 02:00 UTC, 5 minutes apart by the last number of the IP (never all at once); the
# app server reboots last, at 03:30.
reboot_window() { echo "Sun *-*-* 02:$(printf %02d $(( ${IP##*.} % 10 * 5 ))):00 UTC"; }

if [ "$AUTO_REBOOT" = 1 ]; then
  ipv4 "$IP" || fail "--ip is required (it sets this server's place in the reboot window)"
  setup_auto_reboot "$(reboot_window)"
  summary
  exit 0
fi

if [ "$LOCKDOWN" = 1 ]; then
  [ -n "$ADMIN_USER" ] || fail "--admin-user is required"
  [ -s "/home/$ADMIN_USER/.ssh/authorized_keys" ] || fail "$ADMIN_USER has no SSH key: run step 1 first"
  [ "$(passwd -S "$ADMIN_USER" | awk '{print $2}')" = P ] || fail "set a password for $ADMIN_USER first (passwd $ADMIN_USER): sudo needs it"
  ssh_lockdown "$ADMIN_USER"
  summary
  echo "Root and password SSH logins are off. Keep this session open until 'ssh $ADMIN_USER@<server>' works in a new terminal."
  exit 0
fi

if ! ipv4 "$IP" || ! ipv4 "$APP_IP"; then fail "--ip and --app-ip must be IPv4 addresses"; fi
[ -n "$HOSTNAME_FQDN" ] && [ -n "$ADMIN_USER" ] && [ -n "$ADMIN_KEY" ] || fail "--hostname, --admin-user and --admin-key are required (see --help)"
[ "$IP" != "$APP_IP" ] || fail "this script is for the sending servers; the app server runs its own KumoProxy (deploy/compose.prod.yml)"

echo "== Packages, time, name"
apt_install ca-certificates curl gnupg ufw fail2ban unattended-upgrades dnsutils
setup_timezone
setup_unattended_upgrades
setup_auto_reboot "$(reboot_window)"
if [ "$(hostname -f 2>/dev/null || hostname)" = "$HOSTNAME_FQDN" ]; then ok "hostname $HOSTNAME_FQDN"; else change_system "hostname → $HOSTNAME_FQDN"; run_system hostnamectl set-hostname "$HOSTNAME_FQDN"; fi

echo "== Users"
setup_admin_user "$ADMIN_USER" "$ADMIN_KEY"

echo "== Docker + KumoProxy"
install_docker
write_file "$PROXY_DIR/policy/proxy.lua" 0644 root:root <"$HERE/../../infra/kumo-proxy/proxy.lua" || true
write_file "$PROXY_DIR/compose.yml" 0644 root:root <<EOF || true
# KumoProxy for $HOSTNAME_FQDN (ADR-0008). Host network: connections leave from $IP and ufw applies.
name: kumo-proxy
services:
  kumo-proxy:
    image: $IMAGE
    env_file: .env
    network_mode: host
    entrypoint: ["/opt/kumomta/sbin/proxy-server", "--proxy-config", "/opt/ems-proxy/proxy.lua"]
    volumes:
      - ./policy:/opt/ems-proxy:ro
    mem_limit: 256m
    restart: unless-stopped
    logging:
      driver: json-file
      options: { max-size: "20m", max-file: "5" }
EOF
if [ -f "$PROXY_DIR/.env" ]; then ok "$PROXY_DIR/.env exists (not touched)"; else
  write_file "$PROXY_DIR/.env" 0600 root:root <<'EOF' || true
KUMO_PROXY_LISTEN=0.0.0.0:5000
KUMO_PROXY_USER=ems
# Same value as KUMO_PROXY_PASSWORD in /opt/ems/.env on the app server. Set it with set-password.sh.
KUMO_PROXY_PASSWORD=
EOF
fi
write_file "$PROXY_DIR/set-password.sh" 0700 root:root <<'EOF' || true
#!/usr/bin/env bash
# Type the shared KumoProxy password (KUMO_PROXY_PASSWORD from the app server's /opt/ems/.env).
# It is not shown while typing and never printed.
set -euo pipefail
read -rsp "KumoProxy password: " pw; echo
[ ${#pw} -ge 16 ] || { echo "too short (at least 16 characters)"; exit 1; }
tmp=$(mktemp)
grep -v '^KUMO_PROXY_PASSWORD=' /opt/kumo-proxy/.env >"$tmp"
printf 'KUMO_PROXY_PASSWORD=%s\n' "$pw" >>"$tmp"
install -m 600 "$tmp" /opt/kumo-proxy/.env && rm -f "$tmp"
docker compose -f /opt/kumo-proxy/compose.yml up -d --force-recreate
echo "Saved; KumoProxy restarted."
EOF
if grep -q '^KUMO_PROXY_PASSWORD=.\{16,\}' "$PROXY_DIR/.env" 2>/dev/null; then
  run_system docker compose -f "$PROXY_DIR/compose.yml" up -d
else
  warn "KumoProxy password not set yet: run bash $PROXY_DIR/set-password.sh yourself"
fi

echo "== Firewall"
# SSH from anywhere (keys only after --lockdown); KumoProxy only from the app server. Nothing else.
setup_firewall "limit 22/tcp" "allow from $APP_IP to any port 5000 proto tcp"
setup_fail2ban

summary
cat <<EOF

Next:
  1. bash $PROXY_DIR/set-password.sh             (you type the shared proxy password)
  2. passwd $ADMIN_USER                          (you type it; sudo needs it)
  3. New terminal: ssh $ADMIN_USER@$IP             must work with your key
  4. bash $0 --lockdown --admin-user $ADMIN_USER
  5. bash $0 --check --ip $IP --hostname $HOSTNAME_FQDN   (PTR + DNS pass once they are set)
EOF
