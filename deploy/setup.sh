#!/usr/bin/env bash
# MUDdown Server Setup Script
# Target: Debian 13+ (Trixie) on Linode
#
# What this script does:
#   Steps 1–3:   System updates, core packages, Node.js 22
#   Step 4:      Create deploy user (SSH-accessible after root lockdown)
#   Steps 5–8:   Harden SSH, firewall (ufw), fail2ban, auto-updates
#   Steps 9–11:  Create service user, clone/build, .env template
#   Steps 12–14: systemd service, nginx, file permissions
#
# Usage:
#   scp -r deploy/ root@<your-linode-ip>:/root/deploy/
#   ssh root@<your-linode-ip> bash /root/deploy/setup.sh
#
# After running, you still need to:
#   - Copy .env file to /opt/muddown/packages/server/.env
#   - Point DNS (muddown.com) to the server IP
#   - Run: certbot --nginx -d muddown.com -d www.muddown.com
#   - Grant cert access for bridge: chgrp -R muddown /etc/letsencrypt/{live,archive}
#   - Verify: systemctl status muddown-server muddown-bridge

set -euo pipefail

# ── Configuration ─────────────────────────────────────────────────────────────

export DEBIAN_FRONTEND=noninteractive
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SSH_PORT="${SSH_PORT:-22}"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
REPO_URL="https://github.com/MUDdown/MUDdown.git"
INSTALL_DIR="/opt/muddown"
SERVICE_USER="muddown"

# ── Preflight checks ─────────────────────────────────────────────────────────

if [[ $EUID -ne 0 ]]; then
  echo "Error: This script must be run as root." >&2
  exit 1
fi

# Debian 13+ is required: nginx needs OpenSSL 3.5+ (Debian 12 ships 3.0) to
# offer the hybrid post-quantum key exchange in deploy/nginx/tls-key-exchange.conf.
OS_ID=$(. /etc/os-release && echo "${ID:-}")
OS_VERSION=$(. /etc/os-release && echo "${VERSION_ID:-0}")
if [[ "$OS_ID" != "debian" || "${OS_VERSION%%.*}" -lt 13 ]]; then
  echo "Error: Debian 13 (Trixie) or newer is required; found ${OS_ID:-unknown} ${OS_VERSION}." >&2
  exit 1
fi

echo "==> MUDdown Server Setup"
echo "    SSH port: ${SSH_PORT}"
echo "    Deploy user: ${DEPLOY_USER}"
echo "    Install dir: ${INSTALL_DIR}"
echo ""

# ── 1. System updates ────────────────────────────────────────────────────────

echo "==> Updating system packages..."
# Pre-seed grub install device so dpkg --configure can finish non-interactively
BOOT_DISK=$(lsblk -ndo NAME,TYPE | awk '$2=="disk"{print "/dev/"$1; exit}')
if [[ -n "${BOOT_DISK}" ]]; then
  echo "grub-pc grub-pc/install_devices multiselect ${BOOT_DISK}" | debconf-set-selections
fi
# Repair any interrupted dpkg state from a previous run
dpkg --configure -a --force-confdef --force-confold 2>/dev/null || true
# Hold grub-pc — bootloader upgrades need interactive disk selection
apt-mark hold grub-pc grub-pc-bin 2>/dev/null || true
apt-get update -qq
apt-get -y -qq -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" upgrade

# ── 2. Install core packages ─────────────────────────────────────────────────

echo "==> Installing core packages..."
# build-essential: npm ci runs node-gyp for better-sqlite3 even though it ships
# prebuilds, because the lockfile drops its `gypfile: false` flag.
apt-get install -y -qq \
  build-essential \
  curl \
  git \
  ufw \
  fail2ban \
  unattended-upgrades \
  apt-listchanges \
  nginx \
  certbot \
  python3-certbot-nginx

# ── 3. Install Node.js 22 LTS ────────────────────────────────────────────────

NODE_MIN="22.23.4"  # keep in sync with "engines.node" in package.json
node_ok() {
  command -v node &>/dev/null || return 1
  printf '%s\n%s\n' "${NODE_MIN}" "$(node -v | tr -d v)" | sort -V -C
}

if ! node_ok; then
  echo "==> Installing Node.js 22..."
  NODESOURCE_SCRIPT=$(mktemp)
  trap 'rm -f "${NODESOURCE_SCRIPT}"' EXIT
  if ! curl -fsSL https://deb.nodesource.com/setup_22.x -o "${NODESOURCE_SCRIPT}"; then
    echo "ERROR: Failed to download NodeSource installer." >&2
    exit 1
  fi
  bash "${NODESOURCE_SCRIPT}"
  rm -f "${NODESOURCE_SCRIPT}"
  trap - EXIT
  apt-get install -y -qq nodejs
  if ! node_ok; then
    echo "ERROR: Node.js $(node -v 2>/dev/null || echo missing) is older than the required ${NODE_MIN}." >&2
    exit 1
  fi
fi
echo "    Node.js $(node -v), npm $(npm -v)"

# ── 4. Create deploy user ────────────────────────────────────────────────────

echo "==> Creating deploy user '${DEPLOY_USER}'..."
if ! id "${DEPLOY_USER}" &>/dev/null; then
  useradd --create-home --shell /bin/bash --groups sudo "${DEPLOY_USER}"
  if [[ -s /root/.ssh/authorized_keys ]]; then
    mkdir -p "/home/${DEPLOY_USER}/.ssh"
    cp /root/.ssh/authorized_keys "/home/${DEPLOY_USER}/.ssh/"
    chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "/home/${DEPLOY_USER}/.ssh"
    chmod 700 "/home/${DEPLOY_USER}/.ssh"
    chmod 600 "/home/${DEPLOY_USER}/.ssh/authorized_keys"
  fi
  # Allow passwordless sudo (password auth is disabled over SSH)
  echo "${DEPLOY_USER} ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/${DEPLOY_USER}"
  chown root:root "/etc/sudoers.d/${DEPLOY_USER}"
  chmod 0440 "/etc/sudoers.d/${DEPLOY_USER}"
  echo "    Created user '${DEPLOY_USER}' with passwordless sudo."
else
  echo "    User '${DEPLOY_USER}' already exists."
fi

# ── 5. SSH hardening ─────────────────────────────────────────────────────────

echo "==> Hardening SSH..."
SSHD_CONFIG="/etc/ssh/sshd_config"

# Backup original config
if [[ ! -f "${SSHD_CONFIG}.bak" ]]; then
  cp "${SSHD_CONFIG}" "${SSHD_CONFIG}.bak"
  echo "    Backed up ${SSHD_CONFIG} → ${SSHD_CONFIG}.bak"
fi

# Apply hardening settings
sed -i "s/^#\?Port .*/Port ${SSH_PORT}/" "${SSHD_CONFIG}"
sed -i 's/^#\?PermitRootLogin .*/PermitRootLogin no/' "${SSHD_CONFIG}"
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' "${SSHD_CONFIG}"
sed -i 's/^#\?ChallengeResponseAuthentication .*/ChallengeResponseAuthentication no/' "${SSHD_CONFIG}"
sed -i 's/^#\?UsePAM .*/UsePAM no/' "${SSHD_CONFIG}"
sed -i 's/^#\?X11Forwarding .*/X11Forwarding no/' "${SSHD_CONFIG}"
sed -i 's/^#\?MaxAuthTries .*/MaxAuthTries 3/' "${SSHD_CONFIG}"

# Ensure at least one SSH key exists before locking out password auth
has_keys=false
for home_dir in /root $(getent passwd | awk -F: '$3 >= 1000 { print $6 }'); do
  if [[ -s "${home_dir}/.ssh/authorized_keys" ]]; then
    has_keys=true
    break
  fi
done

if [[ "${has_keys}" != "true" ]]; then
  echo "WARNING: No SSH authorized_keys found!" >&2
  echo "         Make sure you have SSH key access before rebooting." >&2
  echo "         Skipping SSH restart to avoid lockout." >&2
else
  if sshd -t; then
    systemctl restart sshd
  else
    echo "ERROR: sshd config validation failed! Restoring backup..." >&2
    cp "${SSHD_CONFIG}.bak" "${SSHD_CONFIG}"
    echo "         Restored original config. Please fix manually." >&2
    exit 1
  fi
fi

# ── 6. Firewall (ufw) ────────────────────────────────────────────────────────

echo "==> Configuring firewall..."
ufw default deny incoming
ufw default allow outgoing
ufw allow "${SSH_PORT}/tcp" comment "SSH"
ufw allow 80/tcp comment "HTTP"
ufw allow 443/tcp comment "HTTPS"
ufw allow 2323/tcp comment "Telnet TLS"
ufw --force enable

# ── 7. fail2ban ──────────────────────────────────────────────────────────────

echo "==> Configuring fail2ban..."
cat > /etc/fail2ban/jail.local <<EOF
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
port    = ${SSH_PORT}
filter  = sshd
logpath = /var/log/auth.log
maxretry = 3
bantime  = 24h
EOF

systemctl enable fail2ban
systemctl restart fail2ban

# ── 8. Automatic security updates ────────────────────────────────────────────

echo "==> Enabling automatic security updates..."
cat > /etc/apt/apt.conf.d/50unattended-upgrades <<'EOF'
Unattended-Upgrade::Allowed-Origins {
    "${distro_id}:${distro_codename}-security";
};
Unattended-Upgrade::AutoFixInterruptedDpkg "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "false";
EOF

cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

# ── 9. Create service user ───────────────────────────────────────────────────

echo "==> Creating service user '${SERVICE_USER}'..."
if ! id "${SERVICE_USER}" &>/dev/null; then
  useradd --system --shell /usr/sbin/nologin --home-dir "${INSTALL_DIR}" "${SERVICE_USER}"
fi

# ── 10. Clone and build application ──────────────────────────────────────────

echo "==> Deploying application to ${INSTALL_DIR}..."
# Allow root to operate on repo owned by service user (from previous chown)
git config --global --add safe.directory "${INSTALL_DIR}" 2>/dev/null || true
if [[ -d "${INSTALL_DIR}/.git" ]]; then
  echo "    Repository exists — pulling latest..."
  cd "${INSTALL_DIR}"
  if [[ -n "$(git status --porcelain)" ]]; then
    STASH_MSG="auto-stash before deploy $(date -u +%Y%m%dT%H%M%SZ)"
    echo "    Stashing uncommitted changes: ${STASH_MSG}" >&2
    git stash push -u -m "${STASH_MSG}"
    echo "    Restore later with: cd ${INSTALL_DIR} && git stash pop" >&2
  fi
  git fetch origin main
  git reset --hard origin/main
else
  git clone "${REPO_URL}" "${INSTALL_DIR}"
  cd "${INSTALL_DIR}"
fi

echo "==> Installing dependencies and building..."
if ! npm ci; then
  echo "ERROR: npm ci failed. Check node_modules and package-lock.json." >&2
  echo "       Try: rm -rf node_modules package-lock.json && npm install" >&2
  exit 1
fi
if ! npx turbo run build; then
  echo "ERROR: Build failed. Check TypeScript errors above." >&2
  echo "       Try: npx turbo run build --filter=@muddown/server..." >&2
  exit 1
fi

# Set ownership
chown -R "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_DIR}"

# ── 11. Create .env template ─────────────────────────────────────────────────

ENV_FILE="${INSTALL_DIR}/packages/server/.env"
if [[ ! -f "${ENV_FILE}" ]]; then
  echo "==> Creating .env template..."
  cat > "${ENV_FILE}" <<'ENVEOF'
# MUDdown Server Environment
# Fill in values and restart: systemctl restart muddown-server

PORT=3300
MUDDOWN_DB=/opt/muddown/packages/server/muddown.sqlite
WEBSITE_ORIGIN=https://muddown.com

# GitHub OAuth (optional)
# GITHUB_CLIENT_ID=
# GITHUB_CLIENT_SECRET=
# GITHUB_CALLBACK_URL=https://muddown.com/auth/callback

# Microsoft OAuth (optional)
# MICROSOFT_CLIENT_ID=
# MICROSOFT_CLIENT_SECRET=
# MICROSOFT_CALLBACK_URL=https://muddown.com/auth/callback

# Google OAuth (optional)
# GOOGLE_CLIENT_ID=
# GOOGLE_CLIENT_SECRET=
# GOOGLE_CALLBACK_URL=https://muddown.com/auth/callback
ENVEOF
  chown "${SERVICE_USER}:${SERVICE_USER}" "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
  echo "    Created ${ENV_FILE} — edit with your secrets before starting."
fi

# Bridge .env template
BRIDGE_ENV="${INSTALL_DIR}/packages/bridge/.env"
if [[ ! -f "${BRIDGE_ENV}" ]]; then
  mkdir -p "${INSTALL_DIR}/packages/bridge"
  cat > "${BRIDGE_ENV}" <<'ENVEOF'
# MUDdown Bridge Environment
# TLS cert paths are populated after certbot runs.
# Restart after editing: systemctl restart muddown-bridge

BRIDGE_PORT=2323
TELNET_TLS_CERT=/etc/letsencrypt/live/muddown.com/fullchain.pem
TELNET_TLS_KEY=/etc/letsencrypt/live/muddown.com/privkey.pem
GAME_SERVER_URL=ws://localhost:3300

# Public HTTPS base URL shown to users in the browser login prompt.
# The bridge connects to GAME_SERVER_URL internally, but prints this URL
# to remote telnet users so they can complete OAuth in a browser.
PUBLIC_BASE_URL=https://muddown.com

BRIDGE_SERVER_NAME=MUDdown
ENVEOF
  chown "${SERVICE_USER}:${SERVICE_USER}" "${BRIDGE_ENV}"
  chmod 600 "${BRIDGE_ENV}"
  echo "    Created ${BRIDGE_ENV}"
fi

# Discord bridge .env template (optional, opt-in)
# Copy the in-repo .env.example verbatim. The operator must populate
# MUDDOWN_DISCORD_BOT_TOKEN and MUDDOWN_SERVER_URL, then
# `systemctl enable --now muddown-discord-bridge`. We never prompt for the
# token here and never echo secret values.
DISCORD_BRIDGE_DIR="${INSTALL_DIR}/packages/discord-bridge"
DISCORD_BRIDGE_ENV="${DISCORD_BRIDGE_DIR}/.env"
DISCORD_BRIDGE_EXAMPLE="${DISCORD_BRIDGE_DIR}/.env.example"
if [[ -d "${DISCORD_BRIDGE_DIR}" && ! -f "${DISCORD_BRIDGE_ENV}" && -f "${DISCORD_BRIDGE_EXAMPLE}" ]]; then
  cp "${DISCORD_BRIDGE_EXAMPLE}" "${DISCORD_BRIDGE_ENV}"
  chown "${SERVICE_USER}:${SERVICE_USER}" "${DISCORD_BRIDGE_ENV}"
  chmod 600 "${DISCORD_BRIDGE_ENV}"
  echo "    Created ${DISCORD_BRIDGE_ENV} (copy of .env.example — populate before enabling)."
fi

# ── 12. Install systemd services ─────────────────────────────────────────────

echo "==> Installing systemd services..."

# Game server
if [[ -f "${INSTALL_DIR}/deploy/muddown-server.service" ]]; then
  cp "${INSTALL_DIR}/deploy/muddown-server.service" /etc/systemd/system/
elif [[ -f "${SCRIPT_DIR}/muddown-server.service" ]]; then
  cp "${SCRIPT_DIR}/muddown-server.service" /etc/systemd/system/
else
  echo "ERROR: muddown-server.service not found in repo or script dir." >&2
  echo "       Copy the full deploy/ directory: scp -r deploy root@<ip>:/root/deploy" >&2
  exit 1
fi

# Telnet bridge
if [[ -f "${INSTALL_DIR}/deploy/muddown-bridge.service" ]]; then
  cp "${INSTALL_DIR}/deploy/muddown-bridge.service" /etc/systemd/system/
elif [[ -f "${SCRIPT_DIR}/muddown-bridge.service" ]]; then
  cp "${SCRIPT_DIR}/muddown-bridge.service" /etc/systemd/system/
else
  echo "WARNING: muddown-bridge.service not found — telnet bridge will not be installed." >&2
fi

# Discord bridge (optional — installed but left DISABLED until operator opts in)
if [[ -f "${INSTALL_DIR}/deploy/muddown-discord-bridge.service" ]]; then
  cp "${INSTALL_DIR}/deploy/muddown-discord-bridge.service" /etc/systemd/system/
elif [[ -f "${SCRIPT_DIR}/muddown-discord-bridge.service" ]]; then
  cp "${SCRIPT_DIR}/muddown-discord-bridge.service" /etc/systemd/system/
else
  echo "WARNING: muddown-discord-bridge.service not found — Discord bridge will not be installed." >&2
fi

systemctl daemon-reload
systemctl enable muddown-server

# Enable bridge if the service file was installed
if [[ -f /etc/systemd/system/muddown-bridge.service ]]; then
  if systemd-analyze verify muddown-bridge.service 2>/dev/null; then
    if systemctl enable muddown-bridge 2>&1; then
      echo "  muddown-bridge enabled"
    else
      echo "WARNING: systemctl enable muddown-bridge failed." >&2
    fi
  else
    echo "WARNING: muddown-bridge.service failed validation — check unit file syntax." >&2
  fi
fi

# Discord bridge: installed but left DISABLED. Operators must populate
# packages/discord-bridge/.env first, then run:
#   systemctl enable --now muddown-discord-bridge
if [[ -f /etc/systemd/system/muddown-discord-bridge.service ]]; then
  echo "  muddown-discord-bridge installed (disabled — populate .env, then enable manually)."
fi

# ── 13. Configure nginx ──────────────────────────────────────────────────────

echo "==> Configuring nginx..."

# Determine source directory for nginx configs
NGINX_SRC=""
if [[ -f "${INSTALL_DIR}/deploy/nginx/muddown.conf" ]]; then
  NGINX_SRC="${INSTALL_DIR}/deploy/nginx"
elif [[ -f "${SCRIPT_DIR}/nginx/muddown.conf" ]]; then
  NGINX_SRC="${SCRIPT_DIR}/nginx"
else
  echo "ERROR: nginx config not found in repo or script dir." >&2
  echo "       Copy the full deploy/ directory: scp -r deploy root@<ip>:/root/deploy" >&2
  exit 1
fi

# Always safe to copy snippets (certbot doesn't modify these)
cp "${NGINX_SRC}/security-headers.conf" /etc/nginx/snippets/muddown-security-headers.conf
cp "${NGINX_SRC}/security-headers-connect.conf" /etc/nginx/snippets/muddown-security-headers-connect.conf
[[ -f "${NGINX_SRC}/muddown-proxy.conf" ]] && cp "${NGINX_SRC}/muddown-proxy.conf" /etc/nginx/snippets/muddown-proxy.conf
# http-wide TLS key exchange groups (hybrid post-quantum first); conf.d so it
# also covers the HTTPS server block certbot adds later.
TLS_CONF=/etc/nginx/conf.d/muddown-tls-key-exchange.conf
[[ -f "$TLS_CONF" ]] && cp "$TLS_CONF" "${TLS_CONF}.bak"
cp "${NGINX_SRC}/tls-key-exchange.conf" "$TLS_CONF"

# Only copy the main site config on first install — certbot modifies it in
# place to add the HTTPS server block, so overwriting it after TLS setup
# would remove SSL and take the site down.
if [[ ! -f /etc/nginx/sites-available/muddown.conf ]]; then
  cp "${NGINX_SRC}/muddown.conf" /etc/nginx/sites-available/
  echo "    Installed muddown.conf (first-time setup)."
else
  echo "    muddown.conf already exists — skipping to preserve certbot SSL config."
  echo "    To update nginx locations, edit /etc/nginx/sites-available/muddown.conf manually."
  if ! grep -q 'muddown-security-headers-connect.conf' /etc/nginx/sites-available/muddown.conf; then
    echo "    WARNING: the /connect location is missing from /etc/nginx/sites-available/muddown.conf."
    echo "             The connect page cannot reach any game until you merge it from ${NGINX_SRC}/muddown.conf."
  fi
fi
ln -sf /etc/nginx/sites-available/muddown.conf /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default

if ! nginx -t; then
  # The TLS file applies to every server block; don't leave a bad copy behind
  # to break later reloads (e.g. certbot renewal).
  if [[ -f "${TLS_CONF}.bak" ]]; then mv "${TLS_CONF}.bak" "$TLS_CONF"; else rm -f "$TLS_CONF"; fi
  echo "ERROR: nginx config test failed!" >&2
  echo "       Check: /etc/nginx/sites-available/muddown.conf" >&2
  echo "       Check: /etc/nginx/snippets/muddown-security-headers.conf" >&2
  echo "       Check: /etc/nginx/snippets/muddown-security-headers-connect.conf" >&2
  echo "       Rolled back $TLS_CONF" >&2
  echo "       Fix the config and run: nginx -t && systemctl reload nginx" >&2
  exit 1
fi
rm -f "${TLS_CONF}.bak"
systemctl enable nginx
systemctl reload nginx

# ── 14. Harden file permissions ──────────────────────────────────────────────

echo "==> Setting file permissions..."
chmod 750 "${INSTALL_DIR}"
if [[ -f "${ENV_FILE}" ]]; then
  chmod 600 "${ENV_FILE}"
else
  echo "WARNING: ${ENV_FILE} not found — skipping permission set." >&2
fi

# Ensure SQLite DB directory is writable by service user
mkdir -p "${INSTALL_DIR}/packages/server"
chown "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_DIR}/packages/server"

# ── 15. Certbot deploy hook for bridge TLS ────────────────────────────────────

# After certbot obtains or renews certs, grant the service user read access
# and restart the bridge so it picks up the new cert files.
DEPLOY_HOOK_DIR="/etc/letsencrypt/renewal-hooks/deploy"
DEPLOY_HOOK="${DEPLOY_HOOK_DIR}/muddown-bridge.sh"
if [[ -f /etc/systemd/system/muddown-bridge.service ]]; then
  mkdir -p "${DEPLOY_HOOK_DIR}"
  cat > "${DEPLOY_HOOK}" <<HOOKEOF
#!/usr/bin/env bash
# Grant the muddown user read access to renewed certs
chgrp -R ${SERVICE_USER} /etc/letsencrypt/live /etc/letsencrypt/archive
chmod -R g+rX /etc/letsencrypt/live /etc/letsencrypt/archive
# Restart bridge to pick up new certs
systemctl restart muddown-bridge
HOOKEOF
  chmod 755 "${DEPLOY_HOOK}"
  echo "    Installed certbot deploy hook: ${DEPLOY_HOOK}"
fi

# ── Done ──────────────────────────────────────────────────────────────────────

echo ""
echo "============================================"
echo "  MUDdown server setup complete!"
echo "============================================"
echo ""
echo "Next steps:"
echo "  1. Edit secrets:   nano ${ENV_FILE}"
echo "  2. Start server:   systemctl start muddown-server"
if [[ -f /etc/systemd/system/muddown-bridge.service ]]; then
  echo "  3. Start bridge:   systemctl start muddown-bridge"
  echo "  4. Check status:   systemctl status muddown-server muddown-bridge"
  echo "  5. View logs:      journalctl -u muddown-server -u muddown-bridge -f"
else
  echo "  3. Check status:   systemctl status muddown-server"
  echo "  4. View logs:      journalctl -u muddown-server -f"
  echo "     (Telnet bridge not installed — see deploy/muddown-bridge.service to add it later)"
fi
SERVER_IP=$(curl -s --max-time 5 ifconfig.me 2>/dev/null || curl -s --max-time 5 icanhazip.com 2>/dev/null || echo '<this-ip>')
echo ""
echo "  Point DNS:         muddown.com → ${SERVER_IP}"
echo "  Enable TLS:        certbot --nginx -d muddown.com -d www.muddown.com"
echo "  Grant certs:       chgrp -R ${SERVICE_USER} /etc/letsencrypt/{live,archive} && chmod -R g+rX /etc/letsencrypt/{live,archive}"
DISCORD_BRIDGE_ENV_PATH="${DISCORD_BRIDGE_ENV:-${INSTALL_DIR}/packages/discord-bridge/.env}"
if [[ -f "${DISCORD_BRIDGE_ENV_PATH}" ]]; then
  echo ""
  echo "  Discord bridge (optional):"
  echo "    1. Edit ${DISCORD_BRIDGE_ENV_PATH} — set MUDDOWN_DISCORD_BOT_TOKEN and MUDDOWN_SERVER_URL."
  echo "    2. Enable + start: systemctl enable --now muddown-discord-bridge"
  echo "    3. See wiki: Deployment-Guide → Discord bridge."
fi
echo ""
if [[ "${SSH_PORT}" != "22" ]]; then
  echo "  SSH port changed to ${SSH_PORT}. Reconnect with:"
  echo "    ssh -p ${SSH_PORT} <user>@<ip>"
  echo ""
fi
