#!/usr/bin/env bash
# Teste ponta a ponta com MediaMTX e FFmpeg reais (sem root).
# Baixa o MediaMTX fixado (com checksum) para .cache/ e roda apps/api/dist/e2e.test.js.
# Pré-requisitos: ffmpeg com libx264 instalado; `npm ci` já executado.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
V="${MEDIAMTX_VERSION:-v1.21.3}"
case "$(uname -m)" in x86_64) ARCH=amd64 ;; aarch64) ARCH=arm64 ;; *) echo "arquitetura não suportada" >&2; exit 1 ;; esac
DIR=".cache/mediamtx-$V"
if [ ! -x "$DIR/mediamtx" ]; then
  mkdir -p "$DIR"
  F="mediamtx_${V}_linux_${ARCH}.tar.gz"
  BASE="https://github.com/bluenviron/mediamtx/releases/download/$V"
  curl -fsSL -o "$DIR/$F" "$BASE/$F"
  curl -fsSL -o "$DIR/checksums.sha256" "$BASE/checksums.sha256"
  ( cd "$DIR" && awk -v f="$F" '{n=$2; sub(/^\*/,"",n); if (n==f) print}' checksums.sha256 | sha256sum -c - )
  tar -xzf "$DIR/$F" -C "$DIR" mediamtx
fi
command -v ffmpeg >/dev/null || { echo "ffmpeg não encontrado" >&2; exit 1; }
npm -w apps/api run build
MEDIAMTX_BIN="$PWD/$DIR/mediamtx" node --test --test-concurrency=1 apps/api/dist/e2e.test.js apps/api/dist/e2e-chaos.test.js   # E2E_DATABASE_URL opcional (ver test-pg.sh)
