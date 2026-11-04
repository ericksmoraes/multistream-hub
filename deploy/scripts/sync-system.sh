#!/usr/bin/env bash
# Sincroniza a configuração do sistema com o conteúdo deste diretório. Chamado pelo update.sh (root).
#   sync-system.sh pre   antes de ativar a release: api.env, units systemd, ativador, sudoers, CLI msh
#   sync-system.sh post  depois da release saudável: mediamtx.yml (reinicia o MediaMTX só se mudou)
# Idempotente. Nunca sobrescreve valores existentes do api.env.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Execute como root." >&2; exit 1; }
PHASE="${1:?uso: sync-system.sh pre|post}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONF=/etc/multistream-hub
ENV_FILE="$CONF/api.env"
LIVE_LOCK=/run/multistream-hub/live.lock

say() { echo "    $*"; }

# Garante NOME=valor no api.env: acrescenta se faltar, gera se estiver CHANGE_ME.
ensure_env() {
  local name="$1" value="$2"
  if ! grep -q "^${name}=" "$ENV_FILE"; then
    printf '%s=%s\n' "$name" "$value" >> "$ENV_FILE"; say "api.env: $name adicionado"
  elif grep -q "^${name}=CHANGE_ME\$" "$ENV_FILE"; then
    sed -i "s#^${name}=CHANGE_ME\$#${name}=${value}#" "$ENV_FILE"; say "api.env: $name gerado"
  fi
}

install_if_changed() { # <origem> <destino> <modo>  -> retorna 0 se mudou
  if [ -f "$2" ] && cmp -s "$1" "$2"; then return 1; fi
  install -D -m "$3" -o root -g root "$1" "$2" || { echo "ERRO: não foi possível instalar $2" >&2; exit 1; }
  say "atualizado: $2"; return 0
}

if [ "$PHASE" = pre ]; then
  [ -f "$ENV_FILE" ] || { echo "ERRO: $ENV_FILE não existe (rode o bootstrap.sh primeiro)." >&2; exit 1; }
  ensure_env ADMIN_API_TOKEN "$(openssl rand -hex 32)"
  ensure_env STREAM_KEY_ENCRYPTION_KEY "$(openssl rand -hex 32)"
  ensure_env PUBLIC_RTMP_URL "rtmp://$(hostname -I | awk '{print $1}'):1935"
  chown root:multistream "$ENV_FILE"; chmod 640 "$ENV_FILE"

  # --- Etapa 6: TLS, Nginx (HTTPS), fail2ban, atualizações automáticas
  install_if_changed "$HERE/deploy/scripts/tls.sh" /usr/local/sbin/msh-tls 755 || true
  install_if_changed "$HERE/deploy/scripts/msh-doctor.sh" /usr/local/sbin/msh-doctor 755 || true
  install_if_changed "$HERE/deploy/scripts/msh-backup.sh" /usr/local/sbin/msh-backup 755 || true
  install_if_changed "$HERE/deploy/scripts/msh-acceptance.sh" /usr/local/sbin/msh-acceptance 755 || true
  install_if_changed "$HERE/deploy/scripts/msh-whisper.sh" /usr/local/sbin/msh-whisper 755 || true
  /usr/local/sbin/msh-tls internal
  /usr/local/sbin/msh-tls renew
  ADMIN_IPS_ENV="$(grep '^ADMIN_ALLOWED_IPS=' "$ENV_FILE" | cut -d= -f2- || true)"
  if [ -n "$ADMIN_IPS_ENV" ]; then
    {
      IFS=',' read -ra IPS <<< "$ADMIN_IPS_ENV"
      for ip in "${IPS[@]}"; do echo "allow ${ip// /};"; done
      echo "deny all;"
    } > /tmp/msh-allowlist.conf
    install_if_changed /tmp/msh-allowlist.conf /etc/nginx/msh-allowlist.conf 644 || true
    rm -f /tmp/msh-allowlist.conf
  fi
  NGINX_CHANGED=0
  cp -p /etc/nginx/sites-available/multistream-hub.conf /tmp/msh-nginx.bak 2>/dev/null || true
  if install_if_changed "$HERE/deploy/nginx/multistream-hub.conf" /etc/nginx/sites-available/multistream-hub.conf 644; then NGINX_CHANGED=1; fi
  if install_if_changed "$HERE/deploy/nginx/msh-proxy.conf" /etc/nginx/msh-proxy.conf 644; then NGINX_CHANGED=1; fi
  ln -sfn /etc/nginx/sites-available/multistream-hub.conf /etc/nginx/sites-enabled/multistream-hub.conf
  rm -f /etc/nginx/sites-enabled/default   # servidor dedicado: o site padrão disputaria as portas 80/443
  install -d -m 755 /var/www/msh-acme
  if [ "$NGINX_CHANGED" = 1 ]; then
    if nginx -t 2>/tmp/msh-nginx-test.log; then
      systemctl reload nginx; say "Nginx recarregado (HTTPS)"
    else
      cat /tmp/msh-nginx-test.log >&2
      [ -f /tmp/msh-nginx.bak ] && install -m 644 /tmp/msh-nginx.bak /etc/nginx/sites-available/multistream-hub.conf
      echo "ERRO: configuração do Nginx inválida; a anterior foi mantida." >&2; exit 1
    fi
  fi
  F2B=0
  if install_if_changed "$HERE/deploy/fail2ban/msh-panel.conf" /etc/fail2ban/filter.d/msh-panel.conf 644; then F2B=1; fi
  if install_if_changed "$HERE/deploy/fail2ban/msh-panel.local" /etc/fail2ban/jail.d/msh-panel.local 644; then F2B=1; fi
  if [ "$F2B" = 1 ]; then systemctl reload fail2ban 2>/dev/null || systemctl restart fail2ban 2>/dev/null || true; fi
  if ! dpkg -s unattended-upgrades >/dev/null 2>&1; then apt-get install -y unattended-upgrades >/dev/null 2>&1 || say "AVISO: não foi possível instalar unattended-upgrades"; fi
  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /tmp/20auto-upgrades
  install_if_changed /tmp/20auto-upgrades /etc/apt/apt.conf.d/20auto-upgrades 644 || true
  rm -f /tmp/20auto-upgrades

  UNITS_CHANGED=0
  for u in "$HERE"/deploy/systemd/msh-*.service "$HERE"/deploy/systemd/msh-*.timer; do
    if install_if_changed "$u" "/etc/systemd/system/$(basename "$u")" 644; then UNITS_CHANGED=1; fi
  done
  if [ "$UNITS_CHANGED" = 1 ]; then systemctl daemon-reload; fi
  systemctl enable --now msh-tls-renew.timer >/dev/null 2>&1 || true
  systemctl enable --now msh-backup.timer >/dev/null 2>&1 || true
  command -v rclone >/dev/null || apt-get install -y rclone >/dev/null 2>&1 || say "AVISO: rclone não instalado (cópias remotas de backup indisponíveis)"
  install_if_changed "$HERE/deploy/scripts/msh-activate.sh" /usr/local/sbin/msh-activate 755 || true
  install_if_changed "$HERE/deploy/scripts/msh-cli.sh" /usr/local/sbin/msh 755 || true
  if install_if_changed "$HERE/deploy/sudoers/msh-deploy" /etc/sudoers.d/msh-deploy 440; then visudo -cf /etc/sudoers.d/msh-deploy; fi
  install -d -m 0700 -o multistream -g multistream /var/lib/multistream-hub
  exit 0
fi

if [ "$PHASE" = post ]; then
  NEW="$HERE/deploy/mediamtx/mediamtx.yml"
  CUR="$CONF/mediamtx.yml"
  if [ -f "$CUR" ] && cmp -s "$NEW" "$CUR"; then say "mediamtx.yml sem mudanças (MediaMTX não reiniciado)"; exit 0; fi
  if [ -e "$LIVE_LOCK" ]; then
    echo "AVISO: há live em andamento; mediamtx.yml NÃO foi aplicado. Rode de novo o update.sh depois da live." >&2
    exit 0
  fi
  cp -p "$CUR" "$CUR.bak" 2>/dev/null || true
  install -m 640 -o root -g multistream "$NEW" "$CUR"
  systemctl restart msh-mediamtx.service
  sleep 2
  if systemctl is-active --quiet msh-mediamtx.service; then
    say "mediamtx.yml aplicado e MediaMTX reiniciado"
  else
    echo "ERRO: MediaMTX não subiu com o novo mediamtx.yml; restaurando o anterior." >&2
    journalctl -u msh-mediamtx.service -n 15 --no-pager >&2 || true
    if [ -f "$CUR.bak" ]; then install -m 640 -o root -g multistream "$CUR.bak" "$CUR"; systemctl restart msh-mediamtx.service; fi
    exit 1
  fi
  exit 0
fi

echo "fase desconhecida: $PHASE" >&2; exit 1
