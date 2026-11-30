#!/bin/bash
# Rendert één voor/na-beeld met path tracing op de echte GPU (headless Chrome, Metal, AMD-kaart).
# Gebruik: renders/b5-render.sh <scene> <voor|na> [extra query, bijv. "w=800&spp=40&preview=1"]
# Vereist: python3 renders/b5-server.py <poort> draait (B5_PORT, standaard 8873; B5_OUT/B5_LOG optioneel).
# Duur op 1600 px: ongeveer 3 s per monster, dus 15-20 minuten per beeld.
# Waakhond: komt er 3 minuten geen voortgang in het log, dan wordt Chrome herstart (maximaal 3 keer).
SCENE=$1; V=$2; EXTRA=${3:-}
PORT=${B5_PORT:-8873}
CH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
LOG=${B5_LOG:-$(dirname "$0")/b5.log}
URL="http://127.0.0.1:$PORT/renders/b5-$SCENE.html?v=$V&auto=1&$EXTRA"
telling() { grep -c "b5-$SCENE-$V export" "$LOG" 2>/dev/null || true; }
for poging in 1 2 3; do
  PROF=$(mktemp -d)
  N0=$(telling)
  "$CH" --headless=new --use-angle=metal --ignore-gpu-blocklist --force_high_performance_gpu \
    --remote-debugging-port=0 --user-data-dir="$PROF" "$URL" >/dev/null 2>&1 &
  PID=$!
  laatst=$(wc -l < "$LOG" 2>/dev/null || echo 0); stil=0; ok=0
  while kill -0 $PID 2>/dev/null; do
    sleep 5
    [ "$(telling)" -gt "${N0:-0}" ] && { ok=1; break; }
    nu=$(wc -l < "$LOG" 2>/dev/null || echo 0)
    if [ "$nu" = "$laatst" ]; then stil=$((stil + 5)); else stil=0; laatst=$nu; fi
    [ $stil -ge 180 ] && break
  done
  kill $PID 2>/dev/null; wait $PID 2>/dev/null; rm -rf "$PROF"
  if [ $ok = 1 ]; then grep "b5-$SCENE-$V export" "$LOG" | tail -1; exit 0; fi
  echo "poging $poging mislukt ($SCENE $V), opnieuw"
done
exit 1
