"""Path-tracer-pijplijn voor één scène, van three.js tot webp.

    python3 renders/pt/run.py bd-home [--spp 512] [--stap export,render,develop,encode]
                              [--w 1600 --h 1067] [--dev "--key 0.36 --ev 0.2"] [--proef]

Stappen:
  export   headless Chrome opent renders/<naam>.html?pt=1 en schrijft de scène naar PT_OUT
  render   renders/pt/pt rendert <naam>.pfm (plus hulpbuffers voor de denoiser)
  develop  denoise en camera-nabewerking naar <naam>.bmp
  encode   headless Chrome maakt <naam>-{1600,800,400}.webp in fotos/renders/
           (met --proef in PT_OUT/proef/ in plaats van fotos/renders/)

Omgeving:
  PT_OUT    werkmap (standaard renders/pt/out, niet in git)
  PT_THREE  map met een lokale three.js (build/ en examples/jsm/), zie README.md
Ontwikkelopties per scène staan in DEV hieronder.
"""
import argparse
import os
import shlex
import socket
import subprocess
import sys
import time

HIER = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HIER))
OUT = os.environ.get("PT_OUT") or os.path.join(HIER, "out")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SDK = "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"
# Intel-build van Blender 4.5 LTS (de arm64-versie in /Applications/Blender.app werkt hier niet)
BLENDER = os.environ.get("PT_BLENDER", "/Applications/Blender 4.5.app/Contents/MacOS/Blender")

# vaste ontwikkelinstellingen per scène (belichting, witbalans, look)
DEV = {"bd-tegelwerk-badkamer": "--wb 1.06,1.0,0.9", "bd-badkamer-installeren": "--wb 1.06,1.0,0.9", "bd-badkamer-onderhoud": "--wb 1.06,1.0,0.9", "bd-inloopdouche-plaatsen": "--ev 0.35 --wb 1.04,1.0,0.94"}  # aanvullend op --dev "--key 0.42 --power 1.25"


def vrije_poort():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def bouw():
    exe = os.path.join(OUT, "pt")
    src = os.path.join(HIER, "pt.cpp")
    if os.path.exists(exe) and os.path.getmtime(exe) > os.path.getmtime(src):
        return exe
    cmd = ["clang++", "-O3", "-std=c++17", "-march=native", "-o", exe, src]
    if os.path.isdir(SDK + "/usr/include/c++/v1"):
        cmd[1:1] = ["-nostdinc++", "-isystem", SDK + "/usr/include/c++/v1"]
    subprocess.check_call(cmd)
    return exe


def chrome(url, budget=600000):
    prof = os.path.join(OUT, f"chrome-profiel-{os.getpid()}")
    r = subprocess.run([CHROME, "--headless=new", f"--user-data-dir={prof}", "--use-angle=swiftshader",
                        "--enable-unsafe-swiftshader", f"--virtual-time-budget={budget}", "--dump-dom", url],
                       capture_output=True, text=True, timeout=1800)
    t = r.stdout.split("<title>")[-1].split("</title>")[0] if "<title>" in r.stdout else "?"
    return t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("naam")
    ap.add_argument("--spp", type=int, default=128)
    ap.add_argument("--w", type=int, default=1600)
    ap.add_argument("--h", type=int, default=1067)
    ap.add_argument("--stap", default="export,render,develop,encode")
    ap.add_argument("--dev", default="")
    ap.add_argument("--render", default="", help="extra opties voor pt render")
    ap.add_argument("--proef", action="store_true")
    ap.add_argument("--engine", default="cycles", choices=["cycles", "pt"],
                    help="cycles: Blender Cycles met OIDN (standaard); pt: de eigen path tracer")
    ap.add_argument("--threads", type=int, default=3)
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    stappen = a.stap.split(",")
    poort = vrije_poort()
    env = dict(os.environ, PT_OUT=OUT)
    if a.proef:
        env["PT_SAVE"] = os.path.join(OUT, "proef")
    srv = subprocess.Popen([sys.executable, os.path.join(ROOT, "renders", "pt-server.py"), str(poort)], env=env)
    time.sleep(0.8)
    try:
        t0 = time.time()
        if "export" in stappen:
            if not env.get("PT_THREE"):
                sys.exit("PT_THREE is niet gezet (zie renders/pt/README.md)")
            t = chrome(f"http://127.0.0.1:{poort}/renders/{a.naam}.html?pt=1")
            print(f"export: {t} ({time.time() - t0:.0f}s)", flush=True)
        exe = bouw()
        pfm = os.path.join(OUT, a.naam + ".pfm")
        if "render" in stappen and a.engine == "cycles":
            subprocess.check_call([BLENDER, "-b", "--factory-startup", "-t", str(a.threads), "--python",
                                   os.path.join(HIER, "cycles.py"), "--", os.path.join(OUT, a.naam + ".scene"), pfm,
                                   str(a.spp), str(a.w), str(a.h)], stdout=subprocess.DEVNULL)
        elif "render" in stappen:
            subprocess.check_call([exe, "render", os.path.join(OUT, a.naam + ".scene"), pfm, "--spp", str(a.spp),
                                   "--w", str(a.w), "--h", str(a.h), "--pass", "16"] + shlex.split(a.render))
        if "develop" in stappen:
            opts = shlex.split(DEV.get(a.naam, "")) + shlex.split(a.dev)
            if a.engine == "cycles":
                opts = ["--denoise", "0"] + opts  # Cycles heeft al met OIDN gedenoised
            subprocess.check_call([exe, "develop", pfm, os.path.join(OUT, a.naam + ".bmp")] + opts)
        if "encode" in stappen:
            t = chrome(f"http://127.0.0.1:{poort}/renders/pt-encode.html?name={a.naam}", budget=60000)
            print(f"encode: {t}", flush=True)
        print(f"klaar in {time.time() - t0:.0f}s")
    finally:
        srv.terminate()


if __name__ == "__main__":
    main()
