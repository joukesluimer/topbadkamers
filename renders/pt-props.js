// Aankleding voor de path-tracer-renders: dingen die een badkamer bewoond laten
// lijken (badmat, handdoeken, flesjes, deur, mand) en bouwsporen (afplaktape,
// stucloper, tegelkruisjes). Alles procedureel; geen externe beelden.
import * as THREE from 'three';
import * as C from './bd-common.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const { MAT } = C;

function hexRGB(c) { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

function canvasTex(w, h, fn, color, size) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  const img = x.createImageData(w, h);
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    const v = fn(px, py), i = (py * w + px) * 4;
    img.data[i] = v[0]; img.data[i + 1] = v[1]; img.data[i + 2] = v[2]; img.data[i + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  if (size) t.repeat.set(1 / size[0], 1 / size[1]);
  return t;
}

function normalFromHeight(hgt, w, h, k) {
  return (px, py) => {
    const xm = (px - 1 + w) % w, xp = (px + 1) % w, ym = (py - 1 + h) % h, yp = (py + 1) % h;
    const dx = (hgt[py * w + xp] - hgt[py * w + xm]) * k, dy = (hgt[yp * w + px] - hgt[ym * w + px]) * k;
    const l = Math.hypot(dx, dy, 1);
    return [(-dx / l * 0.5 + 0.5) * 255, (dy / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255];
  };
}

// Badstof: korrelige lussen, lichte kleurvariatie. size in meters per tegel.
export function terryMaterial(hex = '#e9e4da', seed = 1, size = 0.12, opts = {}) {
  const S = 256, [r, g, b] = hexRGB(hex);
  const hgt = new Float32Array(S * S), lum = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const n = C.hash2(x, y, seed), n2 = C.noise(x / 6, y / 6, seed + 3), n3 = C.pfbm(x / S, y / S, 4, 4, seed + 7, 3);
    const rib = opts.ribs ? 0.5 + 0.5 * Math.sin(y / S * Math.PI * 2 * opts.ribs) : 0.5;
    hgt[y * S + x] = n * 0.6 + n2 * 0.4 + rib * 0.6;
    lum[y * S + x] = 0.86 + n * 0.12 + n2 * 0.06 + (n3 - 0.5) * 0.08 + rib * 0.06;
  }
  const map = canvasTex(S, S, (x, y) => { const l = lum[y * S + x]; return [r * l, g * l, b * l]; }, true, [size, size]);
  const nmap = canvasTex(S, S, normalFromHeight(hgt, S, S, 1.6), false, [size, size]);
  return new THREE.MeshStandardMaterial({ map, normalMap: nmap, roughness: 1, envMapIntensity: 0.3 });
}

// Badmat: plat, afgeronde hoeken, licht opbollend in het midden
export function bathMat(scene, x, z, w = 0.8, d = 0.5, hex = '#e4ded3', rot = 0, seed = 2) {
  const m = terryMaterial(hex, seed, 0.06, { ribs: 8 });
  const geo = new THREE.ExtrudeGeometry(C.roundedRectShape(w, d, 0.04), { depth: 0.008, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.006, bevelSegments: 3, curveSegments: 10 });
  geo.rotateX(-Math.PI / 2);
  C.worldUV(geo);
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, 0.004, z);
  o.rotation.y = rot;
  o.castShadow = true; o.receiveShadow = true;
  scene.add(o);
  return o;
}

// Stapel opgevouwen handdoeken (lokaal: midden onderaan op x,y,z)
export function towelStack(scene, x, y, z, { n = 3, w = 0.3, d = 0.22, t = 0.045, colors = ['#efe9df'], rot = 0 } = {}) {
  const g = new THREE.Group();
  let yy = 0;
  for (let i = 0; i < n; i++) {
    const hex = colors[i % colors.length];
    const m = terryMaterial(hex, 11 + i, 0.05);
    const ww = w * (1 - 0.02 * i), dd = d * (1 - 0.015 * i);
    const geo = new RoundedBoxGeometryish(ww, t, dd, t * 0.45);
    C.worldUV(geo);
    const o = new THREE.Mesh(geo, m);
    o.position.set((i % 2 ? 0.006 : -0.004), yy + t / 2, (i % 2 ? -0.004 : 0.003));
    o.rotation.y = (i - 1) * 0.025;
    o.castShadow = true; o.receiveShadow = true;
    g.add(o);
    yy += t * 0.96;
  }
  g.position.set(x, y, z);
  g.rotation.y = rot;
  scene.add(g);
  return g;
}

// afgeronde doos met zachte, wat ongelijke vorm (opgevouwen stof)
function RoundedBoxGeometryish(w, h, d, r) {
  const geo = new THREE.BoxGeometry(w, h, d, 24, 6, 18);
  const p = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // naar een afgeronde doos projecteren
    const ix = Math.max(-w / 2 + r, Math.min(w / 2 - r, v.x));
    const iy = Math.max(-h / 2 + r, Math.min(h / 2 - r, v.y));
    const iz = Math.max(-d / 2 + r, Math.min(d / 2 - r, v.z));
    const dv = new THREE.Vector3(v.x - ix, v.y - iy, v.z - iz);
    if (dv.lengthSq() > 0) dv.setLength(r);
    v.set(ix + dv.x, iy + dv.y, iz + dv.z);
    // lichte bobbels
    v.y += Math.sin(v.x * 37 + v.z * 23) * 0.0012 + Math.sin(v.x * 11 - v.z * 17) * 0.0016;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  const m = mergeVertices(geo, 1e-5);
  m.computeVertexNormals();
  return m;
}

// Fles via draaiprofiel (pomp of dop). profile: [[r, y], ...] van onder naar boven.
export function bottle(scene, x, y, z, { hex = '#e8e2d6', h = 0.18, r = 0.032, pump = true, capHex = '#1a1a1a', glossy = 0.3, square = false } = {}) {
  const g = new THREE.Group();
  const pts = [];
  const prof = [[0, 0], [r * 0.92, 0], [r, r * 0.12], [r, h * 0.78], [r * 0.9, h * 0.86], [r * 0.45, h * 0.93], [r * 0.32, h * 0.96], [r * 0.32, h], [0, h]];
  for (const [rr, yy] of prof) pts.push(new THREE.Vector2(rr, yy));
  const geo = new THREE.LatheGeometry(pts, square ? 4 : 40);
  if (square) geo.rotateY(Math.PI / 4);
  const mat = new THREE.MeshPhysicalMaterial({ color: hex, roughness: glossy, clearcoat: 0.4, clearcoatRoughness: 0.2 });
  const body = new THREE.Mesh(geo, mat);
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  const cm = new THREE.MeshStandardMaterial({ color: capHex, roughness: 0.4, metalness: 0.1 });
  if (pump) {
    g.add(C.cyl(r * 0.36, 0.02, cm, 0, h + 0.01, 0));
    g.add(C.cyl(r * 0.12, 0.035, cm, 0, h + 0.035, 0));
    g.add(C.box(r * 0.25, r * 0.25, r * 1.4, cm, 0, h + 0.05, r * 0.5, { worldUV: false }));
  } else {
    g.add(C.cyl(r * 0.36, 0.028, cm, 0, h + 0.014, 0));
  }
  g.position.set(x, y, z);
  scene.add(g);
  return g;
}

// Binnendeur met kozijn in een wand (wall: 'front' | 'left' | 'back' | 'right'); a = midden langs de wand.
export function door(scene, wall, a, room, { w = 0.88, h = 2.115, hex = '#f2f1ec', handle = '#1a1a1a' } = {}) {
  const { W, D } = room;
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.38, envMapIntensity: 0.6 });
  const caseW = 0.07, caseT = 0.012;
  // kozijn (opdek) rond de opening
  g.add(C.rbox(caseW, h + caseW, caseT, 0.003, paint, -w / 2 - caseW / 2, (h + caseW) / 2, caseT / 2));
  g.add(C.rbox(caseW, h + caseW, caseT, 0.003, paint, w / 2 + caseW / 2, (h + caseW) / 2, caseT / 2));
  g.add(C.rbox(w + 2 * caseW, caseW, caseT, 0.003, paint, 0, h + caseW / 2, caseT / 2));
  // deurblad, licht verdiept
  g.add(C.rbox(w - 0.004, h - 0.006, 0.04, 0.002, paint, 0, h / 2, -0.01));
  // naad
  const dark = new THREE.MeshStandardMaterial({ color: '#3a3936', roughness: 0.9 });
  g.add(C.box(w + 0.004, h + 0.002, 0.001, dark, 0, h / 2, -0.031, { worldUV: false }));
  // kruk met rozet
  const hm = new THREE.MeshStandardMaterial({ color: handle, roughness: 0.35, metalness: 0.4 });
  const hx = w / 2 - 0.07;
  g.add(C.cyl(0.026, 0.008, hm, hx, 1.05, 0.014, { axis: 'z' }));
  g.add(C.cyl(0.008, 0.055, hm, hx, 1.05, 0.04, { axis: 'z' }));
  g.add(C.rbox(0.13, 0.016, 0.016, 0.006, hm, hx - 0.06, 1.05, 0.068));
  g.add(C.cyl(0.018, 0.008, hm, hx, 0.98, 0.014, { axis: 'z' }));
  // plaatsen
  if (wall === 'front') { g.rotation.y = Math.PI; g.position.set(a, 0, D); }
  else if (wall === 'back') { g.position.set(a, 0, 0); }
  else if (wall === 'left') { g.rotation.y = Math.PI / 2; g.position.set(0, 0, a); }
  else { g.rotation.y = -Math.PI / 2; g.position.set(W, 0, a); }
  scene.add(g);
  return g;
}

// Gevlochten mand (wasmand of opbergmand)
export function basket(scene, x, z, { r = 0.17, h = 0.42, hex = '#b79a74', y = 0 } = {}) {
  const S = 256;
  const [cr, cg, cb] = hexRGB(hex);
  const hgt = new Float32Array(S * S);
  const col = (px, py) => {
    const u = px / S * 16, v = py / S * 16;
    const cu = Math.floor(u), cv = Math.floor(v);
    const over = (cu + cv) % 2 === 0;
    const fu = u - cu, fv = v - cv;
    const strand = over ? Math.sin(fv * Math.PI) : Math.sin(fu * Math.PI);
    const n = C.hash2(px, py, 4);
    hgt[py * S + px] = strand;
    const l = 0.7 + strand * 0.3 + (n - 0.5) * 0.1;
    return [cr * l, cg * l, cb * l];
  };
  const map = canvasTex(S, S, col, true, [0.16, 0.16]);
  const nmap = canvasTex(S, S, normalFromHeight(hgt, S, S, 2.5), false, [0.16, 0.16]);
  const m = new THREE.MeshStandardMaterial({ map, normalMap: nmap, roughness: 0.85 });
  const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(r * 0.88, 0), new THREE.Vector2(r, h * 0.1), new THREE.Vector2(r * 1.04, h), new THREE.Vector2(r * 0.99, h), new THREE.Vector2(r * 0.95, h * 0.12), new THREE.Vector2(r * 0.85, 0.012), new THREE.Vector2(0, 0.012)];
  const geo = new THREE.LatheGeometry(pts, 48);
  // uv: u rond, v omhoog, in meters
  const p = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, uv.getX(i) * 2 * Math.PI * r, p.getY(i));
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  o.castShadow = true; o.receiveShadow = true;
  scene.add(o);
  return o;
}

// Afplaktape op de vloer langs een lijn (bouwsporen)
export function tapeStrip(scene, x0, z0, x1, z1, w = 0.05, hex = '#c9b25a', y = 0.0006) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const m = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.6 });
  const o = C.box(len, 0.0006, w, m, 0, 0, 0, { worldUV: false, cast: false });
  o.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
  o.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
  scene.add(o);
  return o;
}

// Stucloper / afdekvlies: grijs vilt met vlekken
export function dropCloth(scene, x, z, w, d, rot = 0, seed = 3) {
  const S = 256;
  const map = canvasTex(S, S, (px, py) => {
    const n = C.pfbm(px / S, py / S, 5, 5, seed, 4), k = C.hash2(px, py, seed);
    const spot = 1 - 0.06 * C.smooth(0.6, 0.75, C.pfbm(px / S, py / S, 3, 3, seed + 9, 3));
    const l = (0.78 + (n - 0.5) * 0.12 + (k - 0.5) * 0.08) * spot;
    return [168 * l, 165 * l, 158 * l];
  }, true, [0.8, 0.8]);
  const m = new THREE.MeshStandardMaterial({ map, roughness: 1 });
  const geo = new THREE.PlaneGeometry(w, d, 40, 30);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const xx = p.getX(i), yy = p.getY(i);
    p.setZ(i, 0.002 + Math.max(0, Math.sin(xx * 9 + yy * 3 + seed) * 0.004 * C.noise(xx * 3, yy * 3, seed)));
  }
  geo.computeVertexNormals();
  geo.rotateX(-Math.PI / 2);
  C.worldUV(geo);
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, 0, z);
  o.rotation.y = rot;
  o.receiveShadow = true; o.castShadow = true;
  scene.add(o);
  return o;
}
