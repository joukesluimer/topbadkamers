// pt.cpp: kleine path tracer voor de badkamer-renders.
//
// Leest een scène die renders/pt-export.js uit three.js heeft geëxporteerd
// (driehoeken, PBR-materialen, texturen, camera) en rendert die met echte
// globale belichting: zachte schaduwen, indirect licht, ambient occlusion en
// reflecties ontstaan vanzelf. Lichtbronnen zijn het matglazen raam (daglicht)
// en de inbouwspots. Next event estimation met MIS, Russische roulette.
//
// Bouwen:   clang++ -O3 -std=c++17 -march=native -o pt renders/pt/pt.cpp
// Renderen: ./pt render <map>/<naam>.scene <uit.pfm> [opties]
// Ontwikkelen (camera-nabewerking): ./pt develop <in.pfm> <uit.bmp> [opties]
// Zie renders/pt/README.md voor de opties.
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using namespace std;

/* ---------------------------------------------------------------- vec */
struct V3 {
  float x = 0, y = 0, z = 0;
  V3() {}
  V3(float a) : x(a), y(a), z(a) {}
  V3(float a, float b, float c) : x(a), y(b), z(c) {}
  float operator[](int i) const { return i == 0 ? x : i == 1 ? y : z; }
  float &operator[](int i) { return i == 0 ? x : i == 1 ? y : z; }
};
static inline V3 operator+(V3 a, V3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
static inline V3 operator-(V3 a, V3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
static inline V3 operator-(V3 a) { return {-a.x, -a.y, -a.z}; }
static inline V3 operator*(V3 a, V3 b) { return {a.x * b.x, a.y * b.y, a.z * b.z}; }
static inline V3 operator*(V3 a, float s) { return {a.x * s, a.y * s, a.z * s}; }
static inline V3 operator*(float s, V3 a) { return a * s; }
static inline V3 operator/(V3 a, float s) { return a * (1.f / s); }
static inline V3 &operator+=(V3 &a, V3 b) { a = a + b; return a; }
static inline V3 &operator*=(V3 &a, V3 b) { a = a * b; return a; }
static inline V3 &operator*=(V3 &a, float s) { a = a * s; return a; }
static inline float dot(V3 a, V3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static inline V3 cross(V3 a, V3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
static inline float len(V3 a) { return sqrtf(dot(a, a)); }
static inline V3 norm(V3 a) { float l = len(a); return l > 0 ? a / l : V3(0, 1, 0); }
static inline V3 vmin(V3 a, V3 b) { return {fminf(a.x, b.x), fminf(a.y, b.y), fminf(a.z, b.z)}; }
static inline V3 vmax(V3 a, V3 b) { return {fmaxf(a.x, b.x), fmaxf(a.y, b.y), fmaxf(a.z, b.z)}; }
static inline float lum(V3 c) { return 0.2126f * c.x + 0.7152f * c.y + 0.0722f * c.z; }
static inline float maxc(V3 c) { return fmaxf(c.x, fmaxf(c.y, c.z)); }
static inline V3 lerp(V3 a, V3 b, float t) { return a + (b - a) * t; }
static const float PI = 3.14159265358979f;

/* ---------------------------------------------------------------- rng */
struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed * 6364136223846793005ULL + 1442695040888963407ULL) { next(); }
  uint32_t next() {
    uint64_t o = s;
    s = o * 6364136223846793005ULL + 1442695040888963407ULL;
    uint32_t x = (uint32_t)(((o >> 18u) ^ o) >> 27u), r = (uint32_t)(o >> 59u);
    return (x >> r) | (x << ((-r) & 31));
  }
  float f() { return (next() >> 8) * (1.f / 16777216.f); }
};

/* ----------------------------------------------------------- textures */
static float SRGB_LUT[256];
struct Tex {
  int w = 0, h = 0, wrap = 1, flipy = 1, srgb = 0;
  float m[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
  vector<uint8_t> px;
  // bilineair; geeft lineaire waarden (srgb-texturen worden omgerekend)
  void sample(float u0, float v0, float out[4]) const {
    float u = m[0] * u0 + m[3] * v0 + m[6], v = m[1] * u0 + m[4] * v0 + m[7];
    if (flipy) v = 1.f - v;
    float fx = u * w - 0.5f, fy = v * h - 0.5f;
    int x0 = (int)floorf(fx), y0 = (int)floorf(fy);
    float tx = fx - x0, ty = fy - y0;
    auto idx = [&](int x, int y) {
      if (wrap) { x %= w; if (x < 0) x += w; y %= h; if (y < 0) y += h; }
      else { x = min(max(x, 0), w - 1); y = min(max(y, 0), h - 1); }
      return (size_t)(y * w + x) * 4;
    };
    size_t a = idx(x0, y0), b = idx(x0 + 1, y0), c = idx(x0, y0 + 1), d = idx(x0 + 1, y0 + 1);
    for (int k = 0; k < 4; k++) {
      float A, B, C, D;
      if (srgb && k < 3) { A = SRGB_LUT[px[a + k]]; B = SRGB_LUT[px[b + k]]; C = SRGB_LUT[px[c + k]]; D = SRGB_LUT[px[d + k]]; }
      else { A = px[a + k] / 255.f; B = px[b + k] / 255.f; C = px[c + k] / 255.f; D = px[d + k] / 255.f; }
      out[k] = (A * (1 - tx) + B * tx) * (1 - ty) + (C * (1 - tx) + D * tx) * ty;
    }
  }
};

/* ----------------------------------------------------------- material */
enum { M_STD = 0, M_GLASS = 1, M_MIRROR = 2 };
enum { L_NONE = 0, L_WINDOW = 1, L_DOWN = 2, L_GENERIC = 3 };
struct Mat {
  int type = M_STD;
  V3 color = V3(1), emit = V3(0);
  float rough = 1, metal = 0, cc = 0, ccr = 0, opacity = 1;
  int map = -1, nmap = -1, rmap = -1, mmap = -1;
  float ns[2] = {1, 1};
  int light = L_NONE;
};

/* ---------------------------------------------------------------- bvh */
struct Tri { V3 v0, e1, e2; };
struct Node { V3 bmin; int first; V3 bmax; int count; }; // count>0: blad
struct Hit { float t = 1e30f, u = 0, v = 0; int tri = -1; };

struct Scene {
  vector<V3> P, N;       // 3 per driehoek
  vector<float> UV;      // 6 per driehoek
  vector<int> M;         // materiaal per driehoek
  vector<Tri> tris;      // in bvh-volgorde
  vector<int> order;     // bvh-index -> oorspronkelijke driehoek
  vector<Node> nodes;
  vector<Mat> mats;
  vector<Tex> texs;
  float camWorld[16], camProjInv[16];
  // lichten
  vector<int> lightTri;  // bvh-index
  vector<float> lightCdf;
  float lightTotal = 0;
  vector<float> triLightPdf; // per bvh-index: kans * 1/oppervlak (0 = geen licht)
  map<string, string> opt;
};

struct BuildItem { V3 bmin, bmax, c; int id; };

static void buildBVH(Scene &S) {
  int n = (int)S.M.size();
  vector<BuildItem> items(n);
  for (int i = 0; i < n; i++) {
    V3 a = S.P[i * 3], b = S.P[i * 3 + 1], c = S.P[i * 3 + 2];
    items[i].bmin = vmin(a, vmin(b, c));
    items[i].bmax = vmax(a, vmax(b, c));
    items[i].c = (items[i].bmin + items[i].bmax) * 0.5f;
    items[i].id = i;
  }
  S.nodes.clear();
  S.nodes.reserve(2 * n);
  S.nodes.push_back({});
  struct Job { int node, lo, hi; };
  vector<Job> stack{{0, 0, n}};
  const int BINS = 16;
  while (!stack.empty()) {
    Job j = stack.back(); stack.pop_back();
    Node &nd = S.nodes[j.node];
    V3 bmin(1e30f), bmax(-1e30f), cmin(1e30f), cmax(-1e30f);
    for (int i = j.lo; i < j.hi; i++) {
      bmin = vmin(bmin, items[i].bmin); bmax = vmax(bmax, items[i].bmax);
      cmin = vmin(cmin, items[i].c); cmax = vmax(cmax, items[i].c);
    }
    nd.bmin = bmin; nd.bmax = bmax;
    int cnt = j.hi - j.lo;
    auto area = [](V3 mn, V3 mx) { V3 d = mx - mn; return d.x < 0 ? 0.f : 2 * (d.x * d.y + d.y * d.z + d.z * d.x); };
    int bestAxis = -1, bestSplit = 0; float bestCost = 1e30f;
    if (cnt > 2) {
      for (int ax = 0; ax < 3; ax++) {
        float ext = cmax[ax] - cmin[ax];
        if (ext < 1e-9f) continue;
        V3 bmn[BINS], bmx[BINS]; int bc[BINS] = {0};
        for (int b = 0; b < BINS; b++) { bmn[b] = V3(1e30f); bmx[b] = V3(-1e30f); }
        for (int i = j.lo; i < j.hi; i++) {
          int b = min(BINS - 1, (int)((items[i].c[ax] - cmin[ax]) / ext * BINS));
          bc[b]++; bmn[b] = vmin(bmn[b], items[i].bmin); bmx[b] = vmax(bmx[b], items[i].bmax);
        }
        float la[BINS], ra[BINS]; int lc[BINS], rc[BINS];
        V3 mn(1e30f), mx(-1e30f); int c = 0;
        for (int b = 0; b < BINS; b++) { mn = vmin(mn, bmn[b]); mx = vmax(mx, bmx[b]); c += bc[b]; la[b] = area(mn, mx); lc[b] = c; }
        mn = V3(1e30f); mx = V3(-1e30f); c = 0;
        for (int b = BINS - 1; b >= 0; b--) { mn = vmin(mn, bmn[b]); mx = vmax(mx, bmx[b]); c += bc[b]; ra[b] = area(mn, mx); rc[b] = c; }
        for (int b = 0; b < BINS - 1; b++) {
          if (!lc[b] || !rc[b + 1]) continue;
          float cost = la[b] * lc[b] + ra[b + 1] * rc[b + 1];
          if (cost < bestCost) { bestCost = cost; bestAxis = ax; bestSplit = b; }
        }
      }
    }
    float leafCost = area(bmin, bmax) * cnt;
    if (cnt <= 2 || bestAxis < 0 || (cnt <= 6 && bestCost >= leafCost)) {
      nd.first = j.lo; nd.count = cnt;
      continue;
    }
    float ext = cmax[bestAxis] - cmin[bestAxis];
    auto mid = partition(items.begin() + j.lo, items.begin() + j.hi, [&](const BuildItem &it) {
      int b = min(BINS - 1, (int)((it.c[bestAxis] - cmin[bestAxis]) / ext * BINS));
      return b <= bestSplit;
    });
    int m = (int)(mid - items.begin());
    if (m == j.lo || m == j.hi) m = (j.lo + j.hi) / 2;
    int left = (int)S.nodes.size();
    S.nodes.push_back({}); S.nodes.push_back({});
    S.nodes[j.node].first = left; S.nodes[j.node].count = 0;
    stack.push_back({left, j.lo, m});
    stack.push_back({left + 1, m, j.hi});
  }
  S.order.resize(n); S.tris.resize(n);
  for (int i = 0; i < n; i++) {
    int id = items[i].id;
    S.order[i] = id;
    V3 a = S.P[id * 3], b = S.P[id * 3 + 1], c = S.P[id * 3 + 2];
    S.tris[i] = {a, b - a, c - a};
  }
}

static inline bool hitBox(const V3 &o, const V3 &inv, const V3 &mn, const V3 &mx, float tmax, float &tn) {
  float t0x = (mn.x - o.x) * inv.x, t1x = (mx.x - o.x) * inv.x;
  float t0y = (mn.y - o.y) * inv.y, t1y = (mx.y - o.y) * inv.y;
  float t0z = (mn.z - o.z) * inv.z, t1z = (mx.z - o.z) * inv.z;
  float a = fmaxf(fmaxf(fminf(t0x, t1x), fminf(t0y, t1y)), fmaxf(fminf(t0z, t1z), 0.f));
  float b = fminf(fminf(fmaxf(t0x, t1x), fmaxf(t0y, t1y)), fminf(fmaxf(t0z, t1z), tmax));
  tn = a;
  return a <= b;
}

static bool intersect(const Scene &S, V3 o, V3 d, float tmax, Hit &h) {
  V3 inv(1.f / (fabsf(d.x) > 1e-12f ? d.x : 1e-12f), 1.f / (fabsf(d.y) > 1e-12f ? d.y : 1e-12f), 1.f / (fabsf(d.z) > 1e-12f ? d.z : 1e-12f));
  h.t = tmax; h.tri = -1;
  int stack[96], sp = 0;
  stack[sp++] = 0;
  while (sp) {
    const Node &nd = S.nodes[stack[--sp]];
    float tn;
    if (!hitBox(o, inv, nd.bmin, nd.bmax, h.t, tn)) continue;
    if (nd.count > 0) {
      for (int i = nd.first; i < nd.first + nd.count; i++) {
        const Tri &T = S.tris[i];
        V3 p = cross(d, T.e2);
        float det = dot(T.e1, p);
        if (fabsf(det) < 1e-12f) continue;
        float id = 1.f / det;
        V3 s = o - T.v0;
        float u = dot(s, p) * id;
        if (u < 0 || u > 1) continue;
        V3 q = cross(s, T.e1);
        float v = dot(d, q) * id;
        if (v < 0 || u + v > 1) continue;
        float t = dot(T.e2, q) * id;
        if (t > 1e-6f && t < h.t) { h.t = t; h.u = u; h.v = v; h.tri = i; }
      }
    } else {
      const Node &a = S.nodes[nd.first], &b = S.nodes[nd.first + 1];
      float ta, tb;
      bool ha = hitBox(o, inv, a.bmin, a.bmax, h.t, ta), hb = hitBox(o, inv, b.bmin, b.bmax, h.t, tb);
      if (ha && hb) {
        if (ta < tb) { stack[sp++] = nd.first + 1; stack[sp++] = nd.first; }
        else { stack[sp++] = nd.first; stack[sp++] = nd.first + 1; }
      } else if (ha) stack[sp++] = nd.first;
      else if (hb) stack[sp++] = nd.first + 1;
    }
  }
  return h.tri >= 0;
}

/* -------------------------------------------------------------- laden */
static vector<float> parseFloats(const string &s) {
  vector<float> r; stringstream ss(s); string t;
  while (getline(ss, t, ',')) r.push_back(strtof(t.c_str(), nullptr));
  return r;
}

static bool readFile(const string &path, vector<uint8_t> &out) {
  ifstream f(path, ios::binary);
  if (!f) return false;
  f.seekg(0, ios::end); size_t n = f.tellg(); f.seekg(0);
  out.resize(n); f.read((char *)out.data(), n);
  return true;
}

static float getOpt(const Scene &S, const char *k, float def) {
  auto it = S.opt.find(k);
  return it == S.opt.end() ? def : strtof(it->second.c_str(), nullptr);
}
static V3 getOptV(const Scene &S, const char *k, V3 def) {
  auto it = S.opt.find(k);
  if (it == S.opt.end()) return def;
  auto v = parseFloats(it->second);
  return v.size() >= 3 ? V3(v[0], v[1], v[2]) : def;
}

static void loadScene(Scene &S, const string &scenePath) {
  string dir = scenePath.substr(0, scenePath.find_last_of('/') + 1);
  ifstream f(scenePath);
  if (!f) { fprintf(stderr, "kan %s niet lezen\n", scenePath.c_str()); exit(1); }
  string line, base = scenePath.substr(dir.size());
  base = base.substr(0, base.rfind(".scene"));
  while (getline(f, line)) {
    stringstream ss(line); string kind; ss >> kind;
    map<string, string> kv; string tok; int id = -1;
    if (kind == "tex" || kind == "mat") ss >> id;
    while (ss >> tok) { size_t e = tok.find('='); if (e != string::npos) kv[tok.substr(0, e)] = tok.substr(e + 1); }
    if (kind == "camera") {
      auto w = parseFloats(kv["world"]), p = parseFloats(kv["projinv"]);
      for (int i = 0; i < 16; i++) { S.camWorld[i] = w[i]; S.camProjInv[i] = p[i]; }
    } else if (kind == "tex") {
      if ((int)S.texs.size() <= id) S.texs.resize(id + 1);
      Tex &t = S.texs[id];
      t.w = stoi(kv["w"]); t.h = stoi(kv["h"]); t.wrap = stoi(kv["wrap"]); t.flipy = stoi(kv["flipy"]); t.srgb = stoi(kv["srgb"]);
      auto m = parseFloats(kv["matrix"]);
      for (int i = 0; i < 9; i++) t.m[i] = m[i];
      if (!readFile(dir + kv["file"], t.px) || (int)t.px.size() < t.w * t.h * 4) { fprintf(stderr, "textuur %d ontbreekt\n", id); exit(1); }
    } else if (kind == "mat") {
      if ((int)S.mats.size() <= id) S.mats.resize(id + 1);
      Mat &m = S.mats[id];
      string ty = kv["type"];
      m.type = ty == "glass" ? M_GLASS : ty == "mirror" ? M_MIRROR : M_STD;
      auto v3 = [&](const char *k, V3 def) { auto it = kv.find(k); if (it == kv.end()) return def; auto v = parseFloats(it->second); return V3(v[0], v[1], v[2]); };
      auto fl = [&](const char *k, float def) { auto it = kv.find(k); return it == kv.end() ? def : strtof(it->second.c_str(), nullptr); };
      m.color = v3("color", V3(1)); m.emit = v3("emit", V3(0));
      m.rough = fl("rough", 1); m.metal = fl("metal", 0); m.cc = fl("cc", 0); m.ccr = fl("ccr", 0); m.opacity = fl("opacity", 1);
      m.map = (int)fl("map", -1); m.nmap = (int)fl("nmap", -1); m.rmap = (int)fl("rmap", -1); m.mmap = (int)fl("mmap", -1);
      if (kv.count("ns")) { auto v = parseFloats(kv["ns"]); m.ns[0] = v[0]; m.ns[1] = v[1]; }
      string l = kv["light"];
      m.light = l == "window" ? L_WINDOW : l == "down" ? L_DOWN : l == "none" ? L_NONE : (maxc(m.emit) > 0 ? L_GENERIC : L_NONE);
      if (l == "none") m.emit = m.emit * 0.15f;
    } else if (kind == "opt") {
      for (auto &p : kv) S.opt[p.first] = p.second;
    }
  }
  vector<uint8_t> g;
  if (!readFile(dir + base + ".geo", g)) { fprintf(stderr, "geometrie ontbreekt\n"); exit(1); }
  int nt; memcpy(&nt, g.data(), 4);
  S.P.resize(nt * 3); S.N.resize(nt * 3); S.UV.resize(nt * 6); S.M.resize(nt);
  memcpy(S.P.data(), g.data() + 4, nt * 36);
  memcpy(S.N.data(), g.data() + 4 + nt * 36, nt * 36);
  memcpy(S.UV.data(), g.data() + 4 + nt * 72, nt * 24);
  memcpy(S.M.data(), g.data() + 4 + nt * 96, nt * 4);
}

/* ------------------------------------------------------------- lichten */
struct Cfg {
  float window = 1, down = 6, generic = 0.25f, clampInd = 1.5f;
  V3 windowColor = V3(0.93f, 0.98f, 1.06f), downColor = V3(1.0f, 0.74f, 0.47f);
  int maxDepth = 9;
};

static V3 emission(const Scene &S, const Cfg &C, const Mat &m, V3 nLight, V3 dirOut) {
  // dirOut: van de lamp naar de ontvanger
  float c = dot(nLight, dirOut);
  if (c <= 0) return V3(0);
  if (m.light == L_WINDOW) return C.windowColor * C.window;
  if (m.light == L_DOWN) {
    float k = fmaxf(0.f, -dirOut.y);
    return C.downColor * (C.down * k * k * 1.6f);
  }
  return m.emit * C.generic;
}

static void buildLights(Scene &S, const Cfg &C) {
  int n = (int)S.tris.size();
  S.triLightPdf.assign(n, 0.f);
  vector<float> w;
  for (int i = 0; i < n; i++) {
    int id = S.order[i];
    const Mat &m = S.mats[S.M[id]];
    if (m.type != M_STD || maxc(m.emit) <= 0) continue;
    V3 nn = S.N[id * 3] + S.N[id * 3 + 1] + S.N[id * 3 + 2];
    if (m.light == L_DOWN && norm(nn).y > -0.9f) continue; // alleen de onderkant van de spot straalt
    float area = 0.5f * len(cross(S.tris[i].e1, S.tris[i].e2));
    if (area <= 0) continue;
    float power = m.light == L_WINDOW ? C.window * 1.0f : m.light == L_DOWN ? C.down * 0.7f : lum(m.emit) * C.generic;
    S.lightTri.push_back(i);
    w.push_back(area * power);
  }
  float tot = 0;
  for (float x : w) { tot += x; S.lightCdf.push_back(tot); }
  S.lightTotal = tot;
  for (size_t k = 0; k < S.lightTri.size(); k++) {
    int i = S.lightTri[k];
    float area = 0.5f * len(cross(S.tris[i].e1, S.tris[i].e2));
    S.triLightPdf[i] = (w[k] / tot) / area;
  }
  fprintf(stderr, "lichtdriehoeken: %zu\n", S.lightTri.size());
}

/* ---------------------------------------------------------------- bsdf */
static inline float D_ggx(float NoH, float a) {
  float a2 = a * a, d = NoH * NoH * (a2 - 1) + 1;
  return a2 / (PI * d * d + 1e-12f);
}
static inline float G1(float NoX, float a) {
  float a2 = a * a;
  return 2 * NoX / (NoX + sqrtf(a2 + (1 - a2) * NoX * NoX) + 1e-12f);
}
static inline V3 schlick(V3 F0, float c) { float k = powf(1 - fmaxf(0.f, c), 5); return F0 + (V3(1) - F0) * k; }
static inline float schlickf(float F0, float c) { float k = powf(1 - fmaxf(0.f, c), 5); return F0 + (1 - F0) * k; }

static inline void basis(V3 n, V3 &t, V3 &b) {
  float s = n.z >= 0 ? 1.f : -1.f, a = -1.f / (s + n.z), bb = n.x * n.y * a;
  t = V3(1 + s * n.x * n.x * a, s * bb, -s * n.x);
  b = V3(bb, s + n.y * n.y * a, -n.y);
}

// GGX VNDF-sampling (Heitz 2018), in lokale ruimte (z = normaal)
static V3 sampleVNDF(V3 V, float a, float u1, float u2) {
  V3 Vh = norm(V3(a * V.x, a * V.y, V.z));
  float l2 = Vh.x * Vh.x + Vh.y * Vh.y;
  V3 T1 = l2 > 0 ? V3(-Vh.y, Vh.x, 0) / sqrtf(l2) : V3(1, 0, 0);
  V3 T2 = cross(Vh, T1);
  float r = sqrtf(u1), phi = 2 * PI * u2;
  float t1 = r * cosf(phi), t2 = r * sinf(phi);
  float s = 0.5f * (1 + Vh.z);
  t2 = (1 - s) * sqrtf(fmaxf(0.f, 1 - t1 * t1)) + s * t2;
  V3 Nh = T1 * t1 + T2 * t2 + Vh * sqrtf(fmaxf(0.f, 1 - t1 * t1 - t2 * t2));
  return norm(V3(a * Nh.x, a * Nh.y, fmaxf(1e-6f, Nh.z)));
}

struct Surf {
  V3 p, ng, n, t, b; // n: shading-normaal (zelfde kant als wo)
  V3 base; float rough, metal, cc, ccr, opacity;
  int mat;
};

struct Lobes { float ps, pc, pd; V3 F0; float a, ac; };

static Lobes lobes(const Surf &s, float NoV) {
  Lobes L;
  L.F0 = lerp(V3(0.04f), s.base, s.metal);
  L.a = fmaxf(s.rough * s.rough, 0.002f);
  L.ac = fmaxf(s.ccr * s.ccr, 0.002f);
  float ws = lum(schlick(L.F0, NoV));
  float wd = (1 - s.metal) * lum(s.base) * (1 - schlickf(0.04f, NoV));
  float wc = s.cc * schlickf(0.04f, NoV);
  ws = fmaxf(ws, 0.02f);
  float t = ws + wd + wc;
  L.ps = ws / t; L.pd = wd / t; L.pc = wc / t;
  return L;
}

// f * cos(theta_i) en pdf (vaste hoek)
static V3 evalBsdf(const Surf &s, const Lobes &L, V3 wo, V3 wi, float &pdf) {
  pdf = 0;
  float NoL = dot(s.n, wi), NoV = dot(s.n, wo);
  if (NoL <= 0 || NoV <= 0 || dot(s.ng, wi) <= 0) return V3(0);
  V3 h = norm(wo + wi);
  float NoH = fmaxf(0.f, dot(s.n, h)), VoH = fmaxf(0.f, dot(wo, h));
  float D = D_ggx(NoH, L.a), G1v = G1(NoV, L.a);
  V3 F = schlick(L.F0, VoH);
  V3 spec = F * (D * G1v * G1(NoL, L.a) / (4 * NoV * NoL));
  float Fd = schlickf(0.04f, NoV);
  V3 diff = s.base * ((1 - s.metal) * (1 - Fd) * (1 - schlickf(0.04f, NoL) * 0.5f) / PI);
  V3 f = spec + diff;
  float pdfS = G1v * D / (4 * NoV);
  float pdfC = 0;
  if (s.cc > 0) {
    float Dc = D_ggx(NoH, L.ac), G1c = G1(NoV, L.ac);
    float Fc = schlickf(0.04f, VoH) * s.cc;
    float att = 1 - s.cc * schlickf(0.04f, NoV);
    f = f * att + V3(Fc * Dc * G1c * G1(NoL, L.ac) / (4 * NoV * NoL));
    pdfC = G1c * Dc / (4 * NoV);
  }
  pdf = L.ps * pdfS + L.pc * pdfC + L.pd * NoL / PI;
  return f * NoL;
}

static bool sampleBsdf(const Surf &s, const Lobes &L, V3 wo, Rng &R, V3 &wi) {
  float u = R.f();
  V3 lo(dot(wo, s.t), dot(wo, s.b), dot(wo, s.n));
  if (u < L.ps + L.pc) {
    float a = u < L.ps ? L.a : L.ac;
    V3 h = sampleVNDF(lo, a, R.f(), R.f());
    V3 l = h * (2 * dot(lo, h)) - lo;
    if (l.z <= 0) return false;
    wi = s.t * l.x + s.b * l.y + s.n * l.z;
  } else {
    float r1 = R.f(), r2 = R.f();
    float r = sqrtf(r1), ph = 2 * PI * r2;
    wi = s.t * (r * cosf(ph)) + s.b * (r * sinf(ph)) + s.n * sqrtf(fmaxf(0.f, 1 - r1));
  }
  return dot(s.ng, wi) > 0;
}

// dun glas: reflectie inclusief meervoudige weerkaatsing in de plaat
static float thinGlassR(float cosi) {
  float n = 1.5f, c = fabsf(cosi);
  float s2 = (1 - c * c) / (n * n);
  if (s2 >= 1) return 1;
  float ct = sqrtf(1 - s2);
  float rs = (c - n * ct) / (c + n * ct), rp = (n * c - ct) / (n * c + ct);
  float R = 0.5f * (rs * rs + rp * rp);
  return 2 * R / (1 + R);
}

static V3 glassTint(const Mat &m) { return lerp(V3(1), m.color, 0.12f) * 0.97f; }
static const V3 MIRROR_COLOR(0.80f, 0.83f, 0.81f);

/* ------------------------------------------------------------ shading */
static void surfaceAt(const Scene &S, const Hit &h, V3 o, V3 d, Surf &s) {
  int i = h.tri, id = S.order[i];
  const Tri &T = S.tris[i];
  float w = 1 - h.u - h.v;
  s.p = o + d * h.t;
  V3 ng = norm(cross(T.e1, T.e2));
  V3 n = norm(S.N[id * 3] * w + S.N[id * 3 + 1] * h.u + S.N[id * 3 + 2] * h.v);
  const float *uv = &S.UV[id * 6];
  float u = uv[0] * w + uv[2] * h.u + uv[4] * h.v, v = uv[1] * w + uv[3] * h.u + uv[5] * h.v;
  s.mat = S.M[id];
  const Mat &m = S.mats[s.mat];
  s.base = m.color; s.rough = m.rough; s.metal = m.metal; s.cc = m.cc; s.ccr = m.ccr; s.opacity = m.opacity;
  float tx[4];
  if (m.map >= 0) { S.texs[m.map].sample(u, v, tx); s.base *= V3(tx[0], tx[1], tx[2]); }
  if (m.rmap >= 0) { S.texs[m.rmap].sample(u, v, tx); s.rough *= tx[1]; }
  if (m.mmap >= 0) { S.texs[m.mmap].sample(u, v, tx); s.metal *= tx[2]; }
  // oriëntatie naar de kijker
  if (dot(ng, d) > 0) ng = -ng;
  if (dot(n, ng) < 0) n = -n;
  if (m.nmap >= 0) {
    // raakvlak uit de uv-afgeleiden (zoals three.js zonder tangent-attribuut)
    float du1 = uv[2] - uv[0], dv1 = uv[3] - uv[1], du2 = uv[4] - uv[0], dv2 = uv[5] - uv[1];
    float det = du1 * dv2 - du2 * dv1;
    if (fabsf(det) > 1e-14f) {
      float r = 1.f / det;
      V3 dpdu = (T.e1 * dv2 - T.e2 * dv1) * r, dpdv = (T.e2 * du1 - T.e1 * du2) * r;
      V3 tt = norm(dpdu - n * dot(n, dpdu));
      V3 bb = dpdv - n * dot(n, dpdv) - tt * dot(tt, dpdv);
      bb = norm(bb);
      const Tex &nt = S.texs[m.nmap];
      // matrix van de normal map toepassen op dpdu/dpdv is niet nodig: alleen schaal
      nt.sample(u, v, tx);
      float sx = nt.m[0] >= 0 ? 1.f : -1.f, sy = nt.m[4] >= 0 ? 1.f : -1.f;
      V3 tn((tx[0] * 2 - 1) * m.ns[0] * sx, (tx[1] * 2 - 1) * m.ns[1] * sy, tx[2] * 2 - 1);
      V3 nn = norm(tt * tn.x + bb * tn.y + n * tn.z);
      if (dot(nn, ng) > 0.05f) n = nn;
    }
  }
  float NoV = dot(n, -d);
  if (NoV < 1e-3f) n = norm(n + ng * (1e-3f - NoV) * 2.f);
  s.ng = ng; s.n = n;
  basis(n, s.t, s.b);
  s.rough = fminf(fmaxf(s.rough, 0.02f), 1.f);
  s.metal = fminf(fmaxf(s.metal, 0.f), 1.f);
}

// zichtbaarheid tussen twee punten; glas laat licht door (dun glas: rechte doorlaat)
static V3 transmittance(const Scene &S, V3 o, V3 dir, float dist) {
  V3 T(1);
  for (int k = 0; k < 8; k++) {
    Hit h;
    if (!intersect(S, o, dir, dist, h)) return T;
    const Mat &m = S.mats[S.M[S.order[h.tri]]];
    if (m.type == M_GLASS) {
      V3 ng = norm(cross(S.tris[h.tri].e1, S.tris[h.tri].e2));
      T *= glassTint(m) * (1 - thinGlassR(dot(ng, dir)));
    } else if (m.type == M_STD && m.opacity < 1) {
      T *= V3(1 - m.opacity);
    } else return V3(0);
    float adv = h.t + 1e-4f;
    o = o + dir * adv; dist -= adv;
    if (dist <= 0) return T;
  }
  return V3(0);
}

static inline float powerH(float a, float b) { a *= a; b *= b; return a / (a + b + 1e-30f); }

static V3 sampleLight(const Scene &S, const Cfg &C, const Surf &s, const Lobes &L, V3 wo, Rng &R) {
  if (S.lightTri.empty()) return V3(0);
  float x = R.f() * S.lightTotal;
  int k = (int)(lower_bound(S.lightCdf.begin(), S.lightCdf.end(), x) - S.lightCdf.begin());
  k = min(k, (int)S.lightTri.size() - 1);
  int i = S.lightTri[k], id = S.order[i];
  const Tri &T = S.tris[i];
  float a = R.f(), b = R.f();
  if (a + b > 1) { a = 1 - a; b = 1 - b; }
  V3 q = T.v0 + T.e1 * a + T.e2 * b;
  V3 nl = norm(S.N[id * 3] + S.N[id * 3 + 1] + S.N[id * 3 + 2]);
  V3 dv = q - s.p;
  float d2 = dot(dv, dv), d = sqrtf(d2);
  V3 wi = dv / d;
  float cosl = dot(nl, -wi);
  if (cosl <= 1e-4f) return V3(0);
  const Mat &m = S.mats[S.M[id]];
  V3 Le = emission(S, C, m, nl, -wi);
  if (maxc(Le) <= 0) return V3(0);
  float pdfB;
  V3 f = evalBsdf(s, L, wo, wi, pdfB);
  if (maxc(f) <= 0) return V3(0);
  float pdfL = S.triLightPdf[i] * d2 / cosl;
  V3 o = s.p + s.ng * 2e-4f;
  V3 Tr = transmittance(S, o, wi, d * (1 - 1e-3f) - 2e-4f);
  if (maxc(Tr) <= 0) return V3(0);
  return Le * f * Tr * (powerH(pdfL, pdfB) / pdfL);
}

static void cameraRay(const Scene &S, float nx, float ny, V3 &o, V3 &d) {
  const float *P = S.camProjInv, *W = S.camWorld;
  float x = P[0] * nx + P[4] * ny + P[8] * -1 + P[12];
  float y = P[1] * nx + P[5] * ny + P[9] * -1 + P[13];
  float z = P[2] * nx + P[6] * ny + P[10] * -1 + P[14];
  float w = P[3] * nx + P[7] * ny + P[11] * -1 + P[15];
  V3 v(x / w, y / w, z / w);
  V3 dw(W[0] * v.x + W[4] * v.y + W[8] * v.z, W[1] * v.x + W[5] * v.y + W[9] * v.z, W[2] * v.x + W[6] * v.y + W[10] * v.z);
  o = V3(W[12], W[13], W[14]);
  d = norm(dw);
}

// hulpbuffers voor de denoiser: eerste niet-spiegelende oppervlak
struct Aux { V3 alb = V3(1), nrm = V3(0); float dep = 1e3f; bool set = false; };

static V3 trace(const Scene &S, const Cfg &C, V3 o, V3 d, Rng &R, Aux &ax) {
  V3 L(0), beta(1);
  float travel = 0;
  bool delta = true;
  float pdfPrev = 1, seg = 0; // seg: afstand sinds de laatste verstrooiing (voor MIS)
  int depth = 0;
  for (int it = 0; it < 64 && depth < C.maxDepth; it++) {
    Hit h;
    if (!intersect(S, o, d, 1e30f, h)) break;
    int id = S.order[h.tri];
    const Mat &m = S.mats[S.M[id]];
    travel += h.t;
    if (!ax.set && m.type == M_STD && m.opacity >= 1 && maxc(m.emit) > 0) { ax.set = true; ax.alb = V3(1); ax.nrm = -d; ax.dep = travel; }
    V3 ngRaw = norm(cross(S.tris[h.tri].e1, S.tris[h.tri].e2));
    if (m.type == M_GLASS) {
      float c = dot(ngRaw, d);
      float Rf = thinGlassR(c);
      V3 p = o + d * h.t;
      if (R.f() < Rf) {
        d = d - ngRaw * (2 * c);
        o = p + ngRaw * (c < 0 ? 1e-4f : -1e-4f);
        delta = true; seg = 0;
      } else {
        // rechte doorlaat: telt niet als verstrooiing (schaduwstralen gaan ook door glas)
        beta *= glassTint(m);
        o = p + d * 1e-4f;
        seg += h.t + 1e-4f;
      }
      continue;
    }
    if (m.type == M_MIRROR) {
      float c = dot(ngRaw, d);
      V3 p = o + d * h.t;
      d = d - ngRaw * (2 * c);
      o = p + ngRaw * (c < 0 ? 1e-4f : -1e-4f);
      beta *= MIRROR_COLOR;
      delta = true; depth++; seg = 0;
      continue;
    }
    if (m.opacity < 1 && R.f() > m.opacity) { o = o + d * (h.t + 1e-4f); seg += h.t + 1e-4f; continue; }
    if (maxc(m.emit) > 0) {
      V3 nl = norm(S.N[id * 3] + S.N[id * 3 + 1] + S.N[id * 3 + 2]);
      V3 Le = emission(S, C, m, nl, -d);
      if (maxc(Le) > 0) {
        float w = 1;
        if (!delta && S.triLightPdf[h.tri] > 0) {
          float cosl = fabsf(dot(nl, d));
          float dd = seg + h.t;
          float pdfL = S.triLightPdf[h.tri] * dd * dd / fmaxf(cosl, 1e-4f);
          w = powerH(pdfPrev, pdfL);
        }
        V3 c = beta * Le * w;
#ifdef DEBUGPATH
        if (depth > 0 && lum(c) > 0.08f && depth > 0) { static atomic<int> nn(0); if (nn++ < 40) fprintf(stderr, "HIT d=%d mat=%d delta=%d w=%.3f beta=%.3f Le=%.3f\n", depth, S.M[id], (int)delta, w, lum(beta), lum(Le)); }
#endif
        if (depth > 0 && lum(c) > C.clampInd) c = c * (C.clampInd / lum(c));
        L += c;
      }
      if (m.light == L_WINDOW || m.light == L_DOWN) break;
    }
    Surf s;
    surfaceAt(S, h, o, d, s);
    if (!ax.set) {
      ax.set = true;
      ax.alb = s.base;
      ax.alb = V3(fmaxf(ax.alb.x, 0.02f), fmaxf(ax.alb.y, 0.02f), fmaxf(ax.alb.z, 0.02f));
      ax.nrm = s.n; ax.dep = travel;
    }
    V3 wo = -d;
    Lobes lb = lobes(s, dot(s.n, wo));
    // direct licht
    V3 Ld = sampleLight(S, C, s, lb, wo, R);
    if (maxc(Ld) > 0) {
      V3 c = beta * Ld;
#ifdef DEBUGPATH
      if (lum(c) > 0.08f && depth > 0) { static atomic<int> nn(0); if (nn++ < 40) fprintf(stderr, "NEE d=%d mat=%d beta=%.3f Ld=%.3f\n", depth, s.mat, lum(beta), lum(Ld)); }
#endif
      if (depth > 0 && lum(c) > C.clampInd) c = c * (C.clampInd / lum(c));
      L += c;
    }
    // volgende richting
    V3 wi;
    if (!sampleBsdf(s, lb, wo, R, wi)) break;
    float pdf;
    V3 f = evalBsdf(s, lb, wo, wi, pdf);
    if (pdf <= 1e-8f || maxc(f) <= 0) break;
    beta *= f / pdf;
    pdfPrev = pdf;
    delta = false; seg = 0;
    o = s.p + s.ng * 2e-4f;
    d = wi;
    depth++;
    if (depth >= 3) {
      float q = fminf(0.95f, maxc(beta));
      if (R.f() > q) break;
      beta = beta / q;
    }
  }
  return L;
}

static float tentSample(float u) { return u < 0.5f ? sqrtf(2 * u) - 1 : 1 - sqrtf(2 - 2 * u); }

static void writePFM(const string &path, const vector<float> &img, int W, int H) {
  FILE *f = fopen(path.c_str(), "wb");
  fprintf(f, "PF\n%d %d\n-1.0\n", W, H);
  for (int y = H - 1; y >= 0; y--) fwrite(&img[(size_t)y * W * 3], 4, W * 3, f);
  fclose(f);
}

static bool readPFM(const string &path, vector<float> &img, int &W, int &H) {
  FILE *f = fopen(path.c_str(), "rb");
  if (!f) return false;
  char hdr[3] = {0}; float scale;
  if (fscanf(f, "%2s %d %d %f", hdr, &W, &H, &scale) != 4) return false;
  fgetc(f);
  img.resize((size_t)W * H * 3);
  for (int y = H - 1; y >= 0; y--) if (fread(&img[(size_t)y * W * 3], 4, W * 3, f) != (size_t)W * 3) return false;
  fclose(f);
  return true;
}

static map<string, string> parseArgs(int argc, char **argv, int from) {
  map<string, string> a;
  for (int i = from; i < argc; i++) {
    string k = argv[i];
    if (k.rfind("--", 0) == 0) { string v = (i + 1 < argc && string(argv[i + 1]).rfind("--", 0) != 0) ? argv[++i] : "1"; a[k.substr(2)] = v; }
  }
  return a;
}

static int render(int argc, char **argv) {
  if (argc < 4) { fprintf(stderr, "gebruik: pt render <scene> <uit.pfm> [--spp N] [--w 1600] [--h 1067] [--threads N] [--minutes M]\n"); return 1; }
  auto A = parseArgs(argc, argv, 4);
  auto ai = [&](const char *k, float d) { return A.count(k) ? strtof(A[k].c_str(), nullptr) : d; };
  Scene S;
  auto t0 = chrono::steady_clock::now();
  loadScene(S, argv[2]);
  // opties uit de scène, overschreven door de commandoregel
  for (auto &p : A) S.opt[p.first] = p.second;
  Cfg C;
  C.window = getOpt(S, "window", C.window);
  C.down = getOpt(S, "down", C.down);
  C.generic = getOpt(S, "generic", C.generic);
  C.clampInd = getOpt(S, "clamp", C.clampInd);
  C.windowColor = getOptV(S, "windowColor", C.windowColor);
  C.downColor = getOptV(S, "downColor", C.downColor);
  C.maxDepth = (int)getOpt(S, "depth", C.maxDepth);
  buildBVH(S);
  buildLights(S, C);
  fprintf(stderr, "driehoeken %zu, nodes %zu, laden+bvh %.1fs\n", S.tris.size(), S.nodes.size(),
          chrono::duration<double>(chrono::steady_clock::now() - t0).count());
  int W = (int)ai("w", 1600), H = (int)ai("h", 1067), spp = (int)ai("spp", 256);
  int nth = (int)ai("threads", (float)thread::hardware_concurrency());
  float minutes = ai("minutes", 0);
  int pass = (int)ai("pass", 8);
  vector<double> acc((size_t)W * H * 3, 0.0);
  vector<double> aAlb((size_t)W * H * 3, 0.0), aNrm((size_t)W * H * 3, 0.0), aDep((size_t)W * H, 0.0), aL2((size_t)W * H, 0.0);
  vector<float> out((size_t)W * H * 3);
  int done = 0;
  auto tr0 = chrono::steady_clock::now();
  while (done < spp) {
    int n = min(pass, spp - done);
    atomic<int> row(0);
    auto work = [&]() {
      for (;;) {
        int y = row.fetch_add(1);
        if (y >= H) break;
        for (int x = 0; x < W; x++) {
          Rng R(((uint64_t)(done + 1) * 0x9E3779B97F4A7C15ULL) ^ ((uint64_t)y * W + x) * 0xD1B54A32D192ED03ULL);
          V3 sum(0), sAlb(0), sNrm(0);
          double sDep = 0, sL2 = 0;
          for (int k = 0; k < n; k++) {
            float jx = tentSample(R.f()) + 0.5f, jy = tentSample(R.f()) + 0.5f;
            float nx = (x + jx) / W * 2 - 1, ny = 1 - (y + jy) / H * 2;
            V3 o, d;
            cameraRay(S, nx, ny, o, d);
            Aux ax;
            V3 c = trace(S, C, o, d, R, ax);
            if (!(c.x == c.x) || !(c.y == c.y) || !(c.z == c.z)) c = V3(0);
            sum += c;
            sAlb += ax.alb; sNrm += ax.nrm; sDep += ax.dep;
            float l = lum(c); sL2 += (double)l * l;
          }
          size_t i = ((size_t)y * W + x) * 3, j = (size_t)y * W + x;
          acc[i] += sum.x; acc[i + 1] += sum.y; acc[i + 2] += sum.z;
          aAlb[i] += sAlb.x; aAlb[i + 1] += sAlb.y; aAlb[i + 2] += sAlb.z;
          aNrm[i] += sNrm.x; aNrm[i + 1] += sNrm.y; aNrm[i + 2] += sNrm.z;
          aDep[j] += sDep; aL2[j] += sL2;
        }
      }
    };
    vector<thread> th;
    for (int t = 0; t < nth; t++) th.emplace_back(work);
    for (auto &t : th) t.join();
    done += n;
    double el = chrono::duration<double>(chrono::steady_clock::now() - tr0).count();
    fprintf(stderr, "spp %d/%d  %.0fs\n", done, spp, el);
    bool last = done >= spp || (minutes > 0 && el > minutes * 60);
    if (last || done % (pass * 8) == 0) {
      string base = argv[3];
      for (size_t i = 0; i < out.size(); i++) out[i] = (float)(acc[i] / done);
      writePFM(base, out, W, H);
      for (size_t i = 0; i < out.size(); i++) out[i] = (float)(aAlb[i] / done);
      writePFM(base + ".alb", out, W, H);
      for (size_t i = 0; i < out.size(); i++) out[i] = (float)(aNrm[i] / done);
      writePFM(base + ".nrm", out, W, H);
      for (size_t j = 0; j < (size_t)W * H; j++) {
        double m = lum(V3((float)(acc[j * 3] / done), (float)(acc[j * 3 + 1] / done), (float)(acc[j * 3 + 2] / done)));
        double var = fmax(0.0, aL2[j] / done - m * m) / done; // variantie van het gemiddelde
        out[j * 3] = (float)(aDep[j] / done); out[j * 3 + 1] = (float)var; out[j * 3 + 2] = (float)done;
      }
      writePFM(base + ".aux", out, W, H);
    }
    if (last) break;
  }
  return 0;
}

/* ------------------------------------------------------------ develop */
// Camera-achtige nabewerking: belichting, witbalans, lichte lensgloed,
// chromatische aberratie, vignettering, AgX-tonemapping, verscherping en korrel.
static void boxBlur(vector<float> &img, int W, int H, int r) {
  vector<float> tmp(img.size());
  for (int pass = 0; pass < 2; pass++) {
    vector<float> &src = pass == 0 ? img : tmp, &dst = pass == 0 ? tmp : img;
    if (pass == 0) {
      for (int y = 0; y < H; y++) for (int c = 0; c < 3; c++) {
        double s = 0; int cnt = 0;
        for (int x = -r; x <= r; x++) { int xx = min(max(x, 0), W - 1); s += src[((size_t)y * W + xx) * 3 + c]; cnt++; }
        for (int x = 0; x < W; x++) {
          dst[((size_t)y * W + x) * 3 + c] = (float)(s / cnt);
          int xa = min(x + r + 1, W - 1), xr = max(x - r, 0);
          s += src[((size_t)y * W + xa) * 3 + c] - src[((size_t)y * W + xr) * 3 + c];
        }
      }
    } else {
      for (int x = 0; x < W; x++) for (int c = 0; c < 3; c++) {
        double s = 0; int cnt = 0;
        for (int y = -r; y <= r; y++) { int yy = min(max(y, 0), H - 1); s += src[((size_t)yy * W + x) * 3 + c]; cnt++; }
        for (int y = 0; y < H; y++) {
          dst[((size_t)y * W + x) * 3 + c] = (float)(s / cnt);
          int ya = min(y + r + 1, H - 1), yr = max(y - r, 0);
          s += src[((size_t)ya * W + x) * 3 + c] - src[((size_t)yr * W + x) * 3 + c];
        }
      }
    }
  }
}
static void gauss(vector<float> &img, int W, int H, int r) { for (int i = 0; i < 3; i++) boxBlur(img, W, H, r); }

static V3 agx(V3 v, float power, float sat) {
  // AgX (Troy Sobotka), benadering van Benjamin Wrensch
  auto mul = [](const float m[9], V3 x) { // kolomvolgorde zoals GLSL mat3
    return V3(m[0] * x.x + m[3] * x.y + m[6] * x.z, m[1] * x.x + m[4] * x.y + m[7] * x.z, m[2] * x.x + m[5] * x.y + m[8] * x.z);
  };
  static const float IN[9] = {0.842479062253094f, 0.0423282422610123f, 0.0423756549057051f, 0.0784335999999992f, 0.878468636469772f, 0.0784336f, 0.0792237451477643f, 0.0791661274605434f, 0.879142973793104f};
  static const float OUT[9] = {1.19687900512017f, -0.0528968517574562f, -0.0529716355144438f, -0.0980208811401368f, 1.15190312990417f, -0.0980434501171241f, -0.0990297440797205f, -0.0989611768448433f, 1.15107367264116f};
  const float mn = -12.47393f, mx = 4.026069f;
  v = mul(IN, v);
  for (int i = 0; i < 3; i++) {
    float x = fminf(fmaxf(log2f(fmaxf(v[i], 1e-10f)), mn), mx);
    x = (x - mn) / (mx - mn);
    float x2 = x * x, x4 = x2 * x2;
    v[i] = 15.5f * x4 * x2 - 40.14f * x4 * x + 31.96f * x4 - 6.868f * x2 * x + 0.4298f * x2 + 0.1191f * x - 0.00232f;
  }
  // look
  for (int i = 0; i < 3; i++) v[i] = powf(fmaxf(v[i], 0.f), power);
  float l = lum(v);
  v = V3(l) + (v - V3(l)) * sat;
  v = mul(OUT, v);
  return v; // ongeveer gamma 2.2-gecodeerd
}

static void writeBMP(const string &path, const vector<uint8_t> &rgb, int W, int H) {
  int row = (W * 3 + 3) & ~3, size = 54 + row * H;
  vector<uint8_t> b(size, 0);
  b[0] = 'B'; b[1] = 'M';
  auto put32 = [&](int o, uint32_t v) { memcpy(&b[o], &v, 4); };
  auto put16 = [&](int o, uint16_t v) { memcpy(&b[o], &v, 2); };
  put32(2, size); put32(10, 54); put32(14, 40); put32(18, W); put32(22, H); put16(26, 1); put16(28, 24); put32(34, row * H);
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
    size_t s = ((size_t)(H - 1 - y) * W + x) * 3, d = 54 + (size_t)y * row + x * 3;
    b[d] = rgb[s + 2]; b[d + 1] = rgb[s + 1]; b[d + 2] = rgb[s];
  }
  FILE *f = fopen(path.c_str(), "wb"); fwrite(b.data(), 1, b.size(), f); fclose(f);
}

// À-trous-waveletfilter (zoals SVGF, zonder tijdsas) op het licht: kleur gedeeld
// door albedo, randen bewaard via normaal, diepte en luminantie/variantie.
static void denoise(vector<float> &img, const string &path, int W, int H, float sigL, int levels) {
  vector<float> alb, nrm, aux; int w2, h2;
  if (!readPFM(path + ".alb", alb, w2, h2) || !readPFM(path + ".nrm", nrm, w2, h2) || !readPFM(path + ".aux", aux, w2, h2)) {
    fprintf(stderr, "geen hulpbuffers, geen denoise\n"); return;
  }
  size_t N = (size_t)W * H;
  vector<float> il(N * 3), var(N), dep(N);
  vector<V3> nn(N);
  for (size_t i = 0; i < N; i++) {
    float al = 0;
    for (int c = 0; c < 3; c++) { float a = fmaxf(alb[i * 3 + c], 0.02f); il[i * 3 + c] = img[i * 3 + c] / a; al += a / 3; }
    var[i] = aux[i * 3 + 1] / (al * al);
    dep[i] = aux[i * 3];
    nn[i] = norm(V3(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]));
  }
  const float k[3] = {3.f / 8, 1.f / 4, 1.f / 16};
  vector<float> o(N * 3), ov(N);
  for (int lv = 0; lv < levels; lv++) {
    int step = 1 << lv;
    // variantie iets vervagen voor een stabielere randdetectie
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
      size_t p = (size_t)y * W + x;
      float lp = lum(V3(il[p * 3], il[p * 3 + 1], il[p * 3 + 2]));
      float sd = sqrtf(fmaxf(var[p], 0.f)) * sigL + 1e-6f;
      float zp = dep[p];
      V3 sum(0); float ws = 0, vs = 0;
      for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) {
        int xx = x + dx * step, yy = y + dy * step;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        size_t q = (size_t)yy * W + xx;
        float wk = k[abs(dx)] * k[abs(dy)];
        float wn = powf(fmaxf(0.f, dot(nn[p], nn[q])), 64.f);
        float wz = expf(-fabsf(zp - dep[q]) / (0.004f * zp * (1 + step * 0.5f) + 1e-4f));
        float lq = lum(V3(il[q * 3], il[q * 3 + 1], il[q * 3 + 2]));
        float wl = expf(-fabsf(lp - lq) / sd);
        float w = wk * wn * wz * wl;
        sum += V3(il[q * 3], il[q * 3 + 1], il[q * 3 + 2]) * w;
        ws += w; vs += w * w * var[q];
      }
      o[p * 3] = sum.x / ws; o[p * 3 + 1] = sum.y / ws; o[p * 3 + 2] = sum.z / ws;
      ov[p] = vs / (ws * ws);
    }
    il.swap(o); var.swap(ov);
  }
  for (size_t i = 0; i < N; i++) for (int c = 0; c < 3; c++) img[i * 3 + c] = il[i * 3 + c] * fmaxf(alb[i * 3 + c], 0.02f);
}

static int develop(int argc, char **argv) {
  if (argc < 4) { fprintf(stderr, "gebruik: pt develop <in.pfm> <uit.bmp> [--key 0.22] [--ev 0] [--wb r,g,b] ...\n"); return 1; }
  auto A = parseArgs(argc, argv, 4);
  auto af = [&](const char *k, float d) { return A.count(k) ? strtof(A[k].c_str(), nullptr) : d; };
  vector<float> img; int W, H;
  if (!readPFM(argv[2], img, W, H)) { fprintf(stderr, "kan pfm niet lezen\n"); return 1; }
  size_t N = (size_t)W * H;
  if (af("denoise", 1) > 0) denoise(img, argv[2], W, H, af("dsigma", 3.0f), (int)af("dlevels", 5));
  // witbalans
  V3 wb(1);
  if (A.count("wb")) { auto v = parseFloats(A["wb"]); wb = V3(v[0], v[1], v[2]); }
  for (size_t i = 0; i < N; i++) { img[i * 3] *= wb.x; img[i * 3 + 1] *= wb.y; img[i * 3 + 2] *= wb.z; }
  // belichting: mediaan-luminantie naar 'key'
  vector<float> ls(N);
  for (size_t i = 0; i < N; i++) ls[i] = lum(V3(img[i * 3], img[i * 3 + 1], img[i * 3 + 2]));
  vector<float> sorted = ls;
  nth_element(sorted.begin(), sorted.begin() + N / 2, sorted.end());
  float med = fmaxf(sorted[N / 2], 1e-6f);
  float expo = af("key", 0.22f) / med * powf(2.f, af("ev", 0));
  fprintf(stderr, "mediaan %.4f, belichting x%.3f\n", med, expo);
  for (auto &v : img) v *= expo;
  // lensgloed: zachte halo rond felle delen
  float bloom = af("bloom", 0.035f);
  if (bloom > 0) {
    vector<float> b1(img.size());
    for (size_t i = 0; i < img.size(); i++) b1[i] = fmaxf(0.f, img[i] - 0.8f);
    vector<float> b2 = b1;
    gauss(b1, W, H, max(1, W / 400));
    gauss(b2, W, H, max(2, W / 60));
    for (size_t i = 0; i < img.size(); i++) img[i] += bloom * (0.6f * b1[i] + 1.4f * b2[i]);
    // sluier: een fractie van het gemiddelde licht over het hele beeld
    double avg[3] = {0, 0, 0};
    for (size_t i = 0; i < N; i++) for (int c = 0; c < 3; c++) avg[c] += img[i * 3 + c];
    float veil = af("veil", 0.012f);
    for (size_t i = 0; i < N; i++) for (int c = 0; c < 3; c++) img[i * 3 + c] += veil * (float)(avg[c] / N);
  }
  // chromatische aberratie en vignettering
  float ca = af("ca", 0.00045f), vig = af("vignette", 0.22f);
  vector<float> o2(img.size());
  float cx = W * 0.5f, cy = H * 0.5f, diag = sqrtf(cx * cx + cy * cy);
  auto samp = [&](float x, float y, int c) {
    x = fminf(fmaxf(x, 0.f), W - 1.001f); y = fminf(fmaxf(y, 0.f), H - 1.001f);
    int x0 = (int)x, y0 = (int)y; float tx = x - x0, ty = y - y0;
    auto at = [&](int xx, int yy) { return img[((size_t)yy * W + xx) * 3 + c]; };
    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
  };
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
    float dx = x - cx, dy = y - cy, r = sqrtf(dx * dx + dy * dy) / diag;
    float v = 1 - vig * powf(r, 2.2f);
    size_t i = ((size_t)y * W + x) * 3;
    o2[i] = samp(cx + dx * (1 + ca), cy + dy * (1 + ca), 0) * v;
    o2[i + 1] = img[i + 1] * v;
    o2[i + 2] = samp(cx + dx * (1 - ca), cy + dy * (1 - ca), 2) * v;
  }
  img.swap(o2);
  // tonemapping
  float power = af("power", 1.12f), sat = af("sat", 1.08f);
  vector<float> disp(img.size());
  for (size_t i = 0; i < N; i++) {
    V3 c = agx(V3(img[i * 3], img[i * 3 + 1], img[i * 3 + 2]), power, sat);
    disp[i * 3] = c.x; disp[i * 3 + 1] = c.y; disp[i * 3 + 2] = c.z;
  }
  // verscherpen (unsharp mask)
  float sharp = af("sharpen", 0.35f);
  if (sharp > 0) {
    vector<float> bl = disp;
    gauss(bl, W, H, 1);
    for (size_t i = 0; i < disp.size(); i++) disp[i] += sharp * (disp[i] - bl[i]);
  }
  // korrel: vooral luminantie, iets sterker in de middentonen, licht vervaagd
  float grain = af("grain", 0.012f);
  vector<uint8_t> rgb(N * 3);
  Rng R(12345);
  vector<float> gn(N);
  for (size_t i = 0; i < N; i++) { float g = 0; for (int k = 0; k < 4; k++) g += R.f(); gn[i] = (g - 2) * 1.73f; }
  for (size_t i = 0; i < N; i++) {
    float l = lum(V3(disp[i * 3], disp[i * 3 + 1], disp[i * 3 + 2]));
    float amt = grain * (0.4f + 1.6f * l * (1 - l) * 2);
    for (int c = 0; c < 3; c++) {
      float ch = (R.f() - 0.5f) * 0.35f;
      float v = disp[i * 3 + c] + amt * (gn[i] + ch);
      rgb[i * 3 + c] = (uint8_t)fminf(255.f, fmaxf(0.f, v * 255.f + R.f()));
    }
  }
  writeBMP(argv[3], rgb, W, H);
  return 0;
}

int main(int argc, char **argv) {
  for (int i = 0; i < 256; i++) { float c = i / 255.f; SRGB_LUT[i] = c <= 0.04045f ? c / 12.92f : powf((c + 0.055f) / 1.055f, 2.4f); }
  if (argc >= 2 && string(argv[1]) == "render") return render(argc, argv);
  if (argc >= 2 && string(argv[1]) == "develop") return develop(argc, argv);
  fprintf(stderr, "gebruik: pt render|develop ...\n");
  return 1;
}
