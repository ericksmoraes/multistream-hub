#!/usr/bin/env bash
# CLI do motor. Instalado em /usr/local/sbin/msh (só root lê o token em api.env).
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
ENV_FILE="${ENV_FILE:-/etc/multistream-hub/api.env}"
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
exec node /opt/multistream-hub/current/apps/api/dist/cli.js "$@"
