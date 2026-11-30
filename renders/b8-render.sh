#!/bin/sh
# Rendert een b8-scène headless op de GPU (Metal) en wacht tot de export klaar is; bij een fout of
# vastloper (GPU-context weg) wordt tot 3 keer opnieuw gestart.
# Gebruik (vanuit de projectmap, met b8-server.py actief op poort $POORT):
#   sh renders/b8-render.sh <pagina zonder .html> <view> [extra queryparameters]
# Voorbeeld: sh renders/b8-render.sh b4-luxe-badkamer 1 "spp=64&preview"
PAGINA=$1; VIEW=$2; EXTRA=${3:-}
POORT=${POORT:-8851}
LOG=${B8_LOG:-renders/b8.log}
PROFIEL=${TMPDIR:-/tmp}/b8-chrome-$PAGINA-$VIEW
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
touch "$LOG"
for POGING in ${POGINGEN:-1 2 3}; do
  START=$(wc -l < "$LOG")
  "$CHROME" --headless=new --use-angle=metal --force_high_performance_gpu --user-data-dir="$PROFIEL" \
    --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows \
    --disable-gpu-watchdog --window-size=800,600 \
    "http://127.0.0.1:$POORT/renders/$PAGINA.html?auto=1&view=$VIEW&$EXTRA" >/dev/null 2>&1 &
  PID=$!
  N0=$(wc -l < "$LOG"); T0=$(date +%s)
  until tail -n +$((START + 1)) "$LOG" | grep -q "export \|FOUT"; do
    sleep 3
    N=$(wc -l < "$LOG")
    if [ "$N" != "$N0" ]; then N0=$N; T0=$(date +%s); fi
    if [ $(( $(date +%s) - T0 )) -gt 240 ]; then echo "FOUT geen voortgang (watchdog)" >> "$LOG"; fi
  done
  kill $PID 2>/dev/null; sleep 1; pkill -f "user-data-dir=$PROFIEL" 2>/dev/null; sleep 1
  if tail -n +$((START + 1)) "$LOG" | grep -q "export "; then
    tail -n +$((START + 1)) "$LOG" | grep "render klaar\|export " | cut -c1-400
    exit 0
  fi
  echo "poging $POGING mislukt: $(tail -n +$((START + 1)) "$LOG" | grep FOUT | head -1 | cut -c1-200)"
done
exit 1
