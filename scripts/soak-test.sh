#!/usr/bin/env bash
# Teste de resistência: uma live sintética longa com N destinos (copy) e, opcionalmente, M recodificando.
# Mede a cada 30 s a memória da API, os processos FFmpeg, o CPU por processo e o estado de cada destino.
# Uso: DESTS=20 TRANSCODE=0 MINUTES=30 bash scripts/soak-test.sh   (precisa de ffmpeg e do MediaMTX em .cache/)
# Saída: $OUT/samples.csv e $OUT/summary.json (OUT padrão: /tmp/msh-soak).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
DESTS="${DESTS:-20}"; TRANSCODE="${TRANSCODE:-0}"; MINUTES="${MINUTES:-30}"; OUT="${OUT:-/tmp/msh-soak}"
MTX="${MEDIAMTX_BIN:-$(find .cache -maxdepth 2 -name mediamtx -type f 2>/dev/null | head -1)}"
[ -x "$MTX" ] || { echo "MediaMTX não encontrado (rode scripts/test-e2e.sh uma vez)" >&2; exit 1; }
rm -rf "$OUT"; mkdir -p "$OUT"
P_HUB=31935; P_HUBAPI=39997; P_API=34000; P_AUTH=34001; P_PLAT=32935; P_PLATAPI=39998
TOKEN="$(printf 's%.0s' {1..48})"
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT

sed -e "s#rtmpAddress: :1935#rtmpAddress: 127.0.0.1:$P_HUB#; s#apiAddress: 127.0.0.1:9997#apiAddress: 127.0.0.1:$P_HUBAPI#; s#127.0.0.1:4001/#127.0.0.1:$P_AUTH/#" \
  deploy/mediamtx/mediamtx.yml > "$OUT/hub.yml"
printf 'logLevel: warn\nrtmpAddress: 127.0.0.1:%s\napi: true\napiAddress: 127.0.0.1:%s\nrtsp: false\nhls: false\nwebrtc: false\nsrt: false\nmoq: false\npaths:\n  all_others:\n' "$P_PLAT" "$P_PLATAPI" > "$OUT/plat.yml"
"$MTX" "$OUT/plat.yml" > "$OUT/plat.log" 2>&1 & PIDS+=($!)
( cd apps/api && PORT=$P_API MEDIAMTX_AUTH_PORT=$P_AUTH ADMIN_API_TOKEN=$TOKEN STREAM_KEY_ENCRYPTION_KEY="$(printf 'ab%.0s' {1..32})" \
  ENGINE_DATA_DIR="$OUT/data" LIVE_LOCK_PATH="$OUT/live.lock" MEDIAMTX_API_URL="http://127.0.0.1:$P_HUBAPI" \
  MEDIAMTX_RTMP_URL="rtmp://127.0.0.1:$P_HUB" DATABASE_URL="${DATABASE_URL:-}" MSH_SILENT=1 HEALTH_INTERVAL_SECONDS=100000 \
  exec node dist/server.js ) > "$OUT/api.log" 2>&1 & API_PID=$!; PIDS+=("$API_PID")
"$MTX" "$OUT/hub.yml" > "$OUT/hub.log" 2>&1 & PIDS+=($!)
c() { curl -s -X "$1" "http://127.0.0.1:$P_API$2" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' ${3:+-d "$3"}; }
for _ in $(seq 50); do curl -sf "http://127.0.0.1:$P_API/health" >/dev/null && break; sleep 0.2; done
KEY="$(c POST /engine/ingest/rotate | python3 -c 'import sys,json;print(json.load(sys.stdin)["key"])')"
for i in $(seq 1 "$DESTS"); do c POST /engine/destinations "{\"name\":\"c$i\",\"url\":\"rtmp://127.0.0.1:$P_PLAT/c$i\",\"streamKey\":\"k$i\",\"mode\":\"copy\"}" >/dev/null; done
for i in $(seq 1 "$TRANSCODE"); do c POST /engine/destinations "{\"name\":\"t$i\",\"url\":\"rtmp://127.0.0.1:$P_PLAT/t$i\",\"streamKey\":\"k$i\",\"mode\":\"transcode\",\"videoBitrateKbps\":2500}" >/dev/null; done
ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine=frequency=440 \
  -c:v libx264 -preset ultrafast -tune zerolatency -b:v 2500k -g 60 -c:a aac -b:a 128k -f flv \
  "rtmp://127.0.0.1:$P_HUB/live?user=obs&pass=$KEY" > "$OUT/obs.log" 2>&1 & OBS_PID=$!; PIDS+=("$OBS_PID")
c POST /engine/arm >/dev/null
echo "t_s,api_rss_mb,ffmpeg_procs,running,restarts_total,ffmpeg_cpu_pct_avg,api_cpu_pct,platform_ready" > "$OUT/samples.csv"
T0=$(date +%s); END=$((T0 + MINUTES * 60))
prev_api_ticks=""; prev_t=""
while [ "$(date +%s)" -lt "$END" ]; do
  sleep 30
  now=$(date +%s)
  rss=$(awk '/VmRSS/ {printf "%.1f", $2/1024}' "/proc/$API_PID/status")
  st="$(c GET /engine/status)"
  read -r running restarts <<< "$(python3 -c 'import sys,json;d=json.load(sys.stdin)["destinations"];print(sum(1 for x in d if x["worker"] and x["worker"]["state"]=="running"), sum(x["worker"]["restarts"] for x in d if x["worker"]))' <<< "$st")"
  pids=$(pgrep -P "$API_PID" -f "ffmpeg" | paste -sd, - || true)
  nproc_ff=$(tr ',' '\n' <<< "$pids" | grep -c . || true)
  cpu=0; [ -n "$pids" ] && cpu=$(ps -o %cpu= -p "$pids" 2>/dev/null | awk '{s+=$1;n++} END {if(n) printf "%.2f", s/n; else print 0}')
  ticks=$(awk '{print $14+$15}' "/proc/$API_PID/stat")
  apicpu=0; [ -n "$prev_api_ticks" ] && apicpu=$(awk -v a="$ticks" -v b="$prev_api_ticks" -v t="$((now-prev_t))" 'BEGIN{printf "%.2f", (a-b)/100/t*100}')
  prev_api_ticks=$ticks; prev_t=$now
  ready=$(curl -s "http://127.0.0.1:$P_PLATAPI/v3/paths/list" | python3 -c 'import sys,json;print(sum(1 for p in json.load(sys.stdin)["items"] if p["ready"]))')
  echo "$((now-T0)),$rss,$nproc_ff,$running,$restarts,$cpu,$apicpu,$ready" | tee -a "$OUT/samples.csv"
done
c POST /engine/disarm >/dev/null; sleep 3
left=$(pgrep -P "$API_PID" -f ffmpeg | wc -l || true)
kill "$OBS_PID" 2>/dev/null || true
python3 - "$OUT" "$DESTS" "$TRANSCODE" "$MINUTES" "$left" <<'PY'
import csv, json, sys
out, dests, tr, mins, left = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
rows = list(csv.DictReader(open(f"{out}/samples.csv")))
rss = [float(r["api_rss_mb"]) for r in rows]
half = len(rss) // 2 or 1
s = {
  "destinos": dests + tr, "copy": dests, "transcode": tr, "minutos": mins, "amostras": len(rows),
  "api_rss_mb": {"inicio": rss[0], "fim": rss[-1], "max": max(rss), "media_1a_metade": round(sum(rss[:half])/half, 1), "media_2a_metade": round(sum(rss[half:])/max(1, len(rss)-half), 1)},
  "destinos_no_ar_min": min(int(r["running"]) for r in rows), "plataforma_recebendo_min": min(int(r["platform_ready"]) for r in rows),
  "reinicios_total": int(rows[-1]["restarts_total"]), "cpu_por_ffmpeg_pct_media": round(sum(float(r["ffmpeg_cpu_pct_avg"]) for r in rows)/len(rows), 2),
  "cpu_api_pct_media": round(sum(float(r["api_cpu_pct"]) for r in rows[1:])/max(1, len(rows)-1), 2),
  "ffmpeg_restantes_apos_desarmar": left,
}
json.dump(s, open(f"{out}/summary.json", "w"), indent=1, ensure_ascii=False)
print(json.dumps(s, ensure_ascii=False))
PY
