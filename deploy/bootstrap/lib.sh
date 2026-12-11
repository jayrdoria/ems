#!/usr/bin/env bash
# Shared helpers for the EMS server bootstrap scripts (Ubuntu 24.04). Sourced, not run.
#
# Every step is idempotent: it checks first and prints "ok" when there is nothing to do, so the
# scripts can be run again at any time. --dry-run prints what would change without changing it.
# EMS_BOOTSTRAP_TEST=1 (local tests in a plain container only) skips systemd, ufw and apt.

DRY_RUN=${DRY_RUN:-0}
TEST_MODE=${EMS_BOOTSTRAP_TEST:-0}
CHANGED=0

say() { printf '%-9s %s\n' "$1" "$2"; }
ok() { say "ok" "$1"; }
change() { say "change" "$1"; CHANGED=$((CHANGED + 1)); }
# A change only a real server can make (apt, Docker, swap, time, hostname): in test mode it is
# reported but not counted, so a second test run can show "nothing to change" for the rest.
change_system() { if [ "$TEST_MODE" = 1 ]; then say "would" "$1"; else change "$1"; fi; }
warn() { say "WARNING" "$1"; }
fail() { say "FAILED" "$1"; exit 1; }

# Runs a command unless this is a dry run.
run() {
  if [ "$DRY_RUN" = 1 ]; then
    say "would" "$*"
  else
    "$@"
  fi
}

# Like run, but also skipped in test mode (systemctl, ufw, apt, docker install).
run_system() {
  if [ "$DRY_RUN" = 1 ] || [ "$TEST_MODE" = 1 ]; then
    say "would" "$*"
  else
    "$@"
  fi
}

# write_file <path> <mode> <owner> ; content on stdin. Only writes when the content differs.
write_file() {
  local path=$1 mode=$2 owner=$3 tmp
  tmp=$(mktemp)
  cat >"$tmp"
  if [ -f "$path" ] && cmp -s "$tmp" "$path"; then
    rm -f "$tmp"
    ok "$path"
    return 1
  fi
  if [ "$DRY_RUN" = 1 ]; then
    say "would" "write $path"
    rm -f "$tmp"
  else
    install -D -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$tmp" "$path"
    rm -f "$tmp"
  fi
  change "$path"
  return 0
}

require_root() { [ "$(id -u)" = 0 ] || fail "run as root (sudo)"; }

# The setup folder must never carry the owner's production settings (deploy/.env holds every secret).
refuse_copied_env() { # <setup folder's deploy dir>
  local f
  for f in "$1"/.env "$1"/.env.*; do
    [ -e "$f" ] || continue
    case "$f" in *.example) continue ;; esac
    fail "$f was copied here and holds secrets: delete it (rm -f '$f') and copy the setup files with 'git archive' (docs/runbooks/prod-sending-server.md step 1)"
  done
}

check_os() {
  if [ "$TEST_MODE" = 1 ]; then return; fi
  # shellcheck disable=SC1091
  . /etc/os-release
  [ "${ID:-}" = ubuntu ] || fail "this script is for Ubuntu (found ${ID:-unknown})"
  case "${VERSION_ID:-}" in 24.04) ;; *) warn "tested on Ubuntu 24.04, found ${VERSION_ID:-unknown}" ;; esac
}

valid_pubkey() { [[ "$1" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256)\ [A-Za-z0-9+/=]+(\ .*)?$ ]]; }

apt_install() { # packages...
  local missing=()
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  if [ ${#missing[@]} -eq 0 ]; then
    ok "packages: $*"
    return
  fi
  change_system "install ${missing[*]}"
  run_system env DEBIAN_FRONTEND=noninteractive apt-get update -qq
  run_system env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}"
}

setup_timezone() {
  if [ "$(cat /etc/timezone 2>/dev/null || true)" = "Etc/UTC" ] || [ "$(readlink /etc/localtime 2>/dev/null || true)" = "/usr/share/zoneinfo/Etc/UTC" ]; then
    ok "timezone UTC"
  else
    change_system "timezone → UTC"
    run_system timedatectl set-timezone Etc/UTC
  fi
}

# Admin login: <user> with sudo, SSH key only. The password (for sudo) is set by the owner.
setup_admin_user() { # <user> <public key>
  local user=$1 key=$2
  valid_pubkey "$key" || fail "the admin public key does not look like an SSH public key"
  if id "$user" >/dev/null 2>&1; then
    ok "user $user"
  else
    change "create user $user (sudo)"
    run useradd --create-home --shell /bin/bash --groups sudo "$user"
  fi
  local home="/home/$user"
  if [ "$DRY_RUN" != 1 ] || id "$user" >/dev/null 2>&1; then
    if grep -qxF "$key" "$home/.ssh/authorized_keys" 2>/dev/null; then
      ok "$user's SSH key"
    else
      change "add $user's SSH key"
      if [ "$DRY_RUN" != 1 ]; then
        install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
        printf '%s\n' "$key" >>"$home/.ssh/authorized_keys"
        chown "$user:$user" "$home/.ssh/authorized_keys"
        chmod 600 "$home/.ssh/authorized_keys"
      fi
    fi
  fi
  if [ "$(passwd -S "$user" 2>/dev/null | awk '{print $2}')" != "P" ]; then
    warn "$user has no password yet: run 'passwd $user' yourself (needed for sudo)"
  else
    ok "$user has a password"
  fi
}

setup_fail2ban() {
  write_file /etc/fail2ban/jail.d/ems.local 0644 root:root <<'EOF' && run_system systemctl restart fail2ban
# EMS: ban SSH brute force for an hour after 5 failures in 10 minutes.
[sshd]
enabled = true
maxretry = 5
findtime = 10m
bantime = 1h
EOF
  run_system systemctl enable --now fail2ban >/dev/null 2>&1 || true
}

setup_unattended_upgrades() {
  write_file /etc/apt/apt.conf.d/20auto-upgrades 0644 root:root <<'EOF' || true
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
  # Security updates only; never reboot by itself (a reboot pauses sending: do it by hand).
  write_file /etc/apt/apt.conf.d/52ems-unattended 0644 root:root <<'EOF' || true
Unattended-Upgrade::Allowed-Origins { "${distro_id}:${distro_codename}-security"; };
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF
}

setup_swap() { # <size, e.g. 4G>
  if swapon --show=NAME --noheadings 2>/dev/null | grep -q .; then
    ok "swap"
    return
  fi
  change_system "create a $1 swap file"
  run_system fallocate -l "$1" /swapfile
  run_system chmod 600 /swapfile
  run_system mkswap /swapfile
  run_system swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab 2>/dev/null || run_system sh -c 'echo "/swapfile none swap sw 0 0" >> /etc/fstab'
  write_file /etc/sysctl.d/90-ems-swap.conf 0644 root:root <<'EOF' || true
vm.swappiness = 10
EOF
}

# Docker Engine + Compose v2 from Docker's official apt repository.
install_docker() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    ok "docker $(docker --version | awk '{print $3}' | tr -d ,) + compose"
    return
  fi
  change_system "install Docker Engine + Compose v2 (official repository)"
  apt_install ca-certificates curl
  run_system install -m 0755 -d /etc/apt/keyrings
  run_system curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  run_system chmod a+r /etc/apt/keyrings/docker.asc
  local codename
  # shellcheck disable=SC1091
  codename=$(. /etc/os-release && echo "${VERSION_CODENAME:-noble}")
  write_file /etc/apt/sources.list.d/docker.list 0644 root:root <<EOF || true
deb [arch=$(dpkg --print-architecture 2>/dev/null || echo amd64) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $codename stable
EOF
  run_system env DEBIAN_FRONTEND=noninteractive apt-get update -qq
  run_system env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  run_system systemctl enable --now docker
}

# Firewall: deny incoming by default. Rules are passed as "allow ..." argument strings.
setup_firewall() { # rules...
  if [ "$TEST_MODE" = 1 ] || ! command -v ufw >/dev/null 2>&1; then
    for r in "$@"; do say "would" "ufw $r"; done
    return
  fi
  local status
  status=$(ufw status 2>/dev/null || true)
  run ufw default deny incoming >/dev/null
  run ufw default allow outgoing >/dev/null
  for r in "$@"; do
    # shellcheck disable=SC2086 # rule strings are fixed in the scripts
    run ufw $r >/dev/null
  done
  if grep -q "Status: active" <<<"$status"; then
    ok "firewall active ($# rules)"
  else
    change "enable the firewall"
    run ufw --force enable >/dev/null
  fi
}

# Turns off root and password SSH logins. Only run after a key login of the admin user works.
ssh_lockdown() { # <allowed users...>
  write_file /etc/ssh/sshd_config.d/10-ems.conf 0644 root:root <<EOF || return 0
# EMS (D10): SSH keys only, no root login. Emergency access: the Leaseweb web console.
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers $*
EOF
  if [ "$DRY_RUN" != 1 ] && [ "$TEST_MODE" != 1 ]; then
    sshd -t || fail "sshd config test failed (nothing reloaded)"
    systemctl reload ssh
  fi
}

# Weekly reboot window: security updates install by themselves (unattended-upgrades), but some only
# take effect after a reboot. Once a week at <when> the server reboots, only if an update asked for
# it (/var/run/reboot-required); otherwise nothing happens. Docker restarts the containers.
setup_auto_reboot() { # <systemd OnCalendar, e.g. "Sun *-*-* 02:00:00 UTC">
  local when=$1 changed=0
  write_file /usr/local/sbin/ems-reboot-if-needed 0755 root:root <<'EOF' && changed=1
#!/bin/sh
# EMS (setup scripts): reboot only when an installed update asked for it.
[ -f /var/run/reboot-required ] || exit 0
logger -t ems-reboot "rebooting for: $(tr '\n' ' ' </var/run/reboot-required.pkgs 2>/dev/null)"
systemctl reboot
EOF
  write_file /etc/systemd/system/ems-reboot-if-needed.service 0644 root:root <<'EOF' && changed=1
[Unit]
Description=EMS: reboot if an installed update needs it

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/ems-reboot-if-needed
EOF
  write_file /etc/systemd/system/ems-reboot-if-needed.timer 0644 root:root <<EOF && changed=1
[Unit]
Description=EMS: weekly reboot window (reboots only when an update needs it)

[Timer]
OnCalendar=$when
Persistent=false

[Install]
WantedBy=timers.target
EOF
  if [ "$changed" = 1 ]; then
    run_system systemctl daemon-reload
    run_system systemctl enable --now ems-reboot-if-needed.timer
  elif [ "$TEST_MODE" != 1 ] && ! systemctl is-active --quiet ems-reboot-if-needed.timer; then
    change_system "start the weekly reboot window"
    run_system systemctl enable --now ems-reboot-if-needed.timer
  else
    ok "weekly reboot window: $when (only when an update needs it)"
  fi
}

summary() {
  echo
  if [ "$DRY_RUN" = 1 ]; then
    echo "Dry run: $CHANGED change(s) would be made. Nothing was changed."
  elif [ "$CHANGED" = 0 ]; then
    echo "Nothing to change: this server already matches."
  else
    echo "$CHANGED change(s) made."
  fi
}
