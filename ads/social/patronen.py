# -*- coding: utf-8 -*-
"""SVG-tegelpatronen voor het concept 'tegelpatroon' (halfsteens, visgraat, Hongaarse punt).

Alles wordt hier getekend; er is geen foto of render nodig.
"""


def _svg(b, h, inhoud, achtergrond):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {b} {h}" width="100%" height="100%" '
            f'preserveAspectRatio="xMidYMid slice"><rect width="{b}" height="{h}" fill="{achtergrond}"/>{inhoud}</svg>')


def halfsteens(b=400, h=400, tl=96, tw=32, voeg=3, kleuren=("#e9e3d8", "#e1d9cb", "#efe9df")):
    out = []
    rij = 0
    y = 0
    while y < h + tw:
        x = -(tl / 2 if rij % 2 else 0)
        k = rij
        while x < b + tl:
            c = kleuren[(k * 7 + rij * 3) % len(kleuren)]
            out.append(f'<rect x="{x + voeg/2:.1f}" y="{y + voeg/2:.1f}" width="{tl - voeg:.1f}" height="{tw - voeg:.1f}" rx="1.5" fill="{c}"/>')
            x += tl
            k += 1
        y += tw
        rij += 1
    return _svg(b, h, "".join(out), "#b9b0a2")


def visgraat(b=400, h=400, eenheid=22, verhouding=3, voeg=2.6, kleuren=("#c9a27a", "#b98e63", "#d4b08a", "#be9670")):
    """Visgraat (90 graden) met tegels van verhouding x 1, daarna 45 graden gedraaid.

    Rooster: trap H_k op (k, k), V_k op (k + L, k - L + 1); herhaling met (1, 1) en (L + 1, -(L - 1)).
    """
    L = verhouding
    u = eenheid
    out = []
    rng = range(-40, 40)
    for m in range(-14, 14):
        ox, oy = m * (L + 1), -m * (L - 1)
        for k in rng:
            hx, hy = ox + k, oy + k
            vx, vy = ox + k + L, oy + k - L + 1
            for (x, y, w, hh, n) in ((hx, hy, L, 1, k), (vx, vy, 1, L, k + 1)):
                c = kleuren[(n * 5 + m * 3) % len(kleuren)]
                out.append(f'<rect x="{x*u + voeg/2:.1f}" y="{y*u + voeg/2:.1f}" width="{w*u - voeg:.1f}" '
                           f'height="{hh*u - voeg:.1f}" rx="1.2" fill="{c}"/>')
    inhoud = f'<g transform="translate({b/2} {h/2}) rotate(45)">' + "".join(out) + "</g>"
    return _svg(b, h, inhoud, "#8a6a4b")


def hongaarse_punt(b=400, h=400, kol=50, th=26, voeg=2.6, kleuren=("#0f5b69", "#0b4a56", "#13697a", "#0d5260")):
    out = []
    j = 0
    x = 0
    while x < b + kol:
        y = -kol * 2
        n = j
        while y < h + kol:
            if j % 2 == 0:
                pts = [(x, y + kol), (x + kol, y), (x + kol, y + th), (x, y + kol + th)]
            else:
                pts = [(x, y), (x + kol, y + kol), (x + kol, y + kol + th), (x, y + th)]
            c = kleuren[(n * 3 + j) % len(kleuren)]
            p = " ".join(f"{px:.1f},{py:.1f}" for px, py in pts)
            out.append(f'<polygon points="{p}" fill="{c}" stroke="#d8e4e6" stroke-width="{voeg}" stroke-linejoin="round"/>')
            y += th
            n += 1
        x += kol
        j += 1
    return _svg(b, h, "".join(out), "#d8e4e6")
