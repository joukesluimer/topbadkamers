#!/bin/sh
# Fotorealistische inspiratierenders met Blender Cycles (ronde 6).
# 1) scène uit three.js exporteren als .glb + .json (headless Chrome, b8-server.py moet draaien met B8_OUT=<map>)
# 2) renderen in Blender Cycles op de CPU (renders/b9-cycles.py) en webp op 400/800/1600 maken
#
# Gebruik (vanuit de projectmap):
#   B8_OUT=/tmp/b9 python3 renders/b8-server.py 8851 &
#   sh renders/b9-render.sh /tmp/b9 luxe:1 luxe:2 ...        (stijl:view; SAMPLES=128, THREADS=3)
#   cp /tmp/b9/*.webp fotos/renders/
MAP=$1; shift
BLENDER="/Applications/Blender 4.5.app/Contents/MacOS/Blender"   # de Intel-versie
for PV in "$@"; do
  P=${PV%:*}; V=${PV#*:}; BASE=b4-$P-badkamer-$V
  if [ ! -f "$MAP/$BASE.glb" ]; then
    B8_LOG=$MAP/b8.log sh renders/b8-render.sh b4-$P-badkamer $V "gltf" | tail -1 | cut -c1-80
  fi
  echo "start $BASE $(date +%H:%M)"
  "$BLENDER" -b --factory-startup -t ${THREADS:-3} --python renders/b9-cycles.py -- \
    "$MAP/$BASE.glb" "$MAP/$BASE.json" "$MAP" --samples ${SAMPLES:-128} > "$MAP/$BASE.blender.log" 2>&1
  grep "WEBP\|KLAAR\|Error" "$MAP/$BASE.blender.log" | sed 's|.*/||'
done
echo ALLES-KLAAR
