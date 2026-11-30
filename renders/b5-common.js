// Gedeelde bouwstenen voor de voor-en-na-renders (b5-*.html): een badkamerinterieur in three.js r160.
// Alles procedureel: tegels, hout en terrazzo worden in een canvas getekend.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { WebGLPathTracer, PhysicalSpotLight } from 'three-gpu-pathtracer';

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
  const base = hexToHsl(o.base ?? '#ffffff');
  const jp = joint * ppm;
  const bevel = o.bevel ?? 2;
  for (const [tx, ty, tw, th] of tiles) {
    const L = base.l + (R() - 0.5) * 2 * (o.varL ?? 0.02);
    const S = base.s + (R() - 0.5) * 2 * (o.varS ?? 0.02);
    const Hh = base.h + (R() - 0.5) * 2 * (o.varH ?? 0.004);
    const tint = [R(), R(), R(), R()];
    const rough = (o.gloss ?? 0.15) * (0.8 + R() * 0.4);
    const wob = o.wobble ?? 0.04; // tegels zijn nooit helemaal vlak: lichte golving in de spiegeling
    const wseed = R() * 1000;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const x = (tx + dx * period[0]) * ppm + jp / 2, y = (ty + dy * period[1]) * ppm + jp / 2;
      const w = tw * ppm - jp, h = th * ppm - jp;
      if (x > Wp || y > Hp || x + w < 0 || y + h < 0) continue;
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      ctx.fillStyle = hsl(Hh, S, L); ctx.fillRect(x, y, w, h);
      if (o.surface) o.surface(ctx, x, y, w, h, rng((tint[0] * 1e6) | 0), tint);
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

export function glassMaterial(tint = '#dfeee8') {
  // Doorzichtig glas met reflectie (transmissie botst met de spiegel-reflector, dus hier met opacity)
  return new THREE.MeshPhysicalMaterial({
    color: tint, metalness: 0, roughness: 0.0, transparent: true, opacity: 0.07, depthWrite: false,
    envMapIntensity: 0.9, specularIntensity: 1, ior: 1.5, side: THREE.DoubleSide,
  });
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

// Path tracing rendert direct op 1600 x 1067 (de jitter per monster geeft zelf anti-aliasing).
// ?w=<breedte> voor snelle proefbeelden, ?raster=1 voor de oude (snelle, minder echte) rasterversie.
const QS = new URLSearchParams(location.search);
export const RASTER = QS.has('raster');
export const RENDER_W = Number(QS.get('w') || (RASTER ? 2400 : 1600));
export const RENDER_H = Math.round(RENDER_W / 1.5);

export function setup(opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(RENDER_W, RENDER_H, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = opts.exposure ?? 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#d8d6d0');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(opts.fov ?? 52, RENDER_W / RENDER_H, 0.05, 60);
  return { renderer, scene, camera };
}

// Camera met horizontale kijkrichting en 'shift lens': verticale lijnen blijven verticaal.
export function archCamera(camera, pos, target, shiftY = 0) {
  camera.position.set(...pos);
  camera.lookAt(target[0], pos[1], target[2]);
  camera.setViewOffset(RENDER_W, RENDER_H, 0, -shiftY * RENDER_H, RENDER_W, RENDER_H);
  camera.updateProjectionMatrix();
}

export const KELVIN = { warm: '#ffc98f', neutraal: '#ffe2c0', koel: '#fff0e2' };

// Inbouwspot: lichtgevend schijfje in het plafond en een spotlight naar beneden
export function spot(scene, x, z, H, color, intensity = 6, opts = {}) {
  const ring = cyl(0.045, 0.045, 0.01, matteMaterial('#e9e9e6', 0.4), x, H - 0.004, z);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.03, 24), new THREE.MeshBasicMaterial({ color: '#fff8ee' }));
  disc.material.userData.emis = 4;
  disc.rotation.x = Math.PI / 2; disc.position.set(x, H - 0.0105, z);
  scene.add(ring, disc);
  const s = new THREE.SpotLight(color, intensity, 0, opts.angle ?? 0.75, 0.75, 2);
  s.position.set(x, H - 0.03, z);
  s.target.position.set(x + (opts.tx ?? 0), 0, z + (opts.tz ?? 0));
  if (opts.shadow) {
    s.castShadow = true; s.shadow.mapSize.set(1024, 1024); s.shadow.bias = -0.0004; s.shadow.radius = 6;
    s.shadow.camera.near = 0.05; s.shadow.camera.far = 6;
  }
  scene.add(s, s.target);
  return s;
}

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

// Vierde wand achter de camera: maakt de kamer dicht, zodat het licht realistisch rondkaatst
export function frontWall(scene, room, mat) {
  scene.add(boxMM(-0.15, 0, room.d, room.w + 0.15, room.h, room.d + 0.12, mat));
}

// Camera zoals een interieurfotograaf: binnen in de kamer, op borsthoogte, horizontaal (rechte verticalen)
// met een lensverschuiving. fov = verticale beeldhoek (66 graden is ongeveer 18 mm op full frame).
export function photoCamera(camera, pos, target, fov = 66, shiftY = 0) {
  camera.fov = fov;
  camera.near = 0.02;
  archCamera(camera, pos, target, shiftY);
}

/**
 * Raam in de linker- of achterwand (opening moet al in de wand zitten).
 * Matglas dat licht doorlaat, met een zonnestraal (directional light) die schaduw geeft.
 */
export function windowLight(scene, room, side, hole, o = {}) {
  const T = 0.12;
  const frameMat = matteMaterial(o.frame ?? '#f2f1ee', 0.45);
  const revealMat = o.reveal ?? frameMat;
  const g = new THREE.Group();
  const w = hole.u1 - hole.u0, h = hole.v1 - hole.v0, uc = (hole.u0 + hole.u1) / 2;
  // dagkanten (lokale coördinaten: wand in xy-vlak, binnen = +z)
  g.add(box(w, 0.01, T, revealMat, 0, -h / 2 + 0.005, -T / 2));
  g.add(box(w, 0.01, T, revealMat, 0, h / 2 - 0.005, -T / 2));
  g.add(box(0.01, h, T, revealMat, -w / 2 + 0.005, 0, -T / 2));
  g.add(box(0.01, h, T, revealMat, w / 2 - 0.005, 0, -T / 2));
  // vensterbank
  if (o.sill) g.add(box(w + 0.04, 0.02, T + 0.03, o.sill, 0, -h / 2 - 0.01, -T / 2 + 0.015));
  // kozijn
  const fw = 0.055, fz = -T + 0.03;
  g.add(box(w, fw, 0.06, frameMat, 0, h / 2 - fw / 2, fz));
  g.add(box(w, fw, 0.06, frameMat, 0, -h / 2 + fw / 2, fz));
  g.add(box(fw, h, 0.06, frameMat, -w / 2 + fw / 2, 0, fz));
  g.add(box(fw, h, 0.06, frameMat, w / 2 - fw / 2, 0, fz));
  if (o.mullion) g.add(box(fw * 0.8, h, 0.06, frameMat, 0, 0, fz));
  // matglas: zelf lichtgevend, iets blauwig daglicht
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(w - 2 * fw, h - 2 * fw),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(o.glow ?? '#f4f7fb').multiplyScalar(o.glowI ?? 1.6) }));
  glow.position.set(0, 0, fz - 0.005);
  g.add(glow);
  glow.material.userData.emis = o.glassEmis ?? 1.7;
  if (!RASTER) {
    // path tracing: daglicht als vlakke lichtbron net binnen het matglas (het glas zelf is wat de camera ziet)
    const al = new THREE.RectAreaLight(o.glow ?? '#f4f7fb', o.area ?? 14, w - 2 * fw, h - 2 * fw);
    al.position.set(0, 0, fz + 0.004);
    g.add(al);
  }
  if (side === 'left') { g.rotation.y = Math.PI / 2; g.position.set(0, (hole.v0 + hole.v1) / 2, uc); }
  else { g.position.set(uc, (hole.v0 + hole.v1) / 2, 0); }
  g.traverse((m) => { if (m.isMesh && m !== glow) { m.castShadow = true; m.receiveShadow = true; } });
  scene.add(g);

  // zonlicht door het raam
  const sun = new THREE.DirectionalLight(o.sunColor ?? '#fff1de', o.sun ?? 3.0);
  const dir = new THREE.Vector3(...(o.sunDir ?? [-1, 0.9, -0.3])).normalize();
  const c = side === 'left' ? new THREE.Vector3(0, (hole.v0 + hole.v1) / 2, uc) : new THREE.Vector3(uc, (hole.v0 + hole.v1) / 2, 0);
  sun.position.copy(c).addScaledVector(dir, 8);
  sun.target.position.copy(c).addScaledVector(dir, -2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 2, far: 16 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 8;
  scene.add(sun, sun.target);
  // zacht licht dat het raam de ruimte in geeft (geen schaduw)
  const fill = new THREE.PointLight(o.glow ?? '#eef3fb', o.fill ?? 2.2, 0, 2);
  fill.userData.fill = true;
  const inward = side === 'left' ? new THREE.Vector3(0.5, 0, 0) : new THREE.Vector3(0, 0, 0.5);
  fill.position.copy(c).add(inward);
  scene.add(fill);
  return { sun, fill };
}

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
      ? [[0, 0], [r * 0.45, 0], [r * 0.8, 0.03], [r * 0.97, 0.08], [r, 0.12], [r * 0.95, 0.12], [r * 0.92, 0.08], [r * 0.75, 0.035], [r * 0.4, 0.018], [0, 0.018]]
      : [[0, 0], [r * 0.7, 0], [r * 0.95, 0.01], [r, 0.03], [r, 0.12], [r * 0.95, 0.12], [r * 0.95, 0.03], [r * 0.7, 0.02], [0, 0.02]];
    for (const [px, py] of prof) pts.push(new THREE.Vector2(px, py));
    const lg = new THREE.LatheGeometry(pts, 64);
    const bowl = shadowed(new THREE.Mesh(lg, o.bowlMat ?? CERAMIC()));
    bowl.position.set(o.sinkX ?? 0, top, d / 2 + 0.02);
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
export function mirror(w, h, shape = 'rect', frameMat = null, frameW = 0.02) {
  const g = new THREE.Group();
  let geo;
  if (shape === 'rond') geo = new THREE.CircleGeometry(w / 2, 96);
  else if (shape === 'boog') {
    const s = new THREE.Shape();
    s.moveTo(-w / 2, -h / 2); s.lineTo(w / 2, -h / 2); s.lineTo(w / 2, h / 2 - w / 2);
    s.absarc(0, h / 2 - w / 2, w / 2, 0, Math.PI, false); s.lineTo(-w / 2, -h / 2);
    geo = new THREE.ShapeGeometry(s, 48);
  } else geo = new THREE.PlaneGeometry(w, h);
  const ref = new Reflector(geo, { textureWidth: 1600, textureHeight: 1600, color: '#c8ccce', clipBias: 0.003 });
  ref.position.z = 0.012;
  g.add(ref);
  // achterplaat
  if (frameMat) {
    let fg;
    if (shape === 'rond') fg = new THREE.TorusGeometry(w / 2 + frameW / 2, frameW / 2, 16, 96);
    else if (shape === 'boog') {
      const s = new THREE.Shape();
      const W2 = w / 2 + frameW, H2 = h / 2 + frameW;
      s.moveTo(-W2, -H2); s.lineTo(W2, -H2); s.lineTo(W2, h / 2 - w / 2); s.absarc(0, h / 2 - w / 2, W2, 0, Math.PI, false); s.lineTo(-W2, -H2);
      const hole = new THREE.Path();
      hole.moveTo(-w / 2, -h / 2); hole.lineTo(-w / 2, h / 2 - w / 2); hole.absarc(0, h / 2 - w / 2, w / 2, Math.PI, 0, true); hole.lineTo(w / 2, -h / 2); hole.lineTo(-w / 2, -h / 2);
      s.holes.push(hole);
      fg = new THREE.ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: false, curveSegments: 48 });
    } else {
      const s = new THREE.Shape();
      const W2 = w / 2 + frameW, H2 = h / 2 + frameW;
      s.moveTo(-W2, -H2); s.lineTo(W2, -H2); s.lineTo(W2, H2); s.lineTo(-W2, H2); s.lineTo(-W2, -H2);
      const hole = new THREE.Path();
      hole.moveTo(-w / 2, -h / 2); hole.lineTo(-w / 2, h / 2); hole.lineTo(w / 2, h / 2); hole.lineTo(w / 2, -h / 2); hole.lineTo(-w / 2, -h / 2);
      s.holes.push(hole);
      fg = new THREE.ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: false });
    }
    const f = shadowed(new THREE.Mesh(fg, frameMat));
    if (shape === 'rond') f.position.z = 0.012;
    g.add(f);
  }
  return g;
}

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
export function glassPanel(o) {
  const g = new THREE.Group();
  const len = o.len ?? 1.0, h = o.h ?? 2.0, y0 = o.y0 ?? 0.02;
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.008, h, len), glassMaterial(o.tint));
  glass.position.set(0, y0 + h / 2, len / 2);
  g.add(glass);
  // zichtbare glasrand aan de voorkant en bovenkant
  const edge = new THREE.MeshPhysicalMaterial({ color: '#9fc4b4', roughness: 0.1, transparent: true, opacity: 0.55, envMapIntensity: 1.2 });
  g.add(box(0.009, h, 0.004, edge, 0, y0 + h / 2, len - 0.002, { cast: false }));
  g.add(box(0.009, 0.004, len, edge, 0, y0 + h - 0.002, len / 2, { cast: false }));
  const pm = o.profileMat;
  if (pm) {
    const pw = o.profileW ?? 0.022;
    g.add(box(pw, pw, len, pm, 0, y0 + h - pw / 2, len / 2));
    g.add(box(pw, pw, len, pm, 0, y0 + pw / 2, len / 2));
    g.add(box(pw, h, pw, pm, 0, y0 + h / 2, pw / 2));
    g.add(box(pw, h, pw, pm, 0, y0 + h / 2, len - pw / 2));
    for (const f of (o.bars ?? [])) g.add(box(pw * 0.7, pw * 0.7, len, pm, 0, y0 + h * f, len / 2));
    for (const f of (o.vbars ?? [])) g.add(box(pw * 0.7, h, pw * 0.7, pm, 0, y0 + h / 2, len * f));
  } else if (o.wallProfile) {
    g.add(box(0.02, h, 0.025, o.wallProfile, 0, y0 + h / 2, 0.0125));
  }
  if (o.stab) {
    const s = cyl(0.009, 0.009, o.stabLen ?? 0.8, o.stab, 0, y0 + h - 0.05, len - 0.08, 16);
    s.rotation.z = Math.PI / 2; s.position.set(-(o.stabLen ?? 0.8) / 2 * (o.stabSide ?? 1), y0 + h - 0.05, len - 0.08);
    g.add(s);
  }
  return g;
}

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
export function sconce(scene, metal, x, y, zWall, color, intensity = 1.2, rotY = 0) {
  const g = new THREE.Group();
  const m = metalMaterial(metal);
  g.add(cyl(0.04, 0.04, 0.012, m, 0, 0, 0.006).rotateX(Math.PI / 2));
  g.children[0].position.set(0, 0, 0.006);
  const arm = cyl(0.008, 0.008, 0.1, m, 0, 0, 0.05); arm.rotation.x = Math.PI / 2; g.add(arm);
  const glob = new THREE.Mesh(new THREE.SphereGeometry(0.06, 32, 16), new THREE.MeshPhysicalMaterial({
    color: '#fff6ea', emissive: color, emissiveIntensity: 1.6, roughness: 0.4, transmission: 0, transparent: true, opacity: 0.95,
  }));
  glob.position.set(0, 0.03, 0.12); g.add(glob);
  g.position.set(x, y, zWall); g.rotation.y = rotY;
  scene.add(g);
  const p = new THREE.PointLight(color, intensity, 0, 2);
  const off = new THREE.Vector3(0, 0.03, 0.15).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
  p.position.set(x + off.x, y + off.y, zWall + off.z);
  scene.add(p);
  return g;
}

// Ledstrip onder een zwevend meubel
export function ledStrip(scene, x, y, z, w, color, intensity = 1.5) {
  const strip = new THREE.Mesh(new THREE.BoxGeometry(w, 0.006, 0.012), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(2) }));
  strip.material.userData.emis = 3;
  strip.position.set(x, y, z); scene.add(strip);
  const pl = new THREE.PointLight(color, intensity, 1.2, 2);
  pl.position.set(x, y - 0.05, z + 0.05); scene.add(pl);
  return strip;
}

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

export function makeComposer(renderer, scene, camera, o = {}) {
  const rt = new THREE.WebGLRenderTarget(RENDER_W, RENDER_H, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(1);
  composer.setSize(RENDER_W, RENDER_H);
  composer.addPass(new RenderPass(scene, camera));
  if (o.ao !== false) {
    const ao = new GTAOPass(scene, camera, RENDER_W, RENDER_H);
    ao.output = GTAOPass.OUTPUT.Default;
    ao.blendIntensity = o.aoIntensity ?? 1.0;
    ao.updateGtaoMaterial({ radius: o.aoRadius ?? 0.35, distanceExponent: 1.5, thickness: 1.5, scale: 1.0, samples: 16, distanceFallOff: 1, screenSpaceRadius: false });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
    composer.addPass(ao);
  }
  composer.addPass(new OutputPass());
  return composer;
}

function shrinkTo(src, w, h) {
  const c = canvas(w, h), x = c.getContext('2d');
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, w, h);
  return c;
}

async function encode(c, maxBytes, q0 = 0.86) {
  let q = q0, data;
  for (;;) {
    data = c.toDataURL('image/webp', q);
    const bytes = Math.round((data.length - data.indexOf(',') - 1) * 0.75);
    if (bytes <= maxBytes || q <= 0.5) return { data, q, bytes };
    q = Math.round((q - 0.03) * 100) / 100;
  }
}

export function installExport(renderer, base) {
  window.exportAll = async () => {
    const c1600 = shrinkTo(renderer.domElement, 1600, 1067);
    const c800 = shrinkTo(c1600, 800, 533);
    const c400 = shrinkTo(c800, 400, 267);
    const out = [];
    for (const [c, w, max] of [[c1600, 1600, 245 * 1024], [c800, 800, 90 * 1024], [c400, 400, 32 * 1024]]) {
      const { data, q, bytes } = await encode(c, max);
      const name = `${base}-${w}.webp`;
      const r = await fetch('/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, data }) });
      out.push({ name, q, bytes, ok: (await r.json()).ok });
    }
    return out;
  };
  // voorbeeld als dataURL (voor controle in de browser zonder op te slaan)
  window.preview = (w = 1200) => shrinkTo(renderer.domElement, w, Math.round(w / 1.5)).toDataURL('image/webp', 0.85);
}

export function pageStyle() {
  const s = document.createElement('style');
  s.textContent = 'html,body{margin:0;background:#222;height:100%;display:flex;align-items:center;justify-content:center}canvas{max-width:100vw;max-height:100vh;width:auto!important;height:auto!important;aspect-ratio:3/2}';
  document.head.appendChild(s);
}

// Gemeenschappelijk einde van elke scène: renderen, export klaarzetten, eventueel automatisch opslaan.
// Standaard path tracing (echt indirect licht, zachte schaduwen, echte reflecties); ?raster=1 = oude snelle versie.
export async function finish(renderer, scene, camera, base, o = {}) {
  if (!RASTER) return finishPT(renderer, scene, camera, base, o);
  if (o.envScale) {
    const seen = new Set();
    scene.traverse((m) => {
      const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
      mats.forEach((mt) => { if (!seen.has(mt) && 'envMapIntensity' in mt) { mt.envMapIntensity *= o.envScale; seen.add(mt); } });
    });
  }
  const composer = makeComposer(renderer, scene, camera, o);
  composer.render();
  installExport(renderer, base);
  window.ready = true;
  if (QS.has('auto')) {
    window.result = await window.exportAll();
  }
}

/* ------------------------------------------------------------------ */
/* Path tracing                                                         */
/* ------------------------------------------------------------------ */

function log(msg) {
  console.log(msg);
  fetch('/log', { method: 'POST', body: String(msg) }).catch(() => {});
}

// Lucht buiten het raam: equirectangular HDR, helder zenit, lichte horizon, grijsgroene grond
function skyTexture(o = {}) {
  const W = 256, H = 128, d = new Float32Array(W * H * 4);
  const zen = new THREE.Color(o.zenith ?? '#9fb8d6'), hor = new THREE.Color(o.horizon ?? '#e9eef2'), gr = new THREE.Color(o.ground ?? '#6f7466');
  const I = o.intensity ?? 1.0;
  for (let j = 0; j < H; j++) {
    const el = (0.5 - (j + 0.5) / H) * Math.PI; // +pi/2 boven
    let c;
    if (el >= 0) { const t = Math.pow(Math.sin(el), 0.6); c = hor.clone().lerp(zen, t); }
    else { const t = Math.min(1, -el * 6); c = hor.clone().multiplyScalar(0.7).lerp(gr, t); }
    for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4;
      d[k] = c.r * I; d[k + 1] = c.g * I; d[k + 2] = c.b * I; d[k + 3] = 1;
    }
  }
  const t = new THREE.DataTexture(d, W, H, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// Basis- en hulpmaterialen geschikt maken voor de path tracer
function ptPrepare(scene, o) {
  const replace = [];
  const seen = new Map();
  scene.traverse((m) => {
    if (m.isReflector) { replace.push(m); return; }
    if (m.userData.rasterOnly) { replace.push(m); return; }
    if (!m.material) return;
    const conv = (mt) => {
      if (seen.has(mt)) return seen.get(mt);
      let r = mt;
      if (mt.isMeshBasicMaterial) {
        // lichtgevende vlakken (lampjes, tl-buis, ledstrip): echt emitterend
        const c = mt.color.clone();
        const k = Math.max(c.r, c.g, c.b, 1e-3);
        r = new THREE.MeshStandardMaterial({ color: '#000000', emissive: c.clone().multiplyScalar(1 / k), emissiveIntensity: mt.userData.emis ?? k * (o.emissiveScale ?? 3), roughness: 1 });
      } else if (mt.transparent && mt.opacity < 0.5 && !mt.map) {
        // glas: echte transmissie
        // (transmissie geeft zwart op de AMD/Metal-driver; daarom stochastische doorzichtigheid met echte spiegeling)
        r = new THREE.MeshPhysicalMaterial({ color: '#eef6f2', metalness: 0, roughness: 0.0, transparent: true, opacity: 0.1, ior: 1.5, side: THREE.DoubleSide });
      } else if (mt.transparent && mt.opacity < 0.9 && !mt.map) {
        // glasrand: groenig, half doorschijnend
        r = new THREE.MeshPhysicalMaterial({ color: '#a8cfc0', roughness: 0.05, transparent: true, opacity: 0.5, ior: 1.5 });
      } else {
        r = mt;
        if (r.transparent && !(r.opacity < 0.9)) { r.transparent = false; r.opacity = 1; }
        if (r.transmission > 0) { r.transmission = 0; r.transparent = true; r.opacity = 0.12; }
        // clearcoat geeft zwarte vlakken op de AMD/Metal-driver: vertalen naar een iets gladder basismateriaal
        if (r.clearcoat > 0) {
          r.roughness = Math.min(r.roughness, r.roughness * (1 - 0.5 * r.clearcoat) + 0.04 * r.clearcoat);
          if (r.roughnessMap) r.roughness = 1 - 0.35 * r.clearcoat;
          r.clearcoat = 0;
        }
      }
      seen.set(mt, r);
      return r;
    };
    m.material = Array.isArray(m.material) ? m.material.map(conv) : conv(m.material);
  });
  for (const m of replace) {
    if (m.isReflector) {
      const mm = new THREE.Mesh(m.geometry, new THREE.MeshPhysicalMaterial({ color: o.mirrorTint ?? '#e9eeec', metalness: 1, roughness: 0 }));
      mm.position.copy(m.position); mm.quaternion.copy(m.quaternion); mm.scale.copy(m.scale);
      m.parent.add(mm);
    }
    m.parent.remove(m);
  }
  // lampen: spots worden fysieke spots met een kleine straal, raamvullicht en hemelbol vervallen (de path tracer rekent indirect licht zelf)
  const lights = [];
  scene.traverse((l) => { if (l.isLight) lights.push(l); });
  for (const l of lights) {
    if (l.isHemisphereLight || l.isAmbientLight || l.userData.fill) { l.parent.remove(l); continue; }
    if (l.isSpotLight && !l.isPhysicalSpotLight) {
      const s = new PhysicalSpotLight(l.color, l.intensity * (o.spotScale ?? 1), 0, l.angle, Math.max(l.penumbra, 0.6), 2);
      s.radius = 0.03; s.position.copy(l.position); s.target = l.target;
      l.parent.add(s); l.parent.remove(l);
    } else if (l.isPointLight) {
      l.intensity *= o.pointScale ?? 1;
    } else if (l.isDirectionalLight) {
      l.intensity *= o.sunScale ?? 1;
    }
  }
}

// Fotografische nabewerking: lichte bloei rond lichtbronnen, chromatische afwijking aan de randen,
// vignettering, filmische curve en sensorruis die in de schaduwen sterker is.
function photoFinish(src, o = {}) {
  const w = src.width, h = src.height;
  const c = canvas(w, h), x = c.getContext('2d');
  x.drawImage(src, 0, 0);
  // bloei: heldere delen vervaagd en zacht opgeteld
  if (o.bloom !== 0) {
    const s = 4, bw = Math.round(w / s), bh = Math.round(h / s);
    const b = canvas(bw, bh), bx = b.getContext('2d');
    bx.drawImage(src, 0, 0, bw, bh);
    const id = bx.getImageData(0, 0, bw, bh), d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      const L = (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) / 255;
      const k = Math.max(0, (L - 0.88) / 0.12);
      d[i] *= k; d[i + 1] *= k; d[i + 2] *= k;
    }
    bx.putImageData(id, 0, 0);
    const b2 = canvas(bw, bh), b2x = b2.getContext('2d');
    b2x.filter = `blur(${Math.round(bw / 90)}px)`; b2x.drawImage(b, 0, 0);
    x.globalCompositeOperation = 'lighter'; x.globalAlpha = o.bloom ?? 0.2;
    x.drawImage(b2, 0, 0, w, h);
    b2x.filter = `blur(${Math.round(bw / 25)}px)`; b2x.clearRect(0, 0, bw, bh); b2x.drawImage(b, 0, 0);
    x.globalAlpha = (o.bloom ?? 0.2) * 0.5; x.drawImage(b2, 0, 0, w, h);
    x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
  }
  const id = x.getImageData(0, 0, w, h), d = id.data;
  const out = new Uint8ClampedArray(d.length);
  const R = rng(o.seed ?? 5);
  const ca = o.ca ?? 0.0009, vig = o.vignette ?? 0.28, grain = o.grain ?? 3.2;
  const cx = w / 2, cy = h / 2, rmax = Math.hypot(cx, cy);
  const lift = o.lift ?? 0.012, warm = o.warm ?? [0.97, 1.0, 1.04];
  const sample = (px, py, ch) => {
    const xi = Math.min(w - 1, Math.max(0, Math.round(px))), yi = Math.min(h - 1, Math.max(0, Math.round(py)));
    return d[(yi * w + xi) * 4 + ch];
  };
  for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
    const k = (y * w + xx) * 4;
    const dx = xx - cx, dy = y - cy, r = Math.hypot(dx, dy) / rmax;
    let rr = sample(cx + dx * (1 + ca), cy + dy * (1 + ca), 0);
    let gg = d[k + 1];
    let bb = sample(cx + dx * (1 - ca), cy + dy * (1 - ca), 2);
    // vignettering (cos^4-achtig)
    const v = 1 - vig * Math.pow(r, 2.4);
    rr *= v * warm[0]; gg *= v * warm[1]; bb *= v * warm[2];
    // zwartpunt iets opgetild, zoals bij een echte sensor/jpeg
    rr = rr * (1 - lift) + 255 * lift; gg = gg * (1 - lift) + 255 * lift; bb = bb * (1 - lift) + 255 * lift;
    // ruis: luminantie + een beetje kleur, sterker in donkere delen
    const L = (rr * 0.3 + gg * 0.59 + bb * 0.11) / 255;
    const amp = grain * (0.6 + 1.2 * (1 - L));
    const n = (R() + R() + R() - 1.5) * amp;
    out[k] = rr + n + (R() - 0.5) * amp * 0.5; out[k + 1] = gg + n; out[k + 2] = bb + n + (R() - 0.5) * amp * 0.5; out[k + 3] = 255;
  }
  id.data.set(out);
  x.putImageData(id, 0, 0);
  return c;
}

// Accumulatiebeeld van de path tracer als lineaire floats (RGBA) uitlezen
function readHDR(renderer, texture, W, H) {
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, depthBuffer: false });
  const q = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { map: { value: texture } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ vec4 c = texture2D(map, vUv); gl_FragColor = vec4(c.rgb, 1.0); }',
    depthTest: false, depthWrite: false,
  }));
  renderer.setRenderTarget(rt); q.render(renderer);
  const out = new Float32Array(W * H * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, out);
  renderer.setRenderTarget(null); rt.dispose();
  return out;
}

// Hulpbuffers met dezelfde camera: albedo (a = 1: filteren, 0: niet, bv. spiegel, chroom, lampen) en normaal + diepte
function auxBuffers(renderer, scene, camera, W, H) {
  const saved = new Map();
  const albedoMat = new Map(), hidden = [];
  scene.traverse((m) => {
    if (!m.isMesh) return;
    saved.set(m, m.material);
    const mt = Array.isArray(m.material) ? m.material[0] : m.material;
    if (mt.transparent && mt.opacity < 0.6) { hidden.push(m); m.visible = false; return; }
    if (!albedoMat.has(mt)) {
      const emissive = mt.emissive && mt.emissiveIntensity > 0 && (mt.emissive.r + mt.emissive.g + mt.emissive.b) > 0;
      const shiny = (mt.metalness ?? 0) > 0.5;
      const keep = emissive || shiny;
      albedoMat.set(mt, new THREE.ShaderMaterial({
        uniforms: { map: { value: mt.map ?? null }, useMap: { value: mt.map ? 1 : 0 }, color: { value: (mt.color ?? new THREE.Color(1, 1, 1)).clone() }, keep: { value: keep ? 0 : 1 }, uvT: { value: mt.map ? mt.map.matrix : new THREE.Matrix3() } },
        vertexShader: 'uniform mat3 uvT; varying vec2 vUv; void main(){ vUv = (uvT * vec3(uv, 1.0)).xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D map; uniform int useMap; uniform vec3 color; uniform float keep; varying vec2 vUv; void main(){ vec3 a = color; if (useMap == 1) { vec4 t = texture2D(map, vUv); a *= t.rgb; } gl_FragColor = vec4(max(a, vec3(0.02)), keep); }',
        side: mt.side,
      }));
      if (mt.map) mt.map.updateMatrix();
    }
  });
  const nd = new THREE.ShaderMaterial({
    vertexShader: 'varying float vZ; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vZ = -mv.z; gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'varying float vZ; void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, vZ); }',
    side: THREE.DoubleSide,
  });
  // normalen inclusief normal maps (voegen, afgeschuinde tegelranden), zodat die niet weggefilterd worden
  const normalMat = new Map();
  for (const mt of albedoMat.keys()) normalMat.set(mt, new THREE.MeshNormalMaterial({ normalMap: mt.normalMap ?? null, normalScale: mt.normalScale ?? new THREE.Vector2(1, 1), side: THREE.DoubleSide }));
  const bg = scene.background; scene.background = null;
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
  const read = () => { const a = new Float32Array(W * H * 4); renderer.readRenderTargetPixels(rt, 0, 0, W, H, a); return a; };
  const tm = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping;
  scene.traverse((m) => { if (m.isMesh && albedoMat.has(Array.isArray(saved.get(m)) ? saved.get(m)[0] : saved.get(m))) m.material = albedoMat.get(Array.isArray(saved.get(m)) ? saved.get(m)[0] : saved.get(m)); });
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, camera);
  const albedo = read();
  scene.traverse((m) => { if (m.isMesh && saved.has(m)) { const k = Array.isArray(saved.get(m)) ? saved.get(m)[0] : saved.get(m); m.material = normalMat.get(k) ?? nd; } });
  renderer.clear(); renderer.render(scene, camera);
  const nrm = read();
  scene.traverse((m) => { if (m.isMesh && saved.has(m)) m.material = nd; });
  renderer.clear(); renderer.render(scene, camera);
  const normal = read();
  for (let i = 0; i < normal.length; i += 4) { normal[i] = nrm[i] * 2 - 1; normal[i + 1] = nrm[i + 1] * 2 - 1; normal[i + 2] = nrm[i + 2] * 2 - 1; }
  scene.traverse((m) => { if (saved.has(m)) m.material = saved.get(m); });
  hidden.forEach((m) => { m.visible = true; });
  renderer.setRenderTarget(null); renderer.toneMapping = tm; scene.background = bg; rt.dispose();
  return { albedo, normal };
}

/**
 * Ruisonderdrukking (à-trous, gestuurd door albedo, normaal en diepte). Het licht wordt los van de textuur
 * gefilterd (kleur gedeeld door albedo), zodat tegels, voegen en nerf scherp blijven. Vuurvliegjes worden
 * eerst afgekapt op een veelvoud van de lokale mediaan.
 */
function denoise(hdr, aux, W, H, o = {}) {
  const N = W * H;
  const A = aux.albedo, Nd = aux.normal;
  let L = new Float32Array(N * 3);
  // ongeldige pixels (NaN/Inf uit de path tracer, of geen albedo): niet meetellen, invullen vanuit de buren
  let bad = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const k = i * 4;
    if (!(A[k] > 1e-4 && A[k + 1] > 1e-4 && A[k + 2] > 1e-4)) { A[k] = A[k + 1] = A[k + 2] = 1; }
    for (let c = 0; c < 3; c++) {
      const v = hdr[k + c] / A[k + c];
      if (Number.isFinite(v)) L[i * 3 + c] = v; else { L[i * 3 + c] = 0; bad[i] = 1; }
    }
  }
  // y-as: readPixels is onderste rij eerst; alle buffers hebben dezelfde ordening, dus geen omkering nodig
  // vuurvliegjes: luminantie begrenzen op k x mediaan van 5x5
  const lum = new Float32Array(N);
  for (let i = 0; i < N; i++) lum[i] = 0.2126 * L[i * 3] + 0.7152 * L[i * 3 + 1] + 0.0722 * L[i * 3 + 2];
  const win = new Float32Array(25), kf = o.firefly ?? 3.0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let n = 0;
    for (let dy = -2; dy <= 2; dy++) { const yy = Math.min(H - 1, Math.max(0, y + dy)); for (let dx = -2; dx <= 2; dx++) { const xx = Math.min(W - 1, Math.max(0, x + dx)); win[n++] = lum[yy * W + xx]; } }
    win.sort();
    const lim = win[12] * kf + 0.02;
    if (lum[i] > lim) { const f = lim / lum[i]; L[i * 3] *= f; L[i * 3 + 1] *= f; L[i * 3 + 2] *= f; }
  }
  // à-trous
  const h = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16];
  const sn = o.sigmaN ?? 0.08, sz = o.sigmaZ ?? 0.03, sa = o.sigmaA ?? 0.12, sl0 = o.sigmaL ?? 1.2;
  const iters = o.iterations ?? 5;
  let out = new Float32Array(N * 3);
  for (let it = 0; it < iters; it++) {
    const step = 1 << it;
    const sl = sl0 * Math.pow(0.6, it);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, k4 = i * 4, k3 = i * 3;
      const keep = A[k4 + 3] < 0.5;
      if (keep && it >= (o.keepIters ?? 5)) { out[k3] = L[k3]; out[k3 + 1] = L[k3 + 1]; out[k3 + 2] = L[k3 + 2]; continue; }
      const nx = Nd[k4], ny = Nd[k4 + 1], nz = Nd[k4 + 2], z = Nd[k4 + 3];
      const ar = A[k4], ag = A[k4 + 1], ab = A[k4 + 2];
      const lr = L[k3], lg = L[k3 + 1], lb = L[k3 + 2];
      const ll = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      let wr = 0, sr = 0, sg = 0, sb = 0;
      for (let j = -2; j <= 2; j++) {
        const yy = y + j * step; if (yy < 0 || yy >= H) continue;
        for (let m = -2; m <= 2; m++) {
          const xx = x + m * step; if (xx < 0 || xx >= W) continue;
          const q = yy * W + xx, q4 = q * 4, q3 = q * 3;
          if (bad[q] || (A[q4 + 3] < 0.5) !== keep) continue;
          const dn = 1 - (nx * Nd[q4] + ny * Nd[q4 + 1] + nz * Nd[q4 + 2]);
          const dz = Math.abs(z - Nd[q4 + 3]) / (z * (step * 0.004 + 0.01));
          const da = Math.abs(ar - A[q4]) + Math.abs(ag - A[q4 + 1]) + Math.abs(ab - A[q4 + 2]);
          const ql = 0.2126 * L[q3] + 0.7152 * L[q3 + 1] + 0.0722 * L[q3 + 2];
          const dl = Math.abs(ll - ql) / ((keep ? 0.6 : 1) * sl * (ll + ql + 0.05));
          const w = h[j + 2] * h[m + 2] * Math.exp(-(keep ? 0 : dn / sn) - dz * dz * sz * 30 - (da / sa) * (da / sa) - dl * dl);
          wr += w; sr += w * L[q3]; sg += w * L[q3 + 1]; sb += w * L[q3 + 2];
        }
      }
      if (wr > 0) { out[k3] = sr / wr; out[k3 + 1] = sg / wr; out[k3 + 2] = sb / wr; } else { out[k3] = L[k3]; out[k3 + 1] = L[k3 + 1]; out[k3 + 2] = L[k3 + 2]; }
    }
    // pixels die nu een waarde van hun buren kregen, tellen voortaan mee
    for (let i = 0; i < N; i++) if (bad[i] && (out[i * 3] + out[i * 3 + 1] + out[i * 3 + 2]) > 0) bad[i] = 0;
    const t = L; L = out; out = t;
  }
  const res = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const k = i * 4;
    res[k] = L[i * 3] * A[k]; res[k + 1] = L[i * 3 + 1] * A[k + 1]; res[k + 2] = L[i * 3 + 2] * A[k + 2]; res[k + 3] = 1;
  }
  return res;
}

// ACES-filmcurve (zelfde fit als three.js) en sRGB, naar het canvas (bovenste rij eerst)
function toCanvas(img, target, W, H, exposure) {
  const c = canvas(W, H), x = c.getContext('2d');
  const id = x.createImageData(W, H), d = id.data;
  const enc = (v) => { v = Math.min(1, Math.max(0, v)); return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); };
  for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
    const k = ((H - 1 - y) * W + xx) * 4, o = (y * W + xx) * 4;
    let r = img[k] * exposure / 0.6, g = img[k + 1] * exposure / 0.6, b = img[k + 2] * exposure / 0.6;
    const ri = 0.59719 * r + 0.35458 * g + 0.04823 * b, gi = 0.07600 * r + 0.90834 * g + 0.01566 * b, bi = 0.02840 * r + 0.13383 * g + 0.83777 * b;
    const f = (v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
    const rf = f(ri), gf = f(gi), bf = f(bi);
    d[o] = enc(1.60475 * rf - 0.53108 * gf - 0.07367 * bf);
    d[o + 1] = enc(-0.10208 * rf + 1.10813 * gf - 0.00605 * bf);
    d[o + 2] = enc(-0.00327 * rf - 0.07276 * gf + 1.07602 * bf);
    d[o + 3] = 255;
  }
  x.putImageData(id, 0, 0);
  window.__final = c;
}

async function finishPT(renderer, scene, camera, base, o = {}) {
  const samples = Number(QS.get('spp') || o.samples || 400);
  if (!THREE.Scene.prototype.backgroundRotation) { THREE.Scene.prototype.backgroundRotation = new THREE.Euler(); THREE.Scene.prototype.environmentRotation = new THREE.Euler(); }
  ptPrepare(scene, o);
  const sky = skyTexture(o.sky);
  scene.environment = sky;
  scene.background = sky;
  scene.environmentIntensity = 1; scene.backgroundIntensity = 1;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = Number(QS.get('exp') || o.exposure || 1.0);
  const pt = new WebGLPathTracer(renderer);
  pt.bounces = o.bounces ?? 6;
  pt.transmissiveBounces = 8;
  pt.filterGlossyFactor = o.filterGlossy ?? 0.5;
  pt.tiles.set(o.tiles ?? 2, o.tiles ?? 2);
  pt.renderDelay = 0; pt.fadeDuration = 0; pt.minSamples = 0;
  pt.dynamicLowRes = false; pt.rasterizeScene = false;
  pt.textureSize.set(o.textureSize ?? 2048, o.textureSize ?? 2048);
  const t0 = performance.now();
  pt.setScene(scene, camera);
  log(`${base} scene klaar in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${RENDER_W}x${RENDER_H}, ${samples} spp`);
  const t1 = performance.now();
  let last = 0;
  const gl = renderer.getContext(), px = new Uint8Array(4);
  while (pt.samples < samples) {
    pt.renderSample();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (pt.samples - last >= 10) {
      last = Math.floor(pt.samples);
      log(`${base} spp ${last} / ${samples}  ${((performance.now() - t1) / 1000).toFixed(0)} s`);
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  // eigen ruisonderdrukking: HDR-beeld + hulpbuffers (albedo, normaal, diepte) uit een rasterpass
  const hdr = readHDR(renderer, pt.target.texture, RENDER_W, RENDER_H);
  const aux = auxBuffers(renderer, scene, camera, RENDER_W, RENDER_H);
  const t2 = performance.now();
  const img = QS.has('nodenoise') ? hdr : denoise(hdr, aux, RENDER_W, RENDER_H, o.denoise ?? {});
  log(`${base} ruisonderdrukking ${((performance.now() - t2) / 1000).toFixed(1)} s`);
  toCanvas(img, renderer.domElement, RENDER_W, RENDER_H, renderer.toneMappingExposure);
  window.exportAll = async () => {
    const full = photoFinish(window.__final, o.photo);
    const c1600 = RENDER_W === 1600 ? full : shrinkTo(full, 1600, 1067);
    const c800 = shrinkTo(c1600, 800, 533);
    const c400 = shrinkTo(c800, 400, 267);
    const out = [];
    const list = QS.has('preview') ? [[c1600, 'preview', 400 * 1024]] : [[c1600, 1600, 245 * 1024], [c800, 800, 90 * 1024], [c400, 400, 32 * 1024]];
    for (const [c, w, max] of list) {
      const { data, q, bytes } = await encode(c, max);
      const name = `${base}-${w}.webp`;
      const r = await fetch('/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, data }) });
      out.push({ name, q, bytes, ok: (await r.json()).ok });
    }
    return out;
  };
  window.ready = true;
  log(`${base} render klaar in ${((performance.now() - t1) / 1000).toFixed(0)} s`);
  if (QS.has('auto')) {
    window.result = await window.exportAll();
    log(`${base} export ${JSON.stringify(window.result)}`);
  }
}

/* ------------------------------------------------------------------ */
/* Extra voor de voor-en-na-renders: gedateerde badkamer (jaren 80/90)  */
/* ------------------------------------------------------------------ */

// Kleuren van sanitair uit die tijd
export const OUD = { pergamon: '#e6d8b8', bahama: '#d9c39a', manhattan: '#cfcbc2', wit: '#f1efe8' };

export function oldCeramic(hex = OUD.pergamon) {
  return new THREE.MeshPhysicalMaterial({ color: hex, roughness: 0.22, clearcoat: 0.8, clearcoatRoughness: 0.12, envMapIntensity: 0.8 });
}

// Decortegel: eenvoudig bloem- of ruitmotief in de tegel (voor een sierstrook)
export const DECOR = {
  bloem: (kleur, hart) => (ctx, x, y, w, h) => {
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) * 0.16;
    ctx.fillStyle = kleur;
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2;
      ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * r * 1.2, cy + Math.sin(a) * r * 1.2, r * 0.9, r * 0.55, a, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = hart; ctx.beginPath(); ctx.arc(cx, cy, r * 0.6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = kleur; ctx.lineWidth = Math.max(1, w * 0.03);
    ctx.strokeRect(x + w * 0.06, y + h * 0.06, w * 0.88, h * 0.88);
  },
  ruit: (kleur) => (ctx, x, y, w, h) => {
    ctx.fillStyle = kleur;
    ctx.beginPath(); ctx.moveTo(x + w / 2, y + h * 0.12); ctx.lineTo(x + w * 0.88, y + h / 2);
    ctx.lineTo(x + w / 2, y + h * 0.88); ctx.lineTo(x + w * 0.12, y + h / 2); ctx.closePath(); ctx.fill();
  },
  // gemêleerd, licht gevlekt oppervlak (typische jaren-80-tegel)
  vlek: (donker) => (ctx, x, y, w, h, R) => {
    // gemêleerd: een paar zachte wolken en veel fijne spikkels, zoals bij echte glazuurtegels van toen
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = `rgba(${donker},${0.015 + R() * 0.025})`;
      const rr = (0.08 + R() * 0.2) * w;
      ctx.beginPath(); ctx.arc(x + R() * w, y + R() * h, rr, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 260; i++) {
      ctx.fillStyle = `rgba(${donker},${0.08 + R() * 0.22})`;
      const rr = (0.002 + R() * R() * 0.012) * w;
      ctx.beginPath(); ctx.arc(x + R() * w, y + R() * h, rr, 0, Math.PI * 2); ctx.fill();
    }
  },
};

// Staand toilet met duoblok-reservoir (lokaal: wand op z = 0)
export function oldToilet(mat = oldCeramic(), seatMat = null) {
  const g = new THREE.Group();
  // voet
  g.add(rbox(0.22, 0.3, 0.42, 0.06, mat, 0, 0.15, 0.36));
  // pot (ovaal, iets breder boven)
  const pot = cyl(0.18, 0.14, 0.12, mat, 0, 0.34, 0.44, 48); pot.scale.set(1, 1, 1.35); g.add(pot);
  // zitting en deksel (omhoog niet, dicht)
  const sm = seatMat ?? mat;
  const seat = cyl(0.19, 0.19, 0.025, sm, 0, 0.415, 0.45, 48); seat.scale.set(1, 1, 1.32); g.add(seat);
  const lid = cyl(0.18, 0.18, 0.02, sm, 0, 0.44, 0.45, 48); lid.scale.set(1, 1, 1.3); g.add(lid);
  // reservoir op de pot
  g.add(rbox(0.4, 0.36, 0.17, 0.025, mat, 0, 0.6, 0.1));
  g.add(rbox(0.42, 0.03, 0.19, 0.012, mat, 0, 0.795, 0.1));
  g.add(cyl(0.022, 0.022, 0.015, metalMaterial('chroom'), 0, 0.815, 0.1, 24));
  // spoelknop op de zijkant (hendel)
  g.add(box(0.06, 0.012, 0.02, metalMaterial('chroom'), -0.21, 0.72, 0.17));
  return g;
}

// Tl-buis: opbouwarmatuur met kale buis en koel licht (lokaal: wand z = 0, buis langs x)
export function tlBuis(scene, x, y, z, len = 0.6, o = {}) {
  const g = new THREE.Group();
  g.add(box(len + 0.04, 0.05, 0.06, matteMaterial('#eceae2', 0.5), 0, 0, 0.03));
  const buis = cyl(0.013, 0.013, len, new THREE.MeshBasicMaterial({ color: new THREE.Color('#f1fbff').multiplyScalar(2.2) }), 0, -0.035, 0.035, 16);
  buis.material.userData.emis = 3.5;
  buis.rotation.z = Math.PI / 2; buis.castShadow = false; g.add(buis);
  for (const sx of [-1, 1]) g.add(box(0.02, 0.04, 0.04, matteMaterial('#d8d6cc', 0.5), sx * (len / 2 + 0.005), -0.03, 0.035));
  g.position.set(x, y, z); g.rotation.y = o.rotY ?? 0;
  scene.add(g);
  const kleur = o.color ?? '#e4f2ff';
  const n = 3;
  for (let i = 0; i < n; i++) {
    const off = new THREE.Vector3(-len / 2 + len * (i + 0.5) / n, -0.06, 0.1).applyAxisAngle(new THREE.Vector3(0, 1, 0), o.rotY ?? 0);
    const p = new THREE.PointLight(kleur, (o.intensity ?? 1.4) / n, 0, 2);
    p.position.set(x + off.x, y + off.y, z + off.z);
    if (i === 1 && o.shadow) { p.castShadow = true; p.shadow.mapSize.set(1024, 1024); p.shadow.radius = 5; p.shadow.bias = -0.002; }
    scene.add(p);
  }
  return g;
}

// Plafondlamp met een melkglazen bol (jaren 80)
export function bolLamp(scene, x, z, H, color = '#ffd9a8', intensity = 3) {
  const glob = new THREE.Mesh(new THREE.SphereGeometry(0.13, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.62),
    new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff1dc').multiplyScalar(1.5) }));
  glob.material.userData.emis = 2.0;
  glob.rotation.x = Math.PI; glob.position.set(x, H - 0.02, z);
  scene.add(glob);
  scene.add(cyl(0.12, 0.12, 0.02, matteMaterial('#efece4', 0.5), x, H - 0.01, z));
  const p = new THREE.PointLight(color, intensity, 0, 2);
  p.position.set(x, H - 0.2, z);
  p.castShadow = true; p.shadow.mapSize.set(1024, 1024); p.shadow.radius = 6; p.shadow.bias = -0.002;
  scene.add(p);
  return p;
}

// Douchegordijn aan een roede. Lokaal: gordijn loopt langs x op z, van x0 tot x1.
export function curtain(x0, x1, z, top = 2.0, bottom = 0.62, o = {}) {
  const g = new THREE.Group();
  const len = x1 - x0, h = top - bottom;
  const N = 256, c = canvas(N, N), cx = c.getContext('2d');
  cx.fillStyle = o.base ?? '#efe6d2'; cx.fillRect(0, 0, N, N);
  const strepen = o.stripes ?? ['#c9a67a', '#a8c3c9'];
  strepen.forEach((s, i) => { cx.fillStyle = s; cx.fillRect(i * N / strepen.length + 18, 0, 22, N); cx.fillRect(i * N / strepen.length + 48, 0, 6, N); });
  const t = tex(c, true, [0.5, 0.5]);
  const geo = new THREE.PlaneGeometry(len, h, 160, 8);
  const p = geo.attributes.position;
  const plooi = o.folds ?? 0.11;
  for (let i = 0; i < p.count; i++) {
    const xx = p.getX(i), yy = p.getY(i);
    const gather = o.gather ? Math.max(0, (xx + len / 2) / len) : 1;
    p.setZ(i, Math.sin((xx + len / 2) / plooi * Math.PI * 2) * 0.03 * (0.6 + 0.4 * gather) + (yy / h) * 0.01);
  }
  geo.computeVertexNormals();
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) { uv.setXY(i, uv.getX(i) * len, uv.getY(i) * h); }
  const mat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.75, side: THREE.DoubleSide, envMapIntensity: 0.4, transparent: true, opacity: 0.94 });
  const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true;
  m.position.set((x0 + x1) / 2, bottom + h / 2, z);
  g.add(m);
  // roede en ringen
  const roedeLen = o.railLen ?? len;
  const r = cyl(0.011, 0.011, roedeLen, metalMaterial('chroom'), o.railX ?? (x0 + x1) / 2, top + 0.04, z, 16); r.rotation.z = Math.PI / 2; g.add(r);
  for (let i = 0; i <= Math.round(len / 0.11); i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.003, 8, 20), matteMaterial('#f2f2f0', 0.3));
    ring.position.set(x0 + i * len / Math.round(len / 0.11), top + 0.025, z); g.add(ring);
  }
  return g;
}

// Ingebouwd ligbad met betegelde voorkant. Lokaal: achterkant z = 0, midden x = 0, bad loopt langs x.
export function inbouwBad(o = {}) {
  const g = new THREE.Group();
  const L = o.L ?? 1.7, W = o.W ?? 0.75, H = o.H ?? 0.56, rim = o.rim ?? 0.08, diep = 0.42;
  const bm = o.bathMat ?? CERAMIC();
  const front = o.front ?? bm;
  // voorkant (tegels of paneel) en onderbak
  g.add(box(L, H - 0.03, 0.04, front, 0, (H - 0.03) / 2, W - 0.02));
  if (o.endLeft) g.add(box(0.04, H - 0.03, W, front, -L / 2 + 0.02, (H - 0.03) / 2, W / 2));
  if (o.endRight) g.add(box(0.04, H - 0.03, W, front, L / 2 - 0.02, (H - 0.03) / 2, W / 2));
  // rand
  g.add(box(L, 0.03, rim, o.rimMat ?? bm, 0, H - 0.015, W - rim / 2));
  g.add(box(L, 0.03, rim, o.rimMat ?? bm, 0, H - 0.015, rim / 2));
  g.add(box(rim, 0.03, W - 2 * rim, o.rimMat ?? bm, -L / 2 + rim / 2, H - 0.015, W / 2));
  g.add(box(rim, 0.03, W - 2 * rim, o.rimMat ?? bm, L / 2 - rim / 2, H - 0.015, W / 2));
  // kuip (rechthoekig met schuine hoofdkant)
  const iL = L - 2 * rim, iW = W - 2 * rim, y0 = H - diep;
  g.add(box(iL, 0.02, iW, bm, 0, y0, W / 2));
  g.add(box(iL, diep, 0.015, bm, 0, y0 + diep / 2, rim + 0.0075));
  g.add(box(iL, diep, 0.015, bm, 0, y0 + diep / 2, W - rim - 0.0075));
  g.add(box(0.015, diep, iW, bm, iL / 2 - 0.0075, y0 + diep / 2, W / 2));
  const kop = new THREE.Mesh(new THREE.BoxGeometry(0.015, diep, iW), bm); kop.castShadow = kop.receiveShadow = true;
  kop.position.set(-iL / 2 + 0.1, y0 + diep / 2, W / 2); kop.rotation.z = -0.35; g.add(kop);
  // afdekking tussen schuine rugsteun en kopse rand (anders een donkere spleet)
  g.add(box(0.19, 0.03, iW, o.rimMat ?? bm, -iL / 2 + 0.095, H - 0.015, W / 2));
  g.add(cyl(0.025, 0.025, 0.004, metalMaterial('chroom'), iL / 2 - 0.12, y0 + 0.012, W / 2));
  return g;
}

// Wastafel op een zuil (lokaal: wand z = 0)
export function zuilWastafel(mat = oldCeramic(), o = {}) {
  const g = new THREE.Group();
  const w = o.w ?? 0.6, d = o.d ?? 0.45, top = o.top ?? 0.84;
  const kom = rbox(w, 0.16, d, 0.05, mat, 0, top - 0.08, d / 2); g.add(kom);
  const binnen = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat);
  binnen.scale.set(w * 0.38, 0.12, d * 0.33); binnen.position.set(0, top + 0.001, d / 2 + 0.03);
  const donker = new THREE.Mesh(new THREE.CircleGeometry(1, 40), matteMaterial(o.inner ?? '#d9cfb6', 0.25));
  donker.rotation.x = -Math.PI / 2; donker.scale.set(w * 0.38, d * 0.33, 1); donker.position.set(0, top + 0.002, d / 2 + 0.03);
  g.add(donker);
  binnen.material = mat; binnen.material.side = THREE.DoubleSide; g.add(binnen);
  if (o.zuil !== false) g.add(rbox(0.17, top - 0.16, 0.16, 0.05, mat, 0, (top - 0.16) / 2, 0.14));
  return g;
}

// Fontein (klein handwasbakje). Lokaal: wand z = 0. type 'oud' (afgeronde kom) of 'blok' (strak blok)
export function fontein(type, mat, o = {}) {
  const g = new THREE.Group();
  const w = o.w ?? 0.36, d = o.d ?? 0.25, top = o.top ?? 0.85;
  if (type === 'blok') {
    const hh = o.h ?? 0.12;
    g.add(box(w, 0.02, d, mat, 0, top - hh, d / 2));
    g.add(box(w, hh, 0.02, mat, 0, top - hh / 2, d - 0.01));
    g.add(box(0.02, hh, d, mat, -w / 2 + 0.01, top - hh / 2, d / 2));
    g.add(box(0.02, hh, d, mat, w / 2 - 0.01, top - hh / 2, d / 2));
    g.add(box(w, hh, 0.02, mat, 0, top - hh / 2, 0.01));
    if (o.blad) g.add(box(w + 0.1, 0.03, d + 0.03, o.blad, 0, top - hh - 0.03, (d + 0.03) / 2));
  } else {
    g.add(rbox(w, 0.13, d, 0.045, mat, 0, top - 0.065, d / 2));
    const inner = new THREE.Mesh(new THREE.CircleGeometry(1, 32), matteMaterial(o.inner ?? '#d6cbb0', 0.25));
    inner.rotation.x = -Math.PI / 2; inner.scale.set(w * 0.36, d * 0.3, 1); inner.position.set(0, top + 0.002, d / 2 + 0.02);
    g.add(inner);
  }
  return g;
}

// Toiletrolhouder
export function rolHouder(metal, x, y, z = 0, rotY = 0) {
  const g = new THREE.Group();
  const m = metalMaterial(metal);
  g.add(cyl(0.025, 0.025, 0.01, m, 0, 0, 0.005).rotateX(Math.PI / 2)); g.children[0].position.set(0, 0, 0.005);
  const arm = cyl(0.006, 0.006, 0.13, m, 0, 0, 0.07); arm.rotation.z = Math.PI / 2; arm.position.set(0.06, 0, 0.06); g.add(arm);
  const rol = cyl(0.055, 0.055, 0.1, matteMaterial('#f6f5f1', 0.9), 0, 0, 0); rol.rotation.z = Math.PI / 2; rol.position.set(0.07, -0.01, 0.06); g.add(rol);
  g.position.set(x, y, z); g.rotation.y = rotY;
  return g;
}

// Schuin dak: vlak van (x = xKnie, y = kneeH) tot (x = xTop, y = H), over de hele diepte
export function slope(scene, room, xKnie, kneeH, xTop, mat, T = 0.05) {
  const dx = xKnie - xTop, dy = room.h - kneeH;
  const len = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
  const geo = new THREE.BoxGeometry(len, T, room.d + 1.7);
  worldUV(geo);
  const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.castShadow = false;
  m.rotation.z = -ang;
  // midden van het vlak, iets naar buiten verschoven zodat de binnenkant op de lijn ligt
  const nx = Math.sin(ang), ny = Math.cos(ang);
  m.position.set((xKnie + xTop) / 2 + nx * T / 2, (kneeH + room.h) / 2 + ny * T / 2, (room.d + 1.7) / 2 - 0.15);
  scene.add(m);
  return { ang, len, mesh: m };
}

// Dakraam in het schuine vlak: lichtgevend glas met kozijn en een zonnestraal. t = 0..1 langs de helling
export function dakraam(scene, xKnie, kneeH, xTop, H, z, t, o = {}) {
  const ang = Math.atan2(H - kneeH, xKnie - xTop);
  const px = xKnie + (xTop - xKnie) * t, py = kneeH + (H - kneeH) * t;
  const g = new THREE.Group();
  const w = o.w ?? 0.6, l = o.l ?? 0.9; // w langs z, l langs de helling
  const fm = matteMaterial(o.frame ?? '#f2f1ee', 0.45);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(l - 0.1, w - 0.1), new THREE.MeshBasicMaterial({ color: new THREE.Color(o.glow ?? '#eef4fb').multiplyScalar(o.glowI ?? 1.5) }));
  glow.rotation.x = Math.PI / 2; glow.position.y = -0.004; g.add(glow);
  glow.material.userData.emis = o.glassEmis ?? 1.7;
  if (!RASTER) { const al = new THREE.RectAreaLight(o.glow ?? '#eef4fb', o.area ?? 14, l - 0.1, w - 0.1); al.rotation.x = -Math.PI / 2; al.position.y = -0.012; g.add(al); }
  g.add(box(l, 0.05, 0.05, fm, 0, -0.02, w / 2 - 0.025)); g.add(box(l, 0.05, 0.05, fm, 0, -0.02, -w / 2 + 0.025));
  g.add(box(0.05, 0.05, w, fm, l / 2 - 0.025, -0.02, 0)); g.add(box(0.05, 0.05, w, fm, -l / 2 + 0.025, -0.02, 0));
  g.rotation.z = -ang;
  g.position.set(px, py, z);
  scene.add(g);
  const sun = new THREE.DirectionalLight(o.sunColor ?? '#fff1de', o.sun ?? 3.0);
  const dir = new THREE.Vector3(...(o.sunDir ?? [0.6, 1, 0.2])).normalize();
  const c = new THREE.Vector3(px, py, z);
  sun.position.copy(c).addScaledVector(dir, 6); sun.target.position.copy(c).addScaledVector(dir, -3);
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -2.5, right: 2.5, top: 2.5, bottom: -2.5, near: 1, far: 14 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 8;
  scene.add(sun, sun.target);
  const fill = new THREE.PointLight(o.glow ?? '#eef3fb', o.fill ?? 1.8, 0, 2);
  fill.userData.fill = true;
  fill.position.set(px - Math.sin(ang) * 0.4, py - Math.cos(ang) * 0.4, z); scene.add(fill);
  return { sun, fill };
}
