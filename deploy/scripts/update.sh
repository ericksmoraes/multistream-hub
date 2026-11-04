#!/usr/bin/env bash
# Compila e ativa uma nova release A PARTIR DESTE DIRETÓRIO (sem GitHub). Executar como root:
#   sudo ./deploy/scripts/update.sh [--force]
# Faz: npm ci + build -> copia para /opt/multistream-hub/releases/<nome> -> msh-activate
# (troca atômica, health check e rollback automático). Veja docs/INSTALL.md.
set -euo pipefail
umask 027

[ "$(id -u)" = 0 ] || { echo "Execute como root (sudo)." >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MSH_ROOT="${MSH_ROOT:-/opt/multistream-hub}"
ACTIVATE="${ACTIVATE:-/usr/local/sbin/msh-activate}"
FORCE="${1:-}"
LIVE_LOCK="${LIVE_LOCK:-/run/multistream-hub/live.lock}"
SYNC="${SYNC:-$HERE/deploy/scripts/sync-system.sh}"
cd "$HERE"

if [ -e "$LIVE_LOCK" ] && [ "$FORCE" != "--force" ]; then
  echo "Há transmissão ao vivo em andamento ($LIVE_LOCK). Atualize depois da live (ou use --force)." >&2
  exit 3
fi

if [ "${MSH_TEST:-0}" != 1 ]; then
  echo "==> Configuração do sistema"
  "$SYNC" pre
fi

echo "==> Build"
npm ci --no-audit --no-fund
npm run build

NAME="$(date -u +%Y%m%d%H%M%S)-$(sha256sum package-lock.json | cut -c1-7)"
DEST="$MSH_ROOT/releases/$NAME"
echo "==> Release $NAME"
mkdir -p "$DEST"
echo "$NAME" > VERSION
tar -cf - VERSION package.json package-lock.json apps/api/package.json apps/api/dist \
  apps/web/package.json apps/web/dist deploy | tar -xf - -C "$DEST"
rm -f VERSION
( cd "$DEST" && npm ci --omit=dev --workspace=apps/api --ignore-scripts --no-audit --no-fund )
if [ "${MSH_TEST:-0}" != 1 ]; then chown -R msh-deploy:multistream "$DEST"; fi

echo "==> Ativando"
# shellcheck disable=SC2086  # ACTIVATE pode conter argumentos nos testes; FORCE é vazio ou --force
$ACTIVATE $FORCE "$NAME"

if [ "${MSH_TEST:-0}" != 1 ]; then
  echo "==> MediaMTX"
  "$SYNC" post
fi
echo
echo "Atualizado para $NAME. Estado do motor: sudo msh status"
