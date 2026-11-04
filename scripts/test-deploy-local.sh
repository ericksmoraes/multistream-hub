#!/usr/bin/env bash
# Teste local do fluxo de release/rollback (sem root, sem systemd): simula systemctl com um processo node.
# Pré-requisito: `npm ci && npm run build` já executados.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

T="$(mktemp -d)"
trap 'if [ -f "$T/pid" ]; then kill "$(cat "$T/pid")" 2>/dev/null || true; fi; rm -rf "$T"' EXIT
export MSH_ROOT="$T/opt" MSH_TEST=1 HEALTH_URL=http://127.0.0.1:4999/health HEALTH_TIMEOUT=6 LIVE_LOCK="$T/live.lock"
mkdir -p "$MSH_ROOT/releases"
# Ambiente mínimo da API (Etapa 2): token, chave de criptografia e diretórios temporários.
ADMIN_API_TOKEN="$(printf 't%.0s' {1..40})"; STREAM_KEY_ENCRYPTION_KEY="$(printf 'ab%.0s' {1..32})"
export ADMIN_API_TOKEN STREAM_KEY_ENCRYPTION_KEY \
  ENGINE_DATA_DIR="$T/data" LIVE_LOCK_PATH="$T/api-live.lock" MEDIAMTX_AUTH_PORT=4998 \
  MEDIAMTX_API_URL=http://127.0.0.1:1 MSH_SILENT=1

cat > "$T/systemctl" <<FAKE
#!/usr/bin/env bash
[ "\$1" = restart ] || exit 0
if [ -f "$T/pid" ]; then kill "\$(cat "$T/pid")" 2>/dev/null || true; fi
sleep 0.5
cd "$MSH_ROOT/current/apps/api"
PORT=4999 nohup node dist/server.js >"$T/api.log" 2>&1 &
echo \$! > "$T/pid"
FAKE
chmod +x "$T/systemctl"; export SYSTEMCTL="$T/systemctl"

mkrel() { # <nome> [broken]
  local d="$MSH_ROOT/releases/$1"; mkdir -p "$d"; echo "$1" > VERSION
  tar -czf "$T/r.tgz" VERSION package.json package-lock.json apps/api/package.json apps/api/dist apps/web/package.json apps/web/dist deploy
  tar -xzf "$T/r.tgz" -C "$d"; rm VERSION
  (cd "$d" && npm ci --omit=dev --workspace=apps/api --ignore-scripts --no-audit --no-fund >/dev/null 2>&1)
  if [ -n "${2:-}" ]; then echo "process.exit(1)" > "$d/apps/api/dist/server.js"; fi
}
R1=20260101000001-aaaaaaa; R2=20260101000002-bbbbbbb; R3=20260101000003-ccccccc
mkrel "$R1"; mkrel "$R2"; mkrel "$R3" broken
A=deploy/scripts/msh-activate.sh
ver() { curl -s "$HEALTH_URL" | grep -o '"version":"[^"]*"' | cut -d'"' -f4; }
cur() { basename "$(readlink -f "$MSH_ROOT/current")"; }
fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (esperado '$3', obtido '$2')"; fail=1; fi; }
run() { set +e; bash "$A" "$@" >"$T/out" 2>&1; RC=$?; set -e; }

run "$R1";            check "1 primeiro deploy"            "$(ver)" "$R1"
run "$R2";            check "2 segundo deploy"             "$(ver)" "$R2"
run "$R3";            check "3 release quebrada: exit=2"   "$RC" 2
                      check "3 reverteu automaticamente"   "$(cur):$(ver)" "$R2:$R2"
touch "$LIVE_LOCK"; run "$R1"
                      check "4 live lock bloqueia: exit=3" "$RC:$(cur)" "3:$R2"
run --force "$R1";    check "4b --force ignora lock"       "$(cur)" "$R1"
rm -f "$LIVE_LOCK"
run --rollback;       check "5 rollback manual"            "$(cur):$(ver)" "$R2:$R2"
run '../etc';         check "6 nome inválido rejeitado"    "$RC" 1
exit "$fail"
