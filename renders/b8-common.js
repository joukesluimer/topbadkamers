// b8-common.js: fotorealistische inspiratierenders (ronde 6) met path tracing op de GPU.
// Afgeleid van b6-marmer-common.js (marmer) en b6-terrazzo-common.js (terrazzo, microcement).
// Nieuw: daglicht uit een hemel met zon (omgevingskaart), gesloten kamer, afgeronde randen op alle meubels,
// fysieke camera met scherptediepte, eucalyptus en linnen, en nabewerking zoals een camera (halo, vignet, korrel).
// Alles procedureel: tegels, hout en terrazzo worden in een canvas getekend.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { WebGLPathTracer, PhysicalSpotLight, PhysicalCamera, DenoiseMaterial } from 'three-gpu-pathtracer';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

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

const SHARP = { bevel: 0 };
function shadowed(m, cast = true) { m.castShadow = cast; m.receiveShadow = true; return m; }

// Echte meubels hebben geen messcherpe randen: standaard 2,5 mm afronding (opts.bevel = 0 voor wanden en vloer)
export let BEVEL = 0.0025;
export function setBevel(b) { BEVEL = b; }
export function box(w, h, d, mat, x = 0, y = 0, z = 0, opts = {}) {
  const r = Math.min(opts.bevel ?? BEVEL, Math.min(w, h, d) * 0.3);
  const g = r > 0.0004 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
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
  const t = {
    map: tex(c, true, period),
    normalMap: tex(heightToNormal(hc, o.normalStrength ?? 3), false, period),
    roughnessMap: tex(rc, false, period),
  };
  if (o.rotate) for (const k in t) { t[k].rotation = o.rotate; t[k].center.set(0, 0); }
  return t;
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

export const KELVIN = { warm: '#ffc98f', neutraal: '#ffe2c0', koel: '#fff0e2' };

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
      if (side === 'back') m = boxMM(a, v0, -T, b, v1, 0, mat, SHARP);
      else if (side === 'left') m = boxMM(-T, v0, a, 0, v1, b, mat, SHARP);
      else m = boxMM(room.w, v0, a, room.w + T, v1, b, mat, SHARP);
      scene.add(m);
    }
  }
}

// Vloer en plafond
export function floorCeil(scene, room, floorMat, ceilMat) {
  scene.add(boxMM(-0.15, -0.1, -0.15, room.w + 0.15, 0, room.d + 1.5, floorMat, SHARP));
  const c = boxMM(-0.15, room.h, -0.15, room.w + 0.15, room.h + 0.1, room.d + 1.5, ceilMat, SHARP);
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
  scene.add(boxMM(u0, v0, -depth - 0.01, u1, v1, -depth, mat, SHARP));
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


/* ------------------------------------------------------------------ */

// Gedempte marmerkorrels: [kleur, gewicht]. Vooral crème, grijs en wit; weinig roze, zwart en terracotta.
export const KORRELS_RUSTIG = [
  ['#ece3d4', 22], ['#f4f0e8', 16], ['#cfc6b8', 16], ['#a8a299', 12], ['#7d7872', 6],
  ['#dcbfb0', 10], ['#c9a596', 5], ['#2f2c2a', 4], ['#a9654a', 4], ['#bf8a6c', 4],
];

function pickW(list, R) {
  const tot = list.reduce((s, [, w]) => s + w, 0);
  let r = R() * tot;
  for (const [c, w] of list) { r -= w; if (r <= 0) return c; }
  return list[0][0];
}

/**
 * Terrazzotextuur: cementbasis met hoekige, gebroken marmerkorrels van 2 tot 25 mm.
 * o.period: herhaling in meters · o.tile: tegelmaat (null = naadloos blad) · o.joint: voeg in m
 * o.cover: deel van het oppervlak met korrels (0,15-0,3) · o.chips: KORRELS_RUSTIG · o.base: cementkleur
 */
export function terrazzoTextures(o = {}) {
  const R = rng(o.seed ?? 11);
  const P = o.period ?? 1.2, N = o.px ?? 2048, ppm = N / P;
  const c = canvas(N, N), x = c.getContext('2d');
  const hc = canvas(N, N), hx = hc.getContext('2d');
  const rc = canvas(N, N), rx = rc.getContext('2d');
  const base = o.base ?? '#e4ddd2';
  // 1. cementbasis met lichte wolken
  x.fillStyle = base; x.fillRect(0, 0, N, N);
  const img = x.getImageData(0, 0, N, N), d = img.data;
  const per = Math.round(P * 3);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v = (fbm2(i / N * per, j / N * per, per, 5, 4) - 0.5) * 2 * (o.cloud ?? 0.035) * 255 + (R() - 0.5) * 7;
    const k = (j * N + i) * 4; d[k] += v; d[k + 1] += v * 0.98; d[k + 2] += v * 0.95;
  }
  x.putImageData(img, 0, 0);
  hx.fillStyle = '#c8c8c8'; hx.fillRect(0, 0, N, N);
  rx.fillStyle = '#ffffff'; rx.fillRect(0, 0, N, N);
  // fijn zand in de cement (0,3-1,2 mm), laag contrast
  const sand = Math.round(P * P * (o.sand ?? 9000));
  for (let i = 0; i < sand; i++) {
    const s = (0.3 + R() * 0.9) / 1000 * ppm;
    const t = R();
    x.fillStyle = t < 0.5 ? `rgba(150,142,130,${0.25 + R() * 0.35})` : (t < 0.8 ? `rgba(250,247,240,${0.4 + R() * 0.4})` : `rgba(90,85,80,${0.2 + R() * 0.3})`);
    x.fillRect(R() * N, R() * N, s, s * (0.6 + R() * 0.8));
  }
  // 2. korrels: veel kleine, weinig grote (machtsverdeling), tot de dekking bereikt is
  const target = (o.cover ?? 0.2) * N * N;
  const dmin = o.dmin ?? 2, dmax = o.dmax ?? 25;
  let area = 0, guard = 0;
  const poly = (ctx, cx, cy, pts) => { ctx.beginPath(); pts.forEach(([px, py], i) => (i ? ctx.lineTo(cx + px, cy + py) : ctx.moveTo(cx + px, cy + py))); ctx.closePath(); };
  while (area < target && guard++ < 400000) {
    const dm = dmin * Math.pow(dmax / dmin, Math.pow(R(), o.skew ?? 2.6));
    const r = dm / 2000 * ppm;
    const n = 5 + Math.floor(R() * 5), rot = R() * 6.283, el = 1 + R() * 0.7;
    // hoekige vorm: willekeurige hoeken, ongelijke stralen, soms een rechte breukrand
    const angs = []; for (let k = 0; k < n; k++) angs.push(R() * 6.283); angs.sort((a, b) => a - b);
    const pts = angs.map((a) => {
      const rr = r * (0.55 + R() * 0.45);
      const px = Math.cos(a) * rr * el, py = Math.sin(a) * rr / el;
      return [px * Math.cos(rot) - py * Math.sin(rot), px * Math.sin(rot) + py * Math.cos(rot)];
    });
    const col = new THREE.Color(pickW(o.chips ?? KORRELS_RUSTIG, R));
    const hslc = {}; col.getHSL(hslc, THREE.SRGBColorSpace);
    const L = hslc.l + (R() - 0.5) * 0.07, S = hslc.s * (0.85 + R() * 0.3);
    const cx = R() * N, cy = R() * N;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
      const X = cx + ox * N, Y = cy + oy * N;
      if (X < -3 * r || X > N + 3 * r || Y < -3 * r || Y > N + 3 * r) continue;
      poly(x, X, Y, pts); x.fillStyle = hsl(hslc.h, S, L); x.fill();
      // licht donkerder breukrandje en een zachte ader in grote korrels
      x.strokeStyle = `rgba(60,50,40,${0.12 + R() * 0.1})`; x.lineWidth = Math.max(0.5, r * 0.06); x.stroke();
      if (r > 6) {
        x.save(); poly(x, X, Y, pts); x.clip();
        for (let v = 0; v < 2; v++) {
          x.strokeStyle = R() < 0.5 ? `rgba(255,255,255,${0.12 + R() * 0.15})` : `rgba(70,60,55,${0.08 + R() * 0.1})`;
          x.lineWidth = 0.6 + R() * r * 0.08;
          x.beginPath(); x.moveTo(X - r + R() * r * 0.5, Y - r + R() * 2 * r);
          x.quadraticCurveTo(X + (R() - 0.5) * r, Y + (R() - 0.5) * r, X + r, Y - r + R() * 2 * r); x.stroke();
        }
        const g = x.createRadialGradient(X - r * 0.3, Y - r * 0.3, 0, X, Y, r * 1.2);
        g.addColorStop(0, 'rgba(255,255,255,0.06)'); g.addColorStop(1, 'rgba(0,0,0,0.05)');
        x.fillStyle = g; x.fillRect(X - r * 1.5, Y - r * 1.5, r * 3, r * 3);
        x.restore();
      }
      poly(hx, X, Y, pts); hx.fillStyle = '#cdcdcd'; hx.fill();
      poly(rx, X, Y, pts); rx.fillStyle = `rgb(${190 + R() * 30},${190 + R() * 30},${190 + R() * 30})`; rx.fill();
    }
    area += Math.PI * r * r * 0.72;
  }
  // 3. luchtbelletjes / poriën in de cement
  for (let i = 0; i < P * P * (o.pores ?? 500); i++) {
    const px = R() * N, py = R() * N, s = (0.2 + R() * 0.5) / 1000 * ppm;
    x.fillStyle = `rgba(110,100,92,${0.3 + R() * 0.3})`; x.beginPath(); x.arc(px, py, s, 0, 7); x.fill();
    hx.fillStyle = '#707070'; hx.beginPath(); hx.arc(px, py, s, 0, 7); hx.fill();
  }
  // 4. ruwheid: gepolijst met lichte wolken (poetsbanen)
  rx.globalCompositeOperation = 'multiply';
  for (let i = 0; i < 60 * P * P; i++) {
    const gx = R() * N, gy = R() * N, rr = (0.08 + R() * 0.3) * ppm;
    const g = rx.createRadialGradient(gx, gy, 0, gx, gy, rr);
    const v = Math.round(255 * (0.75 + R() * 0.25));
    g.addColorStop(0, `rgb(${v},${v},${v})`); g.addColorStop(1, 'rgb(255,255,255)');
    rx.fillStyle = g; rx.fillRect(gx - rr, gy - rr, rr * 2, rr * 2);
  }
  rx.globalCompositeOperation = 'source-over';
  // 5. tegelvoegen of gietnaden
  if (o.tile) {
    const tp = o.tile * ppm, jp = Math.max(1.5, (o.joint ?? 0.002) * ppm);
    const nt = Math.round(P / o.tile);
    for (let t = 0; t <= nt; t++) {
      const p = t * tp;
      for (const [ctx, col] of [[x, o.grout ?? '#d2cbc0'], [hx, '#5a5a5a'], [rx, '#ffffff']]) {
        ctx.fillStyle = col; ctx.fillRect(p - jp / 2, 0, jp, N); ctx.fillRect(0, p - jp / 2, N, jp);
      }
    }
    // per tegel een heel lichte toonverschuiving
    for (let a = 0; a < nt; a++) for (let b = 0; b < nt; b++) {
      x.fillStyle = R() < 0.5 ? `rgba(255,250,240,${R() * 0.03})` : `rgba(90,80,70,${R() * 0.025})`;
      x.fillRect(a * tp + jp / 2, b * tp + jp / 2, tp - jp, tp - jp);
    }
  }
  return {
    map: tex(c, true, [P, P]),
    normalMap: tex(heightToNormal(hc, o.normalStrength ?? 1.5), false, [P, P]),
    roughnessMap: tex(rc, false, [P, P]),
  };
}

export function terrazzoMaterial(o = {}) {
  const t = terrazzoTextures(o);
  return new THREE.MeshPhysicalMaterial({
    ...t, metalness: 0, roughness: o.roughness ?? 0.3,
    normalScale: new THREE.Vector2(o.normalScale ?? 0.35, o.normalScale ?? 0.35),
    clearcoat: o.clearcoat ?? 0.25, clearcoatRoughness: o.clearcoatRoughness ?? 0.08,
  });
}

// Microcement / kalkverf: wolkerig, met zachte spaanhalen en wisselende glans
export function microcementMaterial(hex, o = {}) {
  const R = rng(o.seed ?? 21);
  const N = 1024, P = o.period ?? 2.0;
  const c = canvas(N, N), x = c.getContext('2d');
  x.fillStyle = hex; x.fillRect(0, 0, N, N);
  const img = x.getImageData(0, 0, N, N), d = img.data;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v = (fbm2(i / 128, j / 128, 8, o.seed ?? 3, 5) - 0.5) * 2 * (o.cloud ?? 0.06) * 255
      + (fbm2(i / 24, j / 24, 43, 7, 2) - 0.5) * 6 + (R() - 0.5) * 4;
    const k = (j * N + i) * 4; d[k] += v; d[k + 1] += v; d[k + 2] += v * 0.97;
  }
  x.putImageData(img, 0, 0);
  const rc = canvas(N, N), rx = rc.getContext('2d');
  const rv = Math.round(255 * (o.rough ?? 0.85)); rx.fillStyle = `rgb(${rv},${rv},${rv})`; rx.fillRect(0, 0, N, N);
  const hc = canvas(N, N), hx = hc.getContext('2d'); hx.fillStyle = '#808080'; hx.fillRect(0, 0, N, N);
  // spaanhalen: brede, lage-contrast bogen
  for (let i = 0; i < (o.strokes ?? 140); i++) {
    const cx = R() * N, cy = R() * N, rr = 60 + R() * 220, a0 = R() * 6.28, a1 = a0 + 0.4 + R() * 0.9;
    const lw = 10 + R() * 40;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
      const light = R() < 0.5;
      x.strokeStyle = light ? `rgba(255,252,246,${0.03 + R() * 0.04})` : `rgba(80,70,60,${0.02 + R() * 0.03})`;
      x.lineWidth = lw; x.beginPath(); x.arc(cx + ox * N, cy + oy * N, rr, a0, a1); x.stroke();
      const g = Math.round(255 * ((o.rough ?? 0.85) - 0.1 - R() * 0.15));
      rx.strokeStyle = `rgba(${g},${g},${g},0.5)`; rx.lineWidth = lw * 0.7; rx.beginPath(); rx.arc(cx + ox * N, cy + oy * N, rr, a0, a1); rx.stroke();
      hx.strokeStyle = `rgba(${light ? 150 : 110},${light ? 150 : 110},${light ? 150 : 110},0.25)`; hx.lineWidth = 1.5;
      hx.beginPath(); hx.arc(cx + ox * N, cy + oy * N, rr + lw / 2, a0, a1); hx.stroke();
    }
  }
  return new THREE.MeshPhysicalMaterial({
    map: tex(c, true, [P, P]), roughnessMap: tex(rc, false, [P, P]), roughness: 1, metalness: 0,
    normalMap: tex(heightToNormal(hc, 1.0), false, [P, P]), normalScale: new THREE.Vector2(0.5, 0.5),
  });
}

// Wand aan de voorkant (achter de camera), zodat de ruimte voor de path tracer dicht is

/* ------------------------------------------------------------------ */
/* Ronde 6: fotografisch licht, camera en nabewerking                   */
/* ------------------------------------------------------------------ */

export const PARAMS = new URLSearchParams(location.search);
export const SKIP = new Set((PARAMS.get("skip") || "").split(","));
export const num = (k, d) => (PARAMS.has(k) ? Number(PARAMS.get(k)) : d);

// Lichtgevend materiaal (de path tracer telt emissive mee)
export function emissiveMaterial(hex, intensity = 5) {
  return new THREE.MeshStandardMaterial({ color: '#000000', emissive: hex, emissiveIntensity: intensity, roughness: 1 });
}

/**
 * Renderer, scène en een fysieke camera (brandpuntsafstand in mm op kleinbeeld, diafragma, scherpstelafstand).
 * o.focal: brandpuntsafstand (mm) · o.fStop: diafragma (16 = alles scherp) · o.exposure
 */
export function setup(o = {}) {
  RENDER_W = num('w', o.w ?? 1600); RENDER_H = Math.round(RENDER_W / 1.5);
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(RENDER_W, RENDER_H, false);
  renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = num('exp', o.exposure ?? 1.0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#ffffff');
  scene.backgroundRotation = new THREE.Euler(); scene.environmentRotation = new THREE.Euler();
  const camera = new PhysicalCamera(40, RENDER_W / RENDER_H, 0.03, 60);
  camera.filmGauge = 36; // kleinbeeld, 36 mm breed
  camera.apertureBlades = 7;
  return { renderer, scene, camera };
}

/**
 * Camera zoals een interieurfotograaf: waterpas (verticale lijnen blijven verticaal), shift voor de compositie,
 * brandpuntsafstand in mm (kleinbeeld), optioneel scherptediepte.
 * o.focal (mm) · o.shift: verschuiving (deel van de beeldhoogte, + = beeld omhoog) · o.fStop · o.focus (m)
 */
export function photoCamera(camera, pos, target, o = {}) {
  camera.setFocalLength(o.focal ?? 24);
  camera.position.set(...pos);
  camera.lookAt(target[0], pos[1], target[2]);
  const shift = o.shift ?? 0;
  camera.setViewOffset(RENDER_W, RENDER_H, 0, -shift * RENDER_H, RENDER_W, RENDER_H);
  camera.fStop = num('fs', o.fStop ?? 22);
  camera.focusDistance = o.focus ?? new THREE.Vector3(...pos).distanceTo(new THREE.Vector3(...target));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}


/**
 * Hemel met zon als omgevingskaart (lineair, float). Zonlicht valt naar binnen door de ramen en geeft
 * scherpe maar natuurlijk zachte schaduwen; de hemel geeft het zachte vullicht.
 * o.sun: richting naar de zon [x,y,z] · o.sunI: verhouding zon/hemel-verlichting · o.sky: helderheid hemel
 * o.sunSize: hoekstraal in graden · o.ground: kleur van de grond buiten
 */
export function skyEnvironment(scene, o = {}) {
  const W = 2048, H = 1024, data = new Float32Array(W * H * 4);
  const sd = new THREE.Vector3(...(o.sun ?? [-1, 0.7, 0.4])).normalize();
  const rs = THREE.MathUtils.degToRad(o.sunSize ?? 0.7);
  const k = o.sky ?? 1.0;
  const zen = new THREE.Color(o.zenith ?? '#7fa3d9'), hor = new THREE.Color(o.horizon ?? '#e9eef2');
  const grd = new THREE.Color(o.ground ?? '#a9aa9c');
  const sunCol = new THREE.Color(o.sunColor ?? '#fff1dc');
  // zonradiantie zodat de bestralingssterkte van de zon sunI keer die van de hemel (pi * k) is
  const omega = Math.PI * rs * rs;
  const Ls = (o.sunI ?? 0) * Math.PI * k / omega;
  const d = new THREE.Vector3();
  for (let j = 0; j < H; j++) {
    const el = ((j + 0.5) / H - 0.5) * Math.PI; // -pi/2 .. pi/2
    const ce = Math.cos(el), se = Math.sin(el);
    for (let i = 0; i < W; i++) {
      const az = ((i + 0.5) / W - 0.5) * 2 * Math.PI;
      d.set(Math.cos(az) * ce, se, Math.sin(az) * ce);
      const cosg = d.dot(sd), g = Math.acos(Math.min(1, Math.max(-1, cosg)));
      let r, gg, b;
      if (se >= 0) {
        const t = Math.pow(1 - se, 4);
        r = zen.r + (hor.r - zen.r) * t; gg = zen.g + (hor.g - zen.g) * t; b = zen.b + (hor.b - zen.b) * t;
        // heldere zone rond de zon (strooiing)
        const halo = 0.9 * Math.exp(-g / 0.18) + 0.25 * Math.exp(-g / 0.6);
        r += sunCol.r * halo; gg += sunCol.g * halo; b += sunCol.b * halo;
        r *= k; gg *= k; b *= k;
      } else {
        const t = Math.min(1, -se * 4);
        r = (hor.r * (1 - t) + grd.r * t) * k * 0.8; gg = (hor.g * (1 - t) + grd.g * t) * k * 0.8; b = (hor.b * (1 - t) + grd.b * t) * k * 0.8;
      }
      if (g < rs) { const limb = 1 - 0.4 * (g / rs) * (g / rs); r += sunCol.r * Ls * limb; gg += sunCol.g * Ls * limb; b += sunCol.b * Ls * limb; }
      const q = (j * W + i) * 4;
      data[q] = r; data[q + 1] = gg; data[q + 2] = b; data[q + 3] = 1;
    }
  }
  scene.userData.sky = { sun: sd.toArray(), sky: k, sunLight: o.sunLight ?? 3.0, color: o.sunColor ?? '#fff1dc' };
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  // achtergrond (zichtbaar door het raam) feller dan het licht, zoals een overbelicht raam op een interieurfoto
  const bs = o.bgScale ?? 2.2;
  for (let i = 0; i < data.length; i += 4) { data[i] *= bs; data[i + 1] *= bs; data[i + 2] *= bs; }
  scene.background = t;
  // licht uit de omgeving gedimd: het hemellicht komt vooral via raamportalen (vlakke lichtbronnen die de
  // path tracer direct samplet) en het zonlicht via een directioneel licht; dat ruist veel minder
  const e = (o.envScale ?? 0.35) / bs;
  if (true) {
    const d2 = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 4) { d2[i] = data[i] * e; d2[i + 1] = data[i + 1] * e; d2[i + 2] = data[i + 2] * e; d2[i + 3] = 1; }
    const t2 = new THREE.DataTexture(d2, W, H, THREE.RGBAFormat, THREE.FloatType);
    t2.mapping = THREE.EquirectangularReflectionMapping; t2.magFilter = t2.minFilter = THREE.LinearFilter; t2.generateMipmaps = false; t2.needsUpdate = true;
    scene.environment = t2;
  } else scene.environment = t;
  if (o.sunLight !== false) {
    const sun = new THREE.DirectionalLight(o.sunColor ?? '#fff1dc', o.sunLight ?? 3.0);
    sun.position.copy(sd).multiplyScalar(10); sun.target.position.set(0, 0, 0);
    scene.add(sun, sun.target);
  }
  return t;
}

/**
 * Raamportaal: vlakke lichtbron in de raamopening die naar binnen straalt (hemellicht).
 * Zet hem net binnen het glasvlak. side/hole zoals bij openWindow.
 */
export function windowPortal(scene, room, side, hole, o = {}) {
  const w = hole.u1 - hole.u0, h = hole.v1 - hole.v0;
  const a = new THREE.RectAreaLight(o.color ?? '#dfe8f2', o.intensity ?? 4, w - 0.1, h - 0.1);
  const uc = (hole.u0 + hole.u1) / 2, vc = (hole.v0 + hole.v1) / 2, dz = o.depth ?? 0.11;
  if (side === 'left') { a.position.set(-dz, vc, uc); a.lookAt(10, vc, uc); }
  else if (side === 'right') { a.position.set(room.w + dz, vc, uc); a.lookAt(-10, vc, uc); }
  else { a.position.set(uc, vc, -dz); a.lookAt(uc, vc, 10); }
  a.userData.portal = true;
  scene.add(a);
  return a;
}

/**
 * Raam met helder (geen) glas: daglicht en zon komen uit de hemel. Kozijn, dagkanten en vensterbank.
 * side: 'left' (x = 0) | 'back' (z = 0) | 'right' (x = W) · o.mullion: middenstijl · o.transom: kalf (hoogte vanaf onderkant)
 */
export function openWindow(scene, room, side, hole, o = {}) {
  const T = o.T ?? 0.12;
  const frameMat = o.frameMat ?? matteMaterial('#f1efea', 0.4);
  const revealMat = o.reveal ?? frameMat;
  const g = new THREE.Group();
  const w = hole.u1 - hole.u0, h = hole.v1 - hole.v0;
  // dagkanten (binnenkant van de opening)
  g.add(box(w, 0.012, T, revealMat, 0, -h / 2 + 0.006, -T / 2, SHARP));
  g.add(box(w, 0.012, T, revealMat, 0, h / 2 - 0.006, -T / 2, SHARP));
  g.add(box(0.012, h, T, revealMat, -w / 2 + 0.006, 0, -T / 2, SHARP));
  g.add(box(0.012, h, T, revealMat, w / 2 - 0.006, 0, -T / 2, SHARP));
  if (o.sill) g.add(box(w + 0.06, 0.025, T + 0.035, o.sill, 0, -h / 2 - 0.0125 + 0.012, -T / 2 + 0.0175, { bevel: 0.003 }));
  const fw = o.frameW ?? 0.06, fd = 0.07, fz = -T + 0.045;
  g.add(box(w, fw, fd, frameMat, 0, h / 2 - fw / 2, fz));
  g.add(box(w, fw, fd, frameMat, 0, -h / 2 + fw / 2, fz));
  g.add(box(fw, h, fd, frameMat, -w / 2 + fw / 2, 0, fz));
  g.add(box(fw, h, fd, frameMat, w / 2 - fw / 2, 0, fz));
  if (o.mullion) g.add(box(fw * 0.9, h, fd, frameMat, 0, 0, fz));
  if (o.transom) g.add(box(w, fw * 0.9, fd, frameMat, 0, -h / 2 + o.transom, fz));
  // glaslatten (dunne lijstjes): maken het kozijn geloofwaardig
  const gl = 0.015;
  const inner = [[0, h / 2 - fw - gl / 2, w - 2 * fw, gl], [0, -h / 2 + fw + gl / 2, w - 2 * fw, gl]];
  for (const [cx, cy, ww, hh] of inner) g.add(box(ww, hh, 0.02, frameMat, cx, cy, fz + fd / 2 + 0.005));
  const uc = (hole.u0 + hole.u1) / 2, vc = (hole.v0 + hole.v1) / 2;
  if (side === 'left') { g.rotation.y = Math.PI / 2; g.position.set(0, vc, uc); }
  else if (side === 'right') { g.rotation.y = -Math.PI / 2; g.position.set(room.w, vc, uc); }
  else g.position.set(uc, vc, 0);
  scene.add(g);
  return g;
}

/**
 * Gordijn/vitrage van linnen (dun, licht doorschijnend) naast een raam: golvend doek.
 * Lokaal: hangt in het xy-vlak vanaf y = top, golven in z.
 */
export function curtain(mat, w, h, folds = 7, depth = 0.035, seed = 3) {
  const R = rng(seed);
  const geo = new THREE.PlaneGeometry(w, h, Math.max(24, folds * 12), 40);
  const p = geo.attributes.position;
  const ph = R() * 6;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    const t = (y + h / 2) / h; // 0 onder, 1 boven
    const z = Math.sin(x / w * folds * Math.PI * 2 + ph + Math.sin(t * 3) * 0.3) * depth * (0.8 + 0.2 * t)
      + Math.sin(x / w * folds * 5.3 + ph * 2) * depth * 0.15;
    p.setZ(i, z);
  }
  geo.translate(0, -h / 2, 0);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat);
}

export function linenMaterial(hex, o = {}) {
  const R = rng(o.seed ?? 5);
  const N = 512, c = canvas(N, N), x = c.getContext('2d');
  x.fillStyle = '#808080'; x.fillRect(0, 0, N, N);
  // weefsel: horizontale en verticale draden met slubs
  for (let i = 0; i < N; i += 2) {
    x.fillStyle = `rgba(255,255,255,${0.05 + R() * 0.12})`; x.fillRect(0, i, N, 1);
    x.fillStyle = `rgba(0,0,0,${0.05 + R() * 0.1})`; x.fillRect(i, 0, 1, N);
  }
  for (let i = 0; i < 400; i++) { x.fillStyle = `rgba(255,255,255,${R() * 0.25})`; x.fillRect(R() * N, R() * N, 6 + R() * 30, 1.2); }
  return new THREE.MeshPhysicalMaterial({
    color: hex, roughness: 0.95, sheen: 0.6, sheenColor: '#ffffff', sheenRoughness: 0.8, side: THREE.DoubleSide,
    normalMap: tex(heightToNormal(c, 3), false, [0.06, 0.06]), normalScale: new THREE.Vector2(0.35, 0.35),
    transmission: o.transmission ?? 0, thickness: 0.001,
  });
}

// Badstof: zachte badstofstructuur (normal) en sheen, voor handdoeken en badmatten
const _terry = {};
export function terryMaterial(hex, o = {}) {
  if (!_terry.n) {
    const R = rng(91), N = 512, c = canvas(N, N), x = c.getContext('2d');
    x.fillStyle = '#808080'; x.fillRect(0, 0, N, N);
    for (let i = 0; i < 26000; i++) {
      const v = R() < 0.5 ? 255 : 0; x.fillStyle = `rgba(${v},${v},${v},${0.12 + R() * 0.2})`;
      x.beginPath(); x.arc(R() * N, R() * N, 0.8 + R() * 1.6, 0, 7); x.fill();
    }
    _terry.n = tex(heightToNormal(c, 5), false, [0.04, 0.04]);
  }
  return new THREE.MeshPhysicalMaterial({
    color: hex, roughness: 1, sheen: 1, sheenColor: new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), 0.5), sheenRoughness: 0.55,
    normalMap: _terry.n, normalScale: new THREE.Vector2(0.9, 0.9),
  });
}

/**
 * Opgevouwen handdoek met zachte, afgeronde vouwen: afgeplatte, iets doorzakkende rounded box.
 */
export function foldedTowel(mat, w, d, t, x, y, z, rotY = 0, seed = 1) {
  const R = rng(seed);
  const g = new RoundedBoxGeometry(w, t, d, 5, t * 0.48);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { // bovenkant licht bol, onderkant plat, kleine onregelmatigheid
    const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
    if (py > 0) p.setY(i, py + t * 0.12 * (1 - Math.pow(px / (w / 2), 2)) * (1 - Math.pow(pz / (d / 2), 4)) + (R() - 0.5) * t * 0.04);
  }
  g.computeVertexNormals(); g.translate(0, t / 2, 0); worldUV(g);
  const m = new THREE.Mesh(g, mat);
  m.position.set(x, y, z); m.rotation.y = rotY;
  return m;
}
export function towelPile(mats, x, y, z, w = 0.32, d = 0.24, t = 0.05, rotY = 0) {
  const g = new THREE.Group();
  mats.forEach((m, i) => g.add(foldedTowel(m, w * (1 - i * 0.02), d, t, 0, i * t * 0.96, 0, (i % 2 ? 1 : -1) * 0.015, 10 + i)));
  g.position.set(x, y, z); g.rotation.y = rotY;
  return g;
}

/**
 * Handdoek over een stang (twee panden met een zachte bocht over de stang en een licht golvende onderrand).
 * Lokaal: stang langs x op hoogte 0, panden hangen naar beneden aan beide kanten (z = +/-).
 */
export function hangingTowel(mat, w, hFront, hBack, r = 0.012, seed = 2) {
  const R = rng(seed);
  const t = 0.008;
  // doorsnede-pad in het yz-vlak: achterpand omhoog, halve cirkel over de stang, voorpand omlaag
  const pts = [];
  for (let i = 0; i <= 10; i++) pts.push([-(r + t), -hBack + hBack * i / 10]);
  for (let i = 1; i < 12; i++) { const a = Math.PI - Math.PI * i / 12; pts.push([Math.cos(a) * (r + t), Math.sin(a) * (r + t)]); }
  for (let i = 0; i <= 14; i++) pts.push([r + t + Math.sin(i / 14 * Math.PI) * 0.004, -hFront * i / 14]);
  const nu = 40, nv = pts.length;
  const pos = [], idx = [];
  for (let iu = 0; iu <= nu; iu++) {
    const xx = (iu / nu - 0.5) * w;
    const wave = (R() - 0.5) * 0.004;
    for (let iv = 0; iv < nv; iv++) {
      const [zz, yy] = pts[iv];
      const bottom = Math.max(0, -yy / Math.max(hFront, hBack));
      pos.push(xx, yy + Math.sin(xx * 23 + iv * 0.2) * 0.002 * bottom, zz + Math.sin(xx / w * Math.PI * 3) * 0.006 * bottom + wave * bottom);
    }
  }
  for (let iu = 0; iu < nu; iu++) for (let iv = 0; iv < nv - 1; iv++) {
    const a = iu * nv + iv, b = a + nv;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx); geo.computeVertexNormals(); worldUV(geo);
  const m2 = mat.clone(); m2.side = THREE.DoubleSide;
  return new THREE.Mesh(geo, m2);
}

/**
 * Eucalyptus (Silver Dollar): gebogen takjes met ronde, blauwgroene blaadjes, in een vaas.
 * o.vase: materiaal vaas · o.h: hoogte takken · o.stems · o.vaseR, o.vaseH
 */
export function eucalyptus(x, y, z, o = {}) {
  const R = rng(o.seed ?? 7);
  const g = new THREE.Group();
  const vaseH = o.vaseH ?? 0.24, vaseR = o.vaseR ?? 0.07;
  // vaas: draaiprofiel met buik en hals
  const prof = [[0, 0], [vaseR * 0.7, 0], [vaseR * 0.95, vaseH * 0.06], [vaseR, vaseH * 0.35], [vaseR * 0.8, vaseH * 0.75], [vaseR * 0.45, vaseH * 0.92],
    [vaseR * 0.47, vaseH], [vaseR * 0.4, vaseH], [vaseR * 0.38, vaseH * 0.9], [0, vaseH * 0.85]].map(([a, b]) => new THREE.Vector2(a, b));
  const vase = new THREE.Mesh(new THREE.LatheGeometry(prof, 64), o.vase ?? matteMaterial('#e8e2d8', 0.5));
  g.add(vase);
  const stemMat = new THREE.MeshPhysicalMaterial({ color: '#7a6a58', roughness: 0.7 });
  const leafMats = ['#8aa39a', '#7f998f', '#93aba2', '#a3b7ae'].map((c) => new THREE.MeshPhysicalMaterial({
    color: c, roughness: 0.55, sheen: 0.4, sheenColor: '#dfe8e4', sheenRoughness: 0.5, side: THREE.DoubleSide,
  }));
  const leafGeo = (() => { // rond blad, licht komvormig
    const geo = new THREE.CircleGeometry(1, 20);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) { const rr = Math.hypot(p.getX(i), p.getY(i)); p.setZ(i, rr * rr * 0.18); }
    geo.computeVertexNormals();
    return geo;
  })();
  const n = o.stems ?? 7, H = o.h ?? 0.55;
  for (let s = 0; s < n; s++) {
    const a = s / n * Math.PI * 2 + R() * 0.6, lean = 0.15 + R() * 0.35;
    const len = H * (0.7 + R() * 0.45);
    const p0 = new THREE.Vector3(Math.cos(a) * 0.01, vaseH * 0.85, Math.sin(a) * 0.01);
    const p1 = new THREE.Vector3(Math.cos(a) * len * lean * 0.4, vaseH + len * 0.5, Math.sin(a) * len * lean * 0.4);
    const p2 = new THREE.Vector3(Math.cos(a + 0.3) * len * lean, vaseH + len * (0.85 + R() * 0.1), Math.sin(a + 0.3) * len * lean);
    const curve = new THREE.QuadraticBezierCurve3(p0, p1, p2);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.0018, 6, false), stemMat));
    const nl = 9 + Math.floor(R() * 6);
    for (let l = 0; l < nl; l++) {
      const t = 0.3 + 0.7 * l / nl;
      const pt = curve.getPoint(t), tg = curve.getTangent(t);
      const size = 0.014 + (1 - t) * 0.012 + R() * 0.005;
      for (const side of [-1, 1]) {
        const leaf = new THREE.Mesh(leafGeo, leafMats[(R() * leafMats.length) | 0]);
        leaf.scale.setScalar(size);
        // blad staat haaks op de stengel, licht gekanteld
        const nrm = new THREE.Vector3(-tg.z, 0, tg.x).normalize().multiplyScalar(side);
        leaf.position.copy(pt).addScaledVector(nrm, size * 0.9);
        leaf.lookAt(pt.clone().addScaledVector(nrm, size * 2).add(new THREE.Vector3((R() - 0.5) * 0.02, 0.012 + R() * 0.01, (R() - 0.5) * 0.02)));
        leaf.rotateX(Math.PI / 2 + (R() - 0.5) * 0.8);
        g.add(leaf);
      }
    }
  }
  g.position.set(x, y, z);
  return g;
}

// Inbouwspot: armatuur in het plafond; licht staat standaard uit (daglicht is de hoofdbron)
export function spot(scene, x, z, H, color, intensity = 0, opts = {}) {
  scene.add(cyl(0.042, 0.042, 0.006, matteMaterial('#f2f1ee', 0.5), x, H - 0.003, z, 40));
  scene.add(cyl(0.03, 0.026, 0.004, matteMaterial('#2a2a2a', 0.6), x, H - 0.006, z, 32));
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.018, 24), intensity > 0 ? emissiveMaterial(color, 25) : matteMaterial('#e8e6e2', 0.3));
  disc.rotation.x = Math.PI / 2; disc.position.set(x, H - 0.0085, z);
  scene.add(disc);
  if (intensity > 0) {
    const s = new PhysicalSpotLight(color, intensity, 0, opts.angle ?? 0.6, opts.penumbra ?? 0.8, 2);
    s.radius = 0.02; s.position.set(x, H - 0.012, z);
    s.target.position.set(x + (opts.tx ?? 0), 0, z + (opts.tz ?? 0));
    scene.add(s, s.target);
  }
}

// Spiegel: echt spiegelend (lichte groene glastint, kleine ruwheid) met dikte en een donkere rand
export function mirror(w, h, shape = 'rect', frameMat = null, frameW = 0.02) {
  const g = new THREE.Group();
  let geo;
  if (shape === 'rond') geo = new THREE.CircleGeometry(w / 2, 128);
  else if (shape === 'boog') {
    const s = new THREE.Shape(); const r = w / 2;
    s.moveTo(-r, -h / 2); s.lineTo(r, -h / 2); s.lineTo(r, h / 2 - r); s.absarc(0, h / 2 - r, r, 0, Math.PI, false); s.lineTo(-r, -h / 2);
    geo = new THREE.ShapeGeometry(s, 64);
  } else geo = new THREE.PlaneGeometry(w, h);
  const mm = new THREE.MeshPhysicalMaterial({ color: '#e3e8e5', metalness: 1, roughness: 0.015 });
  const m = new THREE.Mesh(geo, mm); m.position.z = 0.0165; m.userData.mirror = true; g.add(m);
  const back = new THREE.Mesh(geo, matteMaterial('#2a2724', 0.7)); back.position.z = 0.004; back.scale.setScalar(0.995); g.add(back);
  // rand (dikte van de spiegel)
  if (frameMat) {
    if (shape === 'rond') { const f = new THREE.Mesh(new THREE.TorusGeometry(w / 2 + frameW / 2, frameW / 2, 24, 160), frameMat); f.position.z = 0.014; f.scale.z = 1.4; g.add(f); }
    else {
      const s = new THREE.Shape(), r = w / 2, o = frameW;
      if (shape === 'boog') {
        s.moveTo(-r - o, -h / 2 - o); s.lineTo(r + o, -h / 2 - o); s.lineTo(r + o, h / 2 - r); s.absarc(0, h / 2 - r, r + o, 0, Math.PI, false); s.lineTo(-r - o, -h / 2 - o);
        const hole = new THREE.Path(); hole.moveTo(-r, -h / 2); hole.lineTo(r, -h / 2); hole.lineTo(r, h / 2 - r); hole.absarc(0, h / 2 - r, r, 0, Math.PI, false); hole.lineTo(-r, -h / 2);
        s.holes.push(hole);
      } else {
        s.moveTo(-r - o, -h / 2 - o); s.lineTo(r + o, -h / 2 - o); s.lineTo(r + o, h / 2 + o); s.lineTo(-r - o, h / 2 + o); s.lineTo(-r - o, -h / 2 - o);
        const hole = new THREE.Path(); hole.moveTo(-r, -h / 2); hole.lineTo(r, -h / 2); hole.lineTo(r, h / 2); hole.lineTo(-r, h / 2); hole.lineTo(-r, -h / 2);
        s.holes.push(hole);
      }
      const fg = new THREE.ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 2, curveSegments: 64 });
      const f = new THREE.Mesh(fg, frameMat); f.position.z = 0.0; g.add(f);
    }
  }
  return g;
}

export function glassMaterial(tint = '#f4faf7') {
  return new THREE.MeshPhysicalMaterial({
    color: tint, metalness: 0, roughness: 0.0, transmission: 1, thickness: 0.008, ior: 1.52,
    attenuationColor: '#d4ebe2', attenuationDistance: 0.5, side: THREE.DoubleSide,
  });
}

/**
 * Glazen douchewand (paneel langs z vanaf de achterwand) met profiel, stabilisatiestang en optioneel roeden.
 * o.bars: hoogtes (deel van h) van horizontale roeden · o.vbars: posities (deel van len) van verticale roeden
 */
export function glassPanel(o) {
  const g = new THREE.Group();
  const len = o.len ?? 1.0, h = o.h ?? 2.0, y0 = o.y0 ?? 0.02;
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.008, h, len), glassMaterial(o.tint));
  glass.position.set(0, y0 + h / 2, len / 2); glass.userData.glass = true;
  g.add(glass);
  if (o.wallProfile) g.add(box(0.022, h, 0.025, o.wallProfile, 0, y0 + h / 2, 0.0125));
  if (o.stab) {
    const s = cyl(0.009, 0.009, o.stabLen ?? 0.8, o.stab, 0, y0 + h - 0.05, len - 0.08, 16);
    s.rotation.z = Math.PI / 2; s.position.set(-(o.stabLen ?? 0.8) / 2 * (o.stabSide ?? 1), y0 + h - 0.05, len - 0.08);
    g.add(s);
  }
  if (o.profileMat) {
    const pw = o.profileW ?? 0.02, pm = o.profileMat;
    for (const side of [-1, 1]) {
      g.add(box(pw, h, pw, pm, side * 0.007, y0 + h / 2, pw / 2));
      g.add(box(pw, h, pw, pm, side * 0.007, y0 + h / 2, len - pw / 2));
      g.add(box(pw, pw, len, pm, side * 0.007, y0 + pw / 2, len / 2));
      g.add(box(pw, pw, len, pm, side * 0.007, y0 + h - pw / 2, len / 2));
      for (const b of o.bars ?? []) g.add(box(pw * 0.7, pw * 0.7, len, pm, side * 0.007, y0 + h * b, len / 2));
      for (const b of o.vbars ?? []) g.add(box(pw * 0.7, h, pw * 0.7, pm, side * 0.007, y0 + h / 2, len * b));
    }
  }
  return g;
}

// Wandlampje: opaalglazen bol met puntlicht erin (lamp aan, maar zacht naast het daglicht)
export function sconce(scene, metal, x, y, zWall, color, intensity = 0.4, rotY = 0) {
  const g = new THREE.Group();
  const m = metalMaterial(metal);
  const ro = cyl(0.04, 0.04, 0.012, m, 0, 0, 0.006, 40); ro.rotation.x = Math.PI / 2; g.add(ro);
  const arm = cyl(0.007, 0.007, 0.1, m, 0, 0, 0.05, 16); arm.rotation.x = Math.PI / 2; g.add(arm);
  const glob = new THREE.Mesh(new THREE.SphereGeometry(0.06, 48, 24), new THREE.MeshPhysicalMaterial({
    color: '#f4f1ea', emissive: color, emissiveIntensity: intensity * 6, roughness: 0.6,
  }));
  glob.position.set(0, 0.0, 0.13); g.add(glob);
  g.position.set(x, y, zWall); g.rotation.y = rotY;
  scene.add(g);
  return g;
}

// Ledstrip: lichtgevende strip met een smalle vlakke lichtbron (de path tracer samplet die direct)
export function ledStrip(scene, x, y, z, w, color, intensity = 1.5, dir = 'down', alongZ = false) {
  const strip = new THREE.Mesh(alongZ ? new THREE.BoxGeometry(0.012, 0.006, w) : new THREE.BoxGeometry(w, 0.006, 0.012), emissiveMaterial(color, 4));
  strip.position.set(x, y, z); scene.add(strip);
  const a = new THREE.RectAreaLight(color, intensity, alongZ ? 0.012 : w, alongZ ? w : 0.012);
  a.position.set(x, y + (dir === 'up' ? 0.004 : -0.004), z);
  if (alongZ) a.rotation.set(dir === 'up' ? Math.PI / 2 : -Math.PI / 2, 0, 0);
  else a.lookAt(x, dir === 'up' ? 10 : -10, z);
  scene.add(a);
  return strip;
}

// Kamer dichtmaken aan de voorkant (achter de camera), met deur; nodig voor juist indirect licht
export function frontWall(scene, room, mat, door = { u0: 0.3, u1: 1.15 }, doorMat = null) {
  const T = 0.12, H = room.h, z = room.d;
  scene.add(boxMM(0, 0, z, door.u0, H, z + T, mat, SHARP));
  scene.add(boxMM(door.u1, 0, z, room.w, H, z + T, mat, SHARP));
  scene.add(boxMM(door.u0, 2.1, z, door.u1, H, z + T, mat, SHARP));
  scene.add(boxMM(door.u0, 0, z + 0.04, door.u1, 2.1, z + 0.08, doorMat ?? matteMaterial('#ebe8e2', 0.45)));
  // hoeken dicht (ook voor de lichtlekken bij de wandhoeken)
  scene.add(boxMM(-0.2, 0, -0.2, 0, H, 0, mat, SHARP));
  scene.add(boxMM(room.w, 0, -0.2, room.w + 0.2, H, 0, mat, SHARP));
  scene.add(boxMM(-0.2, 0, room.d, 0, H, room.d + 0.2, mat, SHARP));
  scene.add(boxMM(room.w, 0, room.d, room.w + 0.2, H, room.d + 0.2, mat, SHARP));
}

// Plint (bijv. van de vloertegel) langs wanden: [[x0,z0,x1,z1], ...]
export function skirting(scene, segs, mat, h = 0.07, t = 0.012) {
  for (const [x0, z0, x1, z1] of segs) scene.add(boxMM(x0, 0, z0, x1, h, z1, mat, { bevel: 0.002 }));
}

/* Export ------------------------------------------------------------ */

function shrinkTo(src, w, h) {
  const c = canvas(w, h), x = c.getContext('2d');
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, w, h);
  return c;
}

/**
 * Nabewerking zoals bij een echte camera en een fotograaf:
 * - halo rond heldere delen (lichte overstraling van de lens), warm getint;
 * - kleine chromatische aberratie naar de randen;
 * - natuurlijk vignet (cos^4-achtig);
 * - lichte S-curve en zwartpunt, iets minder verzadiging;
 * - fijne luminantiekorrel, sterker in de middentonen.
 */
function photoFinish(src, o = {}) {
  const w = src.width, h = src.height;
  const c = canvas(w, h), x = c.getContext('2d');
  x.drawImage(src, 0, 0);
  const id = x.getImageData(0, 0, w, h), d = id.data;
  // 1. halo: hooglichten eruit, twee keer vervagen, optellen
  const hc = canvas(w, h), hx = hc.getContext('2d');
  const hid = hx.createImageData(w, h), hd = hid.data;
  const thr = o.bloomThreshold ?? 0.82;
  for (let i = 0; i < d.length; i += 4) {
    const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    const k = Math.max(0, (l - thr) / (1 - thr));
    hd[i] = d[i] * k; hd[i + 1] = d[i + 1] * k * 0.96; hd[i + 2] = d[i + 2] * k * 0.9; hd[i + 3] = 255;
  }
  hx.putImageData(hid, 0, 0);
  const b1 = canvas(w, h), b1x = b1.getContext('2d'); b1x.filter = `blur(${Math.round(w / 220)}px)`; b1x.drawImage(hc, 0, 0);
  const b2 = canvas(w, h), b2x = b2.getContext('2d'); b2x.filter = `blur(${Math.round(w / 45)}px)`; b2x.drawImage(hc, 0, 0);
  const B1 = b1x.getImageData(0, 0, w, h).data, B2 = b2x.getImageData(0, 0, w, h).data;
  const s1 = o.bloom1 ?? 0.18, s2 = o.bloom2 ?? 0.14;
  // 2. per pixel: chromatische aberratie, halo, curve, vignet, korrel
  const out = new Uint8ClampedArray(d.length);
  const cx = w / 2, cy = h / 2, rmax = Math.hypot(cx, cy);
  const ca = (o.ca ?? 0.9) / rmax; // pixels verschuiving in de hoek
  const vig = o.vignette ?? 0.22, grain = o.grain ?? 2.2, sat = o.saturation ?? 0.96, lift = o.lift ?? 3, contrast = o.contrast ?? 0.08;
  const R = rng(5);
  const sample = (X, Y, ch) => {
    X = Math.min(w - 1.001, Math.max(0, X)); Y = Math.min(h - 1.001, Math.max(0, Y));
    const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0;
    const i00 = (y0 * w + x0) * 4 + ch, i10 = i00 + 4, i01 = i00 + w * 4, i11 = i01 + 4;
    return (d[i00] * (1 - fx) + d[i10] * fx) * (1 - fy) + (d[i01] * (1 - fx) + d[i11] * fx) * fy;
  };
  const curve = (v) => { const t = v / 255; const s = t + contrast * (t - 0.5) * (1 - Math.abs(2 * t - 1)) * 2; return lift + s * (255 - lift); };
  // korrel: ruis die iets vervaagd is (korrelgrootte ~1,3 px)
  const gn = new Float32Array(w * h);
  for (let i = 0; i < gn.length; i++) gn[i] = (R() + R() + R() - 1.5);
  const gb = new Float32Array(w * h);
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
    const i = yy * w + xx;
    gb[i] = gn[i] * 0.5 + (gn[i - 1] + gn[i + 1] + gn[i - w] + gn[i + w]) * 0.125;
  }
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
    const i = (yy * w + xx) * 4;
    const dx = xx - cx, dy = yy - cy, rr = Math.hypot(dx, dy) / rmax;
    let r = sample(xx + dx * ca, yy + dy * ca, 0);
    let g = d[i + 1];
    let b = sample(xx - dx * ca, yy - dy * ca, 2);
    r += B1[i] * s1 + B2[i] * s2; g += B1[i + 1] * s1 + B2[i + 1] * s2; b += B1[i + 2] * s1 + B2[i + 2] * s2;
    // zachte schouder zodat de halo niet hard afknipt
    r = 255 * (1 - Math.exp(-r / 255 * 1.02)) / (1 - Math.exp(-1.02)); g = 255 * (1 - Math.exp(-g / 255 * 1.02)) / (1 - Math.exp(-1.02)); b = 255 * (1 - Math.exp(-b / 255 * 1.02)) / (1 - Math.exp(-1.02));
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = L + (r - L) * sat; g = L + (g - L) * sat; b = L + (b - L) * sat;
    const v = 1 - vig * Math.pow(rr, 2.4);
    r = curve(r) * v; g = curve(g) * v; b = curve(b) * v;
    const lum = L / 255, ga = grain * (0.55 + 1.8 * lum * (1 - lum));
    const n = gb[yy * w + xx] * ga;
    out[i] = r + n; out[i + 1] = g + n; out[i + 2] = b + n; out[i + 3] = 255;
  }
  x.putImageData(new ImageData(out, w, h), 0, 0);
  return c;
}

async function encode(c, maxBytes, q0 = 0.9) {
  let q = q0, data;
  for (;;) {
    data = c.toDataURL('image/webp', q);
    const bytes = Math.round((data.length - data.indexOf(',') - 1) * 0.75);
    if (bytes <= maxBytes || q <= 0.6) return { data, q, bytes };
    q = Math.round((q - 0.03) * 100) / 100;
  }
}

export function installExport(renderer, base, o = {}) {
  window.exportAll = async () => {
    const full = photoFinish(renderer.domElement, o);
    const c1600 = full.width === 1600 ? full : shrinkTo(full, 1600, 1067);
    const c800 = shrinkTo(c1600, 800, 533);
    const c400 = shrinkTo(c800, 400, 267);
    const out = [];
    const sizes = PARAMS.has('preview') ? [[c1600, 1600, 400 * 1024]] : [[c1600, 1600, 360 * 1024], [c800, 800, 110 * 1024], [c400, 400, 36 * 1024]];
    for (const [cv, w, max] of sizes) {
      const { data, q, bytes } = await encode(cv, max);
      const name = `${base}-${w}${PARAMS.has('preview') ? '-preview' : ''}.webp`;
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

export function pageStyle() {
  const s = document.createElement('style');
  s.textContent = 'html,body{margin:0;background:#222;height:100%;display:flex;align-items:center;justify-content:center}canvas{max-width:100vw;max-height:100vh;width:auto!important;height:auto!important;aspect-ratio:3/2}';
  document.head.appendChild(s);
}

/* Ruisfilter --------------------------------------------------------- */

/**
 * Hulpbuffers uit een rasterpass met dezelfde camera: albedo (kleur zonder licht), normaal (met normal maps)
 * en lineaire diepte. Albedo en normaal op dubbele resolutie en daarna gemiddeld (anti-aliasing zoals de
 * path tracer). Dunne glaspanelen worden verborgen zodat de buffers tonen wat erachter zit.
 */
function aovBuffers(renderer, scene, camera, W, H) {
  const S = 2, w2 = W * S, h2 = H * S;
  const saved = new Map(), hidden = [];
  scene.traverse((m) => { if (m.isMesh) { saved.set(m, m.material); if (m.userData.glass) { hidden.push(m); m.visible = false; } } });
  const bg = scene.background, env = scene.environment, tm = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  const read8 = (fill) => {
    const rt = new THREE.WebGLRenderTarget(w2, h2, { type: THREE.UnsignedByteType });
    scene.traverse((m) => { if (saved.has(m)) m.material = fill(saved.get(m), m); });
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, camera);
    const big = new Uint8Array(w2 * h2 * 4); renderer.readRenderTargetPixels(rt, 0, 0, w2, h2, big); rt.dispose();
    const out = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) {
        let v = 0;
        for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) v += big[((y * S + dy) * w2 + x * S + dx) * 4 + c];
        out[o + c] = v / (S * S * 255);
      }
    }
    return out;
  };
  scene.background = new THREE.Color(1, 1, 1); scene.environment = null;
  const A = read8((s, m) => {
    if (m.userData.mirror) return new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0, 1) });
    const glow = s.emissive && s.emissiveIntensity * Math.max(s.emissive.r, s.emissive.g, s.emissive.b) > 0.3;
    const clear = s.transmission > 0.5;
    const col = glow || clear || !s.color ? new THREE.Color(1, 1, 1) : s.color.clone();
    return new THREE.MeshBasicMaterial({ color: col, map: glow || clear ? null : (s.map || null), side: s.side ?? THREE.FrontSide });
  });
  scene.background = new THREE.Color(0, 0, 0);
  const N = read8((s) => new THREE.MeshNormalMaterial({ normalMap: s.normalMap || null, normalScale: s.normalScale || new THREE.Vector2(1, 1), side: s.side ?? THREE.FrontSide }));
  // diepte (float, enkele resolutie)
  const zmat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying float vz; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vz = -mv.z; gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'varying float vz; void main(){ gl_FragColor = vec4(vz, 0.0, 0.0, 1.0); }',
  });
  const rtz = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
  scene.traverse((m) => { if (saved.has(m)) m.material = zmat; });
  renderer.setRenderTarget(rtz); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, camera);
  const z4 = new Float32Array(W * H * 4); renderer.readRenderTargetPixels(rtz, 0, 0, W, H, z4); rtz.dispose();
  const Z = new Float32Array(W * H); for (let i = 0; i < W * H; i++) Z[i] = z4[i * 4];
  // terugzetten
  scene.traverse((m) => { if (saved.has(m)) m.material = saved.get(m); });
  hidden.forEach((m) => { m.visible = true; });
  scene.background = bg; scene.environment = env; renderer.toneMapping = tm; renderer.setRenderTarget(null);
  return { A, N, Z };
}

/**
 * Randbewarend à-trous-waveletfilter op de belichting (radiantie gedeeld door albedo), zoals SVGF maar
 * ruimtelijk: gewichten uit normaal, diepte, albedo en luminantie (met variantieschatting).
 * Eerst NaN's en vuurvliegjes weg. Spiegels krijgen alleen een kleine straal.
 */
function denoiseBuffer(Cin, aov, W, H, o = {}) {
  const P = W * H, { A, N, Z } = aov;
  const C = new Float32Array(P * 3);
  for (let i = 0; i < P; i++) for (let c = 0; c < 3; c++) { const v = Cin[i * 4 + c]; C[i * 3 + c] = Number.isFinite(v) && v > 0 ? v : 0; }
  // vuurvliegjes: luminantie begrenzen op een veelvoud van het hoogste buurpixel
  const lum = (arr, i) => 0.2126 * arr[i * 3] + 0.7152 * arr[i * 3 + 1] + 0.0722 * arr[i * 3 + 2];
  const L0 = new Float32Array(P); for (let i = 0; i < P; i++) L0[i] = lum(C, i);
  const ff = o.firefly ?? 2.5;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x; let m = 0, s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) { const v = L0[i + dy * W + dx]; s += v; if (v > m) m = v; }
    const lim = Math.max(m * ff, (s / 8) * 4, 0.05);
    if (L0[i] > lim) { const k = lim / L0[i]; C[i * 3] *= k; C[i * 3 + 1] *= k; C[i * 3 + 2] *= k; }
  }
  // demoduleren
  const mirror = new Uint8Array(P), alb = new Float32Array(P * 3);
  for (let i = 0; i < P; i++) {
    const r = A[i * 3], g = A[i * 3 + 1], b = A[i * 3 + 2];
    if (r > 0.9 && g < 0.1 && b > 0.9) { mirror[i] = 1; alb[i * 3] = alb[i * 3 + 1] = alb[i * 3 + 2] = 0.85; }
    else { alb[i * 3] = r; alb[i * 3 + 1] = g; alb[i * 3 + 2] = b; }
  }
  let I = new Float32Array(P * 3);
  for (let i = 0; i < P * 3; i++) I[i] = C[i] / Math.max(alb[i], 0.04);
  // normalen en variantie
  const nx = new Float32Array(P), ny = new Float32Array(P), nz = new Float32Array(P);
  for (let i = 0; i < P; i++) {
    let a = N[i * 3] * 2 - 1, b = N[i * 3 + 1] * 2 - 1, c = N[i * 3 + 2] * 2 - 1; const l = Math.hypot(a, b, c) || 1;
    nx[i] = a / l; ny[i] = b / l; nz[i] = c / l;
  }
  let V = new Float32Array(P);
  {
    const L = new Float32Array(P); for (let i = 0; i < P; i++) L[i] = lum(I, i);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0, s2 = 0, n = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const v = L[Y * W + X]; s += v; s2 += v * v; n++;
      }
      const m = s / n; V[y * W + x] = Math.max(0, s2 / n - m * m);
    }
  }
  const h = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16];
  const iters = o.iterations ?? 5, sl = o.sigmaL ?? 4, sn = o.sigmaN ?? 64, sz = o.sigmaZ ?? 0.012, sa = o.sigmaA ?? 0.12;
  for (let it = 0; it < iters; it++) {
    const step = 1 << it;
    const O = new Float32Array(P * 3), OV = new Float32Array(P);
    const L = new Float32Array(P); for (let i = 0; i < P; i++) L[i] = lum(I, i);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = y * W + x, zp = Z[p];
      if (zp <= 0 || (mirror[p] && it >= 2)) { O[p * 3] = I[p * 3]; O[p * 3 + 1] = I[p * 3 + 1]; O[p * 3 + 2] = I[p * 3 + 2]; OV[p] = V[p]; continue; }
      const lp = L[p], dl = sl * Math.sqrt(V[p]) + 1e-4;
      const ar = alb[p * 3], ag = alb[p * 3 + 1], ab = alb[p * 3 + 2];
      let sw = 0, sr = 0, sg = 0, sb = 0, sv = 0;
      for (let j = -2; j <= 2; j++) {
        const Y = y + j * step; if (Y < 0 || Y >= H) continue;
        for (let i = -2; i <= 2; i++) {
          const X = x + i * step; if (X < 0 || X >= W) continue;
          const q = Y * W + X, zq = Z[q];
          if (zq <= 0 || mirror[q] !== mirror[p]) continue;
          const dn = nx[p] * nx[q] + ny[p] * ny[q] + nz[p] * nz[q];
          if (dn <= 0) continue;
          let w = h[i + 2] * h[j + 2] * Math.pow(dn, sn);
          w *= Math.exp(-Math.abs(zp - zq) / (sz * zp * step + 1e-4));
          w *= Math.exp(-(Math.abs(ar - alb[q * 3]) + Math.abs(ag - alb[q * 3 + 1]) + Math.abs(ab - alb[q * 3 + 2])) / sa);
          w *= Math.exp(-Math.abs(lp - L[q]) / dl);
          sw += w; sr += w * I[q * 3]; sg += w * I[q * 3 + 1]; sb += w * I[q * 3 + 2]; sv += w * w * V[q];
        }
      }
      O[p * 3] = sr / sw; O[p * 3 + 1] = sg / sw; O[p * 3 + 2] = sb / sw; OV[p] = sv / (sw * sw);
    }
    I = O; V = OV;
  }
  const out = new Float32Array(P * 4);
  for (let i = 0; i < P; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = I[i * 3 + c] * Math.max(alb[i * 3 + c], 0.04);
    out[i * 4 + 3] = 1;
  }
  return out;
}

// Gefilterde radiantie naar het canvas, met de tone mapping van de renderer
function showLinear(renderer, data, W, H) {
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  const q = new FullScreenQuad(new THREE.MeshBasicMaterial({ map: t, toneMapped: true }));
  renderer.setRenderTarget(null);
  q.render(renderer);
}

/**
 * Path tracing (GPU) tot o.samples monsters, lichte ruisonderdrukking, nabewerking en export.
 * ?spp= overschrijft het aantal monsters; ?preview geeft alleen een 1600-tussenbeeld naast het log.
 */
/**
 * ?gltf: scène als .glb plus camera en lichten als .json naar de server (voor Blender Cycles, renders/b9-cycles.py).
 */
async function exportGltf(renderer, scene, camera, base) {
  scene.updateMatrixWorld(true);
  const lights = [], weg = [];
  const V = () => new THREE.Vector3(), Q = new THREE.Quaternion();
  scene.traverse((o) => {
    if (!o.isLight) return;
    weg.push(o);
    if (o.isRectAreaLight && o.intensity > 0) {
      const p = V(); o.getWorldPosition(p); o.getWorldQuaternion(Q);
      lights.push({ type: 'area', pos: p.toArray(), dir: V().set(0, 0, -1).applyQuaternion(Q).toArray(), up: V().set(0, 1, 0).applyQuaternion(Q).toArray(),
        w: o.width, h: o.height, color: '#' + o.color.getHexString(), intensity: o.intensity, portal: !!o.userData.portal });
    } else if (o.isDirectionalLight && o.intensity > 0) {
      lights.push({ type: 'sun', dir: o.position.clone().sub(o.target.position).normalize().toArray(), color: '#' + o.color.getHexString(), intensity: o.intensity });
    }
  });
  for (const l of weg) l.removeFromParent();
  const dir = V(); camera.getWorldDirection(dir);
  const meta = { base, room: null, sky: scene.userData.sky ?? null, lights, exposure: renderer.toneMappingExposure,
    camera: { pos: camera.position.toArray(), dir: dir.toArray(), focal: camera.getFocalLength(), shift: camera.view ? -camera.view.offsetY / RENDER_H : 0,
      fStop: camera.fStop, focus: camera.focusDistance, aspect: RENDER_W / RENDER_H } };
  scene.background = null; scene.environment = null;
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true, maxTextureSize: 2048 });
  const toData = (blob) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  const post = async (name, blob) => (await fetch('/save', { method: 'POST', body: JSON.stringify({ name, data: await toData(blob) }) })).json();
  const r1 = await post(base + '.glb', new Blob([glb]));
  const r2 = await post(base + '.json', new Blob([JSON.stringify(meta, null, 1)]));
  log(`export gltf ${JSON.stringify([r1, r2])}`);
}

export async function finish(renderer, scene, camera, base, o = {}) {
  if (PARAMS.has('gltf')) return exportGltf(renderer, scene, camera, base);
  const samples = num('spp', o.samples ?? 512);
  if (!THREE.Scene.prototype.backgroundRotation) { THREE.Scene.prototype.backgroundRotation = new THREE.Euler(); THREE.Scene.prototype.environmentRotation = new THREE.Euler(); }
  const pt = new WebGLPathTracer(renderer);
  pt.bounces = o.bounces ?? 8;
  pt.transmissiveBounces = 8;
  pt.filterGlossyFactor = o.filterGlossy ?? 0.25;
  pt.tiles.set(num('tiles', o.tiles ?? 3), num('tiles', o.tiles ?? 3));
  renderer.domElement.addEventListener('webglcontextlost', () => log('FOUT webgl-context verloren'));
  pt.renderDelay = 0; pt.fadeDuration = 0; pt.minSamples = 0;
  pt.dynamicLowRes = false; pt.rasterizeScene = false;
  pt.textureSize.set(num('tex', o.textureSize ?? 1536), num('tex', o.textureSize ?? 1536));
  if (PARAMS.get('dbg') === 'white') { const wm = new THREE.MeshStandardMaterial({ color: '#d8d8d8', roughness: 0.8 }); scene.traverse((m) => { if (m.isMesh && !(m.material.emissive && m.material.emissive.getHex() && m.material.emissiveIntensity > 0.5)) m.material = wm; }); }
  if (PARAMS.get('dbg') === 'notex') scene.traverse((m) => { if (m.isMesh && !Array.isArray(m.material)) for (const k of ['map', 'normalMap', 'roughnessMap']) if (m.material[k]) { m.material[k] = null; m.material.needsUpdate = true; } });
  // clearcoat geeft op de AMD/Metal-driver soms een volledig zwart materiaal; vervang door een gladde basislaag
  scene.traverse((m) => {
    const mt = m.material; if (PARAMS.has('keepcc') || !m.isMesh || !mt || !(mt.clearcoat > 0)) return;
    if (!mt.roughnessMap && mt.clearcoat > 0.3) mt.roughness = Math.min(mt.roughness, mt.roughness * (1 - mt.clearcoat * 0.6) + (mt.clearcoatRoughness ?? 0.05) * mt.clearcoat * 0.6);
    mt.clearcoat = 0; mt.needsUpdate = true;
  });
  { const ts = new Set(); scene.traverse((m) => { const mt = m.isMesh && m.material; if (mt) for (const k in mt) if (mt[k] && mt[k].isTexture) ts.add(mt[k]); }); log(`textures: ${ts.size}`); }
  const t0 = performance.now();
  pt.setScene(scene, camera);
  log(`tone mapping ${renderer.toneMapping === THREE.AgXToneMapping ? 'AgX' : renderer.toneMapping}; scene klaar in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  const t1 = performance.now();
  let last = 0, lastS = 0, lastT = performance.now(), lastLog = performance.now(), nanChecked = false;
  const gl = renderer.getContext(), px = new Uint8Array(4);
  while (pt.samples < samples) {
    pt.renderSample();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (!nanChecked && pt.samples >= 2) { // NaN-controle: soms raakt een materiaal 'vergiftigd'; dan opnieuw beginnen
      nanChecked = true;
      const W = RENDER_W, H = RENDER_H, raw = new Float32Array(W * H * 4);
      renderer.readRenderTargetPixels(pt.target, 0, 0, W, H, raw);
      let nan = 0; for (let i = 0; i < raw.length; i += 4) if (!Number.isFinite(raw[i] + raw[i + 1] + raw[i + 2])) nan++;
      if (nan > 200) { log(`FOUT NaN in ${nan} pixels na 2 monsters`); return; }
      log(`NaN-controle ok (${nan})`);
    }
    if (performance.now() - lastT > 90000) { log('FOUT vastgelopen bij ' + pt.samples.toFixed(2)); return; }
    if (pt.samples > lastS) { lastS = pt.samples; lastT = performance.now(); }
    if (pt.samples - last >= 16 || performance.now() - lastLog > 30000) {
      last = Math.floor(pt.samples); lastLog = performance.now();
      log(`spp ${pt.samples.toFixed(2)} / ${samples}  ${((performance.now() - t1) / 1000).toFixed(0)} s`);
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  if (o.denoise !== false && !PARAMS.has('nodenoise')) {
    const W = RENDER_W, H = RENDER_H, t2 = performance.now();
    const raw = new Float32Array(W * H * 4);
    renderer.readRenderTargetPixels(pt.target, 0, 0, W, H, raw);
    { let nan = 0; for (let i = 0; i < raw.length; i += 4) if (!Number.isFinite(raw[i] + raw[i + 1] + raw[i + 2])) nan++; log(`NaN-pixels: ${nan}`); }
    const aov = aovBuffers(renderer, scene, camera, W, H);
    const clean = denoiseBuffer(raw, aov, W, H, { iterations: num('it', o.iterations ?? 5), sigmaL: num('sl', o.sigmaL ?? 4) });
    showLinear(renderer, clean, W, H);
    log(`ruisfilter ${((performance.now() - t2) / 1000).toFixed(1)} s`);
  }
  installExport(renderer, base, o);
  window.ready = true;
  log(`render klaar (${((performance.now() - t1) / 1000).toFixed(0)} s)`);
  if (PARAMS.has('auto')) {
    window.result = await window.exportAll();
    log('export ' + JSON.stringify(window.result));
  }
}
