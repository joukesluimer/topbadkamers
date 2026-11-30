# -*- coding: utf-8 -*-
"""Social ads voor Top Badkamers (Meta en Pinterest), ronde 6.

Maakt per concept en per formaat een HTML/CSS-template in _html/ en rendert die met
headless Chrome naar PNG. Schrijft ook per concept een teksten.md en het overzicht index.html.

    python3 ads/social/maak_ads.py            # alles opnieuw maken
    python3 ads/social/maak_ads.py --geen-png # alleen HTML, teksten en index

Niets hiervan gaat naar de site: build.py kopieert alleen fotos/ en vendor/, niet ads/.
Bedragen komen uit data.py en richtprijzen.py, dezelfde bron als de kostenpagina's.
"""
import html
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

HIER = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HIER))
sys.path.insert(0, ROOT)
sys.path.insert(0, HIER)

import merk_data  # noqa: E402
import richtprijzen  # noqa: E402
from data import DIENST_BY_SLUG, SITE  # noqa: E402
import patronen  # noqa: E402

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
RENDERS = "../../../fotos/renders/"   # vanuit _html/
HTML_DIR = os.path.join(HIER, "_html")


def euro(n):
    return "€" + f"{n:,.0f}".replace(",", ".")


# ---------------------------------------------------------------- prijzen (één bron met de site)
P_BADKAMER = DIENST_BY_SLUG["badkamer-renoveren"]["prijs_van"]          # 6.000
P_DOUCHE = DIENST_BY_SLUG["inloopdouche-plaatsen"]["prijs_van"]         # 1.500
P_TOILET = DIENST_BY_SLUG["toilet-renoveren"]["prijs_van"]              # 2.500
P_TEGEL_M2 = richtprijzen.RICHTPRIJZEN["tegelwerk"]["laag"]             # 25
P_KLEIN = 4500   # /kosten/kleine-badkamer/: "€4.500 tot €13.000 incl. btw" (badkamer_kosten)

# ---------------------------------------------------------------- formaten
# Elk formaat wordt ontworpen op 1080 px breed. Pinterest (1000x1500) wordt als 1080x1620
# opgemaakt en met CSS-zoom verkleind, zodat alle maten gelijk blijven.
FORMATEN = [
    {"key": "feed", "naam": "Feed 1:1", "w": 1080, "h": 1080, "uit": (1080, 1080), "boven": 0, "onder": 0},
    {"key": "4x5", "naam": "Feed 4:5", "w": 1080, "h": 1350, "uit": (1080, 1350), "boven": 0, "onder": 0},
    # Stories/reels: bovenste ~250 px en onderste ~340 px vrijhouden voor profielnaam, knoppen en bijschrift.
    {"key": "story", "naam": "Stories/Reels 9:16", "w": 1080, "h": 1920, "uit": (1080, 1920), "boven": 250, "onder": 340},
    {"key": "pinterest", "naam": "Pinterest 2:3", "w": 1080, "h": 1620, "uit": (1000, 1500), "boven": 0, "onder": 0},
]


def utm(pad, concept, bron="meta", content=None):
    medium = "paid_social"
    u = f"{SITE['url']}{pad}?utm_source={bron}&utm_medium={medium}&utm_campaign={concept}"
    if content:
        u += f"&utm_content={content}"
    return u


# ---------------------------------------------------------------- bouwstenen
def logo(wit=False, breedte=300):
    svg = merk_data.LOGO_WIT_SVG if wit else merk_data.LOGO_SVG
    return f'<div class="logo" style="width:{breedte}px">{svg}</div>'


def illustratie(pos="rb"):
    return f'<span class="illu illu-{pos}">Illustratie (3D-render)</span>'


def knop(tekst, licht=False):
    return f'<span class="knop{" knop-licht" if licht else ""}">{tekst}<span class="pijl">→</span></span>'


CSS = """
:root{--petrol:#0b4a56;--petrol-d:#08353e;--terra:#c4511f;--terra-d:#9c4019;--terra-l:#f2a07a;--zand:#f6f1ea;
--zand2:#efe9df;--ink:#0f2f36;--body:#3c5257;--groen:#2f7d5b;
--serif:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif;
--sans:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff}
body{width:WWWpx;height:HHHpx;overflow:hidden;font-family:var(--sans);color:var(--ink);zoom:ZZZ;
-webkit-font-smoothing:antialiased}
.ad{position:relative;width:WWWpx;height:HHHpx;overflow:hidden}
.logo svg{display:block;width:100%;height:auto}
.eyebrow{font-size:27px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--terra-d)}
.kop{font-family:var(--serif);font-weight:700;letter-spacing:-.015em;line-height:1.04;color:var(--ink);text-wrap:balance}
.sub{font-size:36px;line-height:1.36;color:var(--body);text-wrap:pretty}
.knop{display:inline-flex;align-items:center;gap:16px;background:var(--terra);color:#fff;font-weight:700;font-size:34px;
padding:24px 40px;border-radius:999px;box-shadow:0 10px 24px -10px rgba(156,64,25,.6);white-space:nowrap}
.knop-licht{background:#fff;color:var(--petrol-d);box-shadow:0 10px 30px -10px rgba(0,0,0,.45)}
.pijl{font-size:1.05em}
.illu{position:absolute;background:rgba(12,30,34,.66);color:#fff;font-size:21px;font-weight:600;letter-spacing:.06em;
padding:9px 16px;border-radius:999px;z-index:5}
.illu-rb{right:24px;bottom:24px}.illu-lb{left:24px;bottom:24px}.illu-rt{right:24px;top:24px}.illu-lt{left:24px;top:24px}
.voeg{position:absolute;inset:0;background-image:linear-gradient(rgba(11,74,86,.06) 2px,transparent 2px),
linear-gradient(90deg,rgba(11,74,86,.06) 2px,transparent 2px);background-size:135px 135px;pointer-events:none}
.dark .voeg{background-image:linear-gradient(rgba(255,255,255,.05) 2px,transparent 2px),
linear-gradient(90deg,rgba(255,255,255,.05) 2px,transparent 2px)}
.voet{display:flex;align-items:center;justify-content:space-between;gap:24px}
.klein{font-size:24px;color:var(--body);line-height:1.35}
.dark .klein{color:rgba(255,255,255,.78)}
"""


def pagina(fmt, inhoud, extra_css=""):
    zoom = fmt["uit"][0] / fmt["w"]
    css = (CSS.replace("WWW", str(fmt["w"])).replace("HHH", str(fmt["h"]))
           .replace("ZZZ", f"{zoom:.6f}"))
    return (f'<!doctype html><html lang="nl"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width={fmt["w"]}"><title>ad</title>'
            f'<style>{css}{extra_css}</style></head><body>{inhoud}</body></html>')


def vak(fmt, pad_x=72, pad_y=72):
    """Binnenrand: bij stories komen daar de veilige zones bij."""
    return pad_y + fmt["boven"], pad_x, pad_y + fmt["onder"]


# ================================================================ concept 1: offertechecker
OFFERTE_REGELS = [
    # (omschrijving, bedrag, ok?, toelichting)  Voorbeeld; banden uit richtprijzen.py.
    ("Sloopwerk en afvoer", 1400, False, "boven richtprijs"),
    ("Tegelwerk 18 m²", 810, True, "binnen richtprijs"),
    ("Leidingwerk", 2100, True, "binnen richtprijs"),
    ("Sanitair (levering)", 3850, True, "binnen richtprijs"),
]


def c_offerte(fmt):
    k = fmt["key"]
    top, px, bot = vak(fmt)
    n = 3 if k == "feed" else 4
    regels = ""
    for oms, bedrag, ok, toel in OFFERTE_REGELS[:n]:
        regels += (f'<div class="regel"><div class="oms">{oms}</div><div class="bedrag">{euro(bedrag)}</div>'
                   f'<div class="chip {"ok" if ok else "let"}"><b>{"✓" if ok else "!"}</b>{toel}</div></div>')
    kopmaat = {"feed": 92, "4x5": 88, "story": 112, "pinterest": 104}[k]
    css = f"""
.ad{{background:var(--zand);display:flex;flex-direction:column;padding:{top}px {px}px {bot}px}}
.kop{{font-size:{kopmaat}px;margin:22px 0 22px}}
.papier{{position:relative;background:#fff;border-radius:22px;padding:40px 44px 30px;margin:{ {"feed":30,"4x5":46,"story":56,"pinterest":56}[k]}px 6px 0;
box-shadow:0 2px 4px rgba(8,47,55,.05),0 30px 60px -22px rgba(8,47,55,.32);transform:rotate(-1.2deg)}}
.papier-kop{{display:flex;justify-content:space-between;align-items:baseline;border-bottom:3px solid var(--zand2);padding-bottom:18px;margin-bottom:8px}}
.papier-kop b{{font-family:var(--serif);font-size:40px}}
.papier-kop span{{font-size:22px;letter-spacing:.12em;text-transform:uppercase;color:#8a979a;font-weight:700}}
.regel{{display:grid;grid-template-columns:1fr auto;grid-template-areas:"o b" "c c";gap:8px 20px;padding:18px 0;border-bottom:2px dashed #e7e1d6}}
.regel:last-child{{border-bottom:0}}
.oms{{grid-area:o;font-size:33px;font-weight:600}}
.bedrag{{grid-area:b;font-size:33px;font-weight:700;font-variant-numeric:tabular-nums}}
.chip{{grid-area:c;justify-self:start;display:inline-flex;align-items:center;gap:10px;font-size:24px;font-weight:700;border-radius:999px;padding:6px 16px 6px 8px}}
.chip b{{display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:#fff;font-size:20px}}
.chip.ok{{background:#e5f2ea;color:#22573f}}.chip.ok b{{background:var(--groen)}}
.chip.let{{background:#fbe6db;color:var(--terra-d)}}.chip.let b{{background:var(--terra)}}
.voorbeeld{{position:absolute;top:-18px;right:34px;background:var(--petrol);color:#fff;font-size:20px;font-weight:700;letter-spacing:.1em;
text-transform:uppercase;padding:8px 16px;border-radius:999px}}
.voet{{margin-top:auto}}
"""
    if k == "feed":
        css += ".papier{padding:30px 40px 18px}.regel{padding:13px 0}.sub{display:none}"
    if k == "4x5":
        css += ".papier{padding:32px 40px 16px;margin-top:40px}.regel{padding:12px 0}.sub{font-size:32px}"
    inhoud = f"""<div class="ad"><div class="voeg"></div>
<div class="eyebrow">Gratis offertechecker</div>
<h1 class="kop">Weet of je badkamer&shy;offerte klopt</h1>
<p class="sub">Check elke regel tegen actuele richtprijzen. Je offerte blijft in je browser.</p>
<div class="papier"><span class="voorbeeld">Voorbeeld</span>
<div class="papier-kop"><b>Offerte badkamer</b><span>per regel</span></div>{regels}</div>
<div class="voet" style="margin-top:auto;padding-top:36px">{logo(breedte=290)}{knop("Check je offerte")}</div>
</div>"""
    return pagina(fmt, inhoud, css)


# ================================================================ concept 2: prijsinzicht
def c_prijs(fmt):
    k = fmt["key"]
    top, px, bot = vak(fmt)
    rijen = [("Kleine badkamer (2–4 m²)", P_KLEIN, ""), ("Inloopdouche met plaatsing", P_DOUCHE, ""),
             ("Toiletruimte renoveren", P_TOILET, ""), ("Tegelzetter, legloon", P_TEGEL_M2, " per m²")]
    if k == "feed":
        rijen = rijen[:2]
    lijst = "".join(f'<li><span>{n}</span><b><small>vanaf</small> {euro(b)}{e}</b></li>' for n, b, e in rijen)
    kopmaat = {"feed": 84, "4x5": 96, "story": 104, "pinterest": 100}[k]
    groot = {"feed": 200, "4x5": 220, "story": 240, "pinterest": 230}[k]
    css = f"""
.ad{{background:radial-gradient(120% 80% at 80% 0%,#105e6c 0%,var(--petrol) 45%,var(--petrol-d) 100%);color:#fff;
display:flex;flex-direction:column;padding:{top}px {px}px {bot}px}}
.eyebrow{{color:var(--terra-l)}}
.kop{{color:#fff;font-size:{kopmaat}px;margin:22px 0 0}}
.prijsblok{{margin:{ {"feed":34,"4x5":56,"story":80,"pinterest":64}[k]}px 0 0}}
.vanaf{{font-size:40px;font-weight:600;color:var(--terra-l)}}
.groot{{font-family:var(--serif);font-weight:700;font-size:{groot}px;line-height:.95;letter-spacing:-.03em;font-variant-numeric:lining-nums}}
.uitleg{{font-size:27px;color:rgba(255,255,255,.8);margin-top:14px;line-height:1.35}}
ul{{list-style:none;margin-top:{ {"feed":30,"4x5":50,"story":70,"pinterest":60}[k]}px;border-top:2px solid rgba(255,255,255,.18)}}
li{{display:flex;justify-content:space-between;align-items:baseline;gap:20px;padding:22px 0;border-bottom:2px solid rgba(255,255,255,.18);font-size:33px}}
li span{{color:rgba(255,255,255,.9)}}
li b{{font-size:36px;white-space:nowrap}}
li small{{font-size:24px;font-weight:600;color:var(--terra-l);margin-right:4px}}
.voet{{margin-top:auto;padding-top:34px}}
"""
    if k == "feed":
        css += "li{padding:16px 0}.uitleg{font-size:25px}"
    inhoud = f"""<div class="ad dark"><div class="voeg"></div>
<div class="eyebrow">Richtprijzen 2026</div>
<h1 class="kop">Wat kost een nieuwe badkamer?</h1>
<div class="prijsblok"><div class="vanaf">vanaf</div><div class="groot">{euro(P_BADKAMER)}</div>
<div class="uitleg">Richtprijs voor een complete badkamer van 5–9 m²,<br>inclusief sloop, tegels, sanitair, montage en btw.</div></div>
<ul>{lijst}</ul>
<div class="voet">{logo(wit=True, breedte=290)}{knop("Bekijk alle prijzen")}</div>
</div>"""
    return pagina(fmt, inhoud, css)


# ================================================================ concept 3: voor en na
def c_voorna(fmt):
    k = fmt["key"]
    voor = RENDERS + "b5-kleine-badkamer-voor-1600.webp"
    na = RENDERS + "b5-kleine-badkamer-na-1600.webp"
    top, px, bot = vak(fmt, 64, 60)
    naast = k == "feed"
    tekstblok_h = {"feed": 0, "4x5": 400, "story": 300 + fmt["onder"], "pinterest": 380}[k]
    if naast:
        beeld = f"""<div class="split naast">
<div class="helft" style="background-image:url({voor});background-position:58% 50%"><span class="lbl">Voor</span></div>
<div class="helft" style="background-image:url({na});background-position:62% 50%"><span class="lbl na">Na</span></div></div>"""
    else:
        beeld = f"""<div class="split onder">
<div class="helft" style="background-image:url({voor})"><span class="lbl">Voor</span></div>
<div class="helft" style="background-image:url({na})"><span class="lbl na">Na</span></div></div>"""
    kopmaat = {"feed": 78, "4x5": 84, "story": 96, "pinterest": 96}[k]
    css = f"""
.ad{{background:var(--zand)}}
.split{{position:absolute;left:0;right:0;top:{fmt["boven"] if k=="story" else 0}px;bottom:{tekstblok_h}px;display:flex;gap:8px;background:#fff}}
.split.onder{{flex-direction:column}}
.helft{{position:relative;flex:1;background-size:cover;background-position:center}}
.lbl{{position:absolute;left:28px;top:28px;background:#fff;color:var(--ink);font-weight:800;font-size:30px;letter-spacing:.12em;
text-transform:uppercase;padding:12px 24px;border-radius:999px;box-shadow:0 6px 18px -6px rgba(0,0,0,.35)}}
.lbl.na{{background:var(--terra);color:#fff}}
.tekst{{position:absolute;left:0;right:0;bottom:0;height:{tekstblok_h}px;padding:44px {px}px {bot}px;display:flex;flex-direction:column}}
.kop{{font-size:{kopmaat}px;margin:12px 0 0}}
.voet{{margin-top:auto}}
"""
    if naast:
        css += f"""
.split{{bottom:0}}
.tekst{{top:auto;height:auto;padding:150px {px}px 52px;background:linear-gradient(transparent,rgba(8,30,35,.82) 45%);color:#fff}}
.kop{{color:#fff}}.eyebrow{{color:var(--terra-l)}}
.lbl{{top:auto;bottom:auto;top:28px}}
"""
        illu = illustratie("rt")
        voet = f'<div class="voet" style="margin-top:28px">{logo(wit=True, breedte=270)}{knop("Bekijk voor en na", licht=True)}</div>'
    else:
        illu = f'<span class="illu" style="right:24px;bottom:{tekstblok_h + 24}px">Illustratie (3D-render)</span>'
        voet = f'<div class="voet">{logo(breedte=290)}{knop("Bekijk voor en na")}</div>'
    inhoud = f"""<div class="ad">{beeld}{illu}
<div class="tekst"><div class="eyebrow">Inspiratie</div>
<h1 class="kop">Van bad met gordijn naar inloopdouche</h1>{voet}</div></div>"""
    return pagina(fmt, inhoud, css)


# ================================================================ concept 4: visie
def c_visie(fmt):
    k = fmt["key"]
    top, px, bot = vak(fmt)
    beeld = RENDERS + "bs-japandi-badkamer-1600.webp"
    kopmaat = {"feed": 100, "4x5": 112, "story": 120, "pinterest": 118}[k]
    pos = {"feed": "70% 50%", "4x5": "72% 50%", "story": "66% 50%", "pinterest": "68% 50%"}[k]
    css = f"""
.ad{{background:#1d2a2c url({beeld}) {pos}/cover no-repeat;color:#fff}}
.ad::before{{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(8,40,47,.15) 0%,rgba(8,40,47,.0) 22%,rgba(8,40,47,.78) 48%,rgba(8,40,47,.96) 100%)}}
.inner{{position:absolute;inset:0;padding:{top}px {px}px {bot}px;display:flex;flex-direction:column}}
.bovenbalk{{display:flex;justify-content:flex-start}}
.logo-kaart{{background:rgba(255,255,255,.94);border-radius:18px;padding:18px 24px}}
.inhoud{{margin-top:auto}}
.eyebrow{{color:var(--terra-l)}}
.kop{{color:#fff;font-size:{kopmaat}px;margin:16px 0 26px}}
.kop em{{font-style:normal;color:var(--terra-l)}}
.sub{{color:rgba(255,255,255,.9);font-size:36px;max-width:900px}}
.gratis{{margin-top:34px;display:flex;align-items:center;justify-content:space-between;gap:24px}}
.gratis .klein{{font-size:26px;max-width:460px;color:rgba(255,255,255,.88)}}
"""
    if k == "feed":
        css += ".sub{font-size:32px}.kop{margin:12px 0 18px}"
    if k == "story":
        css += ".ad::before{background:linear-gradient(180deg,rgba(8,40,47,.2) 0%,rgba(8,40,47,.1) 12%,rgba(8,40,47,.8) 34%,rgba(8,40,47,.96) 100%)}"
    sub = ("Vakmensen richten zich op hun vak. Wij brengen jullie met elkaar in contact. "
           "Jij vergelijkt prijzen van echte badkamerspecialisten.")
    if k == "feed":
        sub = "Vakmensen doen hun vak, wij regelen het contact. Jij vergelijkt prijzen."
    illu_pos = "rt" if k != "story" else None
    illu = illustratie("rt") if illu_pos else f'<span class="illu" style="right:24px;top:{fmt["boven"] + 24}px">Illustratie (3D-render)</span>'
    inhoud = f"""<div class="ad">{illu}<div class="inner">
<div class="bovenbalk"><div class="logo-kaart">{logo(breedte=260)}</div></div>
<div class="inhoud"><div class="eyebrow">Zo werkt Top Badkamers</div>
<h1 class="kop">De juiste vakman.<br><em>Een eerlijke prijs.</em></h1>
<p class="sub">{sub}</p>
<div class="gratis"><span class="klein">Gratis voor jou: specialisten betalen ons per aanvraag.</span>{knop("Vergelijk offertes", licht=True)}</div>
</div></div></div>"""
    return pagina(fmt, inhoud, css)


# ================================================================ concept 5: 3D-badkamer
SWATCHES = [("#7fb3a3", "Saliegroen"), ("#e9e4dc", "Kalkwit"), ("#c9b8a3", "Zandsteen"), ("#2f3437", "Antraciet"), ("#b86b4b", "Terracotta")]


def c_3d(fmt):
    k = fmt["key"]
    top, px, bot = vak(fmt)
    beeld = RENDERS + "badkamer-3d-1600.webp"
    kopmaat = {"feed": 92, "4x5": 104, "story": 112, "pinterest": 108}[k]
    sw = "".join(f'<div class="sw{" act" if i == 0 else ""}"><i style="background:{c}"></i><span>{n}</span></div>'
                 for i, (c, n) in enumerate(SWATCHES))
    css = f"""
.ad{{background:linear-gradient(180deg,#fff 0%,var(--zand) 100%);display:flex;flex-direction:column;padding:{top}px {px}px {bot}px}}
.kop{{font-size:{kopmaat}px;margin:20px 0 18px}}
.scherm{{position:relative;flex:1;min-height:0;margin-top:20px;border-radius:28px;background:#fff url({beeld}) center/contain no-repeat;
box-shadow:0 2px 4px rgba(8,47,55,.05),0 30px 60px -24px rgba(8,47,55,.30);border:2px solid #ece6db}}
.draai{{position:absolute;left:24px;top:24px;display:flex;align-items:center;gap:12px;background:var(--petrol);color:#fff;font-weight:700;font-size:24px;
padding:10px 18px;border-radius:999px}}
.draai svg{{width:30px;height:30px}}
.swatches{{position:absolute;left:24px;right:24px;bottom:24px;display:flex;gap:12px;justify-content:center}}
.sw{{display:flex;flex-direction:column;align-items:center;gap:6px;background:rgba(255,255,255,.95);border:2px solid #e3ddd2;border-radius:16px;padding:10px 10px 8px;width:150px}}
.sw i{{display:block;width:100%;height:46px;border-radius:9px;
background-image:linear-gradient(rgba(255,255,255,.55) 2px,transparent 2px),linear-gradient(90deg,rgba(255,255,255,.55) 2px,transparent 2px)!important;
background-size:24px 24px!important}}
.sw span{{font-size:19px;font-weight:600;color:var(--body)}}
.sw.act{{border-color:var(--terra);box-shadow:0 0 0 3px rgba(196,81,31,.25)}}
.voet{{padding-top:34px}}
"""
    # achtergrondkleur van de swatches apart (background-image overschrijft niet de kleur)
    css += "".join(f".sw:nth-child({i+1}) i{{background-color:{c}}}" for i, (c, _) in enumerate(SWATCHES))
    if k == "feed":
        css += ".sub{display:none}.sw{width:130px}.sw span{display:none}.sw i{height:40px}"
    draai = ('<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
             '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/></svg>')
    inhoud = f"""<div class="ad">
<div class="eyebrow">Probeer het zelf · gratis</div>
<h1 class="kop">Kies je tegels in 3D</h1>
<p class="sub">Kijk rond, wissel tegels, kraan en meubel, en zie direct een prijsindicatie.</p>
<div class="scherm"><span class="draai">{draai}Sleep om te draaien</span>{illustratie("rt")}<div class="swatches">{sw}</div></div>
<div class="voet">{logo(breedte=290)}{knop("Open de 3D-badkamer")}</div>
</div>"""
    return pagina(fmt, inhoud, css)


# ================================================================ concept 6: tegelpatroon
def c_patroon(fmt):
    k = fmt["key"]
    top, px, bot = vak(fmt)
    kopmaat = {"feed": 84, "4x5": 96, "story": 104, "pinterest": 100}[k]
    pats = [("Halfsteens", patronen.halfsteens()), ("Visgraat", patronen.visgraat()), ("Hongaarse punt", patronen.hongaarse_punt())]
    tegels = "".join(f'<figure class="pat"><div class="vlak">{svg}</div><figcaption>{n}</figcaption></figure>' for n, svg in pats)
    richting = "row" if k == "feed" else "column"
    css = f"""
.ad{{background:var(--zand);display:flex;flex-direction:column;padding:{top}px {px}px {bot}px}}
.kop{{font-size:{kopmaat}px;margin:20px 0 0}}
.pats{{flex:1;min-height:0;display:grid;gap:22px;margin-top:40px;grid-template-columns:repeat(3,1fr)}}
.pat{{position:relative;border-radius:22px;overflow:hidden;box-shadow:0 24px 50px -24px rgba(8,47,55,.4);background:#ddd}}
.vlak{{position:absolute;inset:0}}
.vlak svg{{display:block}}
figcaption{{position:absolute;left:16px;bottom:16px;background:#fff;color:var(--ink);font-weight:700;font-size:26px;padding:10px 18px;border-radius:999px;white-space:nowrap}}
.voet{{padding-top:34px}}
"""
    if k in ("story", "pinterest", "4x5"):
        css += """.pats{grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr}
.pat:nth-child(1){grid-column:1/3}"""
    if k == "feed":
        css += ".sub{display:none}figcaption{font-size:23px;left:12px;bottom:12px;padding:8px 14px}"
    _ = richting
    inhoud = f"""<div class="ad"><div class="voeg"></div>
<div class="eyebrow">Tegelpatroon bekijken</div>
<h1 class="kop">Visgraat, halfsteens of Hongaarse punt?</h1>
<p class="sub" style="margin-top:20px">Zie het patroon, het aantal tegels en het snijverlies, nog vóór je tegels koopt.</p>
<div class="pats">{tegels}</div>
<div class="voet">{logo(breedte=290)}{knop("Probeer patronen")}</div>
</div>"""
    return pagina(fmt, inhoud, css)


# ================================================================ concepten met teksten
DOELGROEP_REGIO = ("Werkgebied van de site: Flevoland (Almere, Lelystad, Zeewolde, Dronten), de Noordoostpolder en Urk, "
                   "de Noord-Veluwe (Harderwijk, Ermelo, Putten, Nunspeet, Elburg), Nijkerk, Amersfoort en Bunschoten, "
                   "Kampen en Zwolle, en het Gooi (Huizen, Blaricum, Bussum, Naarden, Hilversum) met Weesp. "
                   "Kies plaatsen met een straal van 10 tot 15 km.")

HOUSING = ("Let op: Meta kan badkamerrenovatie zien als speciale advertentiecategorie (huisvesting). "
           "Dan zijn leeftijd, geslacht en een kleine straal niet in te stellen en werkt Meta met een minimale straal van 25 km rond een plaats. "
           "Kies dan de regio's, laat leeftijd open en stuur via de creatie en de interesses. Controleer dit bij het aanmaken van de campagne.")

CONCEPTEN = [
    {
        "slug": "offertechecker", "titel": "De offertechecker", "maak": c_offerte, "pad": "/tools/offertechecker/",
        "idee": "Wie al een offerte heeft, wil weten of die klopt. De checker legt elke regel naast de richtprijzen.",
        "primair": [
            "Een badkamerofferte is vaak één lange lijst met bedragen. Met de gratis offertechecker zie je per regel of het bedrag binnen de richtprijs valt: sloopwerk, tegelwerk, leidingwerk en sanitair. Je offerte blijft in je eigen browser.",
            "Weet of je badkamerofferte klopt, voordat je tekent. Plak of upload de offerte en zie per regel hoe die zich verhoudt tot actuele richtprijzen. Gratis en zonder account.",
            "Twee offertes, twee totaalbedragen, en geen idee waar het verschil zit? De offertechecker zet elke regel naast de richtprijs, zodat je weet waar je naar moet vragen.",
        ],
        "kop": "Weet of je badkamerofferte klopt",
        "beschrijving": "Gratis check per regel",
        "cta": "Meer informatie",
        "doelgroep": {
            "leeftijd": "30 tot 65 jaar",
            "interesses": "Badkamer, Woningrenovatie, Verbouwen, Interieurontwerp, Huiseigenaar.",
            "extra": "Ook goed als retargeting op bezoekers van /kosten/ en /offerte-aanvragen/ (als de Meta-pixel en cookietoestemming dat toelaten).",
        },
        "ab": "Beeld met de voorbeeldofferte (deze set) tegen een beeld met alleen de kop op petrol. Meet de klikratio en het aantal geplakte offertes op de checker.",
        "pinterest": ("Badkamerofferte checken: klopt de prijs per regel?",
                      "Zet elke regel van je badkamerofferte naast actuele richtprijzen: sloopwerk, tegelwerk, leidingwerk en sanitair. Gratis offertechecker van Top Badkamers; je offerte blijft in je eigen browser."),
    },
    {
        "slug": "prijsinzicht", "titel": "Prijsinzicht", "maak": c_prijs, "pad": "/kosten/",
        "idee": "Wat kost een badkamer echt? Richtprijzen uit dezelfde bron als de kostenpagina's.",
        "primair": [
            f"Wat kost een nieuwe badkamer in 2026? Voor een complete badkamer van 5 tot 9 m² is de richtprijs vanaf {euro(P_BADKAMER)}, inclusief sloopwerk, tegels, sanitair, montage en btw. Bekijk de prijs per post en waar de verschillen zitten.",
            f"Inloopdouche vanaf {euro(P_DOUCHE)}, toiletruimte vanaf {euro(P_TOILET)}, tegelzetter vanaf {euro(P_TEGEL_M2)} per m². Alle richtprijzen voor badkamerwerk op een rij, met rekenvoorbeelden.",
            "Vergelijken begint met weten wat normaal is. Op Top Badkamers vind je richtprijzen per klus en per post, zodat je offertes van badkamerspecialisten beter kunt beoordelen.",
        ],
        "kop": f"Nieuwe badkamer vanaf {euro(P_BADKAMER)}",
        "beschrijving": "Richtprijzen 2026, incl. btw",
        "cta": "Meer informatie",
        "doelgroep": {
            "leeftijd": "30 tot 65 jaar",
            "interesses": "Badkamer, Badkamerontwerp, Woningrenovatie, Verbouwen, Huis kopen (net verhuisd).",
            "extra": "Breed starten (alleen regio) werkt hier vaak goed, omdat de kop zelf filtert op mensen die over een badkamer nadenken.",
        },
        "ab": f"Kop met bedrag ('Nieuwe badkamer vanaf {euro(P_BADKAMER)}') tegen een vraag ('Wat kost een nieuwe badkamer?'). Tweede test: de 4:5-versie met vier prijzen tegen de 1:1-versie met twee.",
        "pinterest": ("Wat kost een nieuwe badkamer in 2026? Richtprijzen op een rij",
                      f"Richtprijzen voor badkamerwerk in 2026: complete badkamer vanaf {euro(P_BADKAMER)}, kleine badkamer vanaf {euro(P_KLEIN)}, inloopdouche vanaf {euro(P_DOUCHE)}, toiletruimte vanaf {euro(P_TOILET)} en tegelzetter vanaf {euro(P_TEGEL_M2)} per m². Inclusief btw, met prijs per post."),
    },
    {
        "slug": "voor-en-na", "titel": "Voor en na", "maak": c_voorna, "pad": "/inspiratie/voor-en-na/",
        "idee": "Beeld werkt het best: een gedateerde badkamer en dezelfde ruimte na de renovatie (3D-render, gemarkeerd als illustratie).",
        "primair": [
            "Van bad met douchegordijn naar een inloopdouche met nis en zwevend meubel. Bekijk de badkamer voor en na de renovatie, schuif zelf over het beeld en lees wat het ongeveer kost.",
            "Een kleine badkamer uit de jaren 90, en dezelfde ruimte na de renovatie. Wat is er veranderd, en wat kost zoiets? Bekijk het voor-en-na-overzicht.",
            "Inspiratie voor je badkamer, met de prijs erbij. Voor en na in beeld, met de grootste kostenposten per renovatie.",
        ],
        "kop": "Badkamer voor en na",
        "beschrijving": "Met richtprijs per renovatie",
        "cta": "Meer informatie",
        "doelgroep": {
            "leeftijd": "28 tot 65 jaar",
            "interesses": "Interieurontwerp, Badkamerontwerp, Woonideeën, Pinterest-achtige interieurinteresses, Woningrenovatie.",
            "extra": "Sterkste kandidaat voor Pinterest: zoekwoorden 'badkamer voor en na', 'kleine badkamer ideeën', 'inloopdouche'.",
        },
        "ab": "Naast elkaar (1:1) tegen boven elkaar (4:5). Tweede test: de kleine badkamer tegen de zolderbadkamer als beeld (maak die met een andere render in c_voorna).",
        "pinterest": ("Kleine badkamer voor en na: van bad naar inloopdouche",
                      "Een kleine badkamer met bad en douchegordijn, en dezelfde ruimte met een inloopdouche, groene wandtegels en een zwevend eiken meubel. Illustratie (3D-render). Bekijk meer voor en na, met richtprijzen."),
    },
    {
        "slug": "visie", "titel": "De visie", "maak": c_visie, "pad": "/offerte-aanvragen/",
        "idee": "De juiste vakman voor een eerlijke prijs. Vakmensen richten zich op hun vak, wij regelen het contact; de klant vergelijkt en betaalt niets.",
        "primair": [
            "Goede badkamerspecialisten willen tegels zetten en badkamers bouwen, niet de hele dag klanten zoeken. Wij brengen jou met hen in contact. Jij vergelijkt prijzen, en het is gratis: specialisten betalen ons per aanvraag.",
            "De juiste vakman voor een eerlijke prijs. Vraag offertes aan bij echte badkamerspecialisten uit je regio en vergelijk ze naast onze richtprijzen. Voor jou kosteloos.",
            "Vakmensen richten zich op hun vak. Wij zorgen dat ze de juiste klussen krijgen. En jij krijgt inzicht in wat een badkamer kost, door offertes te vergelijken.",
        ],
        "kop": "De juiste vakman, een eerlijke prijs",
        "beschrijving": "Gratis offertes vergelijken",
        "cta": "Offerte aanvragen",
        "doelgroep": {
            "leeftijd": "30 tot 65 jaar",
            "interesses": "Woningrenovatie, Verbouwen, Badkamer, Huiseigenaar; eventueel lookalike op mensen die een aanvraag deden (zodra er genoeg zijn).",
            "extra": "Dit is het conversieconcept: optimaliseer op leads (aanvraag verstuurd) zodra de pixel-gebeurtenis meet.",
        },
        "ab": "Kop 'De juiste vakman. Een eerlijke prijs.' tegen 'Vergelijk badkamerofferte van echte vakmensen'. Tweede test: beeld met render (deze set) tegen een effen petrol vlak met alleen tekst.",
        "pinterest": ("De juiste badkamerspecialist voor een eerlijke prijs",
                      "Vraag gratis offertes aan bij badkamerspecialisten in je regio en vergelijk ze met richtprijzen. Specialisten betalen Top Badkamers per aanvraag, jij betaalt niets voor de vergelijking."),
    },
    {
        "slug": "3d-badkamer", "titel": "De 3D-badkamer", "maak": c_3d, "pad": "/tools/badkamer-3d/",
        "idee": "De 'gekke feature': rondkijken in een 3D-badkamer, tegels en kranen wisselen, met een prijsindicatie die meeloopt.",
        "primair": [
            "Saliegroen of kalkwit? Kijk rond in een 3D-badkamer en wissel wandtegels, vloertegels, kraankleur en meubel. Je ziet meteen een prijsindicatie. Gratis, in je browser.",
            "Je badkamer kiezen zonder showroom: draai rond in 3D, probeer tegels en kranen, en zie wat het ongeveer kost.",
            "Eerst zien, dan beslissen. Met de 3D-badkamer van Top Badkamers stel je je badkamer samen en loopt de prijsindicatie mee.",
        ],
        "kop": "Kies je tegels in 3D",
        "beschrijving": "Gratis, met prijsindicatie",
        "cta": "Meer informatie",
        "doelgroep": {
            "leeftijd": "25 tot 60 jaar",
            "interesses": "Interieurontwerp, Badkamerontwerp, Woonideeën, Nieuwbouw, Huis kopen.",
            "extra": "Goed voor bereik en goedkope klikken; zet daarna retargeting in met het visie-concept.",
        },
        "ab": "Kop 'Kies je tegels in 3D' tegen 'Draai rond in je nieuwe badkamer'. Tweede test: deze afbeelding tegen de HTML-animatie (opgenomen als schermvideo) in reels.",
        "pinterest": ("Badkamer ontwerpen in 3D: tegels en kranen kiezen",
                      "Kijk gratis rond in een 3D-badkamer en kies wandtegels, vloertegels, kraankleur, meubel en douche of bad. Met een prijsindicatie die meteen meeloopt. Illustratie (3D-render)."),
    },
    {
        "slug": "tegelpatroon", "titel": "Tegelpatroon", "maak": c_patroon, "pad": "/tools/tegelpatroon/",
        "idee": "Tweede 'gekke feature': patronen als visgraat en Hongaarse punt bekijken, met aantal tegels en snijverlies. Sterk op Pinterest.",
        "primair": [
            "Visgraat, halfsteens of Hongaarse punt? Bekijk het patroon met jouw tegelmaat, kleur en voeg, en zie meteen het aantal tegels, het snijverlies en de legkosten.",
            "Hetzelfde tegeltje, een heel ander effect. Probeer gratis tegelpatronen en zie wat het betekent voor het snijverlies en de prijs.",
            "Twijfel tussen twee patronen? Leg ze naast elkaar in de tegelpatroontool van Top Badkamers. Met aantal tegels en legkosten per m².",
        ],
        "kop": "Visgraat of halfsteens?",
        "beschrijving": "Patroon, snijverlies en kosten",
        "cta": "Meer informatie",
        "doelgroep": {
            "leeftijd": "25 tot 60 jaar",
            "interesses": "Tegels, Interieurontwerp, Badkamerontwerp, Keukenontwerp, Doe-het-zelf.",
            "extra": "Pinterest-zoekwoorden: 'visgraat tegels badkamer', 'hongaarse punt tegels', 'tegelpatronen'.",
        },
        "ab": "Drie patronen (deze set) tegen één groot visgraatvlak. Tweede test: kop als vraag tegen 'Zie je tegelpatroon vóór je koopt'.",
        "pinterest": ("Tegelpatronen badkamer: visgraat, halfsteens en Hongaarse punt",
                      "Bekijk tegelpatronen als visgraat, halfsteens en Hongaarse punt met je eigen tegelmaat, kleur en voeg. Zie het aantal tegels, het snijverlies en de legkosten. Gratis tool van Top Badkamers."),
    },
]


def png_naam(c, f):
    w, h = f["uit"]
    return f"{c['slug']}-{f['key']}-{w}x{h}.png"


# ---------------------------------------------------------------- teksten.md
def teksten_md(c):
    r = [f"# {c['titel']}: teksten voor Meta en Pinterest", "",
         f"**Invalshoek:** {c['idee']}", "",
         "## Beelden", ""]
    for f in FORMATEN:
        r.append(f"- {f['naam']}: `{png_naam(c, f)}`")
    r += ["", "## Meta (Facebook en Instagram)", "", "### Primaire tekst (3 varianten)", ""]
    for i, t in enumerate(c["primair"], 1):
        r += [f"{i}. {t}", ""]
    r += [f"### Kop", "", c["kop"], "",
          "### Beschrijving", "", c["beschrijving"], "",
          "### CTA-knop", "", c["cta"], "",
          "### Doel-URL", "",
          "Algemeen:", "", f"    {utm(c['pad'], c['slug'])}", "",
          "Per plaatsing (optioneel, met utm_content):", ""]
    for f in FORMATEN[:3]:
        r.append(f"- {f['naam']}: `{utm(c['pad'], c['slug'], content=f['key'])}`")
    d = c["doelgroep"]
    r += ["", "### Doelgroep-suggestie", "",
          f"- Leeftijd: {d['leeftijd']}.",
          f"- Interesses: {d['interesses']}",
          f"- Regio: {DOELGROEP_REGIO}",
          f"- {d['extra']}",
          f"- {HOUSING}", "",
          "### A/B-testidee", "", c["ab"], "",
          "## Pinterest", "",
          f"- Beeld: `{png_naam(c, FORMATEN[3])}` (1000 x 1500).",
          f"- Titel: {c['pinterest'][0]}",
          f"- Beschrijving: {c['pinterest'][1]}",
          f"- Doel-URL: `{utm(c['pad'], c['slug'], bron='pinterest')}`",
          "- Pinterest heeft bij een standaardpin geen CTA-knop; de pin linkt direct naar de URL.", "",
          "## Controle", "",
          "- Geen sterren, reviews, aantallen of 'beste'; nooit 'onafhankelijk'; geen winkels.",
          "- Bedragen zijn richtprijzen of 'vanaf'-prijzen uit data.py en richtprijzen.py, gelijk aan de site.",
          "- Renders zijn in het beeld gemarkeerd als 'Illustratie (3D-render)'.",
          "- Geen persoonlijke aannames over de kijker (Meta-regel over persoonlijke kenmerken).", ""]
    return "\n".join(r)


# ---------------------------------------------------------------- index.html
def index_html():
    e = html.escape
    secties = []
    for c in CONCEPTEN:
        kaarten = ""
        for f in FORMATEN:
            w, h = f["uit"]
            pad = f"{c['slug']}/{png_naam(c, f)}"
            zone = ' data-story="1"' if f["key"] == "story" else ""
            kaarten += (f'<figure class="kaart k-{f["key"]}"{zone}><a href="{pad}" target="_blank" rel="noopener">'
                        f'<div class="beeld" style="aspect-ratio:{w}/{h}"><img src="{pad}" alt="{e(c["titel"])}, {e(f["naam"])}" loading="lazy">'
                        f'<span class="zb"></span><span class="zo"></span></div></a>'
                        f'<figcaption>{e(f["naam"])} <span>{w}×{h}</span></figcaption></figure>')
        prim = "".join(f"<li>{e(t)}</li>" for t in c["primair"])
        d = c["doelgroep"]
        secties.append(f"""<section class="concept" id="{c['slug']}">
<header><h2>{e(c['titel'])}</h2><p>{e(c['idee'])}</p></header>
<div class="rij">{kaarten}</div>
<details><summary>Teksten, URL en doelgroep</summary><div class="tekst">
<h3>Primaire tekst</h3><ol>{prim}</ol>
<dl><dt>Kop</dt><dd>{e(c['kop'])}</dd><dt>Beschrijving</dt><dd>{e(c['beschrijving'])}</dd><dt>CTA-knop</dt><dd>{e(c['cta'])}</dd>
<dt>Doel-URL</dt><dd><code>{e(utm(c['pad'], c['slug']))}</code></dd>
<dt>Doelgroep</dt><dd>{e(d['leeftijd'])}. {e(d['interesses'])} {e(d['extra'])}</dd>
<dt>A/B-test</dt><dd>{e(c['ab'])}</dd>
<dt>Pinterest</dt><dd><b>{e(c['pinterest'][0])}</b><br>{e(c['pinterest'][1])}</dd></dl>
<p><a href="{c['slug']}/teksten.md">teksten.md openen</a></p></div></details>
</section>""")
    nav = " · ".join(f'<a href="#{c["slug"]}">{e(c["titel"])}</a>' for c in CONCEPTEN)
    return f"""<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Social ads Top Badkamers</title><style>
:root{{--petrol:#0b4a56;--terra:#c4511f;--zand:#f6f1ea;--ink:#0f2f36;--body:#3c5257;--line:#e4ded3}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--zand);color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif}}
.wrap{{max-width:1500px;margin:0 auto;padding:28px 16px 80px}}
h1{{font-family:"Iowan Old Style",Palatino,Georgia,serif;font-size:clamp(1.8rem,1.2rem + 2vw,2.6rem);margin:0 0 6px;color:var(--petrol)}}
.intro{{max-width:900px;color:var(--body)}}
.balk{{position:sticky;top:0;z-index:9;background:rgba(246,241,234,.95);backdrop-filter:blur(6px);border-bottom:1px solid var(--line);padding:10px 0;margin:16px 0 8px;display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;font-size:14px}}
.balk a{{color:var(--petrol);font-weight:600}}
label{{display:inline-flex;gap:8px;align-items:center;font-weight:600;cursor:pointer}}
.concept{{background:#fff;border:1px solid var(--line);border-radius:18px;padding:20px;margin:22px 0}}
.concept header h2{{margin:0;font-family:"Iowan Old Style",Palatino,Georgia,serif;font-size:1.6rem}}
.concept header p{{margin:4px 0 14px;color:var(--body)}}
.rij{{display:grid;grid-template-columns:1fr 1fr 0.8fr 0.9fr;gap:16px;align-items:end}}
@media (max-width:900px){{.rij{{grid-template-columns:1fr 1fr}}}}
.kaart{{margin:0}}.kaart a{{display:block}}
.beeld{{position:relative;width:100%;border-radius:10px;overflow:hidden;box-shadow:0 8px 24px -14px rgba(8,47,55,.5);background:#ddd}}
.beeld img{{display:block;width:100%;height:100%}}
figcaption{{font-size:13px;font-weight:600;margin-top:6px}}figcaption span{{color:#7a8a8d;font-weight:400}}
.zb,.zo{{display:none;position:absolute;left:0;right:0;background:rgba(196,81,31,.35);outline:2px dashed #c4511f}}
.zb{{top:0;height:13.02%}}.zo{{bottom:0;height:17.71%}}
body.zones [data-story] .zb,body.zones [data-story] .zo{{display:block}}
details{{margin-top:16px;border-top:1px solid var(--line);padding-top:10px}}summary{{cursor:pointer;font-weight:700;color:var(--petrol)}}
.tekst{{max-width:980px}}.tekst ol{{padding-left:20px}}.tekst li{{margin:6px 0}}
dl{{display:grid;grid-template-columns:140px 1fr;gap:6px 14px}}dt{{font-weight:700}}dd{{margin:0}}
@media (max-width:600px){{dl{{grid-template-columns:1fr}}}}
code{{font-size:13px;word-break:break-all;background:var(--zand);padding:2px 6px;border-radius:6px}}
.regels{{font-size:14px;color:var(--body)}}
</style></head><body><div class="wrap">
<h1>Social ads Top Badkamers</h1>
<p class="intro">Ronde 6: zes concepten voor Meta (Facebook en Instagram) en Pinterest, elk in vier formaten. Klik op een beeld voor de volle grootte. De teksten staan per concept onder het beeld en in <code>teksten.md</code>. Niets hiervan staat live; uploaden doe je zelf in Meta Ads Manager en Pinterest Ads.</p>
<p class="regels">Regels: geen sterren, reviews of aantallen, geen 'beste' of 'onafhankelijk', geen winkels. Prijzen alleen als richtprijs of 'vanaf', uit dezelfde bron als de site. Renders gemarkeerd als 'Illustratie (3D-render)'.</p>
<div class="balk">{nav}<label><input type="checkbox" id="zones"> Veilige zones stories tonen</label></div>
{''.join(secties)}
<p class="regels">Opnieuw maken: <code>python3 ads/social/maak_ads.py</code>. Een geanimeerde reel-versie staat in <a href="animatie/reel-voor-na.html">animatie/reel-voor-na.html</a> (HTML-animatie; ffmpeg is niet geïnstalleerd, dus er is geen MP4).</p>
</div><script>
var z=document.getElementById('zones');z.addEventListener('change',function(){{document.body.classList.toggle('zones',z.checked)}});
</script></body></html>"""


# ---------------------------------------------------------------- renderen
def render(job):
    html_pad, png_pad, (w, h) = job
    cmd = [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
           "--allow-file-access-from-files", "--virtual-time-budget=2000", "--default-background-color=ffffffff",
           f"--window-size={w},{h}", f"--screenshot={png_pad}", "file://" + html_pad]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
    return png_pad


def main():
    geen_png = "--geen-png" in sys.argv
    alleen = [a for a in sys.argv[1:] if not a.startswith("--")]
    os.makedirs(HTML_DIR, exist_ok=True)
    jobs = []
    for c in CONCEPTEN:
        if alleen and c["slug"] not in alleen:
            continue
        cdir = os.path.join(HIER, c["slug"])
        os.makedirs(cdir, exist_ok=True)
        for f in FORMATEN:
            hp = os.path.join(HTML_DIR, f"{c['slug']}-{f['key']}.html")
            with open(hp, "w", encoding="utf-8") as fh:
                fh.write(c["maak"](f))
            jobs.append((hp, os.path.join(cdir, png_naam(c, f)), f["uit"]))
        with open(os.path.join(cdir, "teksten.md"), "w", encoding="utf-8") as fh:
            fh.write(teksten_md(c))
    with open(os.path.join(HIER, "index.html"), "w", encoding="utf-8") as fh:
        fh.write(index_html())
    if not geen_png:
        with ThreadPoolExecutor(max_workers=4) as ex:
            for p in ex.map(render, jobs):
                print("✓", os.path.relpath(p, HIER))
    print(f"{len(jobs)} ads, {len(CONCEPTEN)} concepten")


if __name__ == "__main__":
    main()
