#!/usr/bin/env bash
# Instala a transcrição local (whisper.cpp + modelo em português) para o Corte IA. Uso: sudo msh ia instalar-whisper [tiny|base|small]
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
MODEL="${1:-base}"
case "$MODEL" in tiny|base|small) ;; *) echo "modelo: tiny, base ou small" >&2; exit 2 ;; esac
apt-get install -y git cmake g++ >/dev/null
SRC=/opt/whisper.cpp
if [ ! -d "$SRC/.git" ]; then git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$SRC"; else git -C "$SRC" pull --ff-only; fi
cmake -S "$SRC" -B "$SRC/build" -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$SRC/build" -j"$(nproc)" --config Release --target whisper-cli >/dev/null
install -m 755 "$SRC/build/bin/whisper-cli" /usr/local/bin/whisper-cli
install -d -m 750 -o multistream -g multistream /var/lib/multistream-hub/models
F="/var/lib/multistream-hub/models/ggml-$MODEL.bin"
curl -fL --retry 3 -o "$F.tmp" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin"
mv "$F.tmp" "$F"; chown multistream:multistream "$F"; chmod 640 "$F"
echo "Whisper instalado: programa /usr/local/bin/whisper-cli, modelo $F"
echo "No painel: Configurações > Agente de IA > Transcrição: Whisper local (modelo: $F)."
