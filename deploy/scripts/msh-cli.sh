#!/usr/bin/env bash
# CLI do motor. Instalado em /usr/local/sbin/msh (só root lê o token em api.env).
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
ENV_FILE="${ENV_FILE:-/etc/multistream-hub/api.env}"
LIVE_LOCK="${LIVE_LOCK:-/run/multistream-hub/live.lock}"

case "${1:-} ${2:-}" in
  "token rotate")
    if [ -e "$LIVE_LOCK" ]; then echo "Há live ou teste com envio externo em andamento: rode depois." >&2; exit 3; fi
    NEW="$(openssl rand -hex 32)"
    sed -i "s#^ADMIN_API_TOKEN=.*#ADMIN_API_TOKEN=${NEW}#" "$ENV_FILE"
    systemctl restart msh-api.service
    for _ in $(seq 30); do curl -sf --max-time 1 http://127.0.0.1:4000/health >/dev/null && break; sleep 0.5; done
    ADMIN_API_TOKEN="$NEW" node /opt/multistream-hub/current/apps/api/dist/cli.js audit-note token.rotate || true
    echo "Token da CLI trocado e API reiniciada. O token antigo não vale mais."
    exit 0 ;;
  "tls ca"|"tls "*)
    D=/etc/multistream-hub/tls
    echo "Certificado da CA do painel: $D/ca.crt  (download: http://IP_DO_SERVIDOR/ca.crt)"
    echo "Impressão digital SHA-256 (confira no computador antes de confiar):"
    openssl x509 -in "$D/ca.crt" -noout -fingerprint -sha256 | cut -d= -f2
    echo "Certificado do servidor vale até: $(openssl x509 -in "$D/server.crt" -noout -enddate | cut -d= -f2)"
    echo "Nomes/IPs cobertos: $(cat "$D/server.sans" 2>/dev/null || echo '?')"
    exit 0 ;;
  "doctor "*) exec /usr/local/sbin/msh-doctor ;;
  "backup "*) shift; exec /usr/local/sbin/msh-backup "$@" ;;
  "restore "*) shift; exec /usr/local/sbin/msh-backup restore "$@" ;;
  "acceptance "*) exec /usr/local/sbin/msh-acceptance ;;
  "ia instalar-whisper") shift 2; exec /usr/local/sbin/msh-whisper "$@" ;;
esac

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
exec node /opt/multistream-hub/current/apps/api/dist/cli.js "$@"
