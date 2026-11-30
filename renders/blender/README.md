# Stijlrenders in Blender (Cycles)

Fotorealistische illustraties voor de stijlpagina's (`/inspiratie/...`) en de poster van `/tools/badkamer-3d/`.
Alles is procedureel: geen HDRI's, geen gedownloade modellen of texturen. Op de site blijven ze gemarkeerd
als "Illustratie (3D-render)".

- `bs_lib.py`: bouwstenen. Tegels zijn echte geometrie (afgeronde randen, voegen, licht scheef), materialen
  (glazuur, betonlook, terrazzo, kalkverf, eiken, badstof, linnen), sanitair, licht, camera en nabewerking
  (tonvervorming, chromatische aberratie, overstraling, vignet, korrel).
- `bs_stijlen.py`: de scènes `moderne`, `japandi`, `kleine`, `industriele`, `klassieke`, `landelijke` en `poster`.

## Renderen

Gebruik de Intel-versie van Blender 4.5 (de arm64-versie in `/Applications/Blender.app` werkt niet op deze Mac):

```bash
"/Applications/Blender 4.5.app/Contents/MacOS/Blender" -b --factory-startup -t 3 --python renders/blender/bs_stijlen.py -- moderne 128 --uit /tmp/bs
```

- Zonder `--test` komen de WebP's in `fotos/renders/` (`bs-<scène>-badkamer-{400,800,1600}.webp`,
  poster: `badkamer-3d-{800,1600}.webp`). De ruwe 16-bit PNG blijft in `--uit`.
- Snelle proef: voeg `--test` toe (640 px breed, of `BS_TESTW=480`) en neem 16 tot 32 samples.
- Duur op de CPU met 3 threads: 128 samples op 1600 px kost 15 tot 37 minuten per scène (poster: 12 minuten).

De oudere three.js-versies (`renders/bs-*.html`, `bs-pt-common.js`) zijn niet meer in gebruik voor de site; alle zes stijlbeelden (`bs-*`) en de poster komen uit Blender. De overige renders (`b4-*`, `b5-*`, `bd-*`) komen nog niet uit Blender.
