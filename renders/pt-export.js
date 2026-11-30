// Export van een three.js-scène naar de path tracer (renders/pt/pt.cpp).
//
// Met ?pt=1 roept finish() in bd-common.js deze functie aan in plaats van te
// rasteren. Alle zichtbare meshes gaan als driehoeken in wereldcoördinaten naar
// <naam>.geo, elke textuur als ruwe RGBA naar <naam>.tex<i> en de materialen en
// de camera als tekst naar <naam>.scene. De server (renders/pt-server.py) schrijft
// ze in de map PT_OUT.
//
// Materiaalsoorten voor de tracer:
//   std     PBR (kleur, ruwheid, metaal, clearcoat, emissie, maps)
//   glass   dun glas (douchewand): rechte doorlaat met Fresnel-reflectie
//   mirror  spiegel (Reflector)
//   skip    niet exporteren (hulplagen van de rasterversie)
// Een materiaal kan met material.userData.pt = { ... } velden overschrijven,
// bijvoorbeeld { light: 'window' } of { light: 'down' }.
import * as THREE from 'three';

function visible(o) {
  for (let p = o; p; p = p.parent) if (p.visible === false) return false;
  return true;
}

function texPixels(t) {
  const img = t.image;
  if (!img) return null;
  let w = img.width, h = img.height, data;
  if (img.data) data = new Uint8Array(img.data.buffer.slice(0));
  else {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    data = new Uint8Array(x.getImageData(0, 0, w, h).data.buffer);
  }
  return { w, h, data };
}

function classify(o, m) {
  if (o.isReflector) return { type: 'mirror' };
  const u = m.userData?.pt ?? {};
  if (u.type) return u;
  if (m.isMeshBasicMaterial) {
    if (m.blending === THREE.AdditiveBlending) return { type: 'skip' };
    if (m.map) return { type: 'skip' }; // led-gloed (nep-licht)
    if (m.transparent && m.opacity < 0.3) return { type: 'glass', tint: m.color };
    return { type: 'std', basic: true };
  }
  if (m.isMeshPhysicalMaterial && m.transmission > 0) return { type: 'glass', tint: m.color };
  if (m.transparent && m.opacity < 1 && /^#?8/.test('#' + m.color.getHexString()) && m.roughness <= 0.15) {
    return { type: 'std', glassEdge: true }; // groene glasrand
  }
  return { type: 'std' };
}

export async function ptExport(scene, camera, base, opts = {}) {
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const mats = [], matKey = new Map();
  const texs = [], texKey = new Map();
  const P = [], N = [], U = [], M = [];
  const tmp = new THREE.Vector3(), nm = new THREE.Matrix3();

  const texId = (t) => {
    if (!t) return -1;
    if (texKey.has(t)) return texKey.get(t);
    const px = texPixels(t);
    if (!px) return -1;
    t.updateMatrix();
    const id = texs.length;
    texs.push({ ...px, matrix: t.matrix.elements.slice(), wrap: t.wrapS === THREE.RepeatWrapping ? 1 : 0, flipY: t.flipY ? 1 : 0, srgb: t.colorSpace === THREE.SRGBColorSpace ? 1 : 0 });
    texKey.set(t, id);
    return id;
  };

  const matId = (o, m) => {
    const key = o.isReflector ? 'reflector' : m;
    if (matKey.has(key)) return matKey.get(key);
    const c = classify(o, m);
    let rec;
    if (c.type === 'skip') rec = null;
    else if (c.type === 'mirror') rec = { type: 'mirror' };
    else if (c.type === 'glass') rec = { type: 'glass', color: (c.tint ?? new THREE.Color(1, 1, 1)).toArray() };
    else {
      const ei = m.emissiveIntensity ?? 1;
      const e = m.emissive ? m.emissive.clone().multiplyScalar(ei).toArray() : [0, 0, 0];
      rec = {
        type: 'std',
        color: m.color ? m.color.toArray() : [1, 1, 1],
        rough: c.basic ? 1 : (m.roughness ?? 1),
        metal: m.metalness ?? 0,
        cc: m.clearcoat ?? 0,
        ccr: m.clearcoatRoughness ?? 0,
        emit: e,
        map: texId(m.map),
        nmap: texId(m.normalMap),
        ns: m.normalScale ? [m.normalScale.x, m.normalScale.y] : [1, 1],
        rmap: texId(m.roughnessMap),
        mmap: texId(m.metalnessMap),
        opacity: m.transparent ? m.opacity : 1,
      };
      // half-metallisch zwart (rasterhulpje) is in het echt gepoedercoat mat zwart
      if (rec.metal > 0 && rec.metal < 0.9 && Math.max(...rec.color) < 0.05) { rec.metal = 0; rec.rough = Math.min(1, rec.rough + 0.08); rec.color = rec.color.map((v) => Math.max(v, 0.012)); }
      if (c.glassEdge) { rec.opacity = 1; rec.rough = 0.08; rec.color = new THREE.Color('#4f7a6c').toArray(); }
      if (c.basic && !e.some((v) => v > 0)) rec.emit = [0, 0, 0];
    }
    const u = m?.userData?.pt;
    if (rec && u) Object.assign(rec, u);
    const id = rec ? mats.length : -1;
    if (rec) mats.push(rec);
    matKey.set(key, id);
    return id;
  };

  scene.traverse((o) => {
    if (!o.isMesh || !visible(o)) return;
    const geo = o.geometry;
    const pos = geo.attributes.position;
    if (!pos) return;
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const nor = geo.attributes.normal, uv = geo.attributes.uv;
    const idx = geo.index;
    const count = idx ? idx.count : pos.count;
    const groups = Array.isArray(o.material) ? (geo.groups.length ? geo.groups : [{ start: 0, count, materialIndex: 0 }]) : [{ start: 0, count, materialIndex: -1 }];
    nm.getNormalMatrix(o.matrixWorld);
    const flip = o.matrixWorld.determinant() < 0;
    for (const g of groups) {
      const m = g.materialIndex < 0 ? o.material : o.material[g.materialIndex];
      if (!m) continue;
      const id = matId(o, m);
      if (id < 0) continue;
      const end = Math.min(count, g.start + g.count);
      for (let k = g.start; k + 2 < end + 0; k += 3) {
        const tri = [0, 1, 2].map((j) => (idx ? idx.getX(k + j) : k + j));
        if (flip) tri.reverse();
        for (const vi of tri) {
          tmp.fromBufferAttribute(pos, vi).applyMatrix4(o.matrixWorld);
          P.push(tmp.x, tmp.y, tmp.z);
          tmp.fromBufferAttribute(nor, vi).applyMatrix3(nm).normalize();
          N.push(tmp.x, tmp.y, tmp.z);
          if (uv) U.push(uv.getX(vi), uv.getY(vi)); else U.push(0, 0);
        }
        M.push(id);
      }
    }
  });

  const nt = M.length;
  const buf = new ArrayBuffer(4 + nt * (36 + 36 + 24 + 4));
  new Int32Array(buf, 0, 1)[0] = nt;
  new Float32Array(buf, 4, nt * 9).set(P);
  new Float32Array(buf, 4 + nt * 36, nt * 9).set(N);
  new Float32Array(buf, 4 + nt * 72, nt * 6).set(U);
  new Int32Array(buf, 4 + nt * 96, nt).set(M);
  const put = async (name, body) => {
    const r = await fetch('/ptsave?name=' + encodeURIComponent(name), { method: 'POST', body });
    if (!r.ok) throw new Error('opslaan mislukt: ' + name);
  };
  await put(`${base}.geo`, buf);
  for (let i = 0; i < texs.length; i++) await put(`${base}.tex${i}`, texs[i].data);

  const f = (a) => a.map((v) => +(+v).toPrecision(7)).join(',');
  const lines = [];
  lines.push(`camera world=${f(camera.matrixWorld.elements)} projinv=${f(camera.projectionMatrixInverse.elements)}`);
  for (let i = 0; i < texs.length; i++) {
    const t = texs[i];
    lines.push(`tex ${i} w=${t.w} h=${t.h} wrap=${t.wrap} flipy=${t.flipY} srgb=${t.srgb} matrix=${f(t.matrix)} file=${base}.tex${i}`);
  }
  for (let i = 0; i < mats.length; i++) {
    const m = mats[i];
    const kv = Object.entries(m).map(([k, v]) => `${k}=${Array.isArray(v) ? f(v) : v}`).join(' ');
    lines.push(`mat ${i} ${kv}`);
  }
  for (const [k, v] of Object.entries(opts)) lines.push(`opt ${k}=${Array.isArray(v) ? f(v) : v}`);
  await put(`${base}.scene`, lines.join('\n') + '\n');
  return { triangles: nt, textures: texs.length, materials: mats.length };
}
