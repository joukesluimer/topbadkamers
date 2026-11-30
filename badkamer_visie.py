# -*- coding: utf-8 -*-
"""
De visie van Top Badkamers, in twee kanten: voor de vakman en voor jou als klant.

- visie_home():    sectie voor de homepage (twee kaarten naast elkaar, op 375 px onder elkaar).
- visie_overons(): dezelfde visie als lopende tekst voor /over-ons/ (id="visie").

Regels voor deze tekst (ronde 6):
- B1, warm en concreet, "wij/we" voor het platform, nooit "onze monteurs".
- "Echte vakmensen" en "eerlijke prijzen" alleen als streven, niet als gemeten feit.
- Geen garanties, geen aantallen, geen citaten, niet het woord "onafhankelijk".
- Het verdienmodel staat hier bewust niet in; dat staat onderaan /over-ons/,
  in de FAQ en op /hoe-verdienen-wij-geld/.
"""

from components import icon

VISIE_CSS = """<style>
.visie-kaarten{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:8px}
.visie-kaart{background:#fff;border:1px solid var(--line);border-radius:var(--radius-lg,14px);padding:28px}
.visie-kant{display:flex;align-items:center;gap:10px;font-size:.82rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent,#c4511f);margin-bottom:12px}
.visie-kant .ic{display:inline-flex;width:38px;height:38px;border-radius:50%;align-items:center;justify-content:center;background:rgba(196,81,31,.09)}
.visie-kaart h3{margin:0 0 .5em}
.visie-kaart ul{margin:14px 0 18px;padding-left:1.2em}
.visie-kaart li{margin:.3em 0}
.visie-kaart a{font-weight:600}
.visie-slot{max-width:640px;margin:30px auto 0;text-align:center;font-size:1.08rem}
@media (max-width:760px){.visie-kaarten{grid-template-columns:1fr;gap:16px}.visie-kaart{padding:22px}}
</style>"""

KOP = "Vakmensen hun vak laten doen, en jou laten zien wat een eerlijke prijs is"

VAKMAN_TITEL = "Tijd voor het vak, niet voor klanten zoeken"
VAKMAN_TEKST = ("Een badkamerspecialist moet bezig kunnen zijn met waar hij goed in is: zijn vak. "
                "Tegels zetten, leidingen leggen, een douche waterdicht maken. Maar klanten vinden is voor veel vakmensen "
                "enorm lastig. Daardoor worden sommige uitstekende vakmensen overgeslagen, alleen omdat ze minder goed zijn "
                "in reclame maken. Wij brengen hen in contact met mensen die een badkamer willen laten maken.")
VAKMAN_PUNTEN = [
    "Aanvragen uit de eigen regio",
    "Klussen die passen bij het werk dat ze doen",
    "Meer tijd op de bouw, minder tijd aan de telefoon",
]

KLANT_TITEL = "Weten waar je aan toe bent"
KLANT_TEKST = ("Wat kost een nieuwe badkamer eigenlijk? Wat hoort er in een offerte, en wat is een stelpost? "
               "Voor veel mensen is dat een raadsel. Wij willen dat die onwetendheid verdwijnt. "
               "Als je prijzen en offertes naast elkaar ziet, wordt alles een stuk duidelijker. "
               "Ons doel: dat je zaken doet met echte vakmensen, voor eerlijke prijzen.")
KLANT_PUNTEN = [
    "Richtprijzen per klus, met de bron erbij",
    "Je offerte per regel naast de marktprijs",
    "Tot drie offertes om te vergelijken, gratis voor jou",
]


def _lijst(punten):
    return "<ul>" + "".join(f"<li>{p}</li>" for p in punten) + "</ul>"


def visie_home():
    return f"""{VISIE_CSS}<section class="section soft" id="visie">
<div class="wrap">
  <div class="center" style="max-width:680px;margin:0 auto 34px">
    <span class="badge">Waarom wij dit doen</span>
    <h2>{KOP}</h2>
    <p class="lead">Een goede badkamer staat of valt met de vakman die hem maakt. Wij willen dat goede vakmensen en mensen met een badkamerplan elkaar makkelijker vinden. Met aan beide kanten minder gedoe.</p>
  </div>
  <div class="visie-kaarten">
    <div class="visie-kaart">
      <div class="visie-kant"><span class="ic">{icon('match', 20)}</span>Voor de vakman</div>
      <h3>{VAKMAN_TITEL}</h3>
      <p>{VAKMAN_TEKST}</p>
      {_lijst(VAKMAN_PUNTEN)}
      <a class="link" href="/voor-badkamerspecialisten/">Ben je zelf badkamerspecialist? Lees hoe het werkt →</a>
    </div>
    <div class="visie-kaart">
      <div class="visie-kant"><span class="ic">{icon('euro', 20)}</span>Voor jou als klant</div>
      <h3>{KLANT_TITEL}</h3>
      <p>{KLANT_TEKST}</p>
      {_lijst(KLANT_PUNTEN)}
      <a class="link" href="/over-ons/#visie">Lees meer over waarom wij dit doen →</a>
    </div>
  </div>
</div>
</section>"""


def visie_overons():
    """Lopende tekst voor de prose-kolom van /over-ons/."""
    return f"""<h2 id="visie">Waarom we dit doen</h2>
  <p>We geloven in twee dingen. Een vakman moet zijn tijd kunnen besteden aan zijn vak. En jij moet kunnen zien wat een badkamer hoort te kosten, voordat je ergens ja tegen zegt.</p>

  <h3>Voor de vakman: {VAKMAN_TITEL.lower()}</h3>
  <p>{VAKMAN_TEKST}</p>
  <p>Wij nemen een deel van dat zoekwerk over. Een badkamerspecialist krijgt aanvragen uit de eigen regio, voor klussen die passen bij het werk dat hij doet. Zo blijft er meer tijd over voor waar het om draait: een badkamer die goed gemaakt is.</p>

  <h3>Voor jou als klant: {KLANT_TITEL.lower()}</h3>
  <p>{KLANT_TEKST}</p>
  <p>Daarom staan er op deze site richtprijzen met bronnen, uitleg over wat er in een offerte hoort en een offertevergelijker die je offerte per regel naast de markt legt. Wil je offertes van specialisten zelf naast elkaar leggen? Dan vraag je er tot drie aan, gratis en zonder verplichting.</p>"""
