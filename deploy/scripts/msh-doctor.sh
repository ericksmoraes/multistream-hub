#!/usr/bin/env bash
# shellcheck disable=SC2015,SC1090  # pass/alert/fail sempre retornam 0
# msh doctor: checagem de segurança e saúde. Só lê e aponta; não altera nada.
set -uo pipefail
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
ok=0; warn=0; bad=0
pass() { echo "  OK     $*"; ok=$((ok+1)); }
alert() { echo "  ALERTA $*"; warn=$((warn+1)); }
fail() { echo "  FALHA  $*"; bad=$((bad+1)); }
ENV=/etc/multistream-hub/api.env
TLS=/etc/multistream-hub/tls

echo "Serviços"
for s in msh-api msh-mediamtx nginx postgresql fail2ban; do
  if systemctl is-active --quiet "$s"; then pass "$s ativo"; else fail "$s parado (systemctl status $s)"; fi
done
if systemctl is-enabled --quiet msh-tls-renew.timer 2>/dev/null; then pass "renovação do certificado agendada"; else alert "msh-tls-renew.timer desativado"; fi
if curl -sf --max-time 3 http://127.0.0.1:4000/health >/dev/null; then pass "API responde"; else fail "API não responde em 127.0.0.1:4000"; fi

echo "Arquivos e segredos"
p="$(stat -c '%a %U:%G' "$ENV" 2>/dev/null)"
if [ "$p" = "640 root:multistream" ]; then pass "api.env 640 root:multistream"; else fail "api.env com permissão $p (esperado 640 root:multistream)"; fi
if grep -qE '^(ADMIN_API_TOKEN|STREAM_KEY_ENCRYPTION_KEY|SESSION_SECRET)=CHANGE_ME' "$ENV"; then fail "api.env com segredo não gerado (CHANGE_ME)"; else pass "segredos do api.env gerados"; fi
for f in "$TLS/ca.key" "$TLS/server.key"; do
  [ -L "$f" ] && continue
  m="$(stat -c '%a' "$f" 2>/dev/null)"; [ "$m" = 600 ] && pass "$(basename "$f") 600" || fail "$f com permissão ${m:-ausente} (esperado 600)"
done
d="$(stat -c '%a' /var/lib/multistream-hub 2>/dev/null)"; [ "$d" = 700 ] && pass "/var/lib/multistream-hub 700" || alert "/var/lib/multistream-hub com permissão $d"

echo "TLS"
if openssl x509 -checkend $((30*86400)) -noout -in "$TLS/server.crt" >/dev/null 2>&1; then
  pass "certificado válido até $(openssl x509 -in "$TLS/server.crt" -noout -enddate | cut -d= -f2)"
else fail "certificado do painel vence em menos de 30 dias (msh-tls renew)"; fi
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1/ 2>/dev/null)"
[ "$code" = 301 ] && pass "HTTP redireciona para HTTPS" || alert "HTTP respondeu $code (esperado 301; acesso local pode estar fora da allowlist)"

echo "Rede"
if ufw status 2>/dev/null | grep -q "Status: active"; then pass "firewall (UFW) ativo"; else fail "firewall (UFW) inativo"; fi
unexpected="$(ss -ltnH 2>/dev/null | awk '{print $4}' | grep -vE '^(127\.0\.0\.1|\[::1\]|127\.0\.0\.53%lo):' | grep -vE ':(22|80|443|1935|'"${SSH_PORT:-22}"')$' | sort -u | tr '\n' ' ')"
[ -z "$unexpected" ] && pass "só as portas esperadas abertas para fora (SSH, 80, 443, 1935)" || alert "portas abertas para fora além do esperado: $unexpected"
if fail2ban-client status msh-panel >/dev/null 2>&1; then pass "fail2ban protegendo o login do painel"; else alert "jail msh-panel do fail2ban inativa"; fi

echo "SSH"
if command -v sshd >/dev/null; then
  cfg="$(sshd -T 2>/dev/null)"
  echo "$cfg" | grep -qi '^passwordauthentication no' && pass "SSH sem senha (só chave)" || alert "SSH aceita senha: prefira só chave (PasswordAuthentication no)"
  echo "$cfg" | grep -qiE '^permitrootlogin (no|prohibit-password|without-password)' && pass "root não entra por SSH com senha" || alert "PermitRootLogin permite senha"
fi

echo "Atualizações"
if grep -qs 'Unattended-Upgrade "1"' /etc/apt/apt.conf.d/20auto-upgrades; then pass "atualizações automáticas de segurança ativas"; else alert "atualizações automáticas desativadas"; fi
n="$(apt-get -s upgrade 2>/dev/null | grep -c '^Inst .*security' || true)"
[ "${n:-0}" = 0 ] && pass "nenhuma atualização de segurança pendente" || alert "$n atualização(ões) de segurança pendente(s)"
[ -f /var/run/reboot-required ] && alert "o sistema pede reinicialização (fora de live)" || pass "sem reinicialização pendente"

echo "Painel"
users="$(node /opt/multistream-hub/current/apps/api/dist/cli.js user list 2>/dev/null | grep -c . || true)"
set -a; . "$ENV"; set +a
if node /opt/multistream-hub/current/apps/api/dist/cli.js user list 2>/dev/null | grep -q "Nenhum usuário"; then fail "nenhum usuário do painel: sudo msh user add NOME --role admin"; else pass "$users usuário(s) do painel"; fi
if node /opt/multistream-hub/current/apps/api/dist/cli.js audit verify >/dev/null 2>&1; then pass "auditoria íntegra"; else fail "auditoria com cadeia quebrada (msh audit verify)"; fi

echo "Backup"
last="$(cat /var/backups/multistream-hub/last_ok 2>/dev/null || true)"
if [ -z "$last" ]; then alert "nenhum backup ainda (sudo msh backup)"
elif [ $(( $(date +%s) - $(date -d "$last" +%s) )) -lt $((36*3600)) ]; then pass "último backup: $last"
else fail "último backup há mais de 36 h ($last)"; fi
systemctl is-enabled --quiet msh-backup.timer 2>/dev/null && pass "backup diário agendado" || alert "msh-backup.timer desativado"

df_pct="$(df --output=pcent / | tail -1 | tr -dc 0-9)"
[ "${df_pct:-0}" -lt 85 ] && pass "disco com ${df_pct}% de uso" || alert "disco com ${df_pct}% de uso"

echo
echo "Resumo: $ok ok, $warn alerta(s), $bad falha(s)."
[ "$bad" = 0 ]
