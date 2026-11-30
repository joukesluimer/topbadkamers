# Path tracer voor de badkamer-renders

De dienstpagina- en homepage-renders (`fotos/renders/bd-*.webp`) worden sinds
ronde 6 niet meer gerasterd maar met path tracing gerenderd: standaard met
Blender Cycles (`renders/pt/cycles.py`), of met de eigen path tracer
(`renders/pt/pt.cpp`, `--engine pt`). Dat geeft echte zachte schaduwen,
indirect licht, ambient occlusion en reflecties.

## Onderdelen

- `renders/bd-*.html`: de scènes (three.js), ongewijzigd van opzet.
- `renders/pt-export.js`: met `?pt=1` exporteert `finish()` de scène (driehoeken,
  materialen, texturen, camera) in plaats van te rasteren.
- `renders/pt-props.js`: aankleding (badmat, handdoeken, deur, mand, flessen,
  stucloper, afplaktape).
- `renders/pt-server.py`: serveert het project, zet de three.js-importmap om naar
  een lokale kopie en schrijft export en webp weg.
- `renders/pt/cycles.py`: leest dezelfde export in Blender in (één mesh per
  materiaal, Principled BSDF, matglazen raam als emissievlak, inbouwspots als
  spot light) en rendert met Cycles op de CPU met OIDN. Geen HDRI's of
  gedownloade assets: alles komt uit de export.
- `renders/pt/pt.cpp`: de eigen path tracer (C++, geen afhankelijkheden).
  - `pt render`: GGX-materialen met clearcoat, dun glas, spiegel, matglazen raam
    als daglichtbron, inbouwspots met een bundel, next event estimation met MIS.
  - `pt develop`: denoiser (à-trous op albedo/normaal/diepte), belichting,
    lensgloed, chromatische aberratie, vignettering, AgX-tonemapping,
    verscherping en filmkorrel.
- `renders/pt-encode.html`: maakt van de BMP webp in 1600, 800 en 400 px.
- `renders/pt/run.py`: de hele keten voor één scène.

## Gebruik

Er wordt niets gedownload. three.js komt uit een lokale map (`build/` en
`examples/jsm/`), bijvoorbeeld een `node_modules/three` van een ander project:

```bash
export PT_THREE=~/pad/naar/node_modules/three
export PT_OUT=/tmp/pt-werk
python3 renders/pt/run.py bd-home --spp 128 --dev "--key 0.42 --power 1.25"
```

Cycles draait met de Intel-build van Blender 4.5 LTS
(`/Applications/Blender 4.5.app`, aan te passen met `PT_BLENDER`), headless:
`Blender -b --factory-startup -t 3 --python renders/pt/cycles.py -- <scene> <pfm> <spp> <w> <h>`.
`--threads` in run.py zet het aantal CPU-threads (standaard 3). Daarna doet
`pt develop` de nabewerking zonder eigen denoiser (Cycles denoiset al).
Met `--engine pt` gebruik je de eigen path tracer.

Snelle proef op 800 px die fotos/renders niet aanraakt:

```bash
python3 renders/pt/run.py bd-home --spp 16 --w 800 --h 533 --stap export,render,develop --engine pt
```

Lichtsterktes per scène staan in de `pt: { window, down }`-optie van `C.finish()`.
Een 1600 px-beeld kost op een 8-kern Intel i9 met andere processen ernaast
ongeveer 15 minuten met de eigen tracer (320 samples) en 45-60 minuten met
Cycles op 3 threads (128 samples).
