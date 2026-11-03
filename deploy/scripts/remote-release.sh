#!/usr/bin/env bash
# Executado no servidor pelo workflow (enviado via stdin do SSH) como usuário msh-deploy.
# Uso: bash -s -- <release> <sha256-do-tarball> [--force]
set -euo pipefail
umask 027

NAME="${1:?release}"; SHA="${2:?sha256}"; EXTRA="${3:-}"
ROOT=/opt/multistream-hub
TARBALL="$ROOT/incoming/$NAME.tar.gz"
DEST="$ROOT/releases/$NAME"

[[ "$NAME" =~ ^[0-9]{14}-[0-9a-f]{7,40}$ ]] || { echo "nome de release inválido" >&2; exit 1; }
[[ "$SHA" =~ ^[0-9a-f]{64}$ ]] || { echo "sha256 inválido" >&2; exit 1; }
[ -f "$TARBALL" ] || { echo "tarball ausente: $TARBALL" >&2; exit 1; }

echo "$SHA  $TARBALL" | sha256sum -c -

rm -rf "$DEST"; mkdir -p "$DEST"
tar -xzf "$TARBALL" -C "$DEST"
rm -f "$TARBALL"

( cd "$DEST" && npm ci --omit=dev --workspace=apps/api --ignore-scripts --no-audit --no-fund )

if [ "$EXTRA" = "--force" ]; then
  sudo -n /usr/local/sbin/msh-activate --force "$NAME"
else
  sudo -n /usr/local/sbin/msh-activate "$NAME"
fi
