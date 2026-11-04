#!/usr/bin/env bash
# Backup e restauração do MultiStream Hub (root). Chamado por "msh backup ..." e "msh restore ...".
#   msh backup [agora]              gera o backup cifrado (banco, api.env, TLS, mediamtx.yml) e envia às cópias remotas
#   msh backup lista                backups locais
#   msh backup config               mostra a configuração (sem a senha)
#   msh backup senha                mostra a senha dos backups (guarde FORA do servidor)
#   msh backup remoto add DESTINO   acrescenta uma cópia: "remote:caminho" do rclone ou uma pasta montada (NFS/SMB)
#   msh backup remoto rm DESTINO | msh backup remoto testar
#   msh restore ARQUIVO [--sim]     restaura (pede confirmação; nunca durante live)
# shellcheck disable=SC1090
set -euo pipefail
umask 077
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
CONF=/etc/multistream-hub/backup.conf
ENV_FILE=/etc/multistream-hub/api.env
LIVE_LOCK="${LIVE_LOCK:-/run/multistream-hub/live.lock}"
CLI=/opt/multistream-hub/current/apps/api/dist/cli.js

if [ ! -f "$CONF" ]; then
  cat > "$CONF" <<CFG
# Configuração dos backups (gerada automaticamente). Guarde a senha FORA do servidor: sem ela o backup não abre.
BACKUP_DIR=/var/backups/multistream-hub
BACKUP_KEEP=14
BACKUP_PASSPHRASE=$(openssl rand -base64 32 | tr -d '\n')
# Cópias extras, separadas por espaço: "remote:caminho" do rclone (OneDrive, S3, SMB, SFTP, Google Drive...)
# ou pastas montadas (NFS/SMB), começando com /.
BACKUP_COPIES=""
CFG
  chmod 600 "$CONF"
fi
. "$CONF"
export BACKUP_PASSPHRASE
install -d -m 700 "$BACKUP_DIR"

# Estado do último backup para o aviso de segurança do painel (a API lê; não contém segredos).
STATUS_FILE=/var/lib/multistream-hub/backup.status
write_status() { # <lastOk ISO|""> <copyFailed true|false> <erro|"">
  local prev=""; [ -f "$STATUS_FILE" ] && prev="$(sed -n 's/.*"lastOk":"\([^"]*\)".*/\1/p' "$STATUS_FILE")"
  printf '{"lastOk":"%s","copyFailed":%s,"lastError":"%s"}\n' "${1:-$prev}" "$2" "$3" > "$STATUS_FILE.tmp" 2>/dev/null || return 0
  chown multistream:multistream "$STATUS_FILE.tmp" 2>/dev/null || true; chmod 600 "$STATUS_FILE.tmp"; mv "$STATUS_FILE.tmp" "$STATUS_FILE"
}
set_copies() { grep -v '^BACKUP_COPIES=' "$CONF" > "$CONF.new"; printf 'BACKUP_COPIES="%s"\n' "$1" >> "$CONF.new"; mv "$CONF.new" "$CONF"; chmod 600 "$CONF"; }
note() { [ -f "$CLI" ] || return 0; ( set -a; . "$ENV_FILE"; set +a; node "$CLI" audit-note "$1" >/dev/null 2>&1 ) || true; }
db_url() { grep '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-; }
db_name() { db_url | sed -E 's#.*/([^/?]+)(\?.*)?$#\1#'; }
mac() { openssl dgst -sha256 -hmac "$BACKUP_PASSPHRASE" -r "$1" | cut -d' ' -f1; }

copy_out() {
  local f="$1" dst
  for dst in $BACKUP_COPIES; do
    if [[ "$dst" == /* ]]; then
      if mountpoint -q "$dst" 2>/dev/null || [ -d "$dst" ]; then
        install -d -m 700 "$dst" && cp "$f" "$f.mac" "$dst/" && find "$dst" -maxdepth 1 -name 'msh-*.tar.enc*' -mtime +"$BACKUP_KEEP" -delete
        echo "    cópia: $dst"
      else echo "    FALHA: pasta $dst indisponível (montada?)" >&2; return 1; fi
    else
      command -v rclone >/dev/null || { echo "    FALHA: rclone não instalado (apt install rclone)" >&2; return 1; }
      rclone copy --no-traverse "$f" "$dst" && rclone copy --no-traverse "$f.mac" "$dst" \
        && rclone delete --min-age "${BACKUP_KEEP}d" --include 'msh-*.tar.enc*' "$dst" >/dev/null 2>&1 || true
      rclone lsf "$dst" --include "$(basename "$f")" | grep -q . || { echo "    FALHA: envio para $dst" >&2; return 1; }
      echo "    cópia: $dst"
    fi
  done
}

do_backup() {
  local ts work out rel
  ts="$(date +%Y%m%d-%H%M%S)"; work="$(mktemp -d)"; out="$BACKUP_DIR/msh-$ts.tar.enc"
  trap 'rm -rf "$work"' RETURN
  rel="$(basename "$(readlink -f /opt/multistream-hub/current 2>/dev/null || echo desconhecida)")"
  mkdir -p "$work/b/etc" "$work/b/tls"
  runuser -u postgres -- pg_dump -Fc -d "$(db_name)" > "$work/b/db.dump"
  cp -p "$ENV_FILE" "$work/b/etc/api.env"
  cp -p /etc/multistream-hub/mediamtx.yml "$work/b/etc/" 2>/dev/null || true
  cp -a /etc/multistream-hub/tls/. "$work/b/tls/" 2>/dev/null || true
  printf '{"version":1,"created":"%s","host":"%s","release":"%s"}\n' "$(date -Iseconds)" "$(hostname)" "$rel" > "$work/b/manifest.json"
  tar -C "$work/b" -cf - . | nice -n 10 openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$out"
  mac "$out" > "$out.mac"
  find "$BACKUP_DIR" -maxdepth 1 -name 'msh-*.tar.enc*' -mtime +"$BACKUP_KEEP" -delete
  date -Iseconds > "$BACKUP_DIR/last_ok"
  echo "Backup criado: $out ($(du -h "$out" | cut -f1))"
  if [ -n "${BACKUP_COPIES// /}" ]; then
    copy_out "$out" || { write_status "$(cat "$BACKUP_DIR/last_ok")" true ""; note backup.copy_failed; echo "O backup local foi criado, mas alguma cópia falhou." >&2; return 2; }
  fi
  write_status "$(cat "$BACKUP_DIR/last_ok")" false ""
  note backup.ok
}

do_restore() {
  local f="${1:?informe o arquivo}" sim="${2:-}" work cur
  [ -f "$f" ] || { echo "arquivo não encontrado: $f" >&2; exit 1; }
  if [ -e "$LIVE_LOCK" ]; then echo "Há live ou teste em andamento: restaure depois." >&2; exit 3; fi
  [ -f "$f.mac" ] || { echo "falta $f.mac (assinatura do backup)" >&2; exit 1; }
  if [ "$(mac "$f")" != "$(cat "$f.mac")" ]; then echo "ERRO: o backup foi alterado ou a senha não confere. Nada foi restaurado." >&2; exit 1; fi
  work="$(mktemp -d)"; trap 'rm -rf "$work"' RETURN
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$f" | tar -C "$work" -xf -
  echo "Backup de $(python3 -c 'import json,sys;m=json.load(open(sys.argv[1]));print(m["created"], "| servidor", m["host"], "| release", m["release"])' "$work/manifest.json")"
  if [ "$sim" = "--sim" ]; then echo "Simulação: backup íntegro e legível; nada foi alterado."; return 0; fi
  if [ -t 0 ]; then
    read -r -p "Isto SUBSTITUI destinos, usuários, histórico, auditoria, api.env e certificados. Digite RESTAURAR: " ans
    [ "$ans" = RESTAURAR ] || { echo "Cancelado."; return 1; }
  elif [ "${MSH_RESTORE_CONFIRM:-}" != RESTAURAR ]; then echo "Sem terminal: defina MSH_RESTORE_CONFIRM=RESTAURAR" >&2; return 1; fi
  cur="$BACKUP_DIR/pre-restore-$(date +%Y%m%d-%H%M%S)"; install -d -m 700 "$cur"
  cp -p "$ENV_FILE" "$cur/"; cp -a /etc/multistream-hub/tls "$cur/" 2>/dev/null || true
  systemctl stop msh-api.service
  # O banco deste servidor tem senha própria: mantém o DATABASE_URL atual (importa num servidor reinstalado)
  cur_db="$(grep '^DATABASE_URL=' "$ENV_FILE")"
  install -m 640 -o root -g multistream "$work/etc/api.env" "$ENV_FILE"
  sed -i "s#^DATABASE_URL=.*#${cur_db//#/\\#}#" "$ENV_FILE"
  [ -f "$work/etc/mediamtx.yml" ] && install -m 640 -o root -g multistream "$work/etc/mediamtx.yml" /etc/multistream-hub/mediamtx.yml
  if [ -d "$work/tls" ] && [ -n "$(ls -A "$work/tls")" ]; then cp -a "$work/tls/." /etc/multistream-hub/tls/; fi
  chmod 644 "$work/db.dump"; chmod 755 "$work"
  runuser -u postgres -- pg_restore --clean --if-exists --no-owner --role="$(db_url | sed -E 's#^[a-z]+://([^:@]+).*#\1#')" -d "$(db_name)" "$work/db.dump"
  systemctl start msh-api.service
  /usr/local/sbin/msh-tls renew >/dev/null 2>&1 || true   # IP/nome diferentes: reemite o certificado do painel
  systemctl reload nginx 2>/dev/null || true
  for _ in $(seq 40); do curl -sf --max-time 1 http://127.0.0.1:4000/health >/dev/null && break; sleep 0.5; done
  curl -sf --max-time 2 http://127.0.0.1:4000/health >/dev/null || { echo "ERRO: a API não voltou; os arquivos anteriores estão em $cur" >&2; return 1; }
  note backup.restored
  echo "Restaurado. Os arquivos substituídos estão em $cur. Confira: sudo msh status && sudo msh audit verify"
}

case "${1:-agora}" in
  agora|now) trap 'write_status "" false "falhou"' ERR; do_backup ;;
  lista) ls -lh "$BACKUP_DIR"/msh-*.tar.enc 2>/dev/null || echo "Nenhum backup ainda."; [ -f "$BACKUP_DIR/last_ok" ] && echo "Último backup bem-sucedido: $(cat "$BACKUP_DIR/last_ok")" ;;
  config) grep -v '^BACKUP_PASSPHRASE=' "$CONF" ;;
  senha) echo "Senha dos backups (guarde num gerenciador de senhas, FORA deste servidor):"; echo "$BACKUP_PASSPHRASE" ;;
  remoto)
    case "${2:-}" in
      add) d="${3:?informe o destino}"
           [[ "$d" =~ ^[A-Za-z0-9_./:@+-]+$ ]] || { echo "destino inválido (sem espaços ou aspas)" >&2; exit 2; }
           set_copies "${BACKUP_COPIES:+$BACKUP_COPIES }$d"; echo "Cópia adicionada: $d (teste: msh backup remoto testar)";;
      rm) d="${3:?informe o destino}"; set_copies "$(tr ' ' '\n' <<< "$BACKUP_COPIES" | grep -vxF "$d" | paste -sd' ' -)"; echo "Cópia removida.";;
      testar) t="$(mktemp)"; echo teste > "$t"; mv "$t" "$BACKUP_DIR/msh-teste.tar.enc"; mac "$BACKUP_DIR/msh-teste.tar.enc" > "$BACKUP_DIR/msh-teste.tar.enc.mac"
              if copy_out "$BACKUP_DIR/msh-teste.tar.enc"; then echo "Cópias funcionando."; else echo "Alguma cópia falhou." >&2; fi
              rm -f "$BACKUP_DIR"/msh-teste.tar.enc*;;
      *) echo "uso: msh backup remoto add|rm DESTINO | testar" >&2; exit 2;;
    esac ;;
  restore) shift; do_restore "$@" ;;
  *) echo "uso: msh backup [agora|lista|config|senha|remoto ...] | msh restore ARQUIVO [--sim]" >&2; exit 2 ;;
esac
