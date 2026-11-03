#!/usr/bin/env bash
# Instalação completa a partir do conteúdo do tar.gz (sem GitHub). Executar como root:
#   sudo ADMIN_IPS="203.0.113.10/32" OBS_IPS="203.0.113.20/32" ./deploy/scripts/install.sh
# = bootstrap.sh (pacotes, usuários, banco, nginx, firewall, systemd) + update.sh (build e primeira release).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/bootstrap.sh"
"$HERE/update.sh"
echo
echo "Instalado. Teste: curl -s http://127.0.0.1:4000/health"
