// bs-pt-common.js: gedeelde bouwstenen voor de fotorealistische stijlrenders (renders/bs-*.html), met path tracing.
// Afgeleid van b6-marmer-common.js; uitgebreid met fotonabewerking (AgX, bloom, lensfouten, korrel), een fysieke camera
// met scherptediepte, tegels met scheefligging en vlekken, en betere aankleding (toilet, planten, handdoeken).
// Eerder: b6-marmer-common.js: afgeleid van b4-common.js, voor de fotorealistische marmerrender (path tracing).
// Oorspronkelijk: gedeelde bouwstenen voor de stijlrenders van ronde 3 (b4-*.html), kopie van bs-common.js met uitbreidingen
// (rijk marmer, dambord, fijne terrazzo, houten lamellen, view-parameter): een badkamerinterieur in three.js r160.
// Alles procedureel: tegels, hout en terrazzo worden in een canvas getekend.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { WebGLPathTracer, PhysicalSpotLight, DenoiseMaterial, PhysicalCamera } from 'three-gpu-pathtracer';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export { THREE };

/* ------------------------------------------------------------------ */
/* Hulpjes                                                              */
/* ------------------------------------------------------------------ */

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, s) {
  let h = x * 374761393 + y * 668265263 + s * 2147483647;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Tileerbare waarderuis (periode p in roostercellen)
function vnoise(x, y, p, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const f = (t) => t * t * (3 - 2 * t);
  const u = f(xf), v = f(yf);
  const m = (a) => ((a % p) + p) % p;
  const a = hash2(m(xi), m(yi), s), b = hash2(m(xi + 1), m(yi), s);
  const c = hash2(m(xi), m(yi + 1), s), d = hash2(m(xi + 1), m(yi + 1), s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm2(x, y, p, s, oct = 4) {
  let a = 0.5, f = 1, r = 0;
  for (let i = 0; i < oct; i++) { r += a * vnoise(x * f, y * f, p * f, s + i * 17); f *= 2; a *= 0.5; }
  return r;
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

let MAX_ANISO = 8;

function tex(c, color = true, period = null) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = MAX_ANISO;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  if (period) t.repeat.set(1 / period[0], 1 / period[1]);
  t.needsUpdate = true;
  return t;
}

function heightToNormal(hc, strength = 2) {
  const w = hc.width, h = hc.height;
  const src = hc.getContext('2d').getImageData(0, 0, w, h).data;
  const out = canvas(w, h);
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(w, h);
  const H = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
    const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
    let nx = -dx, ny = dy, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    const i = (y * w + x) * 4;
    img.data[i] = (nx / l * 0.5 + 0.5) * 255;
    img.data[i + 1] = (ny / l * 0.5 + 0.5) * 255;
    img.data[i + 2] = (nz / l * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

function hexToHsl(hex) {
  const c = new THREE.Color(hex);
  const o = {};
  c.getHSL(o, THREE.SRGBColorSpace);
  return o;
}
function hsl(h, s, l) {
  return `hsl(${(h * 360).toFixed(1)},${(Math.max(0, Math.min(1, s)) * 100).toFixed(1)}%,${(Math.max(0, Math.min(1, l)) * 100).toFixed(1)}%)`;
}

// UV's in meters, per vlak afhankelijk van de normaal (box-mapping)
export function worldUV(geo) {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const p = geo.attributes.position, n = geo.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (az >= ax && az >= ay) { u = p.getX(i); v = p.getY(i); }
    else if (ax >= ay) { u = p.getZ(i); v = p.getY(i); }
    else { u = p.getX(i); v = p.getZ(i); }
    uv[i * 2] = u; uv[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

function shadowed(m, cast = true) { m.castShadow = cast; m.receiveShadow = true; return m; }

export function box(w, h, d, mat, x = 0, y = 0, z = 0, opts = {}) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  if (opts.worldUV !== false) worldUV(g);
  return shadowed(new THREE.Mesh(g, mat), opts.cast !== false);
}

// Box van min- tot max-hoek (handig voor wanden)
export function boxMM(x0, y0, z0, x1, y1, z1, mat, opts = {}) {
  return box(x1 - x0, y1 - y0, z1 - z0, mat, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, opts);
}

export function rbox(w, h, d, r, mat, x = 0, y = 0, z = 0, seg = 4) {
  const g = new RoundedBoxGeometry(w, h, d, seg, r);
  g.translate(x, y, z);
  worldUV(g);
  return shadowed(new THREE.Mesh(g, mat));
}

export function cyl(rt, rb, h, mat, x = 0, y = 0, z = 0, seg = 32) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.position.set(x, y, z);
  return shadowed(m);
}

export function tube(points, r, mat, seg = 48) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.1);
  return shadowed(new THREE.Mesh(new THREE.TubeGeometry(curve, seg, r, 16, false), mat));
}

/* ------------------------------------------------------------------ */
/* Tegels                                                               */
/* ------------------------------------------------------------------ */

/**
 * Tegeltexturen (kleur, normal, ruwheid). Afmetingen in meters.
 * o.pattern: 'grid' | 'half' (halfsteens) | 'herring' (visgraat, 45 graden via rotation)
 * o.tw, o.th: tegelmaat · o.joint: voegbreedte · o.base: kleur · o.varL: variatie lichtheid
 * o.grout: voegkleur · o.gloss: ruwheid van het tegeloppervlak (0 = spiegel) · o.surface(ctx,x,y,w,h,R)
 * o.wobble: oneffenheid per tegel (zellige) · o.bevel: afgeschuinde rand in px
 */
export function tileTextures(o) {
  const R = rng(o.seed ?? 1);
  const joint = o.joint ?? 0.002;
  let tiles = [], period;
  if (o.pattern === 'herring') {
    const W = o.th, n = Math.round(o.tw / o.th); // tegel tw x th, tw = n * th
    period = [2 * n * W, 2 * n * W];
    for (let s = -3; s <= 3; s++) for (let k = -2 * n - 2; k <= 4 * n + 2; k++) {
      const ox = k + s * n, oy = k - s * n;
      tiles.push([ox * W, oy * W, n * W, W]);
      tiles.push([(ox + n) * W, (oy + 1 - n) * W, W, n * W]);
    }
  } else {
    const nx = o.nx ?? Math.max(1, Math.round((o.periodX ?? 1.2) / o.tw));
    const ny = o.ny ?? Math.max(2, Math.round((o.periodY ?? 1.2) / o.th / 2) * 2);
    period = [nx * o.tw, ny * o.th];
    for (let r = 0; r < ny; r++) {
      const off = o.pattern === 'half' ? (r % 2) * 0.5 : 0;
      for (let c = -1; c <= nx; c++) tiles.push([(c + off) * o.tw, r * o.th, o.tw, o.th]);
    }
  }
  const ppm = o.ppm ?? Math.min(1400, 2048 / Math.max(period[0], period[1]));
  const Wp = Math.round(period[0] * ppm), Hp = Math.round(period[1] * ppm);
  const c = canvas(Wp, Hp), hc = canvas(Wp, Hp), rc = canvas(Wp, Hp);
  const ctx = c.getContext('2d'), hx = hc.getContext('2d'), rx = rc.getContext('2d');
  ctx.fillStyle = o.grout ?? '#c9c6c0'; ctx.fillRect(0, 0, Wp, Hp);
  hx.fillStyle = '#202020'; hx.fillRect(0, 0, Wp, Hp);
  const gr = Math.round(255 * 0.85);
  rx.fillStyle = `rgb(${gr},${gr},${gr})`; rx.fillRect(0, 0, Wp, Hp);
  const base0 = hexToHsl(o.base ?? '#ffffff');
  const jp = joint * ppm;
  const bevel = o.bevel ?? 2;
  const base2 = o.base2 ? hexToHsl(o.base2) : null;
  for (const [tx, ty, tw, th] of tiles) {
    const odd = base2 && ((Math.round(tx / tw) + Math.round(ty / th)) % 2 !== 0);
    const base = odd ? base2 : base0;
    const L = base.l + (R() - 0.5) * 2 * (o.varL ?? 0.02);
    const S = base.s + (R() - 0.5) * 2 * (o.varS ?? 0.02);
    const Hh = base.h + (R() - 0.5) * 2 * (o.varH ?? 0.004);
    const tint = [R(), R(), R(), R()];
    const rough = (o.gloss ?? 0.15) * (0.8 + R() * 0.4);
    const wob = o.wobble ?? 0;
    const wseed = R() * 1000;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const x = (tx + dx * period[0]) * ppm + jp / 2, y = (ty + dy * period[1]) * ppm + jp / 2;
      const w = tw * ppm - jp, h = th * ppm - jp;
      if (x > Wp || y > Hp || x + w < 0 || y + h < 0) continue;
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      ctx.fillStyle = hsl(Hh, S, L); ctx.fillRect(x, y, w, h);
      const surf = odd && o.surface2 !== undefined ? o.surface2 : o.surface;
      if (surf) surf(ctx, x, y, w, h, rng((tint[0] * 1e6) | 0), tint);
      ctx.restore();
      // hoogte: vlak met afgeschuinde rand (en golving bij zellige)
      hx.fillStyle = '#a0a0a0'; hx.fillRect(x, y, w, h);
      hx.fillStyle = '#d0d0d0'; hx.fillRect(x + bevel * 0.5, y + bevel * 0.5, w - bevel, h - bevel);
      hx.fillStyle = '#f0f0f0'; hx.fillRect(x + bevel, y + bevel, w - 2 * bevel, h - 2 * bevel);
      if (o.lippage) { // elke tegel ligt net iets scheef: reflecties breken per tegel
        const a = wseed * 0.0137, L = o.lippage * (0.4 + 0.6 * hash2(9, 9, wseed));
        const cx = x + w / 2, cy = y + h / 2, dx = Math.cos(a) * w / 2, dy = Math.sin(a) * h / 2;
        const g = hx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
        g.addColorStop(0, `rgba(0,0,0,${L})`); g.addColorStop(0.5, 'rgba(128,128,128,0)'); g.addColorStop(1, `rgba(255,255,255,${L})`);
        hx.save(); hx.beginPath(); hx.rect(x + bevel, y + bevel, w - 2 * bevel, h - 2 * bevel); hx.clip();
        hx.fillStyle = g; hx.fillRect(x, y, w, h); hx.restore();
      }
      if (wob > 0) {
        for (let k = 0; k < 6; k++) {
          const gx = x + w * (0.15 + 0.7 * hash2(k, 1, wseed)), gy = y + h * (0.15 + 0.7 * hash2(k, 2, wseed));
          const rr = Math.max(w, h) * (0.3 + 0.4 * hash2(k, 3, wseed));
          const g = hx.createRadialGradient(gx, gy, 0, gx, gy, rr);
          const up = hash2(k, 4, wseed) < 0.5;
          g.addColorStop(0, up ? `rgba(255,255,255,${wob})` : `rgba(0,0,0,${wob * 0.7})`);
          g.addColorStop(1, 'rgba(128,128,128,0)');
          hx.save(); hx.beginPath(); hx.rect(x + bevel, y + bevel, w - 2 * bevel, h - 2 * bevel); hx.clip();
          hx.fillStyle = g; hx.fillRect(x, y, w, h); hx.restore();
        }
      }
      const rv = Math.round(255 * Math.min(1, rough));
      rx.fillStyle = `rgb(${rv},${rv},${rv})`; rx.fillRect(x, y, w, h);
    }
  }
  if (o.speck) {
    for (let i = 0; i < Wp * Hp / 30; i++) {
      ctx.fillStyle = R() < 0.5 ? `rgba(0,0,0,${R() * o.speck})` : `rgba(255,255,255,${R() * o.speck})`;
      ctx.fillRect(R() * Wp, R() * Hp, 1 + R() * 1.5, 1 + R() * 1.5);
    }
  }
  if (o.smudge) smudgeRoughness(rx, Wp, Hp, o.smudge, (o.seed ?? 1) + 101, period);
  if (o.dirt) { // iets donkerder voegen onderaan de wand / in de hoeken: subtiele vervuiling
    ctx.globalCompositeOperation = 'multiply';
    smudgeColor(ctx, Wp, Hp, o.dirt, (o.seed ?? 1) + 202, period);
    ctx.globalCompositeOperation = 'source-over';
  }
  const t = {
    map: tex(c, true, period),
    normalMap: tex(heightToNormal(hc, o.normalStrength ?? 3), false, period),
    roughnessMap: tex(rc, false, period),
  };
  if (o.rotate) for (const k in t) { t[k].rotation = o.rotate; t[k].center.set(0, 0); }
  return t;
}

// Tileerbare ruisvlek-laag (grijs, 128 = neutraal) op lage resolutie
function noiseLayer(N, freq, seed, oct = 4, contrast = 1) {
  const c = canvas(N, N), x = c.getContext('2d'), id = x.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v = (fbm2(i / N * freq, j / N * freq, freq, seed, oct) - 0.5) * 2 * contrast;
    const g = Math.max(0, Math.min(255, 128 + v * 127)), k = (j * N + i) * 4;
    id.data[k] = id.data[k + 1] = id.data[k + 2] = g; id.data[k + 3] = 255;
  }
  x.putImageData(id, 0, 0);
  return c;
}
// Ruwheid: vlekken (vingers, kalk, poetsstrepen) en hier en daar een opgedroogde druppel
function smudgeRoughness(rx, Wp, Hp, amt, seed, period) {
  const n = noiseLayer(256, Math.max(2, Math.round(period[0] * 3)), seed, 5, 1.6);
  rx.save(); rx.globalAlpha = Math.min(1, amt); rx.globalCompositeOperation = 'overlay';
  rx.drawImage(n, 0, 0, Wp, Hp);
  rx.globalCompositeOperation = 'lighten'; rx.globalAlpha = 1;
  const R = rng(seed);
  for (let i = 0; i < Wp * Hp / 9000 * amt; i++) {
    const r = 1 + R() * 4, v = Math.round(140 + R() * 80);
    rx.fillStyle = `rgba(${v},${v},${v},${0.25 + R() * 0.4})`;
    rx.beginPath(); rx.arc(R() * Wp, R() * Hp, r, 0, Math.PI * 2); rx.fill();
  }
  rx.restore();
}
function smudgeColor(ctx, Wp, Hp, amt, seed, period) {
  const n = noiseLayer(256, Math.max(2, Math.round(period[0] * 2)), seed, 4, 1.2);
  const c = canvas(256, 256), x = c.getContext('2d');
  x.drawImage(n, 0, 0); x.globalCompositeOperation = 'screen'; x.fillStyle = `rgba(255,255,255,${1 - amt})`; x.fillRect(0, 0, 256, 256);
  ctx.drawImage(c, 0, 0, Wp, Hp);
}

export function tileMaterial(o) {
  const t = tileTextures(o);
  return new THREE.MeshPhysicalMaterial({
    ...t, roughness: 1, metalness: 0,
    normalScale: new THREE.Vector2(o.normalScale ?? 0.6, o.normalScale ?? 0.6),
    clearcoat: o.clearcoat ?? 0, clearcoatRoughness: 0.12,
    envMapIntensity: o.env ?? 0.8,
  });
}

/* Oppervlakken voor tegels (per tegel aangeroepen) */
export const SURF = {
  // zachte betonlook voor donkere tegels (minder vlekkerig)
  betonZacht: (ctx, x, y, w, h, R, t) => SURF.beton(ctx, x, y, w, h, R, t, 0.35),
  // betonlook: vlekkerige wolken en poriën
  beton: (ctx, x, y, w, h, R, tint, soft = 1) => {
    for (let i = 0; i < 26; i++) {
      const gx = x + R() * w, gy = y + R() * h, r = (0.1 + R() * 0.35) * Math.max(w, h);
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r * (soft < 1 ? 2.2 : 1));
      const d = R() < 0.5;
      g.addColorStop(0, d ? `rgba(60,58,54,${(0.05 + R() * 0.07) * soft})` : `rgba(255,255,250,${(0.04 + R() * 0.07) * soft})`);
      g.addColorStop(1, 'rgba(128,128,128,0)');
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    }
    for (let i = 0; i < w * h / 120; i++) {
      ctx.fillStyle = `rgba(40,38,35,${R() * 0.35})`;
      ctx.beginPath(); ctx.arc(x + R() * w, y + R() * h, 0.4 + R() * 1.1, 0, 7); ctx.fill();
    }
  },
  // marmer: zachte grijze aders
  marmer: (ctx, x, y, w, h, R) => {
    ctx.lineCap = 'round';
    for (let v = 0; v < 5; v++) {
      let px = x + R() * w, py = y - 10;
      const ang = 0.6 + R() * 0.6;
      ctx.strokeStyle = `rgba(105,108,115,${0.25 + R() * 0.4})`;
      ctx.lineWidth = 0.6 + R() * (v === 0 ? 3.5 : 1.6);
      ctx.beginPath(); ctx.moveTo(px, py);
      for (let s = 0; s < 40; s++) {
        px += Math.cos(ang) * w / 28 + (R() - 0.5) * w / 30;
        py += Math.sin(ang) * h / 28 + (R() - 0.5) * h / 40 + h / 50;
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    for (let i = 0; i < 8; i++) {
      const gx = x + R() * w, gy = y + R() * h, r = (0.2 + R() * 0.3) * w;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
      g.addColorStop(0, `rgba(200,200,205,${R() * 0.12})`); g.addColorStop(1, 'rgba(200,200,205,0)');
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    }
  },
  // terrazzo: steenslag in een paar tinten
  terrazzo: (colors) => (ctx, x, y, w, h, R) => {
    const n = w * h / 60;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = colors[(R() * colors.length) | 0];
      const cx = x + R() * w, cy = y + R() * h, r = 0.8 + Math.pow(R(), 3) * 7;
      ctx.beginPath();
      const k = 5 + ((R() * 4) | 0), rot = R() * 6;
      for (let j = 0; j < k; j++) {
        const a = rot + j / k * Math.PI * 2, rr = r * (0.6 + R() * 0.5);
        j ? ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr) : ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
      ctx.fill();
    }
  },
  // rijk marmer: wolken, zachte brede aders met een scherpe kern en dunne vertakkingen.
  // o.vein: aderkleur (rgb-string '90,92,98'), o.n: aantal hoofdaders, o.cloud: wolkkleur, o.warm: goudtint
  marmerRijk: (o = {}) => (ctx, x, y, w, h, R) => {
    const vc = o.vein ?? '96,98,104', cc = o.cloud ?? '190,190,196';
    const S = Math.max(w, h);
    for (let i = 0; i < 14; i++) {
      const gx = x + R() * w, gy = y + R() * h, r = (0.15 + R() * 0.45) * S;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
      g.addColorStop(0, `rgba(${cc},${0.05 + R() * 0.12})`); g.addColorStop(1, `rgba(${cc},0)`);
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    }
    if (o.warm) for (let i = 0; i < 6; i++) {
      const gx = x + R() * w, gy = y + R() * h, r = (0.1 + R() * 0.3) * S;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
      g.addColorStop(0, `rgba(${o.warm},${0.06 + R() * 0.08})`); g.addColorStop(1, `rgba(${o.warm},0)`);
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    }
    // vloeiende lijn: hoofdrichting met laagfrequente zijwaartse golving en een beetje ruis
    const flow = (px, py, ang, len, amp, steps = 90) => {
      const pts = [], f1 = 1 + R() * 2, f2 = 3 + R() * 4, p1 = R() * 6, p2 = R() * 6;
      const nx = -Math.sin(ang), ny = Math.cos(ang);
      let jit = 0;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        jit = jit * 0.85 + (R() - 0.5) * 0.04;
        const off = (Math.sin(t * f1 * 3.1 + p1) * 0.7 + Math.sin(t * f2 * 3.1 + p2) * 0.3 + jit) * amp;
        pts.push([px + Math.cos(ang) * len * t + nx * off, py + Math.sin(ang) * len * t + ny * off]);
      }
      return pts;
    };
    const stroke = (pts, lw, a, blur, col = vc) => {
      ctx.filter = blur ? `blur(${blur.toFixed(1)}px)` : 'none';
      ctx.strokeStyle = `rgba(${col},${a})`; ctx.lineWidth = lw; ctx.lineJoin = ctx.lineCap = 'round';
      ctx.beginPath(); pts.forEach(([a1, b1], i) => (i ? ctx.lineTo(a1, b1) : ctx.moveTo(a1, b1))); ctx.stroke();
    };
    const n = o.n ?? 3;
    for (let v = 0; v < n; v++) {
      const ang = (o.angle ?? 1.05) + (R() - 0.5) * 0.5;
      const len = S * 1.5;
      const px = x + w / 2 + (R() - 0.5) * w * 1.2 - Math.cos(ang) * len / 2, py = y + h / 2 + (R() - 0.5) * h * 0.6 - Math.sin(ang) * len / 2;
      const pts = flow(px, py, ang, len, S * (0.04 + R() * 0.08));
      const k = (o.strength ?? 1) * (v === 0 ? 1 : 0.55 + R() * 0.35);
      stroke(pts, S * 0.05 * k, 0.16 * k, S * 0.02);
      stroke(pts, S * 0.014 * k, 0.28 * k, S * 0.004);
      stroke(pts, Math.max(1, S * 0.003 * k), 0.55 * k, 0.6);
      // vertakkingen die zacht wegbuigen
      for (let b = 0; b < (o.branches ?? 4); b++) {
        const i0 = (R() * pts.length * 0.8) | 0, [bx, by] = pts[i0];
        const bang = ang + (R() < 0.5 ? -1 : 1) * (0.35 + R() * 0.5);
        const bp = flow(bx, by, bang, S * (0.15 + R() * 0.35), S * 0.02, 40);
        stroke(bp, S * 0.008, 0.14 * k, S * 0.004);
        stroke(bp, Math.max(0.7, S * 0.0016), (0.3 + R() * 0.25) * k, 0.4);
      }
    }
    // haarfijne aders
    for (let i = 0; i < (o.fine ?? 8); i++) {
      const pts = flow(x + R() * w, y + R() * h, (o.angle ?? 1.05) + (R() - 0.5) * 1.6, S * (0.2 + R() * 0.4), S * 0.02, 40);
      stroke(pts, 0.8, 0.1 + R() * 0.14, 0.3);
    }
    ctx.filter = 'none';
  },
  // fijne terrazzo: veel kleine korrels, wat grotere stukken en stof. o.dens: dichtheid, o.max: max straal (px)
  terrazzoRijk: (colors, o = {}) => (ctx, x, y, w, h, R) => {
    const n = w * h / (o.dens ?? 34);
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = colors[(R() * colors.length) | 0];
      const cx = x + R() * w, cy = y + R() * h, r = 0.6 + Math.pow(R(), 4) * (o.max ?? 11);
      ctx.beginPath();
      const k = 5 + ((R() * 4) | 0), rot = R() * 6;
      for (let j = 0; j < k; j++) {
        const a = rot + j / k * Math.PI * 2, rr = r * (0.55 + R() * 0.55);
        j ? ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr) : ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
      ctx.closePath(); ctx.fill();
    }
    for (let i = 0; i < n * 1.5; i++) {
      ctx.fillStyle = `rgba(${R() < 0.5 ? '70,60,55' : '255,252,246'},${0.1 + R() * 0.25})`;
      ctx.fillRect(x + R() * w, y + R() * h, 0.8, 0.8);
    }
  },
  // zellige: geglazuurd, kleurverschil binnen de tegel en donkere randjes
  zellige: (ctx, x, y, w, h, R) => {
    for (let i = 0; i < 6; i++) {
      const gx = x + R() * w, gy = y + R() * h, r = (0.3 + R() * 0.6) * w;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
      const d = R() < 0.55;
      g.addColorStop(0, d ? `rgba(10,40,30,${0.1 + R() * 0.25})` : `rgba(210,240,220,${0.06 + R() * 0.16})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    }
    ctx.strokeStyle = 'rgba(5,30,20,0.35)'; ctx.lineWidth = 2.5;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  },
  // houtlook (keramisch): nerf in de lengte
  hout: (ctx, x, y, w, h, R) => {
    const horiz = w > h;
    const len = horiz ? w : h, wid = horiz ? h : w;
    for (let i = 0; i < wid / 1.6; i++) {
      const p = (i / (wid / 1.6)) * wid + R() * 2;
      ctx.strokeStyle = R() < 0.5 ? `rgba(70,40,20,${R() * 0.22})` : `rgba(255,225,180,${R() * 0.14})`;
      ctx.lineWidth = 0.6 + R() * 1.6;
      ctx.beginPath();
      const ph = R() * 6, amp = 0.6 + R() * 1.6;
      for (let s = 0; s <= 30; s++) {
        const q = s / 30 * len, o2 = p + Math.sin(q * 0.02 + ph) * amp;
        horiz ? (s ? ctx.lineTo(x + q, y + o2) : ctx.moveTo(x + q, y + o2)) : (s ? ctx.lineTo(x + o2, y + q) : ctx.moveTo(x + o2, y + q));
      }
      ctx.stroke();
    }
    if (R() < 0.5) { // kwastje
      const kx = x + (horiz ? R() * w : w * (0.3 + R() * 0.4)), ky = y + (horiz ? h * (0.3 + R() * 0.4) : R() * h);
      ctx.fillStyle = 'rgba(60,32,15,0.35)';
      ctx.beginPath(); ctx.ellipse(kx, ky, horiz ? 5 : 2.5, horiz ? 2.5 : 5, 0, 0, 7); ctx.fill();
    }
  },
  // portugese / cementtegel-look: vierkant patroon in twee kleuren
  cement: (dark, light) => (ctx, x, y, w, h) => {
    ctx.fillStyle = light; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = dark;
    const cx = x + w / 2, cy = y + h / 2, s = w / 2;
    // hoekkwarten (vormen samen cirkels over de voegen)
    for (const [ax, ay] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
      ctx.beginPath(); ctx.arc(ax, ay, s * 0.62, 0, 7); ctx.fill();
    }
    ctx.fillStyle = light;
    for (const [ax, ay] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
      ctx.beginPath(); ctx.arc(ax, ay, s * 0.42, 0, 7); ctx.fill();
    }
    ctx.fillStyle = dark;
    for (const [ax, ay] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
      ctx.beginPath(); ctx.arc(ax, ay, s * 0.2, 0, 7); ctx.fill();
    }
    // ster in het midden
    ctx.beginPath();
    for (let j = 0; j < 8; j++) {
      const a = j / 8 * Math.PI * 2, r = j % 2 ? s * 0.18 : s * 0.5;
      j ? ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r) : ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = light; ctx.beginPath(); ctx.arc(cx, cy, s * 0.12, 0, 7); ctx.fill();
    // licht verweerd
    for (let i = 0; i < w * h / 40; i++) {
      ctx.fillStyle = `rgba(128,120,110,${Math.random() * 0.08})`;
      ctx.fillRect(x + Math.random() * w, y + Math.random() * h, 1.5, 1.5);
    }
  },
};

/* ------------------------------------------------------------------ */
/* Overige materialen                                                   */
/* ------------------------------------------------------------------ */

// Wandverf / kalkverf, licht wolkerig
export function plasterMaterial(hex, opts = {}) {
  const R = rng(opts.seed ?? 9);
  const N = 512, c = canvas(N, N), x = c.getContext('2d');
  x.fillStyle = hex; x.fillRect(0, 0, N, N);
  const img = x.getImageData(0, 0, N, N);
  const amp = opts.cloud ?? 0.05;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v = (fbm2(i / 64, j / 64, 8, 3) - 0.5) * 2 * amp * 255 + (R() - 0.5) * 6;
    const k = (j * N + i) * 4;
    img.data[k] += v; img.data[k + 1] += v; img.data[k + 2] += v;
  }
  x.putImageData(img, 0, 0);
  const hc = canvas(N, N), hx = hc.getContext('2d');
  const himg = hx.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v = fbm2(i / 16, j / 16, 32, 5) * 255; const k = (j * N + i) * 4;
    himg.data[k] = himg.data[k + 1] = himg.data[k + 2] = v; himg.data[k + 3] = 255;
  }
  hx.putImageData(himg, 0, 0);
  return new THREE.MeshStandardMaterial({
    map: tex(c, true, [1.5, 1.5]), normalMap: tex(heightToNormal(hc, 1.2), false, [0.6, 0.6]),
    normalScale: new THREE.Vector2(0.4, 0.4), roughness: opts.roughness ?? 0.92, envMapIntensity: 0.6,
  });
}

// Massief hout of fineer met nerf. dir: 'x' = nerf horizontaal
export function woodMaterial(o = {}) {
  const R = rng(o.seed ?? 4);
  const N = 1024, c = canvas(N, N), x = c.getContext('2d');
  const base = hexToHsl(o.base ?? '#c49a6c');
  // planken van ongeveer 15 cm
  const planks = o.planks ?? 6;
  for (let p = 0; p < planks; p++) {
    const y0 = p / planks * N, hgt = N / planks;
    x.fillStyle = hsl(base.h + (R() - 0.5) * 0.01, base.s * (0.9 + R() * 0.2), base.l * (0.93 + R() * 0.14));
    x.fillRect(0, y0, N, hgt);
    const ph = R() * 10, freq = 0.004 + R() * 0.004;
    for (let i = 0; i < 70; i++) {
      const yy = y0 + R() * hgt;
      x.strokeStyle = R() < 0.6 ? `rgba(60,30,10,${0.05 + R() * (o.contrast ?? 0.16)})` : `rgba(255,230,190,${R() * 0.1})`;
      x.lineWidth = 0.5 + R() * 2.2;
      x.beginPath();
      for (let s = 0; s <= 64; s++) {
        const xx = s / 64 * N;
        const yo = yy + Math.sin(xx * freq + ph + i * 0.13) * (4 + R() * 0.6) + Math.sin(xx * freq * 3.1 + i) * 1.4;
        s ? x.lineTo(xx, yo) : x.moveTo(xx, yo);
      }
      x.stroke();
    }
    if (o.gaps) { x.fillStyle = 'rgba(40,20,8,0.5)'; x.fillRect(0, y0, N, 1.5); }
  }
  for (let i = 0; i < 20000; i++) {
    x.fillStyle = `rgba(50,25,10,${R() * 0.08})`;
    x.fillRect(R() * N, R() * N, 1 + R() * 6, 0.8);
  }
  const t = tex(c, true, [o.size ?? 1.0, o.size ?? 1.0]);
  if (o.dir === 'y') { t.rotation = Math.PI / 2; }
  return new THREE.MeshPhysicalMaterial({
    map: t, roughness: o.roughness ?? 0.55, metalness: 0, clearcoat: o.clearcoat ?? 0.15, clearcoatRoughness: 0.4,
    envMapIntensity: 0.7,
  });
}

export function metalMaterial(kind) {
  const M = {
    chroom: { color: '#f2f4f6', roughness: 0.06, metalness: 1, env: 1.3 },
    rvs: { color: '#d7d9db', roughness: 0.28, metalness: 1, env: 1.1 },
    zwart: { color: '#1b1b1c', roughness: 0.48, metalness: 0.35, env: 0.6 },
    goud: { color: '#d9b26a', roughness: 0.24, metalness: 1, env: 1.2 },
    messing: { color: '#c9a35c', roughness: 0.32, metalness: 1, env: 1.1 },
  }[kind];
  return new THREE.MeshPhysicalMaterial({ color: M.color, roughness: M.roughness, metalness: M.metalness, envMapIntensity: M.env, clearcoat: kind === 'zwart' ? 0.2 : 0 });
}

export const CERAMIC = () => new THREE.MeshPhysicalMaterial({
  color: '#f7f7f5', roughness: 0.18, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 0.9,
});

export function matteMaterial(hex, roughness = 0.6, env = 0.6) {
  return new THREE.MeshPhysicalMaterial({ color: hex, roughness, metalness: 0, envMapIntensity: env, clearcoat: 0.05 });
}


export function fabricMaterial(hex) {
  const R = rng(77);
  const N = 256, c = canvas(N, N), x = c.getContext('2d');
  x.fillStyle = '#808080'; x.fillRect(0, 0, N, N);
  for (let i = 0; i < 9000; i++) { x.fillStyle = `rgba(${R() < 0.5 ? 0 : 255},${R() < 0.5 ? 0 : 255},0,${R() * 0.25})`; x.fillRect(R() * N, R() * N, 1, 2); }
  return new THREE.MeshStandardMaterial({
    color: hex, roughness: 1, normalMap: tex(heightToNormal(c, 4), false, [0.05, 0.05]),
    normalScale: new THREE.Vector2(0.7, 0.7), envMapIntensity: 0.4,
  });
}

/* ------------------------------------------------------------------ */
/* Renderer, omgeving en licht                                          */
/* ------------------------------------------------------------------ */

export let RENDER_W = 1600, RENDER_H = 1067; // 1,5x supersampling voor 1600x1067 (3:2)


// Camera met horizontale kijkrichting en 'shift lens': verticale lijnen blijven verticaal.
export function archCamera(camera, pos, target, shiftY = 0) {
  camera.position.set(...pos);
  camera.lookAt(target[0], pos[1], target[2]);
  camera.setViewOffset(RENDER_W, RENDER_H, 0, -shiftY * RENDER_H, RENDER_W, RENDER_H);
  camera.updateProjectionMatrix();
}

export const KELVIN = { warm: '#ffd9b0', neutraal: '#ffe8d0', koel: '#fff3e8' }; // 2700 / 3500 / 4000 K, camera-witbalans ca. 4500 K

// Inbouwspot: lichtgevend schijfje in het plafond en een spotlight naar beneden

/* ------------------------------------------------------------------ */
/* Ruimte: vloer, wanden met openingen, plafond, raam                   */
/* ------------------------------------------------------------------ */

/**
 * Wand als set boxen rond een of meer openingen.
 * side: 'back' (z = 0, u = x), 'left' (x = 0, u = z), 'right' (x = W, u = z)
 * holes: [{u0,u1,v0,v1}] · split: hoogte waarboven matTop geldt (tegels tot split, verf erboven)
 */
export function wall(scene, room, side, matLow, matTop, split, holes = [], T = 0.12, uSplits = []) {
  const len = side === 'back' ? room.w : room.d;
  const H = room.h;
  // verzamel horizontale banden tussen alle v-grenzen, en per band de u-intervallen die dicht zijn
  const vs = new Set([0, H, split]);
  holes.forEach((h) => { vs.add(h.v0); vs.add(h.v1); });
  const vlist = [...vs].filter((v) => v >= 0 && v <= H).sort((a, b) => a - b);
  for (let i = 0; i < vlist.length - 1; i++) {
    const v0 = vlist[i], v1 = vlist[i + 1];
    if (v1 - v0 < 1e-4) continue;
    const vm = (v0 + v1) / 2;
    let segs = [[0, len]];
    holes.filter((h) => vm > h.v0 && vm < h.v1).forEach((h) => {
      segs = segs.flatMap(([a, b]) => {
        const out = [];
        if (h.u0 > a) out.push([a, Math.min(b, h.u0)]);
        if (h.u1 < b) out.push([Math.max(a, h.u1), b]);
        return out;
      });
    });
    segs = segs.flatMap(([a, b]) => {
      const cuts = [a, ...uSplits.filter((u) => u > a && u < b), b];
      return cuts.slice(0, -1).map((c, i) => [c, cuts[i + 1]]);
    });
    for (const [a, b] of segs) {
      const pick = vm < split ? matLow : matTop;
      const mat = typeof pick === 'function' ? pick((a + b) / 2) : pick;
      if (b - a < 1e-4) continue;
      let m;
      if (side === 'back') m = boxMM(a, v0, -T, b, v1, 0, mat);
      else if (side === 'left') m = boxMM(-T, v0, a, 0, v1, b, mat);
      else m = boxMM(room.w, v0, a, room.w + T, v1, b, mat);
      scene.add(m);
    }
  }
}

// Vloer en plafond
export function floorCeil(scene, room, floorMat, ceilMat) {
  scene.add(boxMM(-0.15, -0.1, -0.15, room.w + 0.15, 0, room.d + 1.5, floorMat));
  const c = boxMM(-0.15, room.h, -0.15, room.w + 0.15, room.h + 0.1, room.d + 1.5, ceilMat);
  scene.add(c);
}

/**
 * Raam in de linker- of achterwand (opening moet al in de wand zitten).
 * Matglas dat licht doorlaat, met een zonnestraal (directional light) die schaduw geeft.
 */

/* ------------------------------------------------------------------ */
/* Meubels en sanitair                                                  */
/* ------------------------------------------------------------------ */

/**
 * Wastafelmeubel tegen de wand (lokaal: achterkant op z = 0, midden x = 0).
 * o.type: 'zwevend' | 'staand' · o.w, o.d, o.h (hoogte kast), o.top (bovenkant blad), o.mat (front)
 * o.blad: materiaal blad · o.sink: 'geintegreerd' | 'opzet' · o.drawers: 1 | 2 · o.panel (klassieke kaders)
 */
export function vanity(o) {
  const g = new THREE.Group();
  const w = o.w ?? 1.2, d = o.d ?? 0.46, top = o.top ?? 0.88, bladT = o.bladT ?? 0.03;
  const kastH = o.h ?? 0.46, y0 = o.type === 'staand' ? 0.0 : top - bladT - kastH;
  const body = o.body ?? o.mat;
  // korpus
  if (o.type === 'staand') {
    // poten en een open plank onderin, of een dichte kast
    const legH = o.legs ?? 0.18;
    const legMat = o.legMat ?? body;
    for (const sx of [-1, 1]) for (const sz of [0.04, d - 0.04]) g.add(box(0.04, legH, 0.04, legMat, sx * (w / 2 - 0.04), legH / 2, sz));
    g.add(box(w, top - bladT - legH, d, body, 0, legH + (top - bladT - legH) / 2, d / 2));
    o._front0 = legH; o._frontH = top - bladT - legH;
  } else {
    g.add(box(w, kastH, d, body, 0, y0 + kastH / 2, d / 2));
    o._front0 = y0; o._frontH = kastH;
  }
  // fronten met naden
  const nd = o.drawers ?? 2, gap = 0.004;
  const fh = (o._frontH - gap * (nd + 1)) / nd;
  for (let i = 0; i < nd; i++) {
    const fy = o._front0 + gap + fh / 2 + i * (fh + gap);
    g.add(box(w - 2 * gap, fh, 0.019, o.mat, 0, fy, d + 0.0095));
    if (o.panel) { // klassieke kaders
      const pm = o.mat;
      g.add(box(w - 0.12, 0.012, 0.01, pm, 0, fy + fh / 2 - 0.05, d + 0.022));
      g.add(box(w - 0.12, 0.012, 0.01, pm, 0, fy - fh / 2 + 0.05, d + 0.022));
      g.add(box(0.012, fh - 0.1, 0.01, pm, -w / 2 + 0.06, fy, d + 0.022));
      g.add(box(0.012, fh - 0.1, 0.01, pm, w / 2 - 0.06, fy, d + 0.022));
    }
    if (o.handle) {
      const hm = o.handle;
      if (o.knobs) g.add(cyl(0.012, 0.012, 0.02, hm, 0, fy, d + 0.03).rotateX(Math.PI / 2));
      else g.add(box(Math.min(0.32, w * 0.35), 0.012, 0.02, hm, 0, fy + fh / 2 - 0.03, d + 0.03));
    } else {
      // greeplijst: donkere sleuf boven het front
      g.add(box(w - 2 * gap, 0.012, 0.01, matteMaterial('#151515', 0.8), 0, fy + fh / 2 - 0.006, d + 0.014));
    }
  }
  // blad
  const blad = o.blad ?? CERAMIC();
  const bw = w + (o.bladOver ?? 0), bd = d + 0.01;
  if (o.sink === 'geintegreerd') {
    const sw = Math.min(0.5, w * 0.42), sd = 0.3, sz = bd / 2 + 0.03, cx = o.sinkX ?? 0;
    const yb = top - bladT / 2;
    // blad rond de wasbak
    g.add(box(bw / 2 + cx - sw / 2 + 0, bladT, bd, blad, (-bw / 2 + cx - sw / 2) / 2, yb, bd / 2));
    g.add(box(bw / 2 - cx - sw / 2, bladT, bd, blad, (bw / 2 + cx + sw / 2) / 2, yb, bd / 2));
    g.add(box(sw, bladT, sz - sd / 2, blad, cx, yb, (sz - sd / 2) / 2));
    g.add(box(sw, bladT, bd - (sz + sd / 2), blad, cx, yb, (bd + sz + sd / 2) / 2));
    // kom: open bak met afgeronde bodem
    const bowlH = 0.11;
    const inner = CERAMIC();
    const bowl = new THREE.Group();
    bowl.add(box(sw, 0.012, sd, inner, 0, top - bowlH, sz));
    bowl.add(box(sw, bowlH, 0.012, inner, 0, top - bowlH / 2, sz - sd / 2 + 0.006));
    bowl.add(box(sw, bowlH, 0.012, inner, 0, top - bowlH / 2, sz + sd / 2 - 0.006));
    bowl.add(box(0.012, bowlH, sd, inner, -sw / 2 + 0.006, top - bowlH / 2, sz));
    bowl.add(box(0.012, bowlH, sd, inner, sw / 2 - 0.006, top - bowlH / 2, sz));
    bowl.position.x = cx;
    g.add(bowl);
    g.add(cyl(0.02, 0.02, 0.004, metalMaterial(o.metal ?? 'chroom'), cx, top - bowlH + 0.008, sz));
    o._tapZ = 0.06; o._sinkZ = sz;
  } else {
    g.add(box(bw, bladT, bd, blad, 0, top - bladT / 2, bd / 2));
    // opzetkom
    const r = o.bowlR ?? 0.2;
    const pts = [];
    const prof = o.bowlShape === 'rond'
      ? (() => { // ronde kom met afgeronde rand (geen harde naad in de normalen)
        const q = [[0, 0], [r * 0.45, 0], [r * 0.8, 0.03], [r * 0.97, 0.08], [r * 0.995, 0.11]];
        const rc = r * 0.0275, cxr = r * 0.9725, cy = 0.11;
        for (let i = 1; i < 12; i++) { const a = Math.PI * i / 12; q.push([cxr + rc * Math.cos(a), cy + rc * Math.sin(a)]); }
        return q.concat([[r * 0.945, 0.11], [r * 0.92, 0.08], [r * 0.75, 0.035], [r * 0.4, 0.018], [0, 0.018]]);
      })()
      : [[0, 0], [r * 0.7, 0], [r * 0.95, 0.01], [r, 0.03], [r, 0.12], [r * 0.95, 0.12], [r * 0.95, 0.03], [r * 0.7, 0.02], [0, 0.02]];
    for (const [px, py] of prof) pts.push(new THREE.Vector2(px, py));
    const lg = new THREE.LatheGeometry(pts, 64);
    const bowl = shadowed(new THREE.Mesh(lg, o.bowlMat ?? CERAMIC()));
    bowl.position.set(o.sinkX ?? 0, top, d / 2 + 0.02);
    bowl.userData.noCast = true; // contactschaduw komt van een zachte schaduwvlek
    if (o.bowlScale) bowl.scale.set(o.bowlScale[0], 1, o.bowlScale[1]);
    g.add(bowl);
    o._tapZ = 0.05; o._sinkZ = d / 2 + 0.02;
  }
  return g;
}

// Kraan. type: 'wand' (uitloop uit de wand), 'hoog' (opbouw, hoge uitloop), 'kruis' (klassiek, kruisgrepen)
export function tap(type, metal, x, top, zWall = 0, reach = 0.18) {
  const m = metalMaterial(metal);
  const g = new THREE.Group();
  if (type === 'wand') {
    const y = top + 0.22;
    g.add(box(0.07, 0.07, 0.008, m, x, y, zWall + 0.004)); // rozet
    g.add(cyl(0.011, 0.011, reach, m, x, y, zWall + reach / 2, 24).rotateX(Math.PI / 2));
    g.children[1].position.set(x, y, zWall + reach / 2);
    g.add(cyl(0.012, 0.012, 0.04, m, x + 0.12, y, zWall + 0.02, 24).rotateX(Math.PI / 2));
    g.children[2].position.set(x + 0.12, y, zWall + 0.02);
    g.add(box(0.035, 0.035, 0.006, m, x + 0.12, y, zWall + 0.003));
    g.add(box(0.008, 0.008, 0.05, m, x + 0.12, y + 0.022, zWall + 0.035));
  } else if (type === 'hoog' || type === 'laag') {
    const z = zWall, hgt = type === 'hoog' ? 0.28 : 0.17;
    g.add(cyl(0.017, 0.019, hgt, m, x, top + hgt / 2, z));
    g.add(tube([[x, top + hgt - 0.01, z], [x, top + hgt + 0.04, z + 0.03], [x, top + hgt + 0.03, z + reach * 0.7], [x, top + hgt - 0.03, z + reach]], 0.0115, m));
    g.add(box(0.009, 0.009, 0.06, m, x, top + hgt - 0.05, z - 0.028).rotateX(-0.25));
    g.children[2].position.set(x, top + hgt - 0.05, z - 0.03);
  } else if (type === 'kruis') {
    const z = zWall;
    g.add(cyl(0.022, 0.026, 0.12, m, x, top + 0.06, z));
    g.add(tube([[x, top + 0.1, z], [x, top + 0.2, z + 0.02], [x, top + 0.19, z + reach * 0.8], [x, top + 0.13, z + reach]], 0.013, m));
    for (const sx of [-0.09, 0.09]) {
      g.add(cyl(0.016, 0.02, 0.06, m, x + sx, top + 0.03, z));
      g.add(box(0.07, 0.008, 0.008, m, x + sx, top + 0.07, z));
      g.add(box(0.008, 0.008, 0.07, m, x + sx, top + 0.07, z));
      g.add(cyl(0.008, 0.008, 0.02, matteMaterial('#f5f5f2', 0.2), x + sx, top + 0.085, z));
    }
  }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

// Spiegel met echte reflectie. shape: 'rect' | 'rond' | 'boog'. Lokaal: vlak in xy, voorkant +z.

// Hangtoilet: pot (afgeronde D-vorm), zitting en deksel. Lokaal: wand op z = 0.
export function toilet(mat = CERAMIC()) {
  const g = new THREE.Group();
  const s = new THREE.Shape();
  const w = 0.36, L = 0.53;
  s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(w / 2, L - w * 0.62);
  s.bezierCurveTo(w / 2, L - 0.02, 0.06, L, 0, L);
  s.bezierCurveTo(-0.06, L, -w / 2, L - 0.02, -w / 2, L - w * 0.62); s.lineTo(-w / 2, 0);
  const pot = new THREE.ExtrudeGeometry(s, { depth: 0.26, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 6, curveSegments: 32 });
  pot.rotateX(Math.PI / 2);
  const pm = shadowed(new THREE.Mesh(pot, mat));
  pm.position.set(0, 0.40, 0.0);
  pm.scale.set(1, 1, 1);
  g.add(pm);
  // onderkant iets smaller: tweede, kleinere vorm
  const lid = new THREE.ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 4, curveSegments: 32 });
  lid.rotateX(Math.PI / 2);
  const lm = shadowed(new THREE.Mesh(lid, mat));
  lm.position.set(0, 0.46, 0.01);
  lm.scale.set(0.98, 1, 0.97);
  g.add(lm);
  // naad tussen pot en zitting
  g.add(box(0.33, 0.006, 0.44, matteMaterial('#b5b5b2', 0.6), 0, 0.428, 0.24));
  return g;
}

// Bedieningsplaat voor het inbouwreservoir
export function flushPlate(metal, x, y, z = 0) {
  const g = new THREE.Group();
  const m = metalMaterial(metal);
  g.add(rbox(0.24, 0.16, 0.012, 0.004, m, x, y, z + 0.006));
  g.add(rbox(0.07, 0.09, 0.006, 0.003, m, x - 0.04, y, z + 0.014));
  g.add(rbox(0.07, 0.09, 0.006, 0.003, m, x + 0.04, y, z + 0.014));
  return g;
}

// Regendouche met wandarm, thermostaat en handdouche op stang. Lokaal: wand z = 0.
export function shower(metal, x, H, o = {}) {
  const m = metalMaterial(metal);
  const g = new THREE.Group();
  const armY = o.armY ?? 2.15, reach = o.reach ?? 0.38, r = o.headR ?? 0.15;
  if (o.exposed) { // opbouw: zichtbare stijgbuis van thermostaat naar de arm
    g.add(cyl(0.013, 0.013, armY - (o.mixY ?? 1.05), m, x, ((o.mixY ?? 1.05) + armY) / 2, 0.06, 20));
    const el = new THREE.Mesh(new THREE.SphereGeometry(0.016, 16, 10), m); el.position.set(x, armY, 0.06); g.add(el);
  }
  { const ro = cyl(0.03, 0.03, 0.01, m, x, armY, 0.005); ro.rotation.x = Math.PI / 2; if (!o.exposed) g.add(ro); }
  const arm = cyl(0.01, 0.01, reach, m, x, armY, reach / 2, 20); arm.rotation.x = Math.PI / 2; g.add(arm);
  if (o.square) g.add(rbox(r * 2, 0.012, r * 2, 0.004, m, x, armY - 0.02, reach));
  else g.add(cyl(r, r, 0.012, m, x, armY - 0.02, reach, 64));
  const face = new THREE.Mesh(o.square ? new THREE.PlaneGeometry(r * 1.8, r * 1.8) : new THREE.CircleGeometry(r * 0.9, 48), matteMaterial('#2a2a2a', 0.5));
  face.rotation.x = Math.PI / 2; face.position.set(x, armY - 0.0265, reach); g.add(face);
  // thermostaat
  const ty = o.mixY ?? 1.05;
  g.add(rbox(o.mixW ?? 0.32, 0.07, 0.05, 0.02, m, x + (o.mixX ?? 0), ty, 0.025));
  for (const sx of [-0.13, 0.13]) {
    const k = cyl(0.026, 0.026, 0.035, m, x + (o.mixX ?? 0) + sx, ty, 0.06, 32); k.rotation.x = Math.PI / 2; g.add(k);
  }
  // handdouche op een glijstang
  if (o.hand !== false) {
    const hx = x + (o.handX ?? 0.28);
    g.add(cyl(0.011, 0.011, 0.8, m, hx, 1.35, 0.045, 20));
    g.add(box(0.03, 0.03, 0.045, m, hx, 1.75, 0.022)); g.add(box(0.03, 0.03, 0.045, m, hx, 0.95, 0.022));
    const hs = cyl(0.016, 0.022, 0.22, m, hx, 1.58, 0.07, 24); g.add(hs);
    g.add(cyl(0.035, 0.035, 0.02, m, hx, 1.70, 0.075, 32).rotateX(0.6));
    g.children[g.children.length - 1].position.set(hx, 1.7, 0.08);
  }
  return g;
}

// Glazen douchewand (lokaal: paneel loopt in z-richting vanaf de achterwand), met profiel en stabilisatiestang

// Douchegoot (rvs-rooster) en een licht afschot-vlak
export function drain(x, z, len, metal = 'rvs', alongX = true) {
  const m = metalMaterial(metal);
  const g = new THREE.Group();
  g.add(alongX ? box(len, 0.003, 0.07, m, x, 0.0015, z) : box(0.07, 0.003, len, m, x, 0.0015, z));
  return g;
}

// Vrijstaand bad (ovaal, via lathe en schaal). o.feet: materiaal voor pootjes · o.outer: buitenkleur
export function bath(o = {}) {
  const g = new THREE.Group();
  const L = o.L ?? 1.7, W = o.W ?? 0.78, H = o.H ?? 0.6;
  const prof = [
    [0, 0], [0.62, 0], [0.78, 0.04], [0.9, 0.22], [0.97, 0.6], [1.0, 0.98], [1.0, 1.0], [0.92, 1.0], [0.9, 0.97],
    [0.86, 0.55], [0.76, 0.22], [0.6, 0.12], [0, 0.11],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(prof, 96);
  geo.scale(L / 2, H, W / 2);
  geo.computeVertexNormals();
  const outerMat = o.outer ?? CERAMIC();
  const mesh = shadowed(new THREE.Mesh(geo, outerMat));
  // binnenkant altijd wit: tweede lathe voor het binnenste deel
  const innerProf = prof.slice(7).map((v) => new THREE.Vector2(v.x * 0.999, v.y));
  const ig = new THREE.LatheGeometry(innerProf, 96); ig.scale(L / 2, H, W / 2); ig.computeVertexNormals();
  const inner = shadowed(new THREE.Mesh(ig, CERAMIC()));
  const lift = o.feet ? 0.1 : 0;
  mesh.position.y = lift; inner.position.y = lift + 0.0005;
  g.add(mesh, inner);
  if (o.feet) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const f = new THREE.Group();
      f.add(cyl(0.035, 0.022, 0.11, o.feet, 0, 0.055, 0));
      f.add(new THREE.Mesh(new THREE.SphereGeometry(0.03, 20, 12), o.feet));
      f.children[1].position.y = 0.012; f.children[1].castShadow = true;
      f.position.set(sx * L * 0.33, 0, sz * W * 0.27);
      g.add(f);
    }
  }
  return g;
}

// Vrijstaande badkraan op de vloer
export function bathFiller(metal, x, z, rotY = 0) {
  const m = metalMaterial(metal);
  const g = new THREE.Group();
  g.add(cyl(0.05, 0.05, 0.01, m, 0, 0.005, 0));
  g.add(cyl(0.018, 0.018, 0.9, m, 0, 0.45, 0));
  g.add(tube([[0, 0.89, 0], [0, 0.98, 0.04], [0, 0.97, 0.2], [0, 0.9, 0.24]], 0.014, m));
  g.add(cyl(0.025, 0.025, 0.06, m, 0, 0.75, 0.0));
  g.add(cyl(0.02, 0.026, 0.2, m, 0.04, 0.63, 0.02));
  g.position.set(x, 0, z); g.rotation.y = rotY;
  return g;
}

// Handdoekradiator (lokaal: wand z = 0)
export function towelRail(metal, x, y0, w = 0.5, h = 1.2, bars = 9) {
  const m = metalMaterial(metal);
  const g = new THREE.Group();
  for (const sx of [-w / 2, w / 2]) g.add(cyl(0.014, 0.014, h, m, x + sx, y0 + h / 2, 0.06, 20));
  for (let i = 0; i < bars; i++) {
    const b = cyl(0.009, 0.009, w, m, x, y0 + 0.06 + i * (h - 0.12) / (bars - 1), 0.06, 16);
    b.rotation.z = Math.PI / 2; g.add(b);
  }
  for (const sx of [-w / 2, w / 2]) for (const yy of [y0 + 0.1, y0 + h - 0.1]) {
    const s = cyl(0.008, 0.008, 0.06, m, x + sx, yy, 0.03, 12); s.rotation.x = Math.PI / 2; g.add(s);
  }
  return g;
}

// Handdoek over een stang of opgevouwen
export function towel(mat, w, h, x, y, z, fold = false) {
  const g = new THREE.Group();
  if (fold) {
    g.add(rbox(w, h, 0.03, 0.012, mat, x, y, z));
  } else {
    // over een stang: voor- en achterpand
    g.add(rbox(w, h, 0.018, 0.008, mat, x, y - h / 2, z + 0.012));
    g.add(rbox(w, h * 0.8, 0.018, 0.008, mat, x, y - h * 0.4, z - 0.012));
    g.add(rbox(w, 0.03, 0.04, 0.012, mat, x, y, z));
  }
  return g;
}

// Stapel opgevouwen handdoeken
export function towelStack(mats, x, y, z, w = 0.3, d = 0.22) {
  const g = new THREE.Group();
  mats.forEach((m, i) => g.add(rbox(w, 0.045, d, 0.02, m, x, y + 0.0225 + i * 0.046, z)));
  return g;
}

// Sansevieria in een pot
export function plant(x, z, o = {}) {
  const g = new THREE.Group();
  const potH = o.potH ?? 0.3, potR = o.potR ?? 0.13;
  g.add(cyl(potR, potR * 0.82, potH, o.potMat ?? matteMaterial('#d8d2c6', 0.85), 0, potH / 2, 0, 40));
  g.add(cyl(potR * 0.94, potR * 0.94, 0.01, matteMaterial('#3a2c22', 1), 0, potH - 0.015, 0, 32));
  const leafMat = new THREE.MeshStandardMaterial({ color: '#2f5a3a', roughness: 0.55, side: THREE.DoubleSide, envMapIntensity: 0.6 });
  const leafMat2 = new THREE.MeshStandardMaterial({ color: '#4a7a4c', roughness: 0.55, side: THREE.DoubleSide, envMapIntensity: 0.6 });
  const R = rng(o.seed ?? 3);
  const n = o.leaves ?? 11;
  for (let i = 0; i < n; i++) {
    const hgt = (o.h ?? 0.6) * (0.55 + R() * 0.45), wd = 0.045 + R() * 0.02;
    const s = new THREE.Shape();
    s.moveTo(-wd / 2, 0); s.quadraticCurveTo(-wd * 0.7, hgt * 0.6, 0, hgt); s.quadraticCurveTo(wd * 0.7, hgt * 0.6, wd / 2, 0); s.lineTo(-wd / 2, 0);
    const geo = new THREE.ShapeGeometry(s, 12);
    // lichte kromming
    const p = geo.attributes.position;
    for (let k = 0; k < p.count; k++) p.setZ(k, Math.pow(p.getY(k) / hgt, 2) * 0.05 + Math.abs(p.getX(k)) * 0.4);
    geo.computeVertexNormals();
    const leaf = new THREE.Mesh(geo, R() < 0.5 ? leafMat : leafMat2);
    leaf.castShadow = true; leaf.receiveShadow = true;
    const a = R() * Math.PI * 2, rr = R() * potR * 0.5;
    leaf.position.set(Math.cos(a) * rr, potH - 0.02, Math.sin(a) * rr);
    leaf.rotation.set((R() - 0.5) * 0.35, a + Math.PI / 2, (R() - 0.5) * 0.35);
    g.add(leaf);
  }
  g.position.set(x, o.y ?? 0, z);
  return g;
}

// Krukje van hout
export function stool(mat, x, z, h = 0.45, r = 0.16) {
  const g = new THREE.Group();
  g.add(cyl(r, r, 0.035, mat, 0, h - 0.0175, 0, 48));
  for (let i = 0; i < 3; i++) {
    const a = i / 3 * Math.PI * 2;
    const leg = cyl(0.016, 0.014, h - 0.03, mat, Math.cos(a) * r * 0.62, (h - 0.03) / 2, Math.sin(a) * r * 0.62, 16);
    leg.rotation.set(Math.sin(a) * 0.08, 0, -Math.cos(a) * 0.08);
    g.add(leg);
  }
  g.position.set(x, 0, z);
  return g;
}

// Wandlampje (bol of cilinder) met puntlicht

// Ledstrip onder een zwevend meubel

// Nis in de achterwand (opening moet in de wand zitten): binnenkant met tegels
export function niche(scene, hole, mat, depth = 0.1) {
  const { u0, u1, v0, v1 } = hole;
  scene.add(boxMM(u0, v0, -depth - 0.01, u1, v1, -depth, mat));
  scene.add(boxMM(u0, v0 - 0.01, -depth, u1, v0, 0, mat));
  scene.add(boxMM(u0, v1, -depth, u1, v1 + 0.01, 0, mat));
  scene.add(boxMM(u0 - 0.01, v0, -depth, u0, v1, 0, mat));
  scene.add(boxMM(u1, v0, -depth, u1 + 0.01, v1, 0, mat));
}

// Fles of zeeppompje (decoratie)
export function bottle(mat, x, y, z, h = 0.18, r = 0.032, capMat = null) {
  const g = new THREE.Group();
  g.add(cyl(r, r, h, mat, x, y + h / 2, z, 32));
  g.add(cyl(r * 0.35, r * 0.35, 0.03, capMat ?? mat, x, y + h + 0.015, z, 16));
  return g;
}

/* ------------------------------------------------------------------ */
/* Renderen en export                                                   */
/* ------------------------------------------------------------------ */





export function pageStyle() {
  const s = document.createElement('style');
  s.textContent = 'html,body{margin:0;background:#222;height:100%;display:flex;align-items:center;justify-content:center}canvas{max-width:100vw;max-height:100vh;width:auto!important;height:auto!important;aspect-ratio:3/2}';
  document.head.appendChild(s);
}

// Gemeenschappelijk einde van elke scène: renderen, export klaarzetten, eventueel automatisch opslaan


/* ------------------------------------------------------------------ */
/* Uitbreidingen ronde 3                                                */
/* ------------------------------------------------------------------ */

// Welke camera (1 = overzicht, 2 = detail) uit ?view=
export const VIEW = Number(new URLSearchParams(location.search).get('view') || 1);

// Camera met eigen brandpuntsafstand (fov in graden)
export function viewCamera(camera, pos, target, shiftY = 0, fov = null) {
  if (fov) camera.fov = fov;
  archCamera(camera, pos, target, shiftY);
}

// Houten lamellen tegen de achterwand (side 'back', u = x) of linkerwand ('left', u = z), met donkere achterplaat
export function slats(scene, side, u0, u1, v0, v1, mat, o = {}) {
  const sw = o.w ?? 0.04, gap = o.gap ?? 0.018, dep = o.depth ?? 0.028, back = o.back ?? matteMaterial('#1c1a18', 0.9);
  const B = (a0, b0, a1, b1, d0, d1, m) => side === 'left' ? boxMM(d0, b0, a0, d1, b1, a1, m) : boxMM(a0, b0, d0, a1, b1, d1, m);
  scene.add(B(u0, v0, u1, v1, 0, 0.008, back));
  for (let u = u0 + gap / 2; u + sw <= u1 + 1e-6; u += sw + gap) scene.add(B(u, v0, u + sw, v1, 0.008, 0.008 + dep, mat));
}

// Massief blok (bank, plateau) met afgeronde randen
export function slab(x0, y0, z0, x1, y1, z1, mat, r = 0.01) {
  const m = rbox(x1 - x0, y1 - y0, z1 - z0, r, mat, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return m;
}


/* ------------------------------------------------------------------ */
/* Ronde 4: fotorealistisch marmer + path tracing                       */
/* ------------------------------------------------------------------ */

// Gradiëntruis (Perlin) met permutatietabel; vloeiender dan waarderuis, geen blokjes.
function makePerlin(seed) {
  const R = rng(seed);
  const p = new Uint8Array(512), g = new Float32Array(512);
  const perm = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 512; i++) { p[i] = perm[i & 255]; g[i] = R() * Math.PI * 2; }
  const gx = new Float32Array(256), gy = new Float32Array(256);
  for (let i = 0; i < 256; i++) { gx[i] = Math.cos(g[i]); gy[i] = Math.sin(g[i]); }
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const a = p[p[X] + Y], b = p[p[X + 1] + Y], c = p[p[X] + Y + 1], d = p[p[X + 1] + Y + 1];
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10), v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const n00 = gx[a] * xf + gy[a] * yf, n10 = gx[b] * (xf - 1) + gy[b] * yf;
    const n01 = gx[c] * xf + gy[c] * (yf - 1), n11 = gx[d] * (xf - 1) + gy[d] * (yf - 1);
    const nx0 = n00 + (n10 - n00) * u, nx1 = n01 + (n11 - n01) * u;
    return nx0 + (nx1 - nx0) * v; // ongeveer -0,7..0,7
  };
}

function fbmP(n, x, y, oct, lac = 2.03, gain = 0.5) {
  let a = 0.5, f = 1, r = 0;
  for (let i = 0; i < oct; i++) { r += a * n(x * f + i * 19.1, y * f - i * 7.3); f *= lac; a *= gain; }
  return r;
}

const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Marmerpatroon (Calacatta-achtig) in een stuk canvas tekenen.
 * Domain-warped fbm; aders zijn iso-lijnen van het verwrongen veld: brede zachte wolken (diepte),
 * scherpe kern met wisselende dikte, dunne zijaders en fijne haarscheurtjes.
 * (ox, oy): positie van dit stuk in de 'steen' (meters), zodat platen uit één blok komen.
 */
function paintMarble(img, Wp, Hp, x0, y0, w, h, ppm, o, ox, oy, mirrorX = false) {
  const n1 = o._n1, n2 = o._n2, n3 = o._n3;
  const ang = o.angle ?? 0.9, ca = Math.cos(ang), sa = Math.sin(ang);
  const sc = o.scale ?? 1.0;
  const base = o.base ?? [244, 240, 233], vein = o.vein ?? [96, 92, 88], gold = o.gold ?? [160, 132, 92], cloud = o.cloud ?? [214, 208, 199];
  const strength = o.strength ?? 1;
  for (let j = 0; j < h; j++) {
    const py = y0 + j; if (py < 0 || py >= Hp) continue;
    for (let i = 0; i < w; i++) {
      const px = x0 + i; if (px < 0 || px >= Wp) continue;
      const li = mirrorX ? (w - 1 - i) : i;
      // meters in de steen
      let X = (ox + li / ppm) * sc, Y = (oy + (h - 1 - j) / ppm) * sc;
      // draaien en anisotroop rekken (aders lopen schuin, langgerekt)
      const U = (X * ca - Y * sa) * 0.55, V = (X * sa + Y * ca) * 1.25;
      // domain warp
      const qx = fbmP(n1, U * 0.9, V * 0.9, 4), qy = fbmP(n1, U * 0.9 + 5.2, V * 0.9 + 1.3, 4);
      const rx = fbmP(n2, U * 1.1 + 3.0 * qx + 1.7, V * 1.1 + 3.0 * qy + 9.2, 4);
      const ry = fbmP(n2, U * 1.1 + 3.0 * qx + 8.3, V * 1.1 + 3.0 * qy + 2.8, 4);
      const F = V * 0.62 + 1.25 * fbmP(n3, U * 0.7 + 2.2 * rx, V * 0.7 + 2.2 * ry, 5);
      // hoofdaders: iso-lijnen van F (periodiek), afstand tot dichtstbijzijnde lijn
      const per = o.period ?? 1.15;
      const fr = F / per - Math.floor(F / per);
      const d = Math.abs(fr - 0.5) * per; // 0 op de ader
      const wv = 0.5 + 0.5 * fbmP(n2, U * 0.8 + 40, V * 0.8, 3) * 2.2; // breedte-variatie
      const wcore = Math.max(0.0015, 0.022 * wv * wv * wv);
      const core = (1 - sstep(0, wcore, d)) * sstep(0.12, 0.42, wv);
      const halo = (1 - sstep(0, wcore * 5 + 0.035, d)) * 0.6 * sstep(0.1, 0.55, wv);
      const deep = (1 - sstep(0, 0.26, d)) * 0.42 * sstep(0.0, 0.5, wv); // diepe, wazige ader onder het oppervlak
      // zijaders: tweede veld
      const G = fbmP(n3, U * 1.8 + 1.6 * rx + 11, V * 1.8 + 1.6 * qy, 5);
      const dg = Math.abs(G - 0.03);
      const side = (1 - sstep(0, 0.004 + 0.004 * wv, dg)) * 0.4 * sstep(0.62, 0.8, 0.5 + qx + 0.4 * rx);
      // haarscheurtjes: geribde ruis op hoge frequentie
      const hr = 1 - Math.abs(fbmP(n1, U * 6.5 + 4 * rx, V * 6.5 + 4 * ry, 3) * 2.4);
      const hair = Math.pow(Math.max(0, hr), 40) * 0.22;
      // wolkige grondkleur
      const cl = fbmP(n2, X * 1.6 + 20, Y * 1.6, 4);
      const warmth = 0.5 + cl * 0.9;
      // kleuren mengen
      let r = base[0] + cl * 9, g = base[1] + cl * 9, b = base[2] + cl * 7 - warmth * 3;
      const mix = (c, t) => { r += (c[0] - r) * t; g += (c[1] - g) * t; b += (c[2] - b) * t; };
      mix(cloud, Math.min(1, (deep + halo * 0.6) * strength));
      const goldT = sstep(0.35, 0.75, 0.5 + rx);
      const vc = [vein[0] + (gold[0] - vein[0]) * goldT, vein[1] + (gold[1] - vein[1]) * goldT, vein[2] + (gold[2] - vein[2]) * goldT];
      mix(vc, Math.min(1, (halo * 0.35 + side * 0.7 + hair) * strength));
      mix(vc, Math.min(1, core * 0.92 * strength));
      const k = (py * Wp + px) * 4;
      img[k] = r; img[k + 1] = g; img[k + 2] = b; img[k + 3] = 255;
    }
  }
}

/**
 * Marmeren wandplaten 'book-matched' (o.slabW x o.slabH meter): plaat A en gespiegelde plaat B.
 * Of vloertegels (o.tiles = true): elk tegel een ander stuk uit de steen.
 * Geeft een MeshPhysicalMaterial (gepolijst: lage ruwheid + clearcoat).
 */
export function marbleMaterial(o = {}) {
  const sw = o.slabW ?? 1.2, sh = o.slabH ?? 2.6;
  const nx = o.tiles ? (o.nx ?? 2) : 2, ny = o.tiles ? (o.ny ?? 2) : 1;
  const period = [sw * nx, sh * ny];
  const ppm = o.ppm ?? Math.floor(2048 / Math.max(period[0], period[1]));
  const Wp = Math.round(period[0] * ppm), Hp = Math.round(period[1] * ppm);
  o._n1 = makePerlin((o.seed ?? 1) * 3 + 1); o._n2 = makePerlin((o.seed ?? 1) * 3 + 2); o._n3 = makePerlin((o.seed ?? 1) * 3 + 3);
  const c = canvas(Wp, Hp), x = c.getContext('2d');
  const id = x.createImageData(Wp, Hp);
  const R = rng(o.seed ?? 1);
  const pw = Math.round(sw * ppm), ph = Math.round(sh * ppm);
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
    const x0 = tx * pw, y0 = Hp - (ty + 1) * ph;
    if (o.tiles) paintMarble(id.data, Wp, Hp, x0, y0, pw, ph, ppm, o, R() * 40, R() * 40, false);
    else paintMarble(id.data, Wp, Hp, x0, y0, pw, ph, ppm, o, o.ox ?? 0, o.oy ?? 0, tx === 1);
  }
  x.putImageData(id, 0, 0);
  // naden: heel dunne, iets donkerdere lijn met lichte schaduwrand
  const jw = Math.max(1, (o.joint ?? 0.0015) * ppm);
  x.fillStyle = o.jointColor ?? 'rgba(150,144,136,0.85)';
  for (let tx = 0; tx <= nx; tx++) x.fillRect(tx * pw - jw / 2, 0, jw, Hp);
  for (let ty = 0; ty <= ny; ty++) x.fillRect(0, Hp - ty * ph - jw / 2, Wp, jw);
  x.fillStyle = 'rgba(0,0,0,0.06)';
  for (let tx = 0; tx <= nx; tx++) x.fillRect(tx * pw + jw / 2, 0, jw, Hp);
  const map = tex(c, true, period);
  if (o.offset) map.offset.set(o.offset[0] / period[0], o.offset[1] / period[1]);
  return new THREE.MeshPhysicalMaterial({
    map, roughness: o.roughness ?? 0.22, metalness: 0,
    clearcoat: o.clearcoat ?? 0.85, clearcoatRoughness: o.clearcoatRoughness ?? 0.035,
    specularIntensity: 1, ior: 1.5, envMapIntensity: 0.8,
  });
}

// Lichtgevend materiaal (path tracer telt emissive mee)
export function emissiveMaterial(hex, intensity = 5) {
  return new THREE.MeshStandardMaterial({ color: '#000000', emissive: hex, emissiveIntensity: intensity, roughness: 1 });
}

export function setup(opts = {}) {
  if (opts.w) { RENDER_W = opts.w; RENDER_H = opts.h; }
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(RENDER_W, RENDER_H, false);
  renderer.toneMapping = opts.toneMapping ?? THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = opts.exposure ?? 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#202020');
  // three r160 kent deze nog niet; de path tracer leest ze wel
  scene.backgroundRotation = new THREE.Euler(); scene.environmentRotation = new THREE.Euler();
  // fysieke camera: scherptediepte in de path tracer (fStop, focusDistance); in raster gewoon perspectief
  const camera = new PhysicalCamera(opts.fov ?? 52, RENDER_W / RENDER_H, 0.05, 60);
  camera.fStop = opts.fStop ?? 8; camera.apertureBlades = 7; camera.focusDistance = opts.focus ?? 2.5;
  return { renderer, scene, camera };
}

// Inbouwspot: lichtgevend schijfje + fysieke spot met kleine straal (zachte schaduwranden)
export function spot(scene, x, z, H, color, intensity = 6, opts = {}) {
  scene.add(cyl(0.045, 0.045, 0.012, matteMaterial('#ecebe8', 0.5), x, H - 0.005, z));
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.03, 24), emissiveMaterial(color, opts.glow ?? 5));
  disc.rotation.x = Math.PI / 2; disc.position.set(x, H - 0.0115, z);
  scene.add(disc);
  if (opts.off) return null; // lamp uit: alleen de armatuur (geen lamp met vermogen 0: die geeft NaN in de path tracer)
  const s = new PhysicalSpotLight(color, intensity, 0, opts.angle ?? 0.62, opts.penumbra ?? 0.7, 2);
  s.radius = opts.radius ?? 0.025;
  s.position.set(x, H - 0.02, z);
  s.target.position.set(x + (opts.tx ?? 0), 0, z + (opts.tz ?? 0));
  scene.add(s, s.target);
  return s;
}

/**
 * Raam (opening moet al in de wand zitten): matglas als vlakke lichtbron (RectAreaLight) + lichtgevend glas.
 */
export function windowLight(scene, room, side, hole, o = {}) {
  const T = 0.12;
  const frameMat = matteMaterial(o.frame ?? '#f2f1ee', 0.45);
  const revealMat = o.reveal ?? frameMat;
  const g = new THREE.Group();
  const w = hole.u1 - hole.u0, h = hole.v1 - hole.v0, uc = (hole.u0 + hole.u1) / 2;
  g.add(box(w, 0.01, T, revealMat, 0, -h / 2 + 0.005, -T / 2));
  g.add(box(w, 0.01, T, revealMat, 0, h / 2 - 0.005, -T / 2));
  g.add(box(0.01, h, T, revealMat, -w / 2 + 0.005, 0, -T / 2));
  g.add(box(0.01, h, T, revealMat, w / 2 - 0.005, 0, -T / 2));
  if (o.sill) g.add(box(w + 0.04, 0.02, T + 0.03, o.sill, 0, -h / 2 - 0.01, -T / 2 + 0.015));
  const fw = 0.055, fz = -T + 0.03;
  g.add(box(w, fw, 0.06, frameMat, 0, h / 2 - fw / 2, fz));
  g.add(box(w, fw, 0.06, frameMat, 0, -h / 2 + fw / 2, fz));
  g.add(box(fw, h, 0.06, frameMat, -w / 2 + fw / 2, 0, fz));
  g.add(box(fw, h, 0.06, frameMat, w / 2 - fw / 2, 0, fz));
  if (o.mullion) g.add(box(fw * 0.8, h, 0.06, frameMat, 0, 0, fz));
  const gw = w - 2 * fw, gh = h - 2 * fw;
  const glowMat = emissiveMaterial(o.glow ?? '#f2f5fa', o.glowI ?? 3);
  if (o.frosted !== false) { glowMat.emissiveMap = frostedTex(gw / gh); glowMat.emissive.set('#ffffff'); }
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(gw, gh), glowMat);
  glow.position.set(0, 0, fz - 0.012);
  g.add(glow);
  const area = new THREE.RectAreaLight(o.glow ?? '#f2f5fa', o.intensity ?? 12, gw, gh);
  area.position.set(0, 0, fz - 0.008); // kijkt standaard naar -z; draai naar binnen (+z)
  area.lookAt(0, 0, 10);
  g.add(area);
  if (side === 'left') { g.rotation.y = Math.PI / 2; g.position.set(0, (hole.v0 + hole.v1) / 2, uc); }
  else { g.position.set(uc, (hole.v0 + hole.v1) / 2, 0); }
  scene.add(g);
  // alleen voor de rasterversie: zacht daglicht van buiten met schaduw (de path tracer rekent dit zelf)
  const c = side === 'left' ? new THREE.Vector3(0, (hole.v0 + hole.v1) / 2, uc) : new THREE.Vector3(uc, (hole.v0 + hole.v1) / 2, 0);
  const inward = side === 'left' ? new THREE.Vector3(1, -0.55, 0.15) : new THREE.Vector3(0.15, -0.55, 1);
  const day = new THREE.SpotLight(o.glow ?? '#f2f5fa', o.dayI ?? 30, 0, 0.75, 1.0, 2);
  day.position.copy(c).addScaledVector(inward, -1.3);
  day.target.position.copy(c).addScaledVector(inward, 2);
  day.castShadow = true; day.shadow.mapSize.set(2048, 2048); day.shadow.radius = 14; day.shadow.blurSamples = 24;
  day.shadow.bias = -0.0003; day.shadow.normalBias = 0.02; day.shadow.camera.near = 0.3; day.shadow.camera.far = 8;
  day.userData.rasterOnly = true; day.target.userData.rasterOnly = true;
  scene.add(day, day.target);
  return { area, glow };
}

// Matglas: daglicht dat van boven helderder is, met vage groene en grijze vormen erachter (bomen, buren)
function frostedTex(aspect) {
  const W = 512, H = Math.round(512 / aspect), c = canvas(W, H), x = c.getContext('2d'), R = rng(77);
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#fbfcfd'); g.addColorStop(0.55, '#eef1f2'); g.addColorStop(1, '#dfe3e1');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.filter = 'blur(28px)';
  for (let i = 0; i < 9; i++) {
    x.fillStyle = i % 3 === 0 ? 'rgba(150,160,150,0.35)' : 'rgba(120,145,115,0.32)';
    x.beginPath(); x.ellipse(R() * W, H * (0.55 + R() * 0.5), 40 + R() * 90, 50 + R() * 80, 0, 0, Math.PI * 2); x.fill();
  }
  x.fillStyle = 'rgba(255,255,255,0.5)'; x.fillRect(-40, -40, W + 80, H * 0.3);
  x.filter = 'none';
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Zachte contactschaduw (alleen raster): donkere, vervaagde vlek vlak boven een horizontaal vlak.
// shape 'ellips' of 'rect'; sx/sz: afmetingen van de vlek in meter (inclusief zachte rand)
const _csTex = {};
function contactTex(shape, aspect) {
  const key = shape + aspect.toFixed(2);
  if (_csTex[key]) return _csTex[key];
  const W = 256, H = Math.max(16, Math.round(256 / aspect)), c = canvas(W, H), x = c.getContext('2d');
  const b = Math.min(W, H) * 0.16;
  x.filter = `blur(${b}px)`;
  x.fillStyle = '#000';
  if (shape === 'rect') x.fillRect(b * 1.6, b * 1.6, W - b * 3.2, H - b * 3.2);
  else { x.beginPath(); x.ellipse(W / 2, H / 2, W / 2 - b * 1.6, H / 2 - b * 1.6, 0, 0, Math.PI * 2); x.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return (_csTex[key] = t);
}
export function contactShadow(scene, x, y, z, sx, sz, opacity = 0.45, shape = 'ellips', rotY = 0) {
  const mat = new THREE.MeshBasicMaterial({ color: '#000', alphaMap: null, map: null, transparent: true, opacity: Math.min(1, opacity * Number(new URLSearchParams(location.search).get('cso') || 1)), depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const tex = contactTex(shape, sx / sz);
  mat.alphaMap = tex; mat.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a *= texture2D( alphaMap, vAlphaMapUv ).a;'); };
  const m = new THREE.Mesh(new THREE.PlaneGeometry(sx, sz), mat);
  m.rotation.set(-Math.PI / 2, 0, rotY); m.position.set(x, y + 0.0015, z);
  m.userData.decal = true; m.userData.rasterOnly = true; m.renderOrder = 2;
  scene.add(m);
  return m;
}

// Spiegel: echt spiegelend materiaal (path tracer rekent de reflectie)
export function mirror(w, h, shape = 'rect', frameMat = null, frameW = 0.02) {
  const g = new THREE.Group();
  let geo;
  if (shape === 'rond') geo = new THREE.CircleGeometry(w / 2, 128);
  else geo = new THREE.PlaneGeometry(w, h);
  const mm = new THREE.MeshPhysicalMaterial({ color: '#eef0ef', metalness: 1, roughness: 0.0 });
  const m = new THREE.Mesh(geo, mm); m.position.z = 0.0145; m.userData.mirror = true; g.add(m); // net voor de achterplaat: geen z-fighting
  // achterplaat (dikte), net kleiner dan de spiegel
  const back = cyl(w / 2 - 0.004, w / 2 - 0.004, 0.012, matteMaterial('#2a2724', 0.7), 0, 0, 0.006, 96); back.rotation.x = Math.PI / 2;
  if (shape === 'rond') g.add(back);
  if (frameMat) {
    if (shape === 'rond') { const f = new THREE.Mesh(new THREE.TorusGeometry(w / 2 + frameW / 2, frameW / 2, 24, 160), frameMat); f.position.z = 0.014; f.scale.z = 1.4; g.add(f); }
  }
  return g;
}

export function glassMaterial(tint = '#f4faf7') {
  return new THREE.MeshPhysicalMaterial({
    color: tint, metalness: 0, roughness: 0.0, transmission: 1, thickness: 0.008, ior: 1.5,
    attenuationColor: '#dcefe6', attenuationDistance: 2.5, side: THREE.DoubleSide,
  });
}

export function glassPanel(o) {
  const g = new THREE.Group();
  const len = o.len ?? 1.0, h = o.h ?? 2.0, y0 = o.y0 ?? 0.02;
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.008, h, len), glassMaterial(o.tint));
  glass.position.set(0, y0 + h / 2, len / 2);
  g.add(glass);
  const pm = o.profileMat;
  if (pm) { // stalen kader met roeden (industrieel)
    const pw = o.profileW ?? 0.022;
    g.add(box(pw, pw, len, pm, 0, y0 + h - pw / 2, len / 2));
    g.add(box(pw, pw, len, pm, 0, y0 + pw / 2, len / 2));
    g.add(box(pw, h, pw, pm, 0, y0 + h / 2, pw / 2));
    g.add(box(pw, h, pw, pm, 0, y0 + h / 2, len - pw / 2));
    for (const f of (o.bars ?? [])) g.add(box(pw * 0.7, pw * 0.7, len, pm, 0, y0 + h * f, len / 2));
    for (const f of (o.vbars ?? [])) g.add(box(pw * 0.7, h, pw * 0.7, pm, 0, y0 + h / 2, len * f));
  } else if (o.wallProfile) g.add(box(0.02, h, 0.025, o.wallProfile, 0, y0 + h / 2, 0.0125));
  if (o.floorProfile) g.add(box(0.02, 0.012, len, o.floorProfile, 0, 0.006, len / 2));
  if (o.stab) {
    const s = cyl(0.009, 0.009, o.stabLen ?? 0.8, o.stab, 0, y0 + h - 0.05, len - 0.08, 16);
    s.rotation.z = Math.PI / 2; s.position.set(-(o.stabLen ?? 0.8) / 2 * (o.stabSide ?? 1), y0 + h - 0.05, len - 0.08);
    g.add(s);
  }
  return g;
}

// Wandlampje: opaalglazen bol (doorschijnend + gloed) met een puntlicht erin
export function sconce(scene, metal, x, y, zWall, color, intensity = 1.2, rotY = 0) {
  const g = new THREE.Group();
  const m = metalMaterial(metal);
  const ro = cyl(0.04, 0.04, 0.012, m, 0, 0, 0.006); ro.rotation.x = Math.PI / 2; g.add(ro);
  const arm = cyl(0.008, 0.008, 0.1, m, 0, 0, 0.05); arm.rotation.x = Math.PI / 2; g.add(arm);
  const glob = new THREE.Mesh(new THREE.SphereGeometry(0.06, 48, 24), new THREE.MeshPhysicalMaterial({
    color: '#fffaf2', emissive: color, emissiveIntensity: 2.2, roughness: 0.6, transmission: 0.85, thickness: 0.01, ior: 1.45,
  }));
  glob.position.set(0, 0.03, 0.12); glob.userData.globe = true; g.add(glob);
  g.position.set(x, y, zWall); g.rotation.y = rotY;
  scene.add(g);
  const p = new THREE.PointLight(color, intensity, 0, 2);
  const off = new THREE.Vector3(0, 0.03, 0.12).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
  p.position.set(x + off.x, y + off.y, zWall + off.z);
  scene.add(p);
  return g;
}

// Ledstrip onder een zwevend meubel: lichtgevende strip + smalle vlakke lichtbron naar beneden
export function ledStrip(scene, x, y, z, w, color, intensity = 1.5) {
  const strip = new THREE.Mesh(new THREE.BoxGeometry(w, 0.006, 0.012), emissiveMaterial(color, 6));
  strip.position.set(x, y, z); scene.add(strip);
  const a = new THREE.RectAreaLight(color, intensity, w, 0.012);
  a.position.set(x, y - 0.004, z); a.lookAt(x, -10, z);
  scene.add(a);
  return strip;
}

/* Export ------------------------------------------------------------ */

function shrinkTo(src, w, h) {
  const c = canvas(w, h), x = c.getContext('2d');
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, w, h);
  return c;
}

// Lichte vignettering en fijne korrel, zoals bij een echte camera
function photoFinish(src, o = {}) {
  const w = src.width, h = src.height;
  const c = canvas(w, h), x = c.getContext('2d');
  x.drawImage(src, 0, 0);
  const g = x.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.45, w / 2, h / 2, Math.hypot(w, h) * 0.56);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${o.vignette ?? 0.2})`);
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  if (o.grain !== 0) {
    const id = x.getImageData(0, 0, w, h), d = id.data, R = rng(5);
    const a = o.grain ?? 2.2;
    for (let i = 0; i < d.length; i += 4) { const n = (R() + R() - 1) * a; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
    x.putImageData(id, 0, 0);
  }
  return c;
}

async function encode(c, maxBytes, q0 = 0.88) {
  let q = q0, data;
  for (;;) {
    data = c.toDataURL('image/webp', q);
    const bytes = Math.round((data.length - data.indexOf(',') - 1) * 0.75);
    if (bytes <= maxBytes || q <= 0.5) return { data, q, bytes };
    q = Math.round((q - 0.03) * 100) / 100;
  }
}

export function installExport(renderer, base, o = {}) {
  window.exportAll = async () => {
    const full = photoFinish(renderer.domElement, o);
    const sizes = o.sizes ?? [[1600, 1067, 290], [800, 533, 100], [400, 267, 34]]; // breedte, hoogte, max kB
    const out = [], list = [];
    let prev = full;
    for (const [w, h, kb] of sizes) { prev = shrinkTo(prev, w, h); list.push([prev, w, kb * 1024]); }
    for (const [c, w, max] of list) {
      const { data, q, bytes } = await encode(c, max);
      const name = `${base}-${w}.webp`;
      const r = await fetch('/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, data }) });
      out.push({ name, q, bytes, ok: (await r.json()).ok });
    }
    return out;
  };
}

function log(msg) {
  msg = 'v' + VIEW + ' ' + msg; console.log(msg);
  fetch('/log', { method: 'POST', body: String(msg) }).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Fotonabewerking: zoals een camera + raw-ontwikkeling                 */
/* ------------------------------------------------------------------ */

const QUAD_VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Gaussische vervaging in één richting (voor bloom/halo)
function blurMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null }, dir: { value: new THREE.Vector2() }, thresh: { value: 0 } },
    vertexShader: QUAD_VS, depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: /* glsl */`
      uniform sampler2D tSrc; uniform vec2 dir; uniform float thresh; varying vec2 vUv;
      vec3 tap(vec2 uv){ vec3 c = texture2D(tSrc, uv).rgb; if (thresh > 0.0) { float l = dot(c, vec3(0.2126,0.7152,0.0722)); c *= smoothstep(thresh, thresh * 2.5, l); } return min(c, vec3(60.0)); }
      void main(){
        vec3 s = tap(vUv) * 0.2270270270;
        s += (tap(vUv + dir * 1.3846153846) + tap(vUv - dir * 1.3846153846)) * 0.3162162162;
        s += (tap(vUv + dir * 3.2307692308) + tap(vUv - dir * 3.2307692308)) * 0.0702702703;
        gl_FragColor = vec4(s, 1.0);
      }`,
  });
}

// Eindbeeld: lichte tonvervorming, chromatische aberratie, bloom, belichting, AgX-tonemapping met 'look',
// witbalans, cos^4-vignettering en luminantie-afhankelijke korrel (in sRGB).
function compositeMaterial(o) {
  return new THREE.ShaderMaterial({
    uniforms: {
      tSrc: { value: null }, tB0: { value: null }, tB1: { value: null }, tB2: { value: null }, tB3: { value: null },
      bloom: { value: o.bloom ?? 0.035 }, ca: { value: o.ca ?? 0.0009 }, distort: { value: o.distort ?? -0.012 },
      exposure: { value: o.exposure ?? 1.0 }, vign: { value: o.vignette ?? 0.32 }, grain: { value: o.grain ?? 0.022 },
      contrast: { value: o.contrast ?? 1.22 }, sat: { value: o.saturation ?? 1.08 }, wb: { value: new THREE.Vector3(...(o.wb ?? [1, 1, 1])) },
      lift: { value: o.lift ?? 0.012 }, res: { value: new THREE.Vector2(RENDER_W, RENDER_H) }, seed: { value: o.seed ?? 7.0 },
    },
    vertexShader: QUAD_VS, depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: /* glsl */`
      uniform sampler2D tSrc, tB0, tB1, tB2, tB3;
      uniform float bloom, ca, distort, exposure, vign, grain, contrast, sat, lift, seed;
      uniform vec3 wb; uniform vec2 res; varying vec2 vUv;
      vec3 agxContrast(vec3 x){ vec3 x2 = x*x; vec3 x4 = x2*x2;
        return 15.5*x4*x2 - 40.14*x4*x + 31.96*x4 - 6.868*x2*x + 0.4298*x2 + 0.1191*x - 0.00232; }
      vec3 agx(vec3 v){
        const mat3 M = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                            0.0784335999999992, 0.878468636469772, 0.0784336,
                            0.0792237451477643, 0.0791661274605434, 0.879142973793104);
        const float lo = -12.47393, hi = 4.026069;
        v = M * v; v = clamp(log2(max(v, 1e-10)), lo, hi); v = (v - lo) / (hi - lo);
        return agxContrast(v); }
      vec3 agxEotf(vec3 v){
        const mat3 Mi = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                             -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                             -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
        return Mi * v; }
      float hash(vec2 p){ p = fract(p * vec2(443.897, 441.423) + seed); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
      vec3 toSRGB(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
      void main(){
        vec2 d = vUv - 0.5; d.x *= res.x / res.y; float r2 = dot(d, d);
        vec2 uv = 0.5 + (vUv - 0.5) * (1.0 + distort * r2);
        vec2 off = (uv - 0.5) * ca * r2 * 4.0;
        vec3 c = vec3(texture2D(tSrc, uv - off).r, texture2D(tSrc, uv).g, texture2D(tSrc, uv + off).b);
        vec3 b = texture2D(tB0, uv).rgb * 0.45 + texture2D(tB1, uv).rgb * 0.3 + texture2D(tB2, uv).rgb * 0.17 + texture2D(tB3, uv).rgb * 0.08;
        c = mix(c, b, bloom) * wb * exposure;
        // natuurlijke vignettering van een groothoeklens (cos^4), deels gecorrigeerd
        float cosT = 1.0 / sqrt(1.0 + r2 * 1.6); c *= mix(1.0, pow(cosT, 4.0), vign);
        vec3 t = agx(c);
        // look: contrast rond middengrijs en verzadiging (in AgX-log-ruimte, net als bij 'punchy')
        float l = dot(t, vec3(0.2126, 0.7152, 0.0722));
        t = pow(max(t, 0.0), vec3(contrast)); t = l + (t - l) * sat;
        vec3 lin = max(agxEotf(t), 0.0);
        lin = pow(lin, vec3(2.2));
        lin = lift + lin * (1.0 - lift);
        vec3 s = toSRGB(lin);
        float g = (hash(vUv * res) + hash(vUv * res + 17.3) - 1.0);
        float lum = dot(s, vec3(0.333));
        s += g * grain * (0.35 + 0.65 * (1.0 - abs(lum - 0.45) * 1.6));
        gl_FragColor = vec4(s, 1.0);
      }`,
  });
}


// Ruisonderdrukking op het lineaire HDR-beeld: eerst vuurvliegjes (losse te felle pixels) dempen,
// dan een randbewarend bilateraal filter op log-luminantie.
function denoiseHDR(renderer, srcTex, o = {}) {
  const W = RENDER_W, H = RENDER_H;
  const rtOpts = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
  const a = new THREE.WebGLRenderTarget(W, H, rtOpts), b = new THREE.WebGLRenderTarget(W, H, rtOpts);
  const q = new FullScreenQuad(null);
  const px = new THREE.Vector2(1 / W, 1 / H);
  q.material = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: srcTex }, px: { value: px }, k: { value: o.fireflyK ?? 2.2 } },
    vertexShader: QUAD_VS, toneMapped: false, depthTest: false, depthWrite: false,
    fragmentShader: /* glsl */`
      uniform sampler2D tSrc; uniform vec2 px; uniform float k; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tSrc, vUv).rgb;
        float mx = 0.0; vec3 mean = vec3(0.0); float cnt = 0.0;
        for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { if (x == 0 && y == 0) continue;
          vec3 n = texture2D(tSrc, vUv + vec2(x, y) * px).rgb;
          if (any(isnan(n)) || any(isinf(n)) || any(lessThan(n, vec3(0.0)))) continue;
          mean += n; cnt += 1.0; if (abs(x) <= 1 && abs(y) <= 1) mx = max(mx, dot(n, vec3(0.2126,0.7152,0.0722))); }
        mean /= max(cnt, 1.0);
        // ongeldige monsters (NaN/oneindig/negatief) vervangen door het gemiddelde van de buren
        if (any(isnan(c)) || any(isinf(c)) || any(lessThan(c, vec3(0.0)))) { gl_FragColor = vec4(mean, 1.0); return; }
        float l = dot(c, vec3(0.2126,0.7152,0.0722));
        float lim = mx * k + 0.02;
        if (l > lim) c = mix(mean, c * (lim / l), 0.5);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  renderer.setRenderTarget(a); q.render(renderer);
  q.material = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: a.texture }, px: { value: px }, sigS: { value: o.sigS ?? 1.6 }, sigR: { value: o.sigR ?? 0.22 } },
    vertexShader: QUAD_VS, toneMapped: false, depthTest: false, depthWrite: false,
    fragmentShader: /* glsl */`
      uniform sampler2D tSrc; uniform vec2 px; uniform float sigS, sigR; varying vec2 vUv;
      void main(){
        vec3 c0 = texture2D(tSrc, vUv).rgb; float l0 = log(dot(c0, vec3(0.2126,0.7152,0.0722)) + 0.002);
        vec3 sum = vec3(0.0); float ws = 0.0;
        for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
          vec2 off = vec2(x, y); vec3 c = texture2D(tSrc, vUv + off * px).rgb;
          float l = log(dot(c, vec3(0.2126,0.7152,0.0722)) + 0.002);
          float w = exp(-dot(off, off) / (2.0 * sigS * sigS) - (l - l0) * (l - l0) / (2.0 * sigR * sigR));
          sum += c * w; ws += w; }
        gl_FragColor = vec4(sum / ws, 1.0);
      }`,
  });
  renderer.setRenderTarget(b); q.render(renderer); renderer.setRenderTarget(null);
  return b.texture;
}

// linear HDR (textuur) -> nabewerkt sRGB op het canvas
function photoPost(renderer, srcTex, o = {}) {
  const W = RENDER_W, H = RENDER_H;
  const rtOpts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
  const quad = new FullScreenQuad(null);
  const blur = blurMaterial();
  const levels = [];
  let src = srcTex, w = W, h = H;
  for (let i = 0; i < 4; i++) {
    w = Math.max(8, Math.round(w / 2)); h = Math.max(8, Math.round(h / 2));
    const a = new THREE.WebGLRenderTarget(w, h, rtOpts), b = new THREE.WebGLRenderTarget(w, h, rtOpts);
    quad.material = blur;
    blur.uniforms.tSrc.value = src; blur.uniforms.dir.value.set(1 / w, 0); blur.uniforms.thresh.value = i === 0 ? (o.bloomThresh ?? 1.2) : 0;
    renderer.setRenderTarget(a); quad.render(renderer);
    blur.uniforms.tSrc.value = a.texture; blur.uniforms.dir.value.set(0, 1 / h); blur.uniforms.thresh.value = 0;
    renderer.setRenderTarget(b); quad.render(renderer);
    levels.push(b); src = b.texture;
  }
  const comp = compositeMaterial(o);
  comp.uniforms.tSrc.value = srcTex;
  levels.forEach((l, i) => { comp.uniforms['tB' + i].value = l.texture; });
  quad.material = comp;
  renderer.setRenderTarget(null);
  quad.render(renderer);
}

/**
 * Path tracing tot o.samples monsters (standaard), daarna ruisonderdrukking en fotonabewerking.
 * ?raster=1: snelle rasterversie (zonder nabewerking).  ?spp=  ?w=
 */
export async function finish(renderer, scene, camera, base, o = {}) {
  const params = new URLSearchParams(location.search);
  if (params.has('raster')) return finishRaster(renderer, scene, camera, base, o);
  scene.traverse((m) => { if (m.userData.rasterOnly) m.visible = false; });
  const samples = Number(params.get('spp') || o.samples || 400);
  if (!THREE.Scene.prototype.backgroundRotation) { THREE.Scene.prototype.backgroundRotation = new THREE.Euler(); THREE.Scene.prototype.environmentRotation = new THREE.Euler(); }
  const pt = new WebGLPathTracer(renderer);
  pt.bounces = o.bounces ?? 6;
  pt.transmissiveBounces = 8;
  pt.filterGlossyFactor = o.filterGlossy ?? 0.25;
  pt.tiles.set(o.tiles ?? 2, o.tiles ?? 2);
  pt.renderDelay = 0; pt.fadeDuration = 0; pt.minSamples = 0;
  pt.dynamicLowRes = false; pt.rasterizeScene = false;
  pt.renderToCanvas = false;
  pt.textureSize.set(o.textureSize ?? 2048, o.textureSize ?? 2048);
  const t0 = performance.now();
  pt.setScene(scene, camera);
  log(`scene klaar in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  const t1 = performance.now();
  let last = 0;
  const gl = renderer.getContext(), px = new Uint8Array(4);
  const post = () => {
    let src = pt.target.texture;
    if (o.denoise !== false && !params.has('nodn')) src = denoiseHDR(renderer, src, o);
    photoPost(renderer, src, { ...o, exposure: Number(params.get('exp') || o.exposure || 1) });
  };
  while (pt.samples < samples) {
    pt.renderSample();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (pt.samples - last >= 10 || pt.samples <= 1) {
      last = Math.floor(pt.samples);
      log(`spp ${pt.samples.toFixed(2)} / ${samples}  ${((performance.now() - t1) / 1000).toFixed(0)} s`);
      if (o.previewEvery !== 0 && Math.floor(last / (o.previewEvery ?? 50)) > (o._pv ?? 0)) {
        o._pv = Math.floor(last / (o.previewEvery ?? 50));
        post();
        const data = renderer.domElement.toDataURL('image/webp', 0.85);
        fetch('/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `${base}-preview.webp`, data }) });
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  post();
  installExport(renderer, base, { ...o, vignette: 0, grain: 0 }); // vignet en korrel zitten al in de nabewerking
  window.ready = true;
  log('render klaar');
  if (params.has('auto')) {
    window.result = await window.exportAll();
    log('export ' + JSON.stringify(window.result));
  }
}


// Spiegelshader: reflectie x kleur (geen overlay zoals de standaard-Reflector), met een lichte rand-verdonkering
const MIRROR_SHADER = {
  name: 'MirrorShader',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */`
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec2 vLocal;
    #include <common>
    #include <logdepthbuf_pars_vertex>
    void main() {
      vUv = textureMatrix * vec4( position, 1.0 );
      vLocal = position.xy;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      #include <logdepthbuf_vertex>
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    varying vec4 vUv;
    varying vec2 vLocal;
    #include <logdepthbuf_pars_fragment>
    void main() {
      #include <logdepthbuf_fragment>
      vec4 base = texture2DProj( tDiffuse, vUv );
      gl_FragColor = vec4( base.rgb * color, 1.0 );
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

/**
 * Rasterversie (snel, ook in headless swiftshader): zachte schaduwen, vlakke raamlichtbron,
 * omgeving uit een CubeCamera-opname van de kamer zelf (PMREM), echte spiegel (Reflector) en GTAO.
 */
async function finishRaster(renderer, scene, camera, base, o = {}) {
  const params = new URLSearchParams(location.search);
  RectAreaLightUniformsLib.init();
  renderer.shadowMap.enabled = !params.has('noshadow');
  renderer.shadowMap.type = THREE.VSMShadowMap;
  const W = RENDER_W, H = RENDER_H;
  // materialen en schaduwen geschikt maken voor rasteren
  const mirrors = [];
  scene.traverse((m) => {
    if (!m.isMesh) return;
    const mt = m.material;
    if (m.userData.decal) return;
    m.castShadow = !m.userData.noCast; m.receiveShadow = true;
    if (mt.emissive && mt.emissiveIntensity > 1 && !m.userData.globe) { m.castShadow = false; m.receiveShadow = false; }
    if (m.userData.mirror) mirrors.push(m);
    if (m.userData.globe) { mt.transmission = 0; mt.emissiveIntensity = 3.0; m.castShadow = false; }
    else if (mt.transmission > 0) {
      mt.transmission = 0; mt.transparent = true; mt.opacity = 0.1; mt.depthWrite = false; mt.envMapIntensity = 1.2;
      m.castShadow = false;
    }
  });
  scene.traverse((l) => {
    if (l.isSpotLight && !l.userData.rasterOnly) {
      l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.shadow.radius = 8; l.shadow.blurSamples = 16;
      l.shadow.bias = -0.0003; l.shadow.normalBias = 0.015; l.shadow.camera.near = 0.05; l.shadow.camera.far = 6;
    }
  });
  // omgeving: eerst RoomEnvironment, daarna twee keer een opname van de kamer zelf
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  const hemi = new THREE.HemisphereLight('#f7f2ea', '#8d857a', o.hemi ?? 0.25);
  scene.add(hemi);
  const cubeRT = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType });
  const cubeCam = new THREE.CubeCamera(0.05, 20, cubeRT);
  cubeCam.position.set(...(o.probe ?? [1.7, 1.3, 1.9]));
  scene.add(cubeCam);
  for (let i = 0; i < 2; i++) {
    cubeCam.update(renderer, scene);
    const env = pmrem.fromCubemap(cubeRT.texture).texture;
    scene.environment = env;
  }
  const envScale = o.envScale ?? 1.0;
  if (envScale !== 1) scene.traverse((m) => { if (m.material && 'envMapIntensity' in m.material && !m.material._s) { m.material.envMapIntensity *= envScale; m.material._s = 1; } });
  log('omgeving klaar');
  // spiegels: echte vlakke reflectie (Reflector, schuin clipvlak op het spiegelvlak), licht groenig glas
  camera.updateMatrixWorld();
  for (const m of mirrors) {
    const r = new Reflector(m.geometry, { textureWidth: W, textureHeight: H, multisample: 4, clipBias: 0.002, shader: MIRROR_SHADER });
    r.material.uniforms.color.value = new THREE.Color(params.get('mt') ? '#' + params.get('mt') : (o.mirrorTint ?? '#cfd5d2'));
    if (params.has('dbg')) r.onAfterRender = () => log('reflector getekend ' + JSON.stringify(r.getWorldPosition(new THREE.Vector3())));
    r.position.copy(m.position); r.quaternion.copy(m.quaternion); r.scale.copy(m.scale);
    m.parent.add(r); m.visible = false; m.userData.mirror = false;
  }
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(1); composer.setSize(W, H);
  composer.addPass(new RenderPass(scene, camera));
  const ao = new GTAOPass(scene, camera, W, H);
  ao.output = GTAOPass.OUTPUT.Default;
  ao.blendIntensity = o.aoIntensity ?? 1.0;
  ao.updateGtaoMaterial({ radius: o.aoRadius ?? 0.3, distanceExponent: 1.5, thickness: 1.5, scale: 1.0, samples: 16, distanceFallOff: 1, screenSpaceRadius: false });
  ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
  if (!params.has('noao')) composer.addPass(ao);
  composer.addPass(new OutputPass());
  composer.render();
  log('render klaar');
  installExport(renderer, base, o);
  window.ready = true;
  if (params.has('auto')) {
    window.result = await window.exportAll();
    log('export ' + JSON.stringify(window.result));
  }
}


/* ------------------------------------------------------------------ */
/* Ronde 6: levensechte aankleding                                      */
/* ------------------------------------------------------------------ */

// Geometrie uit horizontale doorsneden (loft). sections: [{y, pts: [[x,z],...]}] met gelijk aantal punten, gesloten.
export function loftGeometry(sections, capBottom = true, capTop = true) {
  const n = sections[0].pts.length, pos = [], idx = [];
  sections.forEach((s) => s.pts.forEach(([x, z]) => pos.push(x, s.y, z)));
  for (let j = 0; j < sections.length - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + (i + 1) % n, c = (j + 1) * n + i, d = (j + 1) * n + (i + 1) % n;
    idx.push(a, c, b, b, c, d);
  }
  const addCap = (j, flip) => {
    const s = sections[j]; let cx = 0, cz = 0; s.pts.forEach(([x, z]) => { cx += x; cz += z; });
    const ci = pos.length / 3; pos.push(cx / n, s.y, cz / n);
    for (let i = 0; i < n; i++) { const a = j * n + i, b = j * n + (i + 1) % n; flip ? idx.push(ci, b, a) : idx.push(ci, a, b); }
  };
  if (capBottom) addCap(0, true);
  if (capTop) addCap(sections.length - 1, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// D-vormige doorsnede: tegen de wand (z = 0) bijna recht, naar voren rond. hw: halve breedte, L: diepte.
function dSection(hw, L, n = 72, nBack = 4, nFront = 2.2) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    const e = c > 0 ? 2 / nBack : 2 / nFront;
    const x = hw * Math.sign(s) * Math.pow(Math.abs(s), 2 / 2.6);
    const z = L / 2 * (1 - Math.sign(c) * Math.pow(Math.abs(c), e));
    pts.push([x, z]);
  }
  return pts;
}

// Hangtoilet (rimless model): taps toelopende pot, dunne zitting en deksel met zachte randen. Lokaal: wand op z = 0.
export function toiletPT(mat = CERAMIC(), o = {}) {
  const g = new THREE.Group();
  const W = o.w ?? 0.36, L = o.L ?? 0.54, top = o.top ?? 0.40, bot = o.bottom ?? 0.12;
  const secs = [];
  const N = 22;
  for (let k = 0; k <= N; k++) {
    const t = k / N, y = bot + (top - bot) * t;
    // onderkant smaller en korter; bovenaan bijna volle maat, laatste ringen ronden de rand af
    const sw = 0.62 + 0.38 * Math.sin(Math.min(1, t * 1.15) * Math.PI / 2);
    const sl = 0.70 + 0.30 * Math.sin(Math.min(1, t * 1.1) * Math.PI / 2);
    const edge = t > 0.93 ? Math.cos((t - 0.93) / 0.07 * Math.PI / 2) * 0.006 : 0.006;
    secs.push({ y, pts: dSection(W / 2 * sw - 0.006 + edge, L * sl - 0.006 + edge) });
  }
  // onderkant: kleine afronding
  secs.unshift({ y: bot - 0.008, pts: dSection(W / 2 * 0.58, L * 0.66) });
  const pot = shadowed(new THREE.Mesh(loftGeometry(secs), mat)); g.add(pot);
  // zitting (ring, dunne plaat) en deksel
  const seatMat = o.seatMat ?? mat;
  const slab = (y0, h, sc, m) => {
    const ss = [];
    const R = 0.006;
    for (let k = 0; k <= 8; k++) {
      const a = k / 8 * Math.PI, yy = y0 + h / 2 - Math.cos(a) * h / 2, grow = Math.sin(a) * R;
      ss.push({ y: yy, pts: dSection(W / 2 * sc - R + grow, L * sc - R + grow).map(([x, z]) => [x, z + 0.005]) });
    }
    return shadowed(new THREE.Mesh(loftGeometry(ss), m));
  };
  g.add(slab(top + 0.004, 0.016, 0.985, seatMat));
  g.add(slab(top + 0.022, 0.02, 0.975, seatMat));
  // donkere naad tussen pot en zitting (schaduw zit al in de path tracer; dit is de rubberen buffer)
  // scharnieren achter
  const hm = metalMaterial(o.metal ?? 'chroom');
  for (const sx of [-0.09, 0.09]) g.add(rbox(0.03, 0.022, 0.04, 0.008, hm, sx, top + 0.02, 0.035));
  return g;
}

// Badstof: kleur + lusjesstructuur (normal) + glans (sheen) zoals katoen
const _terry = {};
function terryNormal() {
  if (_terry.n) return _terry.n;
  const N = 512, c = canvas(N, N), x = c.getContext('2d'), R = rng(91);
  x.fillStyle = '#808080'; x.fillRect(0, 0, N, N);
  for (let i = 0; i < 26000; i++) {
    const v = R() < 0.5 ? 40 + R() * 60 : 170 + R() * 80;
    x.fillStyle = `rgba(${v},${v},${v},0.55)`;
    x.beginPath(); x.arc(R() * N, R() * N, 0.8 + R() * 1.8, 0, Math.PI * 2); x.fill();
  }
  // geweven ribbels (dobby-boord ontbreekt; alleen de lussen)
  return (_terry.n = tex(heightToNormal(c, 3.5), false, [0.04, 0.04]));
}
export function terryMaterial(hex, o = {}) {
  return new THREE.MeshPhysicalMaterial({
    color: hex, roughness: 1, metalness: 0, normalMap: terryNormal(), normalScale: new THREE.Vector2(1.2, 1.2),
    sheen: 1, sheenColor: new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), 0.5), sheenRoughness: 0.55, side: THREE.DoubleSide,
    envMapIntensity: 0.4, ...o,
  });
}

// Handdoek over een stang (lokaal: stang op y = 0, z = 0, loopt langs x). Golvende plooien, dikte via twee lagen.
export function drapedTowel(mat, w, hFront, hBack, o = {}) {
  const g = new THREE.Group();
  const R = rng(o.seed ?? 5), barR = o.barR ?? 0.012, th = o.thick ?? 0.006;
  const waves = [0, 1, 2].map(() => ({ f: 2 + R() * 4, p: R() * 6.28, a: 0.004 + R() * 0.006 }));
  const panel = (h, side) => {
    const geo = new THREE.PlaneGeometry(w, h, 48, 32);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i) - h / 2; // 0 .. -h
      const t = -y / h;
      let z = 0; for (const wv of waves) z += Math.sin(x / w * Math.PI * wv.f + wv.p) * wv.a * (0.3 + t);
      z += Math.pow(t, 3) * 0.01 * side; // onderkant valt iets uit
      const xs = x * (1 - 0.015 * t); // iets ingesnoerd
      p.setXYZ(i, xs, y - barR * 0.5, side * (barR + th / 2) + z * side);
    }
    geo.computeVertexNormals();
    return shadowed(new THREE.Mesh(geo, mat));
  };
  g.add(panel(hFront, 1), panel(hBack, -1));
  // bocht over de stang
  const bend = new THREE.CylinderGeometry(barR + th / 2, barR + th / 2, w, 24, 1, true, 0, Math.PI);
  bend.rotateZ(Math.PI / 2); bend.rotateX(-Math.PI / 2);
  const bm = shadowed(new THREE.Mesh(bend, mat)); bm.rotation.x = 0; g.add(bm);
  bm.rotation.set(Math.PI / 2, 0, 0);
  return g;
}

// Opgevouwen handdoek: zachte, licht bolle plak met afgeronde vouwrand
export function foldedTowel(mat, w, d, h, seed = 1) {
  const R = rng(seed);
  const geo = new RoundedBoxGeometry(w, h, d, 6, Math.min(h * 0.48, 0.022));
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) / (w / 2), z = p.getZ(i) / (d / 2), y = p.getY(i);
    if (y > 0) p.setY(i, y + (1 - x * x) * (1 - z * z) * h * 0.18);
    p.setX(i, p.getX(i) + Math.sin(z * 3 + seed) * 0.002);
  }
  geo.computeVertexNormals(); worldUV(geo);
  const m = shadowed(new THREE.Mesh(geo, mat));
  m.rotation.y = (R() - 0.5) * 0.06;
  return m;
}
export function towelPile(mats, x, y, z, w = 0.3, d = 0.22, h = 0.05, rotY = 0) {
  const g = new THREE.Group();
  let yy = y;
  mats.forEach((m, i) => { const t = foldedTowel(m, w * (1 - i * 0.02), d * (1 - i * 0.015), h, i + 3); t.position.set((i % 2 ? 0.006 : -0.004), yy + h / 2, 0); g.add(t); yy += h * 1.02; });
  g.position.set(x, 0, z); g.rotation.y = rotY;
  return g;
}

// Sansevieria met dikke, gebogen bladeren, gevlamde tekening en gele rand
function sansTex(seed) {
  const W = 128, H = 1024, c = canvas(W, H), x = c.getContext('2d'), R = rng(seed);
  x.fillStyle = '#29452c'; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) {
    const y = R() * H, a = 0.12 + R() * 0.25;
    x.strokeStyle = `rgba(${150 + R() * 40},${175 + R() * 30},${130 + R() * 30},${a})`; x.lineWidth = 2 + R() * 7;
    x.beginPath();
    for (let s = 0; s <= 16; s++) { const xx = s / 16 * W; const yy = y + Math.sin(s * 0.9 + i) * 10 + (s - 8) * (R() - 0.5) * 3; s ? x.lineTo(xx, yy) : x.moveTo(xx, yy); }
    x.stroke();
  }
  const gr = x.createLinearGradient(0, 0, W, 0);
  gr.addColorStop(0, 'rgba(196,186,92,0.95)'); gr.addColorStop(0.07, 'rgba(196,186,92,0.0)'); gr.addColorStop(0.93, 'rgba(196,186,92,0.0)'); gr.addColorStop(1, 'rgba(196,186,92,0.95)');
  x.fillStyle = gr; x.fillRect(0, 0, W, H);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  return t;
}
export function sansevieria(x, z, o = {}) {
  const g = new THREE.Group();
  const potH = o.potH ?? 0.3, potR = o.potR ?? 0.13;
  // pot: licht taps, met dikke rand en afgeronde onderkant (lathe)
  const pp = [[0, 0], [potR * 0.78, 0], [potR * 0.82, 0.01], [potR, potH - 0.01], [potR - 0.002, potH], [potR - 0.012, potH], [potR * 0.96 - 0.012, potH - 0.03], [0, potH - 0.03]]
    .map(([a, b]) => new THREE.Vector2(a, b));
  g.add(shadowed(new THREE.Mesh(new THREE.LatheGeometry(pp, 64), o.potMat ?? matteMaterial('#d8d2c6', 0.85))));
  g.add(cyl(potR - 0.014, potR - 0.014, 0.004, new THREE.MeshStandardMaterial({ color: '#2d231b', roughness: 1 }), 0, potH - 0.035, 0, 32));
  const R = rng(o.seed ?? 3), n = o.leaves ?? 13;
  const mats = [0, 1, 2].map((i) => new THREE.MeshPhysicalMaterial({ map: sansTex((o.seed ?? 3) * 7 + i), roughness: 0.42, clearcoat: 0.3, clearcoatRoughness: 0.35, side: THREE.DoubleSide }));
  for (let i = 0; i < n; i++) {
    const hgt = (o.h ?? 0.6) * (0.5 + R() * 0.5), wd = 0.05 + R() * 0.025;
    const geo = new THREE.PlaneGeometry(1, 1, 6, 24);
    const p = geo.attributes.position, uv = geo.attributes.uv;
    const lean = (R() - 0.5) * 0.25, twist = (R() - 0.5) * 1.2, cup = 0.35 + R() * 0.3;
    for (let k = 0; k < p.count; k++) {
      const u = p.getX(k), v = p.getY(k) + 0.5; // u -0.5..0.5, v 0..1
      const width = wd * Math.sin(Math.min(1, (1 - v) * 1.15) * Math.PI / 2 + 0.25) * (v > 0.85 ? (1 - v) / 0.15 : 1) * (0.75 + 0.25 * Math.sin(v * 3));
      let xx = u * width, zz = u * u * width * cup;
      const a = twist * v; const xr = xx * Math.cos(a) - zz * Math.sin(a), zr = xx * Math.sin(a) + zz * Math.cos(a);
      p.setXYZ(k, xr, v * hgt, zr + lean * v * v * hgt);
      uv.setXY(k, u + 0.5, v);
    }
    geo.computeVertexNormals();
    const leaf = new THREE.Mesh(geo, mats[i % 3]); leaf.castShadow = true; leaf.receiveShadow = true;
    const a = R() * Math.PI * 2, rr = R() * potR * 0.55;
    leaf.position.set(Math.cos(a) * rr, potH - 0.04, Math.sin(a) * rr);
    leaf.rotation.set((R() - 0.5) * 0.2, R() * Math.PI, (R() - 0.5) * 0.2);
    g.add(leaf);
  }
  g.position.set(x, o.y ?? 0, z);
  return g;
}

// Gedroogde takken (eucalyptus-achtig) in een vaas: dunne stelen met kleine ronde blaadjes
export function branchVase(x, y, z, o = {}) {
  const g = new THREE.Group(), R = rng(o.seed ?? 8);
  const vH = o.vaseH ?? 0.22, vR = o.vaseR ?? 0.07;
  const prof = [[0, 0], [vR * 0.7, 0], [vR * 0.75, 0.004], [vR, vH * 0.35], [vR * 0.9, vH * 0.7], [vR * 0.45, vH * 0.92], [vR * 0.42, vH], [vR * 0.36, vH], [vR * 0.38, vH * 0.9], [vR * 0.82, vH * 0.68], [vR * 0.92, vH * 0.35], [vR * 0.65, 0.012], [0, 0.012]];
  g.add(shadowed(new THREE.Mesh(new THREE.LatheGeometry(prof.map(([a, b]) => new THREE.Vector2(a, b)), 64), o.vaseMat ?? matteMaterial('#b9ab98', 0.8))));
  const stemMat = new THREE.MeshStandardMaterial({ color: o.stem ?? '#5a4a3a', roughness: 0.8 });
  const leafMat = new THREE.MeshPhysicalMaterial({ color: o.leaf ?? '#7f907c', roughness: 0.6, sheen: 0.6, sheenColor: '#c8d2c4', side: THREE.DoubleSide });
  const leafMat2 = leafMat.clone(); leafMat2.color.set(o.leaf2 ?? '#93a08c');
  const leafGeo = new THREE.CircleGeometry(1, 16);
  for (let s = 0; s < (o.stems ?? 6); s++) {
    const a = R() * Math.PI * 2, spread = 0.12 + R() * 0.18, len = (o.h ?? 0.6) * (0.7 + R() * 0.3);
    const pts = []; for (let k = 0; k <= 6; k++) { const t = k / 6; pts.push([Math.cos(a) * spread * t * t * len, vH * 0.6 + t * len, Math.sin(a) * spread * t * t * len + (R() - 0.5) * 0.01]); }
    g.add(tube(pts, 0.0022, stemMat, 24));
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    for (let k = 0; k < 26; k++) {
      const t = 0.35 + 0.65 * k / 26, p = curve.getPoint(t);
      const lf = new THREE.Mesh(leafGeo, R() < 0.5 ? leafMat : leafMat2);
      const r = 0.012 + R() * 0.01; lf.scale.set(r, r * 1.15, 1);
      lf.position.copy(p).add(new THREE.Vector3((R() - 0.5) * 0.02, 0, (R() - 0.5) * 0.02));
      lf.rotation.set(R() * 3, R() * 3, R() * 3); lf.castShadow = true; lf.receiveShadow = true;
      g.add(lf);
    }
  }
  g.position.set(x, y, z);
  return g;
}

// Zeeppompje: fles + pompkop met tuitje. glass: amberkleurig glas
export function soapPump(x, y, z, o = {}) {
  const g = new THREE.Group();
  const h = o.h ?? 0.16, r = o.r ?? 0.032;
  const bodyMat = o.mat ?? (o.glass ? new THREE.MeshPhysicalMaterial({ color: o.glass, transmission: 0.92, roughness: 0.05, thickness: 0.004, ior: 1.5, attenuationColor: o.glass, attenuationDistance: 0.05 }) : matteMaterial('#ece7df', 0.4));
  const prof = [[0, 0], [r - 0.004, 0], [r, 0.004], [r, h - 0.025], [r * 0.55, h - 0.004], [r * 0.4, h], [0, h]].map(([a, b]) => new THREE.Vector2(a, b));
  g.add(shadowed(new THREE.Mesh(new THREE.LatheGeometry(prof, 48), bodyMat)));
  if (o.glass) g.add(cyl(r * 0.9, r * 0.9, h * 0.55, matteMaterial(o.liquid ?? '#6a3f1d', 0.2), 0, h * 0.29, 0, 32));
  const pm = o.pump ?? metalMaterial('zwart');
  g.add(cyl(r * 0.42, r * 0.42, 0.018, pm, 0, h + 0.009, 0, 24));
  g.add(cyl(0.006, 0.006, 0.03, pm, 0, h + 0.03, 0, 12));
  g.add(rbox(0.02, 0.012, 0.016, 0.004, pm, 0, h + 0.048, 0));
  const sp = cyl(0.0035, 0.0035, 0.035, pm, 0, h + 0.048, 0.022, 12); sp.rotation.x = Math.PI / 2; g.add(sp);
  g.position.set(x, y, z); g.rotation.y = o.rotY ?? 0;
  return g;
}

// Tandenborstelbeker met twee borstels
export function toothCup(x, y, z, o = {}) {
  const g = new THREE.Group(), r = 0.036, h = 0.095;
  const prof = [[0, 0], [r - 0.004, 0], [r, 0.005], [r + 0.003, h], [r - 0.002, h], [r - 0.005, 0.01], [0, 0.01]].map(([a, b]) => new THREE.Vector2(a, b));
  g.add(shadowed(new THREE.Mesh(new THREE.LatheGeometry(prof, 48), o.mat ?? matteMaterial('#dcd6cc', 0.7))));
  const cols = o.brushes ?? ['#e9e6df', '#7d8a86'];
  cols.forEach((c, i) => {
    const b = new THREE.Group();
    b.add(rbox(0.011, 0.19, 0.007, 0.0035, matteMaterial(c, 0.35), 0, 0.095, 0));
    b.add(box(0.009, 0.026, 0.011, matteMaterial('#f4f4f2', 0.9), 0, 0.17, 0.008));
    b.position.set((i - 0.5) * 0.016, 0.005, 0); b.rotation.set((i - 0.5) * 0.25, i * 0.8, (i - 0.5) * 0.35);
    g.add(b);
  });
  g.position.set(x, y, z);
  return g;
}

// Toiletrolhouder met rol (lokaal: wand z = 0)
export function rollHolder(metal, x, y, o = {}) {
  const g = new THREE.Group(), m = metalMaterial(metal);
  const ro = cyl(0.022, 0.022, 0.012, m, 0, 0, 0.006, 32); ro.rotation.x = Math.PI / 2; g.add(ro);
  const arm = cyl(0.006, 0.006, 0.15, m, 0.07, 0, 0.055, 16); arm.rotation.z = Math.PI / 2; g.add(arm);
  const post = cyl(0.006, 0.006, 0.05, m, 0, 0, 0.03, 16); post.rotation.x = Math.PI / 2; g.add(post);
  if (o.roll !== false) {
    const paper = new THREE.MeshPhysicalMaterial({ color: '#f6f5f1', roughness: 0.95, sheen: 0.5, sheenColor: '#ffffff' });
    const rl = cyl(0.058, 0.058, 0.098, paper, 0.075, -0.0, 0.058, 48); rl.rotation.z = Math.PI / 2; g.add(rl);
    const flap = box(0.098, 0.05, 0.001, paper, 0.075, -0.03, 0.116); g.add(flap);
  }
  g.position.set(x, y, 0);
  return g;
}

// Ronde ventilatieklep in het plafond (heel Nederlands)
export function ventValve(scene, x, z, H) {
  const m = matteMaterial('#f1f0ec', 0.45);
  scene.add(cyl(0.065, 0.065, 0.008, m, x, H - 0.004, z, 48));
  scene.add(cyl(0.05, 0.045, 0.012, m, x, H - 0.014, z, 48));
  scene.add(cyl(0.012, 0.012, 0.01, matteMaterial('#d8d6d0', 0.5), x, H - 0.024, z, 16));
}

// Lichtschakelaar (lokaal: wand z = 0)
export function lightSwitch(x, y) {
  const g = new THREE.Group(), m = matteMaterial('#f2f1ed', 0.35);
  g.add(rbox(0.085, 0.085, 0.01, 0.003, m, x, y, 0.005));
  g.add(rbox(0.05, 0.05, 0.008, 0.004, m, x, y, 0.012));
  return g;
}

// Badmat (katoen, licht opgekruld aan de randen)
export function bathMat(mat, x, z, w = 0.8, d = 0.5, rotY = 0) {
  const geo = new RoundedBoxGeometry(w, 0.012, d, 3, 0.005);
  const p = geo.attributes.position, R = rng(3);
  for (let i = 0; i < p.count; i++) { const ex = Math.abs(p.getX(i)) / (w / 2), ez = Math.abs(p.getZ(i)) / (d / 2); p.setY(i, p.getY(i) + Math.pow(Math.max(ex, ez), 8) * 0.004 + (R() - 0.5) * 0.0008); }
  geo.computeVertexNormals(); worldUV(geo);
  const m = shadowed(new THREE.Mesh(geo, mat)); m.position.set(x, 0.006, z); m.rotation.y = rotY;
  return m;
}

// Front-/zijwand met deuropening en deur (achter de camera: zichtbaar in spiegels en voor indirect licht)
export function frontWall(scene, room, wallMat, o = {}) {
  const T = 0.12, H = room.h, d0 = o.u0 ?? 0.3, d1 = o.u1 ?? 1.13, dh = o.dh ?? 2.11;
  scene.add(boxMM(-T, 0, room.d, d0, H, room.d + T, wallMat));
  scene.add(boxMM(d1, 0, room.d, room.w + T, H, room.d + T, wallMat));
  scene.add(boxMM(d0, dh, room.d, d1, H, room.d + T, wallMat));
  const deurMat = o.doorMat ?? matteMaterial('#efede8', 0.4);
  const kozijn = o.frameMat ?? deurMat;
  scene.add(boxMM(d0, 0, room.d - 0.005, d0 + 0.04, dh, room.d + T, kozijn));
  scene.add(boxMM(d1 - 0.04, 0, room.d - 0.005, d1, dh, room.d + T, kozijn));
  scene.add(boxMM(d0, dh - 0.04, room.d - 0.005, d1, dh, room.d + T, kozijn));
  if (o.door === false) return; // deur staat open naar de gang (camera in de deuropening)
  scene.add(boxMM(d0 + 0.04, 0.008, room.d + 0.02, d1 - 0.04, dh - 0.04, room.d + 0.06, deurMat));
  const kl = metalMaterial(o.metal ?? 'rvs');
  const k1 = cyl(0.025, 0.025, 0.01, kl, d1 - 0.12, 1.03, room.d + 0.015, 24); k1.rotation.x = Math.PI / 2; scene.add(k1);
  scene.add(boxMM(d1 - 0.25, 1.022, room.d - 0.04, d1 - 0.115, 1.038, room.d - 0.024, kl));
  if (o.switch !== false) { const s = lightSwitch(0, 1.05); s.rotation.y = Math.PI; s.position.set(d0 - 0.15 - 0, 0, room.d); scene.add(s); }
}

// Zwevend meubel met solid-surface blad en geïntegreerde kom (lokaal: wand op z = 0, midden x = 0).
// o: w, d, top, bladT, kastH, front (materiaal), blad (materiaal), drawers, groove (materiaal greepsleuf), metal (afvoer)
export function integratedVanity(o) {
  const g = new THREE.Group();
  const mw = o.w ?? 1.2, md = o.d ?? 0.46, top = o.top ?? 0.86, bladT = o.bladT ?? 0.025, kastH = o.h ?? 0.42;
  const front = o.front, solid = o.blad, nd = o.drawers ?? 2;
  const y0 = top - bladT - kastH;
  g.add(rbox(mw - 0.004, kastH, md - 0.02, 0.003, o.body ?? front, 0, y0 + kastH / 2, (md - 0.02) / 2));
  const gap = 0.004, fh = (kastH - (nd + 1) * gap) / nd, gh = o.groove ? 0.022 : 0;
  for (let i = 0; i < nd; i++) {
    const fy = y0 + gap + fh / 2 + i * (fh + gap);
    g.add(rbox(mw - 2 * gap, fh - gh, 0.019, 0.002, front, 0, fy - gh / 2, md - 0.01));
    if (o.groove) g.add(box(mw - 2 * gap, gh, 0.012, o.groove, 0, fy + fh / 2 - gh / 2, md - 0.016));
  }
  const s = new THREE.Shape(); const hw = mw / 2, r = 0.004;
  s.moveTo(-hw, 0); s.lineTo(hw, 0); s.lineTo(hw, md); s.lineTo(-hw, md); s.lineTo(-hw, 0);
  const bw = o.basinW ?? Math.min(0.5, mw * 0.7), bd = o.basinD ?? Math.min(0.3, md - 0.14), bz = o.basinZ ?? (md / 2 + 0.01), br = 0.05;
  const hole = new THREE.Path();
  hole.moveTo(-bw / 2 + br, bz - bd / 2); hole.lineTo(bw / 2 - br, bz - bd / 2); hole.quadraticCurveTo(bw / 2, bz - bd / 2, bw / 2, bz - bd / 2 + br);
  hole.lineTo(bw / 2, bz + bd / 2 - br); hole.quadraticCurveTo(bw / 2, bz + bd / 2, bw / 2 - br, bz + bd / 2);
  hole.lineTo(-bw / 2 + br, bz + bd / 2); hole.quadraticCurveTo(-bw / 2, bz + bd / 2, -bw / 2, bz + bd / 2 - br);
  hole.lineTo(-bw / 2, bz - bd / 2 + br); hole.quadraticCurveTo(-bw / 2, bz - bd / 2, -bw / 2 + br, bz - bd / 2);
  s.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(s, { depth: bladT - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 3, curveSegments: 12 });
  geo.rotateX(Math.PI / 2); geo.translate(0, top - r, 0);
  g.add(shadowed(new THREE.Mesh(geo, solid)));
  const rr = (w, d, rad, n = 10) => { const pts = []; const cs = [[w / 2 - rad, d / 2 - rad, 0], [-w / 2 + rad, d / 2 - rad, Math.PI / 2], [-w / 2 + rad, -d / 2 + rad, Math.PI], [w / 2 - rad, -d / 2 + rad, Math.PI * 1.5]];
    for (const [cx, cz, a0] of cs) for (let k = 0; k <= n; k++) { const a = a0 + k / n * Math.PI / 2; pts.push([cx + Math.cos(a) * rad, cz + Math.sin(a) * rad]); } return pts; };
  const secs = [];
  for (let k = 0; k <= 10; k++) { const t = k / 10, y = top - 0.002 - t * 0.12, sh = Math.pow(t, 2.2);
    secs.push({ y, pts: rr(bw - 0.01 - sh * 0.12, bd - 0.01 - sh * 0.1, br - sh * 0.01).map(([x, z]) => [x, -z + bz]) }); }
  secs.reverse();
  const komMat = solid.clone(); komMat.side = THREE.DoubleSide;
  g.add(shadowed(new THREE.Mesh(loftGeometry(secs, true, false), komMat)));
  g.add(cyl(0.02, 0.02, 0.003, o.drainMat ?? metalMaterial(o.metal ?? 'chroom'), 0, top - 0.121, bz + 0.04, 32));
  return g;
}

// Studio-omgeving als equirect (de path tracer kan geen PMREM-kubus lezen): zachte koepel, lichter van boven,
// met een brede 'softbox' schuin voor. Wordt ook de achtergrond.
export function studioEnv(scene, o = {}) {
  const Wt = 256, Ht = 128, data = new Float32Array(Wt * Ht * 4);
  const top = new THREE.Color(o.top ?? '#ffffff'), hor = new THREE.Color(o.horizon ?? '#f3f1ec'), bot = new THREE.Color(o.bottom ?? '#d9d5cc');
  const I = o.intensity ?? 1.0, box = o.softbox ?? 4.0, bu = o.boxU ?? 0.62, bv = o.boxV ?? 0.28;
  for (let j = 0; j < Ht; j++) for (let i = 0; i < Wt; i++) {
    const v = j / (Ht - 1), u = i / Wt; // v = 0 boven (three: flipY)
    const c = v < 0.5 ? top.clone().lerp(hor, Math.pow(v * 2, 0.7)) : hor.clone().lerp(bot, Math.pow((v - 0.5) * 2, 0.5));
    let k = I;
    const du = Math.min(Math.abs(u - bu), 1 - Math.abs(u - bu)), dv = v - bv;
    if (du < 0.09 && Math.abs(dv) < 0.1) k += box * (1 - Math.pow(du / 0.09, 6)) * (1 - Math.pow(Math.abs(dv) / 0.1, 6));
    const n = (j * Wt + i) * 4; data[n] = c.r * k; data[n + 1] = c.g * k; data[n + 2] = c.b * k; data[n + 3] = 1;
  }
  const t = new THREE.DataTexture(data, Wt, Ht, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  scene.environment = t; scene.background = t;
  return t;
}
