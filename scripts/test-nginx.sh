#!/usr/bin/env bash
# shellcheck disable=SC2016,SC2034,SC2015  # as verificações usam eval com variáveis do próprio script
# Teste do painel atrás do Nginx com TLS (a configuração real do repositório, só caminhos e portas trocados):
# redirecionamento HTTP→HTTPS, TLS 1.2+, cabeçalhos de segurança, CSRF por Origin, limite de login,
# SSE pelo proxy e download da CA. Não precisa de root. Pré-requisitos: nginx, openssl, curl; `npm run build`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
command -v nginx >/dev/null || { echo "nginx não encontrado" >&2; exit 1; }
T="$(mktemp -d)"; chmod 755 "$T"; API_PORT=24100; HTTP=18080; HTTPS=18443
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done; [ -f "$T/nginx.pid" ] && kill "$(cat "$T/nginx.pid")" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
fails=0
check() { if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; fails=$((fails+1)); fi; }

# certificado pela CA própria (o mesmo script do servidor)
mkdir -p "$T/tls"
TLS_DIR="$T/tls" bash deploy/scripts/tls.sh internal >/dev/null 2>&1 || {
  # tls.sh exige root; sem root, gera equivalente aqui
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=Teste CA" \
    -addext "basicConstraints=critical,CA:TRUE" -keyout "$T/tls/ca.key" -out "$T/tls/ca.crt" 2>/dev/null
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=localhost" -keyout "$T/tls/server.key" -out "$T/tls/s.csr" 2>/dev/null
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > "$T/tls/ext"
  openssl x509 -req -in "$T/tls/s.csr" -CA "$T/tls/ca.crt" -CAkey "$T/tls/ca.key" -CAcreateserial -days 30 -extfile "$T/tls/ext" -out "$T/tls/server.crt" 2>/dev/null
}
printf 'allow 127.0.0.1;\ndeny all;\n' > "$T/allowlist.conf"
sed -e "s#/etc/nginx/msh-allowlist.conf#$T/allowlist.conf#g; s#/etc/nginx/msh-proxy.conf#$T/proxy.conf#g" \
    -e "s#/etc/multistream-hub/tls#$T/tls#g; s#/opt/multistream-hub/current/apps/web/dist#$PWD/apps/web/dist#g" \
    -e "s#/var/www/msh-acme#$T/acme#g; s#127.0.0.1:4000#127.0.0.1:$API_PORT#g" \
    -e "s#listen 80 #listen $HTTP #; s#listen 443 #listen $HTTPS #" \
    -e '/listen \[::\]/d' \
    -e "s#return 301 https://\$host\$request_uri#return 301 https://\$host:$HTTPS\$request_uri#" \
    deploy/nginx/multistream-hub.conf > "$T/site.conf"
cp deploy/nginx/msh-proxy.conf "$T/proxy.conf"
USER_LINE=""; [ "$(id -u)" = 0 ] && USER_LINE="user root;"   # como root, os workers leem arquivos fora de /var/www
chmod 755 "$T/tls"; chmod 644 "$T/tls/ca.crt"
cat > "$T/nginx.conf" <<CONF
$USER_LINE
pid $T/nginx.pid;
error_log $T/error.log;
events {}
http {
  include /etc/nginx/mime.types;
  access_log off;
  client_body_temp_path $T/cb; proxy_temp_path $T/pt; fastcgi_temp_path $T/ft; uwsgi_temp_path $T/ut; scgi_temp_path $T/st;
  include $T/site.conf;
}
CONF
nginx -t -p "$T" -c "$T/nginx.conf" 2>&1 | grep -E "emerg|failed|successful" || true
nginx -p "$T" -c "$T/nginx.conf"

TOKEN="$(printf 'n%.0s' {1..48})"
( cd apps/api && PORT=$API_PORT MEDIAMTX_AUTH_PORT=24101 ADMIN_API_TOKEN=$TOKEN STREAM_KEY_ENCRYPTION_KEY="$(printf 'ab%.0s' {1..32})" \
  ENGINE_DATA_DIR="$T/data" LIVE_LOCK_PATH="$T/live.lock" MEDIAMTX_API_URL=http://127.0.0.1:1 MSH_SILENT=1 DATABASE_URL='' node dist/server.js ) &
PIDS+=($!)
for _ in $(seq 50); do curl -sf "http://127.0.0.1:$API_PORT/health" >/dev/null && break; sleep 0.2; done
B="https://127.0.0.1:$HTTPS"; C=(curl -s --cacert "$T/tls/ca.crt")
curl -s -X POST "http://127.0.0.1:$API_PORT/admin/users" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"username":"ana","role":"viewer","password":"Senha-forte-nginx-1"}' >/dev/null

check "HTTP redireciona para HTTPS (301)" '[ "$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" http://127.0.0.1:$HTTP/painel)" = "301 https://127.0.0.1:$HTTPS/painel" ]'
check "certificado confiável pela CA própria" '"${C[@]}" -o /dev/null -w "%{http_code}" "$B/" | grep -q 200'
check "CA disponível para download em HTTP" '[ "$(curl -s http://127.0.0.1:$HTTP/ca.crt | head -1)" = "-----BEGIN CERTIFICATE-----" ]'
check "TLS 1.1 recusado" '! "${C[@]}" --tls-max 1.1 -o /dev/null "$B/" 2>/dev/null'
check "TLS 1.3 aceito" '"${C[@]}" --tlsv1.3 -o /dev/null -w "%{http_code}" "$B/" | grep -q 200'
H="$("${C[@]}" -D - -o /dev/null "$B/" || true)"
for h in "strict-transport-security: max-age=31536000" "content-security-policy: default-src 'self'" "x-frame-options: DENY" "x-content-type-options: nosniff" "referrer-policy: no-referrer"; do
  check "cabeçalho: ${h%%:*}" 'grep -qi "^$h" <<< "$H"'
done
check "sem versão do nginx no cabeçalho" '! grep -qi "^server: nginx/" <<< "$H"'
HA="$("${C[@]}" -D - -o /dev/null "$B/api/health" || true)"
check "cabeçalhos também na API" 'grep -qi "^content-security-policy" <<< "$HA" && grep -qi "^strict-transport-security" <<< "$HA"'
L='{"username":"ana","password":"Senha-forte-nginx-1"}'
check "login com Origin de outro site é bloqueado (403)" '[ "$("${C[@]}" -o /dev/null -w "%{http_code}" -X POST "$B/api/auth/login" -H "content-type: application/json" -H "x-msh-csrf: 1" -H "origin: https://atacante.example" -d "$L")" = 403 ]'
R="$("${C[@]}" -D - -o /dev/null -X POST "$B/api/auth/login" -H "content-type: application/json" -H "x-msh-csrf: 1" -H "origin: $B" -d "$L" || true)"
check "login pelo proxy: cookie Secure + HttpOnly + SameSite=Strict" 'grep -qiE "^set-cookie: msh_session=.*HttpOnly; SameSite=Strict; Path=/; Max-Age=[0-9]+; Secure" <<< "$R"'
CK="$(grep -i '^set-cookie' <<< "$R" | sed 's/^[^:]*: //; s/;.*//' || true)"
check "SSE atravessa o proxy sem buffer" '{ "${C[@]}" -N --max-time 3 -H "cookie: $CK" "$B/api/engine/stream" || true; } | grep -q "event: status"'
if [ -n "${BROWSER_CHECK:-}" ]; then python3 "$BROWSER_CHECK" "$B" "$TOKEN" "$API_PORT" || fails=$((fails+1)); fi
codes=""; for _ in $(seq 1 12); do codes="$codes $("${C[@]}" -o /dev/null -w "%{http_code}" -X POST "$B/api/auth/login" -H "content-type: application/json" -H "x-msh-csrf: 1" -H "origin: $B" -d '{"username":"x","password":"y"}')"; done
check "limite de tentativas de login no Nginx (429)" 'grep -q 429 <<< "$codes"'
echo
[ "$fails" = 0 ] && echo "Nginx/TLS: tudo ok" || { echo "Nginx/TLS: $fails falha(s)"; tail -5 "$T/error.log"; exit 1; }
