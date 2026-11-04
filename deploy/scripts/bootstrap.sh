#!/usr/bin/env bash
# Preparação ÚNICA do servidor Ubuntu 24.04 (executar como root, a partir do clone do repositório).
#
#   sudo ADMIN_IPS="203.0.113.10/32,198.51.100.0/24" \
#        DEPLOY_PUBKEY="ssh-ed25519 AAAA..."   (opcional; só para deploy via GitHub Actions) \
#        OBS_IPS="203.0.113.20/32" \
#        ./deploy/scripts/bootstrap.sh
#
# Idempotente: pode ser executado novamente. Não sobrescreve /etc/multistream-hub/api.env.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Execute como root." >&2; exit 1; }
: "${ADMIN_IPS:?Defina ADMIN_IPS (CIDRs do painel, separados por vírgula)}"
DEPLOY_PUBKEY="${DEPLOY_PUBKEY:-}"   # opcional: só necessária para deploy via GitHub Actions
OBS_IPS="${OBS_IPS:-}"
NODE_MAJOR="${NODE_MAJOR:-24}"
MEDIAMTX_VERSION="${MEDIAMTX_VERSION:-v1.21.3}"  # versão contra a qual o mediamtx.yml foi validado
SSH_PORT="${SSH_PORT:-22}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROOT=/opt/multistream-hub
CONF=/etc/multistream-hub
export DEBIAN_FRONTEND=noninteractive

echo "==> Pacotes base"
apt-get update -y
apt-get install -y ca-certificates curl gnupg ufw fail2ban nginx postgresql ffmpeg openssl

echo "==> Node.js ${NODE_MAJOR}.x (NodeSource)"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi

echo "==> Usuários"
if ! id multistream >/dev/null 2>&1; then
  # se o grupo sobrou de uma instalação anterior, reaproveita
  if getent group multistream >/dev/null; then G=(-g multistream); else G=(); fi
  useradd --system "${G[@]}" --home-dir /var/lib/multistream-hub --shell /usr/sbin/nologin multistream
fi
id msh-deploy  >/dev/null 2>&1 || useradd --create-home --shell /bin/bash msh-deploy
usermod -aG multistream msh-deploy
usermod -aG multistream www-data
if [ -n "$DEPLOY_PUBKEY" ]; then
  install -d -m 700 -o msh-deploy -g msh-deploy /home/msh-deploy/.ssh
  echo "$DEPLOY_PUBKEY" > /home/msh-deploy/.ssh/authorized_keys
  chown msh-deploy:msh-deploy /home/msh-deploy/.ssh/authorized_keys
  chmod 600 /home/msh-deploy/.ssh/authorized_keys
fi

echo "==> Diretórios"
install -d -m 755 "$ROOT"
install -d -m 2750 -o msh-deploy -g multistream "$ROOT/releases"
install -d -m 700  -o msh-deploy -g msh-deploy  "$ROOT/incoming"
install -d -m 750 -o root -g multistream "$CONF"

echo "==> PostgreSQL"
DB_PASS_FILE="$CONF/.dbpass"
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='multistream'" | grep -q 1; then
  DBPASS="$(openssl rand -hex 24)"
  sudo -u postgres psql -c "CREATE ROLE multistream LOGIN PASSWORD '${DBPASS}'"
  sudo -u postgres createdb -O multistream multistream
  ( umask 077; echo "$DBPASS" > "$DB_PASS_FILE" )
fi

echo "==> Arquivo de ambiente da API"
if [ ! -f "$CONF/api.env" ]; then
  DBPASS="$(cat "$DB_PASS_FILE" 2>/dev/null || echo CHANGE_ME)"
  ( umask 027
    sed -e "s#postgresql://multistream:CHANGE_ME@#postgresql://multistream:${DBPASS}@#" \
        -e "s#^SESSION_SECRET=.*#SESSION_SECRET=$(openssl rand -hex 32)#" \
        -e "s#^STREAM_KEY_ENCRYPTION_KEY=.*#STREAM_KEY_ENCRYPTION_KEY=$(openssl rand -hex 32)#" \
        -e "s#^ADMIN_API_TOKEN=.*#ADMIN_API_TOKEN=$(openssl rand -hex 32)#" \
        -e "s#^ADMIN_ALLOWED_IPS=.*#ADMIN_ALLOWED_IPS=${ADMIN_IPS}#" \
        "$HERE/.env.example" > "$CONF/api.env" )
  chown root:multistream "$CONF/api.env"; chmod 640 "$CONF/api.env"
fi

echo "==> MediaMTX (${MEDIAMTX_VERSION})"
if [ ! -x /usr/local/bin/mediamtx ]; then
  case "$(uname -m)" in x86_64) ARCH=amd64 ;; aarch64) ARCH=arm64 ;; *) echo "arquitetura não suportada" >&2; exit 1 ;; esac
  if [ "$MEDIAMTX_VERSION" = latest ]; then
    RELEASE_JSON="$(curl -fsSL https://api.github.com/repos/bluenviron/mediamtx/releases/latest)"
    MEDIAMTX_VERSION="$(printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n1)"
  fi
  BASE="https://github.com/bluenviron/mediamtx/releases/download/${MEDIAMTX_VERSION}"
  FILE="mediamtx_${MEDIAMTX_VERSION}_linux_${ARCH}.tar.gz"
  TMP="$(mktemp -d)"
  curl -fsSL -o "$TMP/$FILE" "$BASE/$FILE"
  curl -fsSL -o "$TMP/checksums.sha256" "$BASE/checksums.sha256"
  ( cd "$TMP" && awk -v f="$FILE" '{n=$2; sub(/^\*/,"",n); if (n==f) print}' checksums.sha256 | sha256sum -c - )
  tar -xzf "$TMP/$FILE" -C "$TMP" mediamtx
  install -m 755 "$TMP/mediamtx" /usr/local/bin/mediamtx
  rm -rf "$TMP"
fi
install -m 640 -o root -g multistream "$HERE/deploy/mediamtx/mediamtx.yml" "$CONF/mediamtx.yml"

echo "==> systemd, ativador e sudoers"
install -m 644 "$HERE"/deploy/systemd/msh-*.service /etc/systemd/system/
install -m 755 -o root -g root "$HERE/deploy/scripts/msh-activate.sh" /usr/local/sbin/msh-activate
install -m 440 "$HERE/deploy/sudoers/msh-deploy" /etc/sudoers.d/msh-deploy
visudo -cf /etc/sudoers.d/msh-deploy
systemctl daemon-reload
systemctl enable msh-mediamtx.service msh-api.service
systemctl restart msh-mediamtx.service
# msh-api inicia no primeiro deploy (ainda não existe release).

echo "==> Nginx (HTTPS com CA própria, allowlist de IPs)"
install -d -m 755 /etc/nginx/sites-available /etc/nginx/sites-enabled
rm -f /etc/nginx/sites-enabled/default
# O sync-system configura TLS, Nginx, fail2ban e atualizações automáticas (o mesmo passo roda em cada update.sh).
"$HERE/deploy/scripts/sync-system.sh" pre

echo "==> Firewall (UFW)"
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow "${SSH_PORT}/tcp" comment 'SSH (chave; runners do GitHub usam IPs dinamicos)'
IFS=',' read -ra IPS <<< "$ADMIN_IPS"
for ip in "${IPS[@]}"; do ufw allow from "${ip// /}" to any port 80,443 proto tcp comment 'painel'; done
if [ -n "$OBS_IPS" ]; then
  IFS=',' read -ra OIPS <<< "$OBS_IPS"
  for ip in "${OIPS[@]}"; do ufw allow from "${ip// /}" to any port 1935 proto tcp comment 'ingestao RTMP (OBS)'; done
else
  echo "AVISO: OBS_IPS vazio — a porta 1935 ficará FECHADA até você liberar o IP do OBS."
fi
ufw --force enable

systemctl enable --now fail2ban

echo
echo "Bootstrap concluído. (Próximo passo: ./deploy/scripts/update.sh, que o install.sh já executa.)"
