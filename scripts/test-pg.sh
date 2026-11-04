#!/usr/bin/env bash
# Roda os testes que precisam de PostgreSQL real.
# Com DATABASE_URL_TEST definido, usa esse banco (descartável!). Sem ele, sobe um PostgreSQL temporário
# (precisa de initdb/pg_ctl instalados: apt install postgresql) e o remove no final.
# Uso: bash scripts/test-pg.sh [--e2e]     (--e2e também roda o ponta a ponta usando o banco)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ -z "${DATABASE_URL_TEST:-}" ]; then
  BIN="$(find /usr/lib/postgresql -mindepth 2 -maxdepth 2 -name bin -type d 2>/dev/null | sort -V | tail -n1)"
  [ -x "$BIN/initdb" ] || { echo "initdb não encontrado (apt install postgresql) ou defina DATABASE_URL_TEST" >&2; exit 1; }
  T="$(mktemp -d)"; PORT="${PGTEST_PORT:-55432}"
  AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$T"; AS=(runuser -u postgres --); fi
  trap '"${AS[@]}" "$BIN/pg_ctl" -D "$T/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
  "${AS[@]}" "$BIN/initdb" -D "$T/data" -U msh_test --auth=trust >/dev/null
  "${AS[@]}" "$BIN/pg_ctl" -D "$T/data" -o "-p $PORT -k $T -c listen_addresses=127.0.0.1" -l "$T/log" -w start >/dev/null
  "${AS[@]}" "$BIN/createdb" -h 127.0.0.1 -p "$PORT" -U msh_test msh_test
  export DATABASE_URL_TEST="postgresql://msh_test@127.0.0.1:$PORT/msh_test"
fi

npm -w apps/api run build >/dev/null
node --test apps/api/dist/db/pg.test.js
if [ "${1:-}" = "--e2e" ]; then
  E2E_DATABASE_URL="$DATABASE_URL_TEST" bash scripts/test-e2e.sh
fi
