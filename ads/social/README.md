# Social ads Top Badkamers (ronde 6)

Zes concepten voor Meta (Facebook en Instagram) en Pinterest, elk in vier formaten. Niets hiervan staat live.

- **Overzicht:** open `index.html` in de browser (alle ads naast elkaar, met teksten en een knop voor de veilige zones van stories).
- **Per concept:** een map met vier PNG's en `teksten.md` (3 primaire teksten, kop, beschrijving, CTA, doel-URL met UTM, doelgroep, A/B-test, Pinterest-tekst).
- **Formaten:** 1080×1080 (feed), 1080×1350 (4:5), 1080×1920 (stories/reels, bovenste 250 px en onderste 340 px vrij), 1000×1500 (Pinterest).
- **Animatie:** `animatie/reel-voor-na.html`, 8 seconden, loopt in een lus. ffmpeg is niet geïnstalleerd, dus er is geen MP4. Opnemen kan met macOS-schermopname (Cmd+Shift+5) op `reel-voor-na.html?opname` via een lokale server (`python3 -m http.server` in de hoofdmap van de repo).

| Map | Invalshoek | Doelpagina |
|---|---|---|
| `offertechecker/` | Weet of je offerte klopt | /tools/offertechecker/ |
| `prijsinzicht/` | Wat kost een badkamer echt (richtprijzen) | /kosten/ |
| `voor-en-na/` | Voor en na, met renders | /inspiratie/voor-en-na/ |
| `visie/` | De juiste vakman, een eerlijke prijs; gratis voor de klant | /offerte-aanvragen/ |
| `3d-badkamer/` | Gekke feature: tegels kiezen in 3D | /tools/badkamer-3d/ |
| `tegelpatroon/` | Gekke feature: visgraat, halfsteens, Hongaarse punt | /tools/tegelpatroon/ |

## Opnieuw maken

    python3 ads/social/maak_ads.py              # alles (HTML, PNG, teksten, index), ongeveer 2 minuten
    python3 ads/social/maak_ads.py visie        # één concept
    python3 ads/social/maak_ads.py --geen-png   # alleen HTML, teksten en index

De templates staan in `_html/` (gegenereerd; pas `maak_ads.py` aan, niet de HTML). Bedragen komen uit `data.py` en `richtprijzen.py`, zodat ze gelijk blijven aan de site. De tegelpatronen worden getekend in `patronen.py`.

## Regels die in de ads zijn toegepast

- Geen sterren, reviews, aantallen of "beste"; nooit "onafhankelijk"; geen winkels of affiliate.
- Prijzen alleen als "vanaf" of richtprijs, incl. btw, gelijk aan de kostenpagina's.
- Renders zijn gemarkeerd als "Illustratie (3D-render)"; de offerte in de offertechecker-ad als "Voorbeeld".
- Weinig tekst in het beeld en geen persoonlijke aannames over de kijker.
- Meta kan badkamerrenovatie als speciale advertentiecategorie (huisvesting) behandelen. Dan vervallen leeftijd- en kleine-straaltargeting; zie de doelgroep in elke `teksten.md`.

`ads/` komt niet in `site/`: `build.py` kopieert alleen `fotos/` en `vendor/`.
