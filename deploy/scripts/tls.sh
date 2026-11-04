#!/usr/bin/env bash
# Certificado do painel. Uso (root):
#   tls.sh internal              cria a CA própria (10 anos) e o certificado do servidor, se ainda não existirem
#   tls.sh renew                 renova o certificado do servidor se faltar < 30 dias ou se os IPs/nomes mudaram
#   tls.sh letsencrypt DOMINIO EMAIL   passa a usar Let's Encrypt (precisa de domínio público e porta 80 acessível)
# Os arquivos ficam em /etc/multistream-hub/tls/: ca.crt (público), ca.key, server.crt, server.key.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Execute como root." >&2; exit 1; }
DIR="${TLS_DIR:-/etc/multistream-hub/tls}"
DAYS=397
install -d -m 755 "$DIR"
umask 077
# Nomes/IPs extras persistem para as renovações automáticas (o timer roda sem variáveis de ambiente).
if [ -n "${TLS_EXTRA_SANS:-}" ]; then echo "$TLS_EXTRA_SANS" > "$DIR/extra_sans"; fi
TLS_EXTRA_SANS="$(cat "$DIR/extra_sans" 2>/dev/null || true)"

sans() {
  local list fqdn
  fqdn="$(hostname -f 2>/dev/null || hostname)"
  list="DNS:${fqdn},DNS:$(hostname),IP:127.0.0.1"
  for ip in $(hostname -I 2>/dev/null); do list="$list,IP:$ip"; done
  if [ -n "${TLS_EXTRA_SANS:-}" ]; then
    IFS=',' read -ra X <<< "$TLS_EXTRA_SANS"
    for s in "${X[@]}"; do
      s="${s// /}"
      if [[ "$s" =~ ^[0-9.:a-fA-F]+$ ]]; then list="$list,IP:$s"; else list="$list,DNS:$s"; fi
    done
  fi
  echo "$list" | tr ',' '\n' | sort -u | paste -sd, -
}

issue_server() {
  local s; s="$(sans)"
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout "$DIR/server.key.new" \
    -subj "/CN=$(hostname)/O=MultiStream Hub" -out "$DIR/server.csr" 2>/dev/null
  printf 'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$s" > "$DIR/server.ext"
  openssl x509 -req -in "$DIR/server.csr" -CA "$DIR/ca.crt" -CAkey "$DIR/ca.key" -CAcreateserial \
    -days "$DAYS" -sha256 -extfile "$DIR/server.ext" -out "$DIR/server.crt.new" 2>/dev/null
  mv "$DIR/server.key.new" "$DIR/server.key"; mv "$DIR/server.crt.new" "$DIR/server.crt"
  echo "$s" > "$DIR/server.sans"; echo internal > "$DIR/mode"
  rm -f "$DIR/server.csr" "$DIR/server.ext"
  chmod 600 "$DIR/server.key"; chmod 644 "$DIR/server.crt"
  echo "    certificado do painel emitido para: $s"
}

case "${1:-}" in
  internal)
    if [ ! -f "$DIR/ca.key" ]; then
      openssl req -x509 -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -sha256 -days 3650 \
        -subj "/CN=MultiStream Hub CA ($(hostname))/O=MultiStream Hub" \
        -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign" \
        -keyout "$DIR/ca.key" -out "$DIR/ca.crt" 2>/dev/null
      chmod 600 "$DIR/ca.key"; chmod 644 "$DIR/ca.crt"
      echo "    CA própria criada: $DIR/ca.crt"
    fi
    if [ ! -f "$DIR/server.crt" ]; then issue_server; fi
    ;;
  renew)
    [ "$(cat "$DIR/mode" 2>/dev/null || echo internal)" = internal ] || { certbot renew --quiet --deploy-hook "systemctl reload nginx" || true; exit 0; }
    if ! openssl x509 -checkend $((30*86400)) -noout -in "$DIR/server.crt" >/dev/null 2>&1 || [ "$(sans)" != "$(cat "$DIR/server.sans" 2>/dev/null)" ]; then
      issue_server
      systemctl reload nginx 2>/dev/null || true
    fi
    ;;
  letsencrypt)
    DOMAIN="${2:?informe o domínio}"; EMAIL="${3:?informe o e-mail}"
    command -v certbot >/dev/null || apt-get install -y certbot
    install -d -m 755 /var/www/msh-acme
    certbot certonly --webroot -w /var/www/msh-acme -d "$DOMAIN" --email "$EMAIL" --agree-tos --non-interactive
    ln -sfn "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" "$DIR/server.crt"
    ln -sfn "/etc/letsencrypt/live/$DOMAIN/privkey.pem" "$DIR/server.key"
    echo letsencrypt > "$DIR/mode"
    nginx -t && systemctl reload nginx
    echo "    Let's Encrypt ativo para $DOMAIN (renovação: msh-tls-renew.timer)."
    ;;
  *) echo "uso: tls.sh internal|renew|letsencrypt DOMINIO EMAIL" >&2; exit 2 ;;
esac
