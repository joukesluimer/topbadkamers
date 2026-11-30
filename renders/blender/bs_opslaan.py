"""Schrijft de WebP's opnieuw uit een bewaarde ruwe render, zonder opnieuw te renderen.

    "/Applications/Blender 4.5.app/Contents/MacOS/Blender" -b --factory-startup \\
        --python renders/blender/bs_opslaan.py -- <scène> <raw.png>
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = [a for a in sys.argv]
import bs_lib as L  # noqa: E402

name, raw = sys.argv[sys.argv.index("--") + 1:][:2]
os.environ["BS_ALLEEN_INFO"] = "1"
import bs_stijlen as S  # noqa: E402  (bouwt niets bij BS_ALLEEN_INFO)

L.reset()
info = S.SCENES[name]()
arr = L.postprocess(L.load_png(raw), seed=len(name), **info.get("post", {}))
sizes = info.get("sizes", [(1600, 1067, 260_000), (800, 533, 90_000), (400, 267, 30_000)])
for r in L.save_webps(arr, info["base"], sizes):
    print("OPGESLAGEN", *r, flush=True)
