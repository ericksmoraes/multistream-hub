#!/usr/bin/env bash
# Ativa (ou faz rollback para) uma release do MultiStream Hub.
# Instalado em /usr/local/sbin/msh-activate (root). Chamado via sudo pelo usuário de deploy.
#
# Uso:
#   msh-activate [--force] <release>        ativa a release
#   msh-activate [--force] --rollback [rel] volta para a anterior (ou para <rel>)
#
# Variáveis (para testes): MSH_ROOT, SYSTEMCTL, HEALTH_URL, HEALTH_TIMEOUT, MSH_TEST=1
set -euo pipefail

MSH_ROOT="${MSH_ROOT:-/opt/multistream-hub}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:4000/health}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-30}"
LIVE_LOCK="${LIVE_LOCK:-/run/multistream-hub/live.lock}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
SERVICE_USER="multistream"
ENV_FILE="${ENV_FILE:-/etc/multistream-hub/api.env}"
RELEASES="$MSH_ROOT/releases"
CURRENT="$MSH_ROOT/current"
PREV_FILE="$MSH_ROOT/.previous"
NAME_RE='^[0-9]{14}-[0-9a-f]{7,40}$'

log() { echo "[msh-activate] $*"; if command -v logger >/dev/null; then logger -t msh-activate -- "$*" || true; fi; }
die() { log "ERRO: $1"; exit "${2:-1}"; }

FORCE=0; ROLLBACK=0; TARGET=""
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --rollback) ROLLBACK=1 ;;
    *) TARGET="$arg" ;;
  esac
done

current_name() { if [ -L "$CURRENT" ]; then basename "$(readlink -f "$CURRENT")"; fi; }

wait_healthy() {
  local i
  for ((i = 0; i < HEALTH_TIMEOUT; i++)); do
    if curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null | grep -q '"status":"ok"'; then return 0; fi
    sleep 1
  done
  return 1
}

switch_to() {
  ln -sfn "$RELEASES/$1" "$CURRENT.tmp"
  mv -T "$CURRENT.tmp" "$CURRENT"   # troca atômica
}

restart_api() { "$SYSTEMCTL" restart msh-api.service; }

OLD="$(current_name)"

if [ "$ROLLBACK" = 1 ] && [ -z "$TARGET" ]; then
  [ -f "$PREV_FILE" ] || die "nenhuma release anterior registrada"
  TARGET="$(cat "$PREV_FILE")"
fi

[ -n "$TARGET" ] || die "uso: msh-activate [--force] [--rollback] <release>"
[[ "$TARGET" =~ $NAME_RE ]] || die "nome de release inválido"
[ -d "$RELEASES/$TARGET" ] || die "release inexistente: $TARGET"
[ "$TARGET" != "$OLD" ] || die "release $TARGET já está ativa" 0

if [ -e "$LIVE_LOCK" ] && [ "$FORCE" != 1 ]; then
  die "há transmissão ao vivo em andamento ($LIVE_LOCK). Use --force para prosseguir." 3
fi

if [ "${MSH_TEST:-0}" != 1 ]; then
  chmod -R g+rX,o-rwx "$RELEASES/$TARGET"
fi

log "ativando $TARGET (anterior: ${OLD:-nenhuma})"
switch_to "$TARGET"

revert_symlink() { if [ -n "$OLD" ]; then switch_to "$OLD"; fi; }

# Migrações de banco (quando existirem). Devem ser retrocompatíveis (ver docs/ROLLBACK.md).
MIGRATE="$RELEASES/$TARGET/apps/api/dist/migrate.js"
if [ -f "$MIGRATE" ]; then
  log "executando migrações"
  if [ "${MSH_TEST:-0}" = 1 ]; then
    node "$MIGRATE" || { revert_symlink; die "migração falhou; symlink restaurado"; }
  else
    # shellcheck disable=SC2016  # expansão deve ocorrer no bash filho
    runuser -u "$SERVICE_USER" -- bash -c 'set -a; . "$1"; set +a; exec node "$2"' _ "$ENV_FILE" "$MIGRATE" \
      || { revert_symlink; die "migração falhou; symlink restaurado"; }
  fi
fi

restart_api
if wait_healthy; then
  log "release $TARGET saudável"
else
  log "health check FALHOU em $TARGET"
  if [ -n "$OLD" ]; then
    log "revertendo automaticamente para $OLD"
    switch_to "$OLD"; restart_api
    if wait_healthy; then die "deploy revertido para $OLD (release $TARGET falhou no health check)" 2; fi
    die "release $TARGET falhou e a reversão para $OLD TAMBÉM falhou — intervenção manual necessária" 4
  fi
  die "release $TARGET falhou no health check e não há release anterior" 2
fi

if [ -n "$OLD" ]; then echo "$OLD" > "$PREV_FILE"; fi

# Retenção: mantém as N mais recentes + atual + anterior
ALL=()
for d in "$RELEASES"/*/; do
  n="$(basename "$d")"
  if [[ "$n" =~ $NAME_RE ]]; then ALL+=("$n"); fi
done
PREV="$(cat "$PREV_FILE" 2>/dev/null || true)"
if [ "${#ALL[@]}" -gt "$KEEP_RELEASES" ]; then
  COUNT=$(( ${#ALL[@]} - KEEP_RELEASES ))
  for r in "${ALL[@]:0:COUNT}"; do
    if [ "$r" != "$TARGET" ] && [ "$r" != "$PREV" ]; then
      log "removendo release antiga $r"; rm -rf "${RELEASES:?}/$r"
    fi
  done
fi
log "concluído: $TARGET ativo"
