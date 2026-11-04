#!/usr/bin/env bash
# msh acceptance: roteiro de aceite no servidor real. Confere o que não dá para testar fora dele e gera um
# relatório em /root/msh-aceite-AAAAMMDD-HHMM.txt para enviar ao suporte. Não altera configurações.
# shellcheck disable=SC1090,SC2015
set -uo pipefail
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
REPORT="/root/msh-aceite-$(date +%Y%m%d-%H%M).txt"
ENV=/etc/multistream-hub/api.env
set -a; . "$ENV"; set +a
CLI=(node /opt/multistream-hub/current/apps/api/dist/cli.js)
ok=0; bad=0
exec > >(tee "$REPORT") 2>&1
pass() { echo "  OK     $*"; ok=$((ok+1)); }
fail() { echo "  FALHA  $*"; bad=$((bad+1)); }
sec() { echo; echo "== $*"; }
IP="$(hostname -I | awk '{print $1}')"
CA=/etc/multistream-hub/tls/ca.crt

echo "MultiStream Hub — roteiro de aceite — $(date -Iseconds) — $(hostname)"
sec "Versões"
echo "  release: $(basename "$(readlink -f /opt/multistream-hub/current)")"
echo "  node $(node -v) | $(ffmpeg -version | head -1 | cut -d' ' -f1-3) | mediamtx $(/usr/local/bin/mediamtx --version 2>/dev/null) | $(nginx -v 2>&1 | cut -d' ' -f3) | $(psql --version | cut -d' ' -f3-)"
echo "  Ubuntu $(lsb_release -rs 2>/dev/null) | kernel $(uname -r) | CPUs $(nproc) | RAM $(free -g | awk '/Mem/ {print $2}') GB"

sec "Serviços e hardening do systemd"
for s in msh-api msh-mediamtx nginx postgresql fail2ban; do systemctl is-active --quiet "$s" && pass "$s ativo" || fail "$s parado"; done
for s in msh-api msh-mediamtx; do
  f="$(systemctl show "$s" -p SystemCallFilter --value)"; [ -n "$f" ] && pass "$s com filtro de syscalls ativo" || fail "$s sem filtro de syscalls"
  [ "$(systemctl show "$s" -p NRestarts --value)" = 0 ] && pass "$s sem reinícios inesperados" || fail "$s reiniciou $(systemctl show "$s" -p NRestarts --value) vez(es)"
done

sec "Live Test interno (FFmpeg sob as restrições do systemd)"
first="$("${CLI[@]}" dest list 2>/dev/null | awk '/^  [0-9a-f-]{36}/ {print $1; exit}')"
if [ -z "$first" ]; then fail "nenhum destino cadastrado para testar"
elif "${CLI[@]}" status | grep -q "ARMADO"; then fail "motor armado: desarme para rodar o teste"
else
  out="$("${CLI[@]}" test --dest "$first:interno" --duracao 20 2>&1)"; echo "$out" | tail -4 | sed 's/^/    /'
  grep -q "APROVADO\|COM ALERTAS" <<< "$out" && pass "Live Test interno concluído" || fail "Live Test interno reprovado"
fi

sec "Link Health Check"
"${CLI[@]}" check 2>&1 | sed 's/^/    /' | head -20
"${CLI[@]}" check 2>&1 | grep -q "FALHA" && fail "algum destino com o link fora" || pass "todos os destinos alcançáveis"

sec "HTTPS visto pelo endereço do servidor ($IP)"
code="$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" "https://$IP/" )"
[ "$code" = 200 ] || [ "$code" = 403 ] && pass "certificado válido para $IP (HTTP $code; 403 = fora da allowlist, esperado daqui)" || fail "HTTPS em $IP respondeu $code"
h="$(curl -s -D - -o /dev/null --cacert "$CA" "https://$IP/")"
grep -qi '^strict-transport-security' <<< "$h" && pass "HSTS presente" || fail "HSTS ausente"
grep -qi '^content-security-policy' <<< "$h" && pass "CSP presente" || fail "CSP ausente"
curl -s --cacert "$CA" --tls-max 1.1 -o /dev/null "https://$IP/" 2>/dev/null && fail "TLS 1.1 aceito" || pass "TLS 1.1 recusado"
r="$(curl -s -o /dev/null -w '%{http_code}' "http://$IP/")"; [ "$r" = 301 ] || [ "$r" = 403 ] && pass "HTTP redireciona ou bloqueia ($r)" || fail "HTTP respondeu $r"
ss -ltn | grep -q '\[::\]:443' && pass "Nginx escutando em IPv6 (443)" || fail "Nginx sem IPv6 na 443"

sec "fail2ban (IP de documentação 203.0.113.250, desbanido no fim)"
TEST_IP=203.0.113.250
for _ in $(seq 10); do
  curl -s -o /dev/null -X POST http://127.0.0.1:4000/auth/login -H "x-real-ip: $TEST_IP" -H 'content-type: application/json' \
    -H 'x-msh-csrf: 1' -H 'host: aceite.local' -H 'origin: https://aceite.local' -d '{"username":"aceite-inexistente","password":"x"}'
done
sleep 8
if fail2ban-client status msh-panel 2>/dev/null | grep -q "$TEST_IP"; then pass "fail2ban baniu o IP após 10 falhas"; fail2ban-client set msh-panel unbanip "$TEST_IP" >/dev/null; else fail "fail2ban não baniu o IP de teste"; fi

sec "Backup e restauração (simulada)"
/usr/local/sbin/msh-backup agora 2>&1 | sed 's/^/    /'; brc=${PIPESTATUS[0]}
[ "$brc" = 2 ] && fail "backup local criado, mas uma cópia remota falhou (msh backup remoto testar)"
if [ "$brc" = 0 ] || [ "$brc" = 2 ]; then
  last="$(find /var/backups/multistream-hub -maxdepth 1 -name 'msh-*.tar.enc' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2)"
  /usr/local/sbin/msh-backup restore "$last" --sim 2>&1 | sed 's/^/    /' && pass "backup criado e verificado (restauração simulada)" || fail "backup ilegível"
else fail "backup falhou"; fi

sec "msh doctor"
/usr/local/sbin/msh-doctor 2>&1 | grep -E "ALERTA|FALHA|Resumo" | sed 's/^/    /'

if [ -t 0 ]; then
  sec "Opcional: publicação real (pendência da Etapa 2)"
  read -r -p "Publicar 30 s de teste num destino real agora (ex.: YouTube não listado)? [s/N] " a
  if [[ "$a" =~ ^[sS] ]]; then
    read -r -p "ID ou nome do destino: " d
    "${CLI[@]}" test --dest "$d:real" --duracao 30 && pass "publicação real concluída" || fail "publicação real reprovada"
  fi
fi

echo; echo "Resultado: $ok OK, $bad falha(s). Relatório: $REPORT"
[ "$bad" = 0 ]
