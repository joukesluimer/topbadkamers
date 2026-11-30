"""Bouwstenen voor de fotorealistische stijlrenders van Top Badkamers (Blender 4.5, Cycles op de CPU).

Alles is procedureel: geen HDRI's, geen gedownloade modellen of texturen.

Assen (meters): x naar rechts, z omhoog. De achterwand ligt in het vlak y = 0 en de kamer loopt naar
y = -diepte (daar staat de camera, met de rug naar de voorwand). Linkerwand x = 0, rechterwand x = breedte.
Tegels zijn echte geometrie (afgeronde randen, voegen, licht scheef liggend), zodat reflecties breken
zoals in een echte badkamer.
"""
import math
import os
import random

import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(ROOT, "fotos", "renders")


def srgb(hexs, a=1.0):
    """'#rrggbb' -> lineaire RGBA."""
    h = hexs.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*lin, a)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def rot(rx=0.0, ry=0.0, rz=0.0):
    return Euler((rx, ry, rz), "XYZ").to_matrix()


# ---------------------------------------------------------------------------
# Mesh-bouwer: veel vlakken/dozen in één mesh, met per vlak een materiaalindex en een toevalsgetal
# ---------------------------------------------------------------------------

class MB:
    def __init__(self):
        self.v, self.f, self.mi, self.rnd, self.uv = [], [], [], [], []

    def face(self, idx, mat=0, rnd=0.0, uv=None):
        self.f.append(idx)
        self.mi.append(mat)
        self.rnd.append(rnd)
        self.uv.append(uv or [(0, 0)] * len(idx))

    def box(self, c, s, mat=0, rnd=None, M=None):
        """Doos met middelpunt c en afmetingen s (x, y, z); M is een rotatiematrix rond c."""
        if rnd is None:
            rnd = random.random()
        hx, hy, hz = s[0] / 2, s[1] / 2, s[2] / 2
        pts = []
        for z in (-hz, hz):
            for y in (-hy, hy):
                for x in (-hx, hx):
                    p = Vector((x, y, z))
                    if M is not None:
                        p = M @ p
                    pts.append(Vector(c) + p)
        b = len(self.v)
        self.v.extend(pts)
        for q in [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]:
            vs = [pts[i] for i in q]
            n = (vs[1] - vs[0]).cross(vs[2] - vs[0])
            ax = max(range(3), key=lambda i: abs(n[i]))
            uv = [((p.y if ax == 0 else p.x), (p.y if ax == 2 else p.z)) for p in vs]
            self.face([b + i for i in q], mat, rnd, uv)

    def build(self, name, mats, bevel=0.0, seg=2, smooth=False):
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(p) for p in self.v], [], self.f)
        me.polygons.foreach_set("material_index", self.mi)
        r = me.attributes.new("rnd", "FLOAT", "FACE")
        r.data.foreach_set("value", self.rnd)
        uvl = me.uv_layers.new(name="UVMap")
        uvl.data.foreach_set("uv", [c for uv in self.uv for p in uv for c in p])
        if smooth:
            me.polygons.foreach_set("use_smooth", [True] * len(self.f))
        me.update()
        ob = bpy.data.objects.new(name, me)
        for m in mats:
            me.materials.append(m)
        if bevel:
            mod = ob.modifiers.new("bevel", "BEVEL")
            mod.width = bevel
            mod.segments = seg
            mod.limit_method = "ANGLE"
            mod.harden_normals = False
        return link(ob)


def mesh_object(name, verts, faces, mat=None, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    if smooth:
        me.polygons.foreach_set("use_smooth", [True] * len(faces))
    me.update()
    ob = bpy.data.objects.new(name, me)
    if mat is not None:
        me.materials.append(mat)
    return link(ob)


def modifier(ob, kind, **kw):
    m = ob.modifiers.new(kind.lower(), kind)
    for k, v in kw.items():
        setattr(m, k, v)
    return m


# ---------------------------------------------------------------------------
# Materialen
# ---------------------------------------------------------------------------

class NT:
    """Hulpje om node-bomen op te bouwen."""

    def __init__(self, name):
        self.m = bpy.data.materials.new(name)
        self.m.use_nodes = True
        self.t = self.m.node_tree
        self.t.nodes.clear()
        self.out = self.n("ShaderNodeOutputMaterial")
        self.bsdf = self.n("ShaderNodeBsdfPrincipled")
        self.l(self.bsdf, "BSDF", self.out, "Surface")

    def n(self, kind, **kw):
        node = self.t.nodes.new(kind)
        for k, v in kw.items():
            setattr(node, k, v)
        return node

    def l(self, a, ao, b, bi):
        """Verbind uitgang ao van node a (of socket a) met ingang bi van node b."""
        S = bpy.types.NodeSocket
        src = a if isinstance(a, S) else (ao if isinstance(ao, S) else a.outputs[ao])
        dst = bi if isinstance(bi, S) else b.inputs[bi]
        self.t.links.new(src, dst)

    def set(self, **kw):
        for k, v in kw.items():
            self.bsdf.inputs[k.replace("_", " ")].default_value = v
        return self

    def inp(self, sock, v):
        """Koppel v (socket of waarde) aan een ingang."""
        if isinstance(v, bpy.types.NodeSocket):
            self.t.links.new(v, sock)
        else:
            sock.default_value = v

    def coord(self, kind="Object", scale=None, rotz=0.0):
        tc = self.n("ShaderNodeTexCoord")
        s = tc.outputs[kind]
        if scale is not None or rotz:
            mp = self.n("ShaderNodeMapping")
            if scale is not None:
                mp.inputs["Scale"].default_value = scale
            mp.inputs["Rotation"].default_value = (0, 0, rotz)
            self.t.links.new(s, mp.inputs["Vector"])
            s = mp.outputs["Vector"]
        return s

    def noise(self, scale, detail=4.0, rough=0.55, vec=None, dist=0.0):
        nz = self.n("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = scale
        nz.inputs["Detail"].default_value = detail
        nz.inputs["Roughness"].default_value = rough
        nz.inputs["Distortion"].default_value = dist
        self.t.links.new(vec if vec is not None else self.coord(), nz.inputs["Vector"])
        return nz.outputs["Fac"]

    def voronoi(self, scale, vec=None, rand=1.0, feature="F1"):
        vo = self.n("ShaderNodeTexVoronoi", feature=feature)
        vo.inputs["Scale"].default_value = scale
        vo.inputs["Randomness"].default_value = rand
        self.t.links.new(vec if vec is not None else self.coord(), vo.inputs["Vector"])
        return vo

    def attr(self, name="rnd"):
        a = self.n("ShaderNodeAttribute", attribute_type="GEOMETRY", attribute_name=name)
        return a.outputs["Fac"]

    def ramp(self, sock, stops):
        """stops: [(positie, kleur-RGBA)]"""
        r = self.n("ShaderNodeValToRGB")
        els = r.color_ramp.elements
        els[0].position, els[0].color = stops[0]
        els[1].position, els[1].color = stops[1]
        for p, c in stops[2:]:
            e = els.new(p)
            e.color = c
        self.t.links.new(sock, r.inputs["Fac"])
        return r.outputs["Color"]

    def maprange(self, sock, a, b, c=0.0, d=1.0):
        m = self.n("ShaderNodeMapRange")
        self.t.links.new(sock, m.inputs["Value"])
        m.inputs["From Min"].default_value = a
        m.inputs["From Max"].default_value = b
        m.inputs["To Min"].default_value = c
        m.inputs["To Max"].default_value = d
        return m.outputs["Result"]

    def mix(self, fac, c1, c2, blend="MIX"):
        m = self.n("ShaderNodeMixRGB", blend_type=blend)
        self.inp(m.inputs["Fac"], fac)
        self.inp(m.inputs["Color1"], c1)
        self.inp(m.inputs["Color2"], c2)
        return m.outputs["Color"]

    def math(self, op, a, b=0.0):
        m = self.n("ShaderNodeMath", operation=op)
        self.inp(m.inputs[0], a)
        self.inp(m.inputs[1], b)
        return m.outputs[0]

    def bump(self, height, strength, distance=0.001, normal=None):
        b = self.n("ShaderNodeBump")
        b.inputs["Strength"].default_value = strength
        b.inputs["Distance"].default_value = distance
        self.t.links.new(height, b.inputs["Height"])
        if normal is not None:
            self.t.links.new(normal, b.inputs["Normal"])
        return b.outputs["Normal"]


_CACHE = {}


def cached(key, fn):
    if key not in _CACHE:
        _CACHE[key] = fn()
    return _CACHE[key]


def mat_simple(name, hexs, rough=0.5, metal=0.0, coat=0.0, coat_rough=0.05):
    def mk():
        nt = NT(name)
        nt.set(Base_Color=srgb(hexs), Roughness=rough, Metallic=metal)
        if coat:
            nt.set(Coat_Weight=coat, Coat_Roughness=coat_rough)
        return nt.m
    return cached(("simple", name, hexs, rough, metal, coat), mk)


def mat_tile(name, hexs, rough=0.08, var=0.035, coat=0.4, wave=0.25, zellige=0.0, speck=0.0, mottle=0.0):
    """Geglazuurde/keramische tegel. Kleur varieert per tegel (attribuut rnd); lichte golving in het glazuur.
    zellige > 0: sterke kleurwolken en een hobbelig oppervlak zoals handgemaakte tegels."""
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        r = nt.attr("rnd")
        dark = tuple(c * (1 - var * 2.2) for c in base[:3]) + (1,)
        light = tuple(min(1, c * (1 + var * 1.6)) for c in base[:3]) + (1,)
        col = nt.ramp(r, [(0.0, dark), (1.0, light)])
        vec = nt.coord("Object")
        if mottle or zellige:
            m = nt.noise(3.0 if zellige else 1.4, 5, 0.6, vec, dist=0.3)
            amt = zellige * 0.55 + mottle
            dk = tuple(c * (1 - amt) for c in base[:3]) + (1,)
            lt = tuple(min(1, c * (1 + amt * 0.6)) for c in base[:3]) + (1,)
            mc = nt.ramp(m, [(0.3, dk), (0.7, lt)])
            col = nt.mix(0.65, col, mc, "MIX")
        if speck:
            vo = nt.voronoi(260, vec)
            sp = nt.maprange(vo.outputs["Distance"], 0.0, 0.12, 1.0, 0.0)
            col = nt.mix(nt.math("MULTIPLY", sp, speck), col, (0.03, 0.03, 0.03, 1))
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        # ruwheid: kalk- en vingervlekken
        sm = nt.noise(9.0, 3, 0.5, vec)
        rr = nt.maprange(sm, 0.35, 0.75, rough, rough * 2.6 + 0.04)
        nt.inp(nt.bsdf.inputs["Roughness"], rr)
        # golving in het glazuur (oranjehuid) en bij zellige een hobbelig oppervlak
        h1 = nt.noise(14.0 if not zellige else 7.0, 3, 0.5, vec)
        h2 = nt.noise(90.0, 2, 0.5, vec)
        h = nt.math("ADD", h1, nt.math("MULTIPLY", h2, 0.15))
        nb = nt.bump(h, wave * (1 + zellige * 2.5), 0.0015 * (1 + zellige * 3))
        nt.inp(nt.bsdf.inputs["Normal"], nb)
        if coat:
            nt.set(Coat_Weight=coat, Coat_Roughness=0.03)
            nt.inp(nt.bsdf.inputs["Coat Normal"], nb)
        nt.set(Specular_IOR_Level=0.5)
        return nt.m
    return cached(("tile", name), mk)


def mat_stone_tile(name, hexs, rough=0.55, var=0.05, cloud=0.12, speck=0.03, scale=1.6):
    """Betonlook / natuursteenlook tegel: wolkige kleur, fijne spikkels, gezoete afwerking."""
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        vec = nt.coord("Object")
        r = nt.attr("rnd")
        # per tegel een verschuiving van het patroon, zodat tegels niet doorlopen
        off = nt.n("ShaderNodeCombineXYZ")
        nt.l(nt.math("MULTIPLY", r, 37.0), 0, off, "X")
        nt.l(nt.math("MULTIPLY", r, 91.0), 0, off, "Y")
        add = nt.n("ShaderNodeVectorMath", operation="ADD")
        nt.l(vec.node, vec.name, add, 0)
        nt.l(off, 0, add, 1)
        v2 = add.outputs[0]
        m = nt.noise(scale, 6, 0.62, v2, dist=0.2)
        dk = tuple(c * (1 - cloud) for c in base[:3]) + (1,)
        lt = tuple(min(1, c * (1 + cloud * 0.8)) for c in base[:3]) + (1,)
        col = nt.ramp(m, [(0.3, dk), (0.72, lt)])
        tint = nt.ramp(r, [(0, (1 - var, 1 - var, 1 - var, 1)), (1, (1 + var * 0.5, 1 + var * 0.5, 1 + var * 0.5, 1))])
        col = nt.mix(1.0, col, tint, "MULTIPLY")
        if speck:
            vo = nt.voronoi(420, v2)
            sp = nt.maprange(vo.outputs["Distance"], 0.0, 0.14, 1.0, 0.0)
            col = nt.mix(nt.math("MULTIPLY", sp, speck * 8), col, tuple(c * 0.45 for c in base[:3]) + (1,))
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        sm = nt.noise(5.0, 3, 0.5, v2)
        nt.inp(nt.bsdf.inputs["Roughness"], nt.maprange(sm, 0.3, 0.7, rough * 0.7, rough * 1.25))
        h = nt.noise(60.0, 3, 0.6, v2)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(h, 0.12, 0.0008))
        return nt.m
    return cached(("stone", name), mk)


def mat_terrazzo(name, base_hex="#e9e3d9", chips=("#b9ada0", "#8a8178", "#d8cfc4", "#a6927d", "#5f5a55"), rough=0.32):
    def mk():
        nt = NT(name)
        vec = nt.coord("Object")
        col = srgb(base_hex)
        cur = nt.mix(1.0, col, col)
        for i, (sc, ch) in enumerate(zip((38, 61, 95, 140, 210), chips)):
            mp = nt.n("ShaderNodeMapping")
            mp.inputs["Location"].default_value = (i * 3.7, i * 1.9, i * 5.3)
            nt.l(vec.node, vec.name, mp, "Vector")
            vo = nt.voronoi(sc, mp.outputs["Vector"], 1.0, "F1")
            cellr = nt.n("ShaderNodeSeparateColor")
            nt.l(vo, "Color", cellr, "Color")
            keep = nt.math("LESS_THAN", cellr.outputs["Red"], 0.33)
            sz = nt.math("LESS_THAN", vo.outputs["Distance"], 0.32)
            fac = nt.math("MULTIPLY", keep, sz)
            cur = nt.mix(fac, cur, srgb(ch))
        nt.inp(nt.bsdf.inputs["Base Color"], cur)
        sm = nt.noise(6.0, 3, 0.5, vec)
        nt.inp(nt.bsdf.inputs["Roughness"], nt.maprange(sm, 0.3, 0.7, rough * 0.75, rough * 1.3))
        h = nt.noise(120.0, 2, 0.5, vec)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(h, 0.05, 0.0005))
        return nt.m
    return cached(("terrazzo", name), mk)


def mat_plaster(name, hexs, cloud=0.04, rough=0.85, lime=False):
    """Muurverf/kalkverf: lichte wolken in de kleur, fijne structuur."""
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        vec = nt.coord("Object")
        m = nt.noise(1.2 if lime else 2.5, 6, 0.65, vec, dist=0.4 if lime else 0.1)
        a = cloud * (2.5 if lime else 1)
        dk = tuple(c * (1 - a) for c in base[:3]) + (1,)
        lt = tuple(min(1, c * (1 + a * 0.5)) for c in base[:3]) + (1,)
        nt.inp(nt.bsdf.inputs["Base Color"], nt.ramp(m, [(0.25, dk), (0.75, lt)]))
        nt.set(Roughness=rough)
        h = nt.noise(180.0 if not lime else 40.0, 4, 0.6, vec)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(h, 0.08 if not lime else 0.18, 0.0006))
        return nt.m
    return cached(("plaster", name), mk)


def mat_wood(name, hexs="#b88b5e", rough=0.5, contrast=0.22, along="X", ring_scale=4.0, coat=0.0):
    """Eikenhout: jaarringen (wave), vlammen en poriën; nerf langs de gegeven as."""
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        sc = {"X": (1.0, 9.0, 9.0), "Y": (9.0, 1.0, 9.0), "Z": (9.0, 9.0, 1.0)}[along]
        vec = nt.coord("Object", scale=sc)
        wv = nt.n("ShaderNodeTexWave", wave_type="RINGS")
        wv.rings_direction = {"X": "X", "Y": "Y", "Z": "Z"}[along]
        wv.inputs["Scale"].default_value = ring_scale
        wv.inputs["Distortion"].default_value = 6.0
        wv.inputs["Detail"].default_value = 3.0
        wv.inputs["Detail Scale"].default_value = 1.5
        nt.l(vec.node, vec.name, wv, "Vector")
        fine = nt.noise(60.0, 4, 0.6, vec)
        g = nt.math("ADD", nt.math("MULTIPLY", wv.outputs["Fac"], 0.7), nt.math("MULTIPLY", fine, 0.3))
        dk = tuple(c * (1 - contrast) for c in base[:3]) + (1,)
        lt = tuple(min(1, c * (1 + contrast * 0.4)) for c in base[:3]) + (1,)
        col = nt.ramp(g, [(0.2, dk), (0.8, lt)])
        big = nt.noise(0.8, 3, 0.5, nt.coord("Object"))
        col = nt.mix(nt.maprange(big, 0.3, 0.7, 0.0, 0.25), col, tuple(c * 0.85 for c in base[:3]) + (1,))
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        nt.inp(nt.bsdf.inputs["Roughness"], nt.maprange(g, 0.2, 0.8, rough * 1.1, rough * 0.85))
        pores = nt.noise(220.0, 2, 0.5, vec)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(nt.math("ADD", pores, nt.math("MULTIPLY", wv.outputs["Fac"], 0.3)), 0.12, 0.0006))
        if coat:
            nt.set(Coat_Weight=coat, Coat_Roughness=0.25)
        return nt.m
    return cached(("wood", name), mk)


def mat_ceramic(name="keramiek", hexs="#f7f7f5"):
    def mk():
        nt = NT(name)
        nt.set(Base_Color=srgb(hexs), Roughness=0.06, Coat_Weight=0.8, Coat_Roughness=0.02,
               Subsurface_Weight=0.05, Subsurface_Radius=(0.02, 0.02, 0.02))
        return nt.m
    return cached(("ceramic", name, hexs), mk)


def mat_solid_surface(name="solid surface", hexs="#f2f1ed"):
    def mk():
        nt = NT(name)
        nt.set(Base_Color=srgb(hexs), Roughness=0.28, Coat_Weight=0.25, Coat_Roughness=0.2)
        vec = nt.coord("Object")
        nt.inp(nt.bsdf.inputs["Roughness"], nt.maprange(nt.noise(8.0, 3, 0.5, vec), 0.3, 0.7, 0.22, 0.36))
        return nt.m
    return cached(("solid", name, hexs), mk)


def mat_metal(kind):
    """chroom, zwart (mat zwart gecoat), rvs (geborsteld), goud (geborsteld messing), messing (gepolijst, licht verweerd)."""
    def mk():
        nt = NT(f"metaal {kind}")
        if kind == "chroom":
            nt.set(Base_Color=srgb("#e8eaec"), Metallic=1.0, Roughness=0.04)
        elif kind == "zwart":
            nt.set(Base_Color=srgb("#1b1b1c"), Metallic=0.0, Roughness=0.42, Coat_Weight=0.15, Coat_Roughness=0.35)
        elif kind == "messing":
            nt.set(Base_Color=srgb("#cfa968"), Metallic=1.0, Roughness=0.16, Anisotropic=0.2)
            vec = nt.coord("Object")
            nt.inp(nt.bsdf.inputs["Roughness"], nt.maprange(nt.noise(18.0, 3, 0.55, vec), 0.3, 0.75, 0.1, 0.3))
        elif kind == "rvs":
            nt.set(Base_Color=srgb("#c9cbcc"), Metallic=1.0, Roughness=0.22, Anisotropic=0.6)
        else:
            nt.set(Base_Color=srgb("#d6b67a"), Metallic=1.0, Roughness=0.25, Anisotropic=0.5)
        return nt.m
    return cached(("metal", kind), mk)


def mat_glass(name="glas", tint="#f7fbf9", frosted=False, window=False):
    """Glas. Voor schaduwstralen transparant (anders blokkeert glas het daglicht in Cycles)."""
    def mk():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        t = m.node_tree
        t.nodes.clear()
        out = t.nodes.new("ShaderNodeOutputMaterial")
        g = t.nodes.new("ShaderNodeBsdfPrincipled")
        g.inputs["Base Color"].default_value = srgb(tint)
        g.inputs["Transmission Weight"].default_value = 1.0
        g.inputs["Roughness"].default_value = 0.35 if frosted else 0.0
        g.inputs["IOR"].default_value = 1.5
        tr = t.nodes.new("ShaderNodeBsdfTransparent")
        tr.inputs["Color"].default_value = srgb(tint) if not frosted else (0.9, 0.92, 0.92, 1)
        lp = t.nodes.new("ShaderNodeLightPath")
        mx = t.nodes.new("ShaderNodeMixShader")
        if window:
            # raam: voor alles behalve camerastralen en glimstralen doorzichtig (daglicht komt binnen)
            inv = t.nodes.new("ShaderNodeMath")
            inv.operation = "MAXIMUM"
            t.links.new(lp.outputs["Is Shadow Ray"], inv.inputs[0])
            t.links.new(lp.outputs["Is Diffuse Ray"], inv.inputs[1])
            t.links.new(inv.outputs[0], mx.inputs["Fac"])
        else:
            t.links.new(lp.outputs["Is Shadow Ray"], mx.inputs["Fac"])
        t.links.new(g.outputs[0], mx.inputs[1])
        t.links.new(tr.outputs[0], mx.inputs[2])
        t.links.new(mx.outputs[0], out.inputs["Surface"])
        return m
    return cached(("glass", name, tint, frosted, window), mk)


def mat_glass_thin(name="douchglas"):
    """Dun helder glas (douchewand): doorzichtig zonder breking, met Fresnel-reflectie. Leest in beeld als
    echt helder glas; een volle breking door 8 mm glas onder een scherpe hoek oogt in Cycles als rookglas."""
    def mk():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        t = m.node_tree
        t.nodes.clear()
        out = t.nodes.new("ShaderNodeOutputMaterial")
        tr = t.nodes.new("ShaderNodeBsdfTransparent")
        tr.inputs["Color"].default_value = srgb("#f4faf7")
        gl = t.nodes.new("ShaderNodeBsdfGlossy")
        gl.inputs["Roughness"].default_value = 0.0
        gl.inputs["Color"].default_value = (1, 1, 1, 1)
        fr = t.nodes.new("ShaderNodeFresnel")
        fr.inputs["IOR"].default_value = 1.5
        lp = t.nodes.new("ShaderNodeLightPath")
        mul = t.nodes.new("ShaderNodeMath")
        mul.operation = "MULTIPLY"
        inv = t.nodes.new("ShaderNodeMath")
        inv.operation = "SUBTRACT"
        inv.inputs[0].default_value = 1.0
        t.links.new(lp.outputs["Is Shadow Ray"], inv.inputs[1])
        t.links.new(fr.outputs[0], mul.inputs[0])
        t.links.new(inv.outputs[0], mul.inputs[1])
        damp = t.nodes.new("ShaderNodeMath")
        damp.operation = "MULTIPLY"
        damp.inputs[1].default_value = 0.65
        t.links.new(mul.outputs[0], damp.inputs[0])
        mx = t.nodes.new("ShaderNodeMixShader")
        t.links.new(damp.outputs[0], mx.inputs["Fac"])
        t.links.new(tr.outputs[0], mx.inputs[1])
        t.links.new(gl.outputs[0], mx.inputs[2])
        t.links.new(mx.outputs[0], out.inputs["Surface"])
        return m
    return cached(("glass_thin", name), mk)


def mat_mirror():
    def mk():
        nt = NT("spiegel")
        nt.set(Base_Color=(0.92, 0.94, 0.93, 1), Metallic=1.0, Roughness=0.0)
        return nt.m
    return cached(("mirror",), mk)


def mat_terry(name, hexs, rough=1.0):
    """Badstof: sheen, lus-structuur als bump, lichte kleurwolken."""
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        vec = nt.coord("Object")
        m = nt.noise(25.0, 3, 0.6, vec)
        dk = tuple(c * 0.86 for c in base[:3]) + (1,)
        col = nt.ramp(m, [(0.3, dk), (0.7, base)])
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        nt.set(Roughness=rough, Sheen_Weight=1.0, Sheen_Roughness=0.45, Specular_IOR_Level=0.2)
        nt.inp(nt.bsdf.inputs["Sheen Tint"], base)
        lus = nt.noise(700.0, 2, 0.7, vec)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(lus, 0.6, 0.002))
        return nt.m
    return cached(("terry", name, hexs), mk)


def mat_linen(name, hexs):
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        vec = nt.coord("Object")
        m = nt.noise(14.0, 4, 0.6, vec)
        nt.inp(nt.bsdf.inputs["Base Color"], nt.ramp(m, [(0.3, tuple(c * 0.88 for c in base[:3]) + (1,)), (0.7, base)]))
        nt.set(Roughness=0.9, Sheen_Weight=0.5, Sheen_Roughness=0.4)
        wave = nt.n("ShaderNodeTexWave", wave_type="BANDS")
        wave.inputs["Scale"].default_value = 900
        nt.l(vec.node, vec.name, wave, "Vector")
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(wave.outputs["Fac"], 0.15, 0.001))
        return nt.m
    return cached(("linen", name, hexs), mk)


def mat_leaf(name="sansevieria", hexs="#3e5b34", band="#6c8a55", edge="#b8a85c"):
    """Sansevieria-blad: dwarse lichte banden, gele rand (via UV: u over de breedte, v over de lengte)."""
    def mk():
        nt = NT(name)
        uv = nt.n("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        sep = nt.n("ShaderNodeSeparateXYZ")
        nt.l(uv, "UV", sep, "Vector")
        wv = nt.n("ShaderNodeTexWave", wave_type="BANDS", bands_direction="Y")
        wv.inputs["Scale"].default_value = 7.0
        wv.inputs["Distortion"].default_value = 9.0
        wv.inputs["Detail"].default_value = 3.0
        nt.l(uv, "UV", wv, "Vector")
        col = nt.ramp(wv.outputs["Fac"], [(0.35, srgb(hexs)), (0.75, srgb(band))])
        e = nt.math("ABSOLUTE", nt.math("SUBTRACT", sep.outputs["X"], 0.5))
        ef = nt.maprange(e, 0.42, 0.48, 0.0, 1.0)
        col = nt.mix(ef, col, srgb(edge))
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        nt.set(Roughness=0.38, Coat_Weight=0.2, Coat_Roughness=0.2, Subsurface_Weight=0.05)
        return nt.m
    return cached(("leaf", name, hexs), mk)


def mat_emit(name, hexs, strength):
    def mk():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        t = m.node_tree
        t.nodes.clear()
        out = t.nodes.new("ShaderNodeOutputMaterial")
        e = t.nodes.new("ShaderNodeEmission")
        e.inputs["Color"].default_value = srgb(hexs)
        e.inputs["Strength"].default_value = strength
        t.links.new(e.outputs[0], out.inputs["Surface"])
        return m
    return cached(("emit", name, hexs, strength), mk)


# ---------------------------------------------------------------------------
# Geometrie: dozen, afgeronde dozen, draaiprofielen, lofts, buizen
# ---------------------------------------------------------------------------

def box(name, c, s, mat, bevel=0.0, seg=2, M=None):
    mb = MB()
    mb.box(c, s, 0, 0.5, M)
    return mb.build(name, [mat], bevel=bevel, seg=seg)


def boxmm(name, a, b, mat, bevel=0.0, seg=2):
    """Doos van hoek a naar hoek b."""
    c = [(a[i] + b[i]) / 2 for i in range(3)]
    s = [abs(b[i] - a[i]) for i in range(3)]
    return box(name, c, s, mat, bevel, seg)


def rbox(name, c, s, r, mat, seg=4, M=None):
    """Afgeronde doos (bevel-modifier, zacht gearceerd)."""
    ob = box(name, c, s, mat, bevel=r, seg=seg, M=M)
    ob.data.polygons.foreach_set("use_smooth", [True] * len(ob.data.polygons))
    ob.modifiers["bevel"].harden_normals = True
    return ob


def lathe(name, prof, mat, seg=64, loc=(0, 0, 0), scale=(1, 1, 1), cap_bottom=True, smooth=True):
    """Draaiprofiel rond de z-as. prof: [(r, z)] van onder naar boven; r=0 sluit af."""
    verts, faces = [], []
    n = len(prof)
    for j in range(seg):
        a = 2 * math.pi * j / seg
        ca, sa = math.cos(a), math.sin(a)
        for r, z in prof:
            verts.append((loc[0] + r * ca * scale[0], loc[1] + r * sa * scale[1], loc[2] + z * scale[2]))
    for j in range(seg):
        j2 = (j + 1) % seg
        for i in range(n - 1):
            faces.append((j * n + i, j2 * n + i, j2 * n + i + 1, j * n + i + 1))
    if cap_bottom and prof[0][0] > 0:
        c = len(verts)
        verts.append((loc[0], loc[1], loc[2] + prof[0][1] * scale[2]))
        for j in range(seg):
            faces.append((c, ((j + 1) % seg) * n, j * n))
    return mesh_object(name, verts, faces, mat, smooth)


def loft(name, sections, mat, cap_bottom=True, cap_top=True, smooth=True):
    """sections: lijst van lijsten met 3D-punten (zelfde aantal per sectie, gesloten lus)."""
    verts, faces = [], []
    m = len(sections[0])
    for s in sections:
        verts.extend(s)
    for i in range(len(sections) - 1):
        for j in range(m):
            j2 = (j + 1) % m
            faces.append((i * m + j, i * m + j2, (i + 1) * m + j2, (i + 1) * m + j))
    if cap_bottom:
        faces.append(tuple(reversed(range(m))))
    if cap_top:
        k = (len(sections) - 1) * m
        faces.append(tuple(range(k, k + m)))
    return mesh_object(name, verts, faces, mat, smooth)


def superellipse(a, b, n_back=4.0, n_front=2.2, cnt=48, cy=0.0, front=-1):
    """Gesloten lus in het xy-vlak; de achterkant (y > cy, richting de wand) is hoekiger."""
    pts = []
    for k in range(cnt):
        t = 2 * math.pi * k / cnt
        c, s = math.cos(t), math.sin(t)
        n = n_back if s * -front > 0 else n_front
        x = a * math.copysign(abs(c) ** (2 / n), c)
        y = b * math.copysign(abs(s) ** (2 / n), s)
        pts.append((x, cy + y))
    return pts


def rounded_rect(w, d, r, per=8):
    pts = []
    cs = [(w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, math.pi / 2), (-w / 2 + r, -d / 2 + r, math.pi), (w / 2 - r, -d / 2 + r, 1.5 * math.pi)]
    for cx, cy, a0 in cs:
        for k in range(per + 1):
            a = a0 + k / per * math.pi / 2
            pts.append((cx + math.cos(a) * r, cy + math.sin(a) * r))
    return pts


def tube(name, pts, r, mat, res=6, closed=False):
    """Buis langs punten (poly-spline met afgeronde doorsnede)."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = r
    cu.bevel_resolution = res
    cu.use_fill_caps = True
    sp = cu.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    for p, q in zip(sp.points, pts):
        p.co = (q[0], q[1], q[2], 1)
    sp.use_cyclic_u = closed
    sp.use_smooth = True
    ob = bpy.data.objects.new(name, cu)
    cu.materials.append(mat)
    return link(ob)


def arc(c, r, a0, a1, plane="xz", n=12):
    """Punten op een boog (voor bochten in buizen)."""
    out = []
    for k in range(n + 1):
        a = a0 + (a1 - a0) * k / n
        u, v = math.cos(a) * r, math.sin(a) * r
        if plane == "xz":
            out.append((c[0] + u, c[1], c[2] + v))
        elif plane == "yz":
            out.append((c[0], c[1] + u, c[2] + v))
        else:
            out.append((c[0] + u, c[1] + v, c[2]))
    return out


def cyl(name, r, h, mat, loc, axis="Z", seg=48, r2=None, bevel=0.0):
    """Cilinder vanaf loc langs de as (lengte h)."""
    r2 = r if r2 is None else r2
    prof = [(0, 0), (r, 0), (r2, h), (0, h)]
    ob = lathe(name, prof, mat, seg, cap_bottom=False)
    ob.data.polygons.foreach_set("use_smooth", [False] * len(ob.data.polygons))
    if axis == "X":
        ob.rotation_euler = (0, math.pi / 2, 0)
    elif axis == "Y":
        ob.rotation_euler = (-math.pi / 2, 0, 0)
    ob.location = loc
    modifier(ob, "EDGE_SPLIT", split_angle=math.radians(40))
    if bevel:
        mb = modifier(ob, "BEVEL", width=bevel, segments=2, limit_method="ANGLE")
        ob.modifiers.move(len(ob.modifiers) - 1, 0)
    return ob


def smooth_obj(ob, angle=40):
    ob.data.polygons.foreach_set("use_smooth", [True] * len(ob.data.polygons))
    modifier(ob, "EDGE_SPLIT", split_angle=math.radians(angle))
    return ob


# ---------------------------------------------------------------------------
# Kamer: wanden met openingen, tegels als geometrie
# ---------------------------------------------------------------------------

def rect_minus(r, h):
    """Rechthoek r=(u0,v0,u1,v1) min gat h -> lijst rechthoeken."""
    u0, v0, u1, v1 = r
    a0, b0, a1, b1 = h
    if a1 <= u0 or a0 >= u1 or b1 <= v0 or b0 >= v1:
        return [r]
    out = []
    if b0 > v0:
        out.append((u0, v0, u1, b0))
    if b1 < v1:
        out.append((u0, b1, u1, v1))
    mv0, mv1 = max(v0, b0), min(v1, b1)
    if a0 > u0:
        out.append((u0, mv0, a0, mv1))
    if a1 < u1:
        out.append((a1, mv0, u1, mv1))
    return [q for q in out if q[2] - q[0] > 1e-5 and q[3] - q[1] > 1e-5]


def rects_minus(rs, holes):
    for h in holes:
        nr = []
        for r in rs:
            nr.extend(rect_minus(r, h))
        rs = nr
    return rs


class Wall:
    """Een wandvlak: oorsprong o, richting u (langs de wand), v (omhoog), normaal n (de kamer in)."""

    def __init__(self, o, u, v, n):
        self.o, self.u, self.v, self.n = Vector(o), Vector(u), Vector(v), Vector(n)

    def p(self, uu, vv, nn=0.0):
        return self.o + self.u * uu + self.v * vv + self.n * nn

    def M(self):
        """Rotatie: lokale x = u, z = v (altijd een echte rotatie, nooit een spiegeling)."""
        return Matrix((self.u, self.v.cross(self.u), self.v)).transposed()


def room_walls(W, D):
    """Wanden van een kamer W x D. Achter- en voorwand: u = x. Zijwanden: u = afstand tot de achterwand."""
    return {
        "back": Wall((0, 0, 0), (1, 0, 0), (0, 0, 1), (0, -1, 0)),
        "left": Wall((0, 0, 0), (0, -1, 0), (0, 0, 1), (1, 0, 0)),
        "right": Wall((W, 0, 0), (0, -1, 0), (0, 0, 1), (-1, 0, 0)),
        "front": Wall((0, -D, 0), (1, 0, 0), (0, 0, 1), (0, 1, 0)),
    }


def wall_solid(name, w, length, height, mat, holes=(), t=0.15, mb=None, mi=0):
    """Massieve wand achter het vlak (dikte t naar buiten), met rechthoekige gaten (u0,v0,u1,v1)."""
    own = mb is None
    mb = mb or MB()
    M = w.M()
    for (u0, v0, u1, v1) in rects_minus([(-t, 0, length + t, height)], holes):
        c = w.p((u0 + u1) / 2, (v0 + v1) / 2, -t / 2)
        mb.box(c, (u1 - u0, t, v1 - v0), mi, 0.5, M)
    if own:
        return mb.build(name, [mat])


def tiles(mb, w, region, tw, th, joint=0.002, thick=0.009, pattern="grid", holes=(), lip=0.0015, seed=1, mi=0,
          offset=(0.0, 0.0), nn=0.0):
    """Legt tegels (tw breed langs u, th hoog langs v) op wand w binnen region (u0,v0,u1,v1).
    pattern: grid, half (halfsteens), vertical (staand). Tegels die een gat of de rand raken worden
    op maat gezaagd. lip: maximale kanteling (radialen) per tegel, voor gebroken reflecties."""
    rng = random.Random(seed)
    u0, v0, u1, v1 = region
    M = w.M()
    rows = int(math.ceil((v1 - v0) / th)) + 1
    for r in range(rows):
        vb = v0 + offset[1] + r * th
        shift = (tw / 2 if (pattern == "half" and r % 2) else 0.0) + offset[0]
        cols = int(math.ceil((u1 - u0) / tw)) + 2
        for c in range(-1, cols):
            ua = u0 + shift + c * tw
            rect = (max(ua, u0) + joint / 2 if ua >= u0 else u0, max(vb, v0) + (joint / 2 if vb >= v0 else 0),
                    min(ua + tw, u1) - (joint / 2 if ua + tw <= u1 else 0), min(vb + th, v1) - (joint / 2 if vb + th <= v1 else 0))
            if rect[2] - rect[0] < 0.004 or rect[3] - rect[1] < 0.004:
                continue
            rnd = rng.random()
            tilt = rot(rng.uniform(-lip, lip), 0, rng.uniform(-lip, lip))
            for q in rects_minus([rect], [(h[0] - joint / 2, h[1] - joint / 2, h[2] + joint / 2, h[3] + joint / 2) for h in holes]):
                if q[2] - q[0] < 0.004 or q[3] - q[1] < 0.004:
                    continue
                c3 = w.p((q[0] + q[2]) / 2, (q[1] + q[3]) / 2, nn + thick / 2 + rng.uniform(0, 0.0006))
                mb.box(c3, (q[2] - q[0], thick, q[3] - q[1]), mi, rnd, M @ tilt)


def floor_tiles(mb, x0, x1, y0, y1, tw, td, joint=0.0025, thick=0.01, z=0.0, lip=0.0012, seed=3, mi=0, offset=(0.0, 0.0), holes=(),
                pattern="grid"):
    w = Wall((0, 0, z), (1, 0, 0), (0, 1, 0), (0, 0, 1))
    tiles(mb, w, (x0, y0, x1, y1), tw, td, joint, thick, pattern, holes, lip, seed, mi, offset)


def herringbone(mb, w, region, L, B, joint=0.002, thick=0.008, lip=0.0012, seed=5, mi=0):
    """Visgraat: tegels L x B onder 45 graden, zigzagrijen horizontaal. Legt tegels die de regio
    (u0,v0,u1,v1) raken; knip het object daarna bij met clip_box. Constructie: trappen van een liggende
    en een staande tegel, banden herhaald met verschuiving (L, -L) (numeriek gecontroleerd)."""
    rng = random.Random(seed)
    u0, v0, u1, v1 = region
    M = w.M()
    s2 = math.sqrt(0.5)
    R = M @ rot(0, math.pi / 4, 0)
    span = (u1 - u0) + (v1 - v0)
    N = int(span / L) + 3
    K = int(2 * span / B) + 8
    for m in range(-N, N + 1):
        for n in range(-K, K + 1):
            ox, oy = m * L + n * B, -m * L + n * B
            for (x, y, ww, hh) in ((ox, oy, L, B), (ox, oy + B, B, L)):
                ac, bc = x + ww / 2, y + hh / 2
                uu = (ac + bc) * s2 + u0
                vv = (bc - ac) * s2 + v0
                if uu < u0 - L or uu > u1 + L or vv < v0 - L or vv > v1 + L:
                    continue
                tilt = rot(rng.uniform(-lip, lip), 0, rng.uniform(-lip, lip))
                mb.box(w.p(uu, vv, thick / 2), (ww - joint, thick, hh - joint), mi, rng.random(), R @ tilt)


def clip_box(ob, a, b):
    """Knip een object bij tot de doos a-b (booleaanse doorsnede)."""
    cut = boxmm(ob.name + " knip", a, b, None)
    cut.hide_render = True
    cut.hide_viewport = True
    m = ob.modifiers.new("knip", "BOOLEAN")
    m.operation = "INTERSECT"
    m.solver = "EXACT"
    m.object = cut
    ob.modifiers.move(len(ob.modifiers) - 1, 0)
    return ob


def cutout(ob, cutter):
    m = ob.modifiers.new("uitsparing", "BOOLEAN")
    m.operation = "DIFFERENCE"
    m.solver = "EXACT"
    m.object = cutter
    cutter.hide_render = True
    cutter.hide_viewport = True
    ob.modifiers.move(len(ob.modifiers) - 1, 0)
    return ob


# ---------------------------------------------------------------------------
# Licht
# ---------------------------------------------------------------------------

def world_sky(sun_elev_deg=25, sun_rot_deg=0, strength=1.0, sun_disc=False):
    w = bpy.data.worlds.new("hemel")
    bpy.context.scene.world = w
    w.use_nodes = True
    t = w.node_tree
    t.nodes.clear()
    out = t.nodes.new("ShaderNodeOutputWorld")
    sky = t.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_disc = sun_disc
    sky.sun_elevation = math.radians(sun_elev_deg)
    sky.sun_rotation = math.radians(sun_rot_deg)
    sky.air_density = 1.0
    sky.dust_density = 1.5
    bg = t.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    t.links.new(sky.outputs["Color"], bg.inputs["Color"])
    t.links.new(bg.outputs[0], out.inputs["Surface"])
    return w


def world_studio(top="#f4f2ee", horizon="#dcd8d0", bottom="#8f8a83", strength=1.0):
    """Zachte studio-omgeving (verloop), voor de poster van de 3D-planner."""
    w = bpy.data.worlds.new("studio")
    bpy.context.scene.world = w
    w.use_nodes = True
    t = w.node_tree
    t.nodes.clear()
    out = t.nodes.new("ShaderNodeOutputWorld")
    tc = t.nodes.new("ShaderNodeTexCoord")
    sep = t.nodes.new("ShaderNodeSeparateXYZ")
    t.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    r = t.nodes.new("ShaderNodeValToRGB")
    els = r.color_ramp.elements
    els[0].position, els[0].color = 0.38, srgb(bottom)
    els[1].position, els[1].color = 0.75, srgb(top)
    e = els.new(0.5)
    e.color = srgb(horizon)
    mr = t.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = -1
    mr.inputs["From Max"].default_value = 1
    t.links.new(sep.outputs["Z"], mr.inputs["Value"])
    t.links.new(mr.outputs[0], r.inputs["Fac"])
    bg = t.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    t.links.new(r.outputs["Color"], bg.inputs["Color"])
    t.links.new(bg.outputs[0], out.inputs["Surface"])
    return w


def sun(direction_to_sun, strength=4.0, color="#fff1de", angle=0.6):
    ld = bpy.data.lights.new("zon", "SUN")
    ld.energy = strength
    ld.color = srgb(color)[:3]
    ld.angle = math.radians(angle)
    ob = link(bpy.data.objects.new("zon", ld))
    d = Vector(direction_to_sun).normalized()
    ob.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    return ob


def area(name, loc, size, normal, energy, color="#ffffff", portal=False, sy=None):
    ld = bpy.data.lights.new(name, "AREA")
    ld.shape = "RECTANGLE"
    ld.size = size
    ld.size_y = sy if sy is not None else size
    ld.energy = energy
    ld.color = srgb(color)[:3]
    if portal:
        for holder in (getattr(ld, "cycles", None), ld):
            try:
                holder.is_portal = True
                break
            except (AttributeError, TypeError):
                continue
    ob = link(bpy.data.objects.new(name, ld))
    ob.location = loc
    ob.rotation_euler = (-Vector(normal)).to_track_quat("-Z", "Y").to_euler()
    ob.rotation_euler = Vector(normal).to_track_quat("-Z", "Y").to_euler()
    return ob


def downlight(x, y, H, energy=18.0, color="#ffd9b0", r=0.04, angle=100, blend=0.7, trim="#f2f1ee", glow=6.0):
    """Inbouwspot: witte rand, licht verzonken lichtgevende schijf en een spotlamp."""
    ring = lathe(f"spot rand {x:.2f}", [(r + 0.012, 0), (r + 0.012, -0.004), (r, -0.004), (r, 0)], mat_simple("spotrand", trim, 0.4), 32,
                 loc=(x, y, H - 0.0005), cap_bottom=False)
    dm = mat_emit(f"spotglas {color}", color, glow) if energy > 0 else mat_simple("spot uit", "#dcd9d3", 0.3)
    disc = lathe(f"spot schijf {x:.2f}", [(r, 0), (0, 0)], dm, 32, loc=(x, y, H - 0.012), cap_bottom=False)
    inner = lathe(f"spot binnen {x:.2f}", [(r, 0), (r, 0.0115)], mat_simple("spotbinnen", "#d9d7d2", 0.3, 0.8), 32,
                  loc=(x, y, H - 0.012), cap_bottom=False)
    if energy <= 0:
        return None
    ld = bpy.data.lights.new("spot", "SPOT")
    ld.energy = energy
    ld.color = srgb(color)[:3]
    ld.spot_size = math.radians(angle)
    ld.spot_blend = blend
    ld.shadow_soft_size = r * 0.8
    ob = link(bpy.data.objects.new("spot", ld))
    ob.location = (x, y, H - 0.02)
    ob.rotation_euler = (0, 0, 0)
    return ob


def window(w, hole, depth=0.15, frame_mat=None, glass=None, sill_mat=None, ft=0.06, inset=0.05):
    """Raam in een gat (u0,v0,u1,v1) van wand w: kozijn, glas, vensterbank; plus portaallicht."""
    u0, v0, u1, v1 = hole
    M = w.M()
    mb = MB()
    nn = -depth + inset
    for (a, b, c, d) in ((u0, v0, u1, v0 + ft), (u0, v1 - ft, u1, v1), (u0, v0, u0 + ft, v1), (u1 - ft, v0, u1, v1)):
        mb.box(w.p((a + c) / 2, (b + d) / 2, nn), (c - a, 0.07, d - b), 0, 0.5, M)
    mb.build("kozijn", [frame_mat], bevel=0.003)
    g = MB()
    g.box(w.p((u0 + u1) / 2, (v0 + v1) / 2, nn), (u1 - u0 - 2 * ft + 0.02, 0.006, v1 - v0 - 2 * ft + 0.02), 0, 0.5, M)
    g.build("raamglas", [glass])
    if sill_mat is not None:
        s = MB()
        s.box(w.p((u0 + u1) / 2, v0 - 0.01, -depth / 2 + 0.012), (u1 - u0 + 0.04, depth + 0.024, 0.02), 0, 0.5, M)
        s.build("vensterbank", [sill_mat], bevel=0.002)
    # portaal net buiten het glas: laat Cycles de hemel gericht door het raam bemonsteren
    c = w.p((u0 + u1) / 2, (v0 + v1) / 2, -depth - 0.02)
    lob = area("portaal", c, u1 - u0, w.n, 0, portal=True, sy=v1 - v0)
    lob.rotation_euler = (-w.n).to_track_quat("Z", "Y").to_euler()
    # zorg dat de lange zijde van het portaal langs u ligt
    lob.data.size = u1 - u0
    lob.data.size_y = v1 - v0
    return lob


# ---------------------------------------------------------------------------
# Sanitair en aankleding
# ---------------------------------------------------------------------------

def toilet(name, loc, rz=0.0, mat=None, seat_mat=None, w=0.36, L=0.53, top=0.41, bottom=0.2):
    """Hangtoilet tegen de wand (achterkant op loc, de pot steekt uit in -y vóór draaiing)."""
    mat = mat or mat_ceramic()
    seat_mat = seat_mat or mat
    secs = []
    n = 13
    for i in range(n):
        t = i / (n - 1)
        z = bottom + (top - 0.04 - bottom) * t
        # onderaan smaller en korter; bovenaan de volle maat
        k = 0.62 + 0.38 * math.sin(t * math.pi / 2) ** 0.7
        a = w / 2 * (0.86 + 0.14 * k)
        b = L / 2 * k
        pts = superellipse(a, b, 3.2, 2.15, 56, cy=-b, front=-1)
        secs.append([(x, y, z) for x, y in pts])
    # bovenrand iets naar binnen afgerond
    for dz, f in ((0.025, 1.0), (0.04, 0.985)):
        z = top - 0.04 + dz
        pts = superellipse(w / 2 * f, L / 2 * f, 3.2, 2.15, 56, cy=-L / 2, front=-1)
        secs.append([(x, y + (1 - f) * 0.0, z) for x, y in pts])
    pot = loft(name, secs, mat, cap_bottom=True, cap_top=True)
    modifier(pot, "SUBSURF", levels=2, render_levels=2)
    # zitting en deksel: dun afgerond blad, iets kleiner dan de pot
    pts = superellipse(w / 2 * 0.985, L / 2 * 0.96, 3.0, 2.2, 56, cy=-L / 2 * 0.96 - 0.012, front=-1)
    sec = []
    for z, f in ((top + 0.004, 0.97), (top + 0.012, 1.0), (top + 0.03, 1.0), (top + 0.038, 0.97)):
        sec.append([(x * f, (y + L * 0.48) * f - L * 0.48, z) for x, y in pts])
    seat = loft(name + " zitting", sec, seat_mat, True, True)
    modifier(seat, "SUBSURF", levels=2, render_levels=2)
    # scharnieren
    hinge = []
    for sx in (-1, 1):
        hinge.append(cyl(name + " scharnier", 0.011, 0.03, mat_metal("chroom"), (sx * 0.08 - 0.015, -0.04, top + 0.018), "X", 24))
    parts = [pot, seat] + hinge
    root = bpy.data.objects.new(name + " groep", None)
    link(root)
    for p in parts:
        p.parent = root
    root.location = loc
    root.rotation_euler = (0, 0, rz)
    return root


def group(name, loc=(0, 0, 0), rz=0.0):
    e = bpy.data.objects.new(name, None)
    link(e)
    e.location = loc
    e.rotation_euler = (0, 0, rz)
    return e


def parent_all(par, obs):
    for o in obs:
        o.parent = par
    return par


def flush_plate(name, w, u, v, metal="zwart", pw=0.245, ph=0.165):
    """Bedieningsplaat (twee toetsen) op wand w."""
    M = w.M()
    m = mat_metal(metal)
    a = box(name, w.p(u, v, 0.004), (pw, 0.008, ph), m, bevel=0.002, M=M)
    b1 = box(name + " toets", w.p(u - pw / 4 + 0.003, v, 0.0095), (pw / 2 - 0.016, 0.004, ph - 0.03), m, bevel=0.0015, M=M)
    b2 = box(name + " toets", w.p(u + pw / 4 - 0.003, v, 0.0095), (pw / 2 - 0.016, 0.004, ph - 0.03), m, bevel=0.0015, M=M)
    return [a, b1, b2]


def wall_spout(name, w, u, v, length=0.17, metal="zwart", lever=True):
    """Inbouw-wandkraan: rozet, uitloop en een hendel op een tweede rozet."""
    m = mat_metal(metal)
    M = w.M()
    obs = []
    ros = cyl(name + " rozet", 0.03, 0.008, m, w.p(u, v, 0), "Z", 48, bevel=0.002)
    ros.rotation_euler = (w.n).to_track_quat("Z", "Y").to_euler()
    obs.append(ros)
    sp = cyl(name + " uitloop", 0.011, length, m, w.p(u, v, 0.004), "Z", 32, bevel=0.002)
    sp.rotation_euler = (w.n).to_track_quat("Z", "Y").to_euler()
    obs.append(sp)
    tip = cyl(name + " straal", 0.0075, 0.002, mat_simple("perlator", "#2a2a2a", 0.6), w.p(u, v - 0.0115, length - 0.015), "Z", 24)
    tip.rotation_euler = (0, 0, 0)
    tip.location = w.p(u, v - 0.012, length - 0.01)
    obs.append(tip)
    if lever:
        r2 = cyl(name + " rozet2", 0.026, 0.008, m, w.p(u + 0.16, v, 0), "Z", 48, bevel=0.002)
        r2.rotation_euler = (w.n).to_track_quat("Z", "Y").to_euler()
        h = cyl(name + " hendel", 0.0065, 0.07, m, w.p(u + 0.16, v, 0.012), "Z", 24, bevel=0.0015)
        h.rotation_euler = (w.n).to_track_quat("Z", "Y").to_euler()
        k = cyl(name + " knop", 0.012, 0.03, m, w.p(u + 0.16, v, 0.004), "Z", 32, bevel=0.002)
        k.rotation_euler = (w.n).to_track_quat("Z", "Y").to_euler()
        obs += [r2, k]
        h.rotation_euler = (w.n).to_track_quat("Z", "Y").to_euler()
        h.location = w.p(u + 0.16, v, 0.03)
        hb = tube(name + " hendelstaaf", [w.p(u + 0.16, v, 0.026), w.p(u + 0.16, v - 0.075, 0.032)], 0.005, m)
        obs.append(hb)
        bpy.data.objects.remove(h)
    return obs


def basin_mixer(name, loc, rz=0.0, h=0.3, reach=0.15, metal="zwart"):
    """Hoge wastafelkraan (opbouw) voor een opzetkom."""
    m = mat_metal(metal)
    x, y, z = loc
    obs = [cyl(name + " voet", 0.024, 0.015, m, (0, 0, 0), "Z", 48, bevel=0.002),
           cyl(name + " kolom", 0.016, h, m, (0, 0, 0), "Z", 48)]
    pts = [(0, 0, h)] + arc((0, -0.05, h), 0.05, 0, math.pi / 2, "yz", 10)[1:] + [(0, -reach, h + 0.05)]
    pts = [(0, 0, h - 0.02), (0, 0, h)] + [(0, -0.05 + 0.05 * math.cos(a), h + 0.05 * math.sin(a)) for a in np.linspace(0, math.pi / 2, 10)[1:]] + [(0, -reach, h + 0.05)]
    obs.append(tube(name + " uitloop", pts, 0.0105, m))
    obs.append(cyl(name + " hendel", 0.006, 0.07, m, (0.016, 0, h * 0.72), "X", 24))
    g = group(name, loc, rz)
    return parent_all(g, obs)


def rain_shower(name, w, u, H, arm_z=2.15, reach=0.38, head_r=0.15, metal="zwart", mix_z=1.05, bar=True, hand=True, mix_w=0.3):
    """Regendouche op een wandarm met thermostaat-opbouwkraan en handdouche."""
    m = mat_metal(metal)
    obs = []
    if bar:
        # opbouwset: verticale stang van de mengkraan naar de arm
        obs.append(tube(name + " stang", [w.p(u, mix_z, 0.045), w.p(u, arm_z, 0.045)], 0.011, m))
        obs.append(rbox(name + " thermostaat", w.p(u, mix_z, 0.045), (mix_w, 0.05, 0.05), 0.022, m, 4, M=w.M()))
        for s in (-1, 1):
            k = cyl(name + " greep", 0.026, 0.035, m, w.p(u + s * (mix_w / 2), mix_z, 0.045), "X", 48, bevel=0.003)
            k.location = w.p(u + s * (mix_w / 2) - (0.035 if s > 0 else 0) * 0 , mix_z, 0.045)
            k.rotation_euler = (w.u * s).to_track_quat("Z", "Y").to_euler()
            obs.append(k)
        arm = [w.p(u, arm_z, 0.045), w.p(u, arm_z + 0.02, 0.045 + 0.02), w.p(u, arm_z + 0.03, reach)]
        arm = [w.p(u, arm_z - 0.02, 0.045)] + [w.p(u, arm_z + 0.03 - 0.03 * math.cos(a), 0.045 + 0.03 * math.sin(a)) for a in np.linspace(0, math.pi / 2, 8)[1:]] + [w.p(u, arm_z + 0.03, reach)]
        obs.append(tube(name + " arm", arm, 0.011, m))
    else:
        obs.append(tube(name + " arm", [w.p(u, arm_z, 0), w.p(u, arm_z, reach)], 0.011, m))
    hz = arm_z + (0.03 if bar else 0)
    head = lathe(name + " kop", [(0, -0.012), (head_r - 0.006, -0.012), (head_r, -0.008), (head_r, -0.002), (head_r - 0.01, 0.004), (0.02, 0.008), (0, 0.008)],
                 m, 96, loc=w.p(u, hz - 0.012, reach))
    obs.append(head)
    face = lathe(name + " sproeivlak", [(0, 0), (head_r - 0.008, 0)], mat_simple("sproeivlak", "#2b2b2b", 0.5), 96, loc=w.p(u, hz - 0.0245, reach), cap_bottom=False)
    face.rotation_euler = (math.pi, 0, 0)
    obs.append(face)
    if hand:
        hu = u + 0.25
        obs.append(tube(name + " houder", [w.p(hu, 1.25, 0), w.p(hu, 1.25, 0.05)], 0.008, m))
        hs = tube(name + " handdouche", [w.p(hu, 1.12, 0.06), w.p(hu, 1.33, 0.06)], 0.014, m)
        obs.append(hs)
        obs.append(lathe(name + " handkop", [(0, 0), (0.028, 0), (0.03, 0.03), (0, 0.032)], m, 48, loc=w.p(hu, 1.33, 0.06)))
        hose = [w.p(hu, 1.12, 0.06)] + [w.p(hu - 0.04 + 0.08 * math.cos(a) * 0.5 + 0.04 * (1 - math.cos(a)), 1.12 - 0.5 * math.sin(a * 0.9), 0.06 + 0.06 * math.sin(a)) for a in np.linspace(0, math.pi, 24)] + [w.p(u - 0.03, mix_z - 0.025, 0.045)]
        hose = [w.p(hu, 1.12, 0.06), w.p(hu, 1.0, 0.065), w.p(hu - 0.02, 0.8, 0.09), w.p(hu - 0.08, 0.68, 0.11), w.p(hu - 0.15, 0.7, 0.1),
                w.p(hu - 0.2, 0.8, 0.08), w.p(u - 0.1, mix_z - 0.12, 0.065), w.p(u - 0.11, mix_z - 0.03, 0.05)]
        obs.append(smooth_tube(name + " slang", hose, 0.007, m))
    return obs


def smooth_tube(name, pts, r, mat, res=4):
    """Buis langs een vloeiende (NURBS) curve door de punten."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = r
    cu.bevel_resolution = res
    cu.use_fill_caps = True
    sp = cu.splines.new("NURBS")
    sp.points.add(len(pts) - 1)
    for p, q in zip(sp.points, pts):
        p.co = (q[0], q[1], q[2], 1)
    sp.order_u = 4
    sp.use_endpoint_u = True
    sp.resolution_u = 16
    ob = bpy.data.objects.new(name, cu)
    cu.materials.append(mat)
    return link(ob)


def glass_panel(name, w, u, length, h, glass_t=0.008, metal="zwart", z0=0.0, profile=True):
    """Glazen douchewand haaks op wand w (op positie u), steekt length de kamer in."""
    M = w.M()
    obs = [box(name, w.p(u, z0 + 0.01 + h / 2, length / 2), (glass_t, length, h), mat_glass_thin("douchglas"), bevel=0.0015, M=M)]
    if profile:
        obs.append(box(name + " profiel", w.p(u, z0 + 0.01 + h / 2, 0.012), (0.024, 0.024, h), mat_metal(metal), bevel=0.002, M=M))
    return obs


def stabilizer(name, a, b, metal="zwart"):
    m = mat_metal(metal)
    return [tube(name, [a, b], 0.0085, m),
            cyl(name + " voet", 0.016, 0.012, m, b, "Z", 32)]


def drain(name, x0, x1, y, z=0.0, metal="zwart"):
    m = mat_metal(metal)
    mb = MB()
    mb.box(((x0 + x1) / 2, y, z + 0.0005), (x1 - x0, 0.07, 0.003), 0, 0.5)
    ob = mb.build(name, [m], bevel=0.001)
    slots = MB()
    for k in range(int((x1 - x0) / 0.012)):
        xx = x0 + 0.01 + k * 0.012
        if xx > x1 - 0.01:
            break
        slots.box((xx, y, z + 0.0021), (0.006, 0.05, 0.0006), 0, 0.5)
    slots.build(name + " sleuven", [mat_simple("afvoer donker", "#0b0b0b", 0.6)])
    return ob


def towel_rail(name, w, u, z0=0.45, width=0.5, height=1.2, bars=9, metal="zwart"):
    m = mat_metal(metal)
    obs = []
    for s in (-1, 1):
        obs.append(tube(name + " stijl", [w.p(u + s * width / 2, z0, 0.06), w.p(u + s * width / 2, z0 + height, 0.06)], 0.014, m))
        for zz in (z0 + 0.08, z0 + height - 0.08):
            obs.append(tube(name + " beugel", [w.p(u + s * width / 2, zz, 0), w.p(u + s * width / 2, zz, 0.06)], 0.009, m))
    for i in range(bars):
        zz = z0 + 0.06 + i * (height - 0.12) / (bars - 1)
        obs.append(tube(name + " sport", [w.p(u - width / 2, zz, 0.06), w.p(u + width / 2, zz, 0.06)], 0.0095, m))
    return obs


def draped_towel(name, mat, bar_c, along, width, h_front, h_back, bar_r=0.012, thick=0.006, seed=1, out_dir=None):
    """Handdoek over een stang: bar_c = middelpunt van de stang, along = richting van de stang (eenheid),
    out_dir = richting waar de voorkant hangt (loodrecht op de stang, horizontaal)."""
    rng = random.Random(seed)
    A = Vector(along).normalized()
    O = Vector(out_dir).normalized()
    Z = Vector((0, 0, 1))
    C = Vector(bar_c)
    nu, nv = 18, 46
    R = bar_r + thick / 2
    # pad (in het vlak O-Z): achterkant naar beneden, boog over de stang, voorkant naar beneden
    path = []
    Lb, Lf = h_back, h_front
    for k in range(nv):
        t = k / (nv - 1)
        s = t * (Lb + math.pi * R + Lf)
        if s < Lb:
            path.append((-R, -(Lb - s)))
        elif s < Lb + math.pi * R:
            a = math.pi - (s - Lb) / R
            path.append((R * math.cos(a), R * math.sin(a)))
        else:
            path.append((R, -(s - Lb - math.pi * R)))
    verts = []
    ph = [rng.uniform(0, 6.28) for _ in range(4)]
    for k, (po, pz) in enumerate(path):
        hang = max(0.0, -pz)
        for i in range(nu):
            s = i / (nu - 1) - 0.5
            # plooien die naar onder toenemen; onderkant iets ingesnoerd
            wav = 0.012 * hang * (math.sin(s * 9.5 + ph[0]) * 0.6 + math.sin(s * 21 + ph[1]) * 0.25)
            pinch = 1 - 0.05 * min(1, hang / 0.5) * (1 - abs(s) * 2) ** 2
            off = po + (abs(wav) if po > 0 else -abs(wav) * 0.3)
            p = C + A * (s * width * pinch) + O * off + Z * pz
            verts.append(p)
    faces = []
    for k in range(nv - 1):
        for i in range(nu - 1):
            a = k * nu + i
            faces.append((a, a + 1, a + nu + 1, a + nu))
    ob = mesh_object(name, verts, faces, mat, True)
    modifier(ob, "SOLIDIFY", thickness=thick, offset=0.0)
    modifier(ob, "SUBSURF", levels=1, render_levels=2)
    uvl = ob.data.uv_layers.new(name="UVMap")
    return ob


def towel_stack(name, mats, c, w, d, h, rz=0.0):
    """Gevouwen handdoeken op elkaar (zachte afgeronde blokken met lichte onregelmatigheid)."""
    obs = []
    z = c[2]
    rng = random.Random(len(name))
    for i, m in enumerate(mats):
        hh = h * rng.uniform(0.9, 1.1)
        ob = rbox(f"{name} {i}", (rng.uniform(-0.006, 0.006), rng.uniform(-0.006, 0.006), hh / 2), (w, d, hh), hh * 0.42, m, 5,
                  M=rot(0, 0, rng.uniform(-0.04, 0.04)))
        ob.location.z += z - c[2]
        modifier(ob, "SUBSURF", levels=1, render_levels=1)
        obs.append(ob)
        z += hh * 0.96
    g = group(name, (c[0], c[1], c[2]), rz)
    return parent_all(g, obs)


def sansevieria(name, loc, h=0.75, n=11, seed=4, pot_r=0.13, pot_h=0.3, pot_mat=None, leaf_mat=None):
    rng = random.Random(seed)
    leaf_mat = leaf_mat or mat_leaf()
    pot_mat = pot_mat or mat_simple("pot", "#2f2f30", 0.7)
    obs = []
    obs.append(lathe(name + " pot", [(pot_r * 0.78, 0), (pot_r * 0.8, 0.004), (pot_r, pot_h - 0.01), (pot_r, pot_h), (pot_r - 0.008, pot_h),
                                     (pot_r * 0.92 - 0.008, 0.02), (0, 0.02)], pot_mat, 64))
    obs.append(lathe(name + " aarde", [(0, pot_h - 0.03), (pot_r - 0.01, pot_h - 0.03)], mat_simple("aarde", "#2a2119", 0.95), 48, cap_bottom=False))
    for k in range(n):
        ang = rng.uniform(0, 2 * math.pi)
        rr = rng.uniform(0, pot_r * 0.55)
        L = h * rng.uniform(0.6, 1.0)
        wid = rng.uniform(0.045, 0.065)
        lean = rng.uniform(0.04, 0.22)
        twist = rng.uniform(-0.9, 0.9)
        face_dir = ang + rng.uniform(-0.6, 0.6)
        base = Vector((math.cos(ang) * rr, math.sin(ang) * rr, pot_h - 0.04))
        out = Vector((math.cos(ang), math.sin(ang), 0))
        verts, faces, uvs = [], [], []
        nv, nu = 16, 5
        for j in range(nv):
            t = j / (nv - 1)
            ww = wid * (math.sin(min(1, t * 1.25) * math.pi * 0.5) ** 0.3) * (1 - t ** 3) + 0.002
            if t < 0.06:
                ww *= 0.55 + t * 7
            c = base + Vector((0, 0, L * t)) + out * (lean * L * t * t)
            tw = face_dir + twist * t
            side = Vector((math.cos(tw), math.sin(tw), 0))
            nrm = Vector((-math.sin(tw), math.cos(tw), 0))
            for i in range(nu):
                s = i / (nu - 1) - 0.5
                # blad licht gootvormig
                p = c + side * (s * ww) + nrm * (0.012 * (1 - (2 * s) ** 2) * (1 - t))
                verts.append(p)
        for j in range(nv - 1):
            for i in range(nu - 1):
                a = j * nu + i
                faces.append((a, a + 1, a + nu + 1, a + nu))
        ob = mesh_object(f"{name} blad {k}", verts, faces, leaf_mat, True)
        uvl = ob.data.uv_layers.new(name="UVMap")
        for poly in ob.data.polygons:
            for li in poly.loop_indices:
                vi = ob.data.loops[li].vertex_index
                uvl.data[li].uv = ((vi % nu) / (nu - 1), (vi // nu) / (nv - 1) * L * 3)
        modifier(ob, "SOLIDIFY", thickness=0.003, offset=0)
        modifier(ob, "SUBSURF", levels=1, render_levels=2)
        obs.append(ob)
    g = group(name, loc)
    return parent_all(g, obs)


def branches(name, loc, n=4, h=0.7, seed=3, leaf_hex="#7d8f78", stem_hex="#5a4a3a", vase_h=0.26, vase_r=0.075, vase_mat=None, spread=0.3):
    """Vaas met takken met kleine ronde blaadjes (eucalyptus-achtig)."""
    rng = random.Random(seed)
    obs = []
    vase_mat = vase_mat or mat_simple("vaas", "#d9cfc1", 0.8)
    obs.append(lathe(name + " vaas", [(vase_r * 0.6, 0), (vase_r * 0.62, 0.003), (vase_r, vase_h * 0.4), (vase_r * 0.85, vase_h * 0.8), (vase_r * 0.38, vase_h * 0.97),
                                      (vase_r * 0.4, vase_h), (vase_r * 0.33, vase_h), (vase_r * 0.3, vase_h * 0.9), (0, vase_h * 0.9)], vase_mat, 64))
    stem = mat_simple("tak", stem_hex, 0.7)
    leaf = bpy.data.materials.new("blaadje")
    leaf.use_nodes = True
    b = leaf.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = srgb(leaf_hex)
    b.inputs["Roughness"].default_value = 0.55
    b.inputs["Subsurface Weight"].default_value = 0.1
    lv, lf = [], []
    for k in range(n):
        ang = rng.uniform(0, 2 * math.pi)
        tilt = rng.uniform(0.15, spread)
        pts = []
        p = Vector((0, 0, vase_h * 0.5))
        d = Vector((math.cos(ang) * tilt, math.sin(ang) * tilt, 1)).normalized()
        L = h * rng.uniform(0.7, 1.0)
        for j in range(12):
            pts.append(p.copy())
            d = (d + Vector((rng.uniform(-0.12, 0.12), rng.uniform(-0.12, 0.12), -0.02 * j / 12))).normalized()
            p = p + d * (L / 11)
        obs.append(smooth_tube(f"{name} tak {k}", pts, 0.0025, stem, 2))
        for j in range(3, 12):
            for side in (-1, 1):
                c = pts[j] if j < len(pts) else pts[-1]
                q = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-0.3, 0.6))).normalized()
                cc = c + q * 0.02
                r = rng.uniform(0.012, 0.02) * (1.15 - j / 14) * (0.6 + h * 0.8)
                nrm = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1))).normalized()
                ax1 = nrm.orthogonal().normalized()
                ax2 = nrm.cross(ax1)
                base = len(lv)
                lv.append(cc)
                for s in range(10):
                    a = 2 * math.pi * s / 10
                    lv.append(cc + ax1 * math.cos(a) * r + ax2 * math.sin(a) * r * 0.9 + nrm * (0.002 * math.cos(a) ** 2))
                for s in range(10):
                    lf.append((base, base + 1 + s, base + 1 + (s + 1) % 10))
    lo = mesh_object(name + " blaadjes", lv, lf, leaf, True)
    modifier(lo, "SOLIDIFY", thickness=0.0008, offset=0)
    obs.append(lo)
    g = group(name, loc)
    return parent_all(g, obs)


def soap_pump(name, loc, h=0.17, r=0.03, mat=None, pump_mat=None):
    mat = mat or mat_simple("pompfles", "#ece6dc", 0.4)
    pump_mat = pump_mat or mat_metal("zwart")
    obs = [lathe(name, [(r * 0.95, 0), (r, 0.006), (r, h * 0.78), (r * 0.6, h * 0.86), (r * 0.36, h * 0.88), (0, h * 0.88)], mat, 48),
           cyl(name + " kop", r * 0.32, h * 0.12, pump_mat, (0, 0, h * 0.88), "Z", 32),
           tube(name + " tuit", [(0, 0, h * 0.97), (0, -0.035, h * 0.97), (0, -0.04, h * 0.955)], 0.0045, pump_mat)]
    g = group(name, loc)
    return parent_all(g, obs)


def tumbler(name, loc, r=0.035, h=0.1, mat=None, brushes=("#7fa6c2", "#e8e6e0")):
    mat = mat or mat_simple("beker", "#2b2b2b", 0.6)
    obs = [lathe(name, [(r * 0.9, 0), (r, h), (r - 0.003, h), (r * 0.9 - 0.003, 0.004), (0, 0.004)], mat, 48)]
    for i, c in enumerate(brushes):
        a = 0.6 + i * 2.3
        p0 = (math.cos(a) * 0.01, math.sin(a) * 0.01, 0.01)
        p1 = (math.cos(a) * 0.03, math.sin(a) * 0.03, h + 0.085)
        obs.append(tube(f"{name} borstel {i}", [p0, p1], 0.005, mat_simple(f"borstel {c}", c, 0.35)))
    g = group(name, loc)
    return parent_all(g, obs)


def roll_holder(name, w, u, v, metal="zwart"):
    m = mat_metal(metal)
    obs = [cyl(name + " rozet", 0.022, 0.01, m, w.p(u, v, 0), "Z", 32, bevel=0.002),
           tube(name + " arm", [w.p(u, v, 0.005), w.p(u, v, 0.03), w.p(u + 0.13, v, 0.03)], 0.006, m)]
    obs[0].rotation_euler = w.n.to_track_quat("Z", "Y").to_euler()
    rol = cyl(name + " rol", 0.055, 0.1, mat_simple("papier", "#f3f1ec", 0.95), w.p(u + 0.02, v - 0.0, 0.07), "Z", 48, bevel=0.004)
    rol.rotation_euler = w.u.to_track_quat("Z", "Y").to_euler()
    obs.append(rol)
    return obs


def mirror_rect(name, w, u, v, mw, mh, frame="zwart", frame_w=0.008, gap=0.02):
    M = w.M()
    obs = [box(name + " drager", w.p(u, v, gap / 2), (mw - 0.02, gap, mh - 0.02), mat_simple("spiegeldrager", "#1a1a1a", 0.7), M=M),
           box(name, w.p(u, v, gap + 0.002), (mw - 0.004, 0.004, mh - 0.004), mat_mirror(), M=M)]
    if frame:
        m = mat_metal(frame)
        for (a, b, c, d) in ((-mw / 2, -mh / 2, mw / 2, -mh / 2 + frame_w), (-mw / 2, mh / 2 - frame_w, mw / 2, mh / 2),
                             (-mw / 2, -mh / 2, -mw / 2 + frame_w, mh / 2), (mw / 2 - frame_w, -mh / 2, mw / 2, mh / 2)):
            obs.append(box(name + " lijst", w.p(u + (a + c) / 2, v + (b + d) / 2, gap / 2 + 0.004), (c - a, gap + 0.008, d - b), m, bevel=0.001, M=M))
    return obs


def mirror_round(name, w, u, v, r, frame="zwart", frame_r=0.008, gap=0.025, led=None):
    obs = []
    q = w.n.to_track_quat("Z", "Y").to_euler()
    d = lathe(name, [(0, 0), (r - 0.002, 0)], mat_mirror(), 128, cap_bottom=False)
    d.location = w.p(u, v, gap)
    d.rotation_euler = q
    obs.append(d)
    back = lathe(name + " drager", [(0, 0), (r * 0.9, 0), (r * 0.9, gap - 0.002)], mat_simple("spiegeldrager", "#1a1a1a", 0.7), 64, cap_bottom=False)
    back.location = w.p(u, v, 0)
    back.rotation_euler = q
    obs.append(back)
    if frame:
        prof = [(r - 0.001, gap + 0.004), (r + frame_r * 2 - 0.001, gap + 0.004), (r + frame_r * 2, gap - 0.004), (r + frame_r * 2, 0.004), (r, 0.004), (r, gap + 0.004)]
        f = lathe(name + " lijst", prof, mat_metal(frame), 128, cap_bottom=False)
        f.location = w.p(u, v, 0)
        f.rotation_euler = q
        smooth_obj(f, 50)
        obs.append(f)
    if led:
        ring = lathe(name + " led", [(r * 0.9 + 0.004, gap * 0.4), (r * 0.9 + 0.004, gap * 0.8)], mat_emit("led ring", led, 6.0), 96, cap_bottom=False)
        ring.location = w.p(u, v, 0)
        ring.rotation_euler = q
        obs.append(ring)
    return obs


def vanity_integrated(name, loc, rz, w, d, top, front_mat, top_mat, bt=0.03, kh=0.4, drawers=1, basin_w=0.4, basin_d=0.24,
                      basin_depth=0.12, basin_y=None, handle=None, groove=None):
    """Zwevend meubel tegen een wand met een solid-surface blad met geïntegreerde wastafel. Lokaal: de wand ligt
    in y = 0, het meubel steekt uit naar -y; loc/rz plaatsen het in de kamer."""
    obs = []
    z0 = top - bt - kh
    obs.append(rbox(name + " kast", (0, -(d - 0.02) / 2, z0 + kh / 2), (w - 0.004, d - 0.02, kh), 0.003, front_mat, 2))
    gap = 0.004
    fh = (kh - (drawers + 1) * gap) / drawers
    for i in range(drawers):
        fz = z0 + gap + fh / 2 + i * (fh + gap)
        if groove is not None:
            obs.append(rbox(f"{name} front {i}", (0, -d + 0.0095, fz - 0.011), (w - 2 * gap, 0.019, fh - 0.022), 0.002, front_mat, 2))
            obs.append(box(f"{name} sleuf {i}", (0, -d + 0.016, fz + fh / 2 - 0.011), (w - 2 * gap, 0.012, 0.022), groove))
        else:
            obs.append(rbox(f"{name} front {i}", (0, -d + 0.0095, fz), (w - 2 * gap, 0.019, fh), 0.002, front_mat, 2))
        if handle is not None:
            obs.append(tube(f"{name} greep {i}", [(-0.15, -d - 0.025, fz + fh * 0.3), (0.15, -d - 0.025, fz + fh * 0.3)], 0.006, handle))
            for sx in (-0.13, 0.13):
                obs.append(tube(f"{name} greepvoet", [(sx, -d, fz + fh * 0.3), (sx, -d - 0.025, fz + fh * 0.3)], 0.005, handle))
    blad = rbox(name + " blad", (0, -d / 2, top - bt / 2), (w, d, bt), 0.004, top_mat, 3)
    obs.append(blad)
    by = basin_y if basin_y is not None else -d / 2 - 0.01
    rr = rounded_rect(basin_w, basin_d, 0.045, 8)
    cut = loft(name + " uitsparing", [[(x, by + y, top - 0.05) for x, y in rr], [(x, by + y, top + 0.05) for x, y in rr]], None, True, True, smooth=False)
    cutout(blad, cut)
    obs.append(cut)
    secs = []
    for k in range(11):
        t = k / 10
        z = top - 0.001 - t * basin_depth
        sh = t ** 2.2
        pts = rounded_rect(basin_w - sh * basin_w * 0.24, basin_d - sh * basin_d * 0.33, 0.045 - sh * 0.012, 8)
        secs.append([(x, by + y, z) for x, y in pts])
    secs.reverse()
    kom = loft(name + " kom", secs, top_mat, cap_bottom=True, cap_top=False)
    modifier(kom, "SOLIDIFY", thickness=0.006, offset=0.0)
    obs.append(kom)
    obs.append(lathe(name + " plug", [(0.018, 0), (0.019, 0.002), (0, 0.0025)], mat_metal("chroom"), 32, loc=(0, by + 0.03, top - basin_depth - 0.001)))
    g = group(name, loc, rz)
    return parent_all(g, obs)


def stool(name, loc, mat, h=0.45, r=0.16):
    """Rond krukje: zitting en drie schuin staande poten."""
    obs = [lathe(name + " zitting", [(0, 0), (r - 0.006, 0), (r, 0.006), (r, 0.026), (r - 0.006, 0.032), (0, 0.032)], mat, 64, loc=(0, 0, h - 0.032))]
    smooth_obj(obs[0], 50)
    for k in range(3):
        a = 2 * math.pi * k / 3 + 0.3
        top_ = (math.cos(a) * r * 0.55, math.sin(a) * r * 0.55, h - 0.032)
        bot = (math.cos(a) * r * 0.95, math.sin(a) * r * 0.95, 0.0)
        obs.append(tube(f"{name} poot {k}", [bot, top_], 0.014, mat, 4))
    ring = tube(name + " ring", [(math.cos(2 * math.pi * k / 24) * r * 0.78, math.sin(2 * math.pi * k / 24) * r * 0.78, 0.16) for k in range(24)], 0.006, mat, 3, closed=True)
    obs.append(ring)
    g = group(name, loc)
    return parent_all(g, obs)


def bath_mat(name, c, w, d, mat, rz=0.0, t=0.012):
    ob = rbox(name, (0, 0, t / 2), (w, d, t), t * 0.48, mat, 3)
    modifier(ob, "SUBSURF", levels=1, render_levels=2)
    g = group(name + " groep", c, rz)
    ob.parent = g
    return g


def vent_valve(name, x, y, H, r=0.06):
    return lathe(name, [(r + 0.012, 0), (r + 0.01, -0.006), (r * 0.8, -0.012), (0, -0.016)], mat_simple("ventiel", "#f1f0ec", 0.35), 64,
                 loc=(x, y, H), cap_bottom=False)


# ---------------------------------------------------------------------------
# Extra voor industrieel, klassiek en landelijk: cementtegel, marmer, bad, staande badkraan, kruisgrepen,
# wandlampje, boogspiegel, staand meubel
# ---------------------------------------------------------------------------

def mat_cement(name, ink="#56675e", base="#ebe5d8", tile=0.2, rough=0.5):
    """Cementtegel met een geometrisch motief (ruit in het midden, kwartcirkels in de hoeken, diagonalen en
    een randlijn). Het motief volgt de tegelmaat vanaf de oorsprong; leg de tegels dus op een veelvoud van tile."""
    def mk():
        nt = NT(name)
        vec = nt.coord("Object")
        sep = nt.n("ShaderNodeSeparateXYZ")
        nt.l(vec.node, vec.name, sep, 0)
        h = tile / 2

        def local(o):
            m = nt.math("FLOORED_MODULO", o, tile)
            return nt.math("ABSOLUTE", nt.math("SUBTRACT", m, h))
        ax, ay = local(sep.outputs["X"]), local(sep.outputs["Y"])
        s = tile / 0.2
        ink_f = []
        # ruit in het midden
        ink_f.append(nt.math("LESS_THAN", nt.math("ADD", ax, ay), 0.042 * s))
        # kwartcirkels (ring) in de hoeken
        cx, cy = nt.math("SUBTRACT", h, ax), nt.math("SUBTRACT", h, ay)
        dc = nt.math("SQRT", nt.math("ADD", nt.math("MULTIPLY", cx, cx), nt.math("MULTIPLY", cy, cy)))
        ink_f.append(nt.math("MULTIPLY", nt.math("GREATER_THAN", dc, 0.036 * s), nt.math("LESS_THAN", dc, 0.05 * s)))
        ink_f.append(nt.math("LESS_THAN", dc, 0.018 * s))
        # diagonale bladen
        diag = nt.math("ABSOLUTE", nt.math("SUBTRACT", ax, ay))
        sm = nt.math("ADD", ax, ay)
        leaf = nt.math("LESS_THAN", diag, nt.math("MULTIPLY", nt.math("SUBTRACT", 0.11 * s, nt.math("ABSOLUTE", nt.math("SUBTRACT", sm, 0.085 * s))), 0.28))
        ink_f.append(nt.math("MULTIPLY", leaf, nt.math("MULTIPLY", nt.math("GREATER_THAN", sm, 0.055 * s), nt.math("LESS_THAN", sm, 0.13 * s))))
        # randlijn
        mx = nt.math("MAXIMUM", ax, ay)
        ink_f.append(nt.math("MULTIPLY", nt.math("GREATER_THAN", mx, 0.083 * s), nt.math("LESS_THAN", mx, 0.089 * s)))
        f = ink_f[0]
        for g in ink_f[1:]:
            f = nt.math("MAXIMUM", f, g)
        # verweerd: inkt niet overal even dekkend
        wear = nt.noise(14.0, 5, 0.6, vec)
        f = nt.math("MULTIPLY", f, nt.maprange(wear, 0.25, 0.75, 0.82, 1.0))
        cb = srgb(base)
        cloud = nt.noise(3.0, 5, 0.6, vec, dist=0.2)
        bcol = nt.ramp(cloud, [(0.3, tuple(c * 0.95 for c in cb[:3]) + (1,)), (0.7, tuple(min(1, c * 1.02) for c in cb[:3]) + (1,))])
        r = nt.attr("rnd")
        tint = nt.ramp(r, [(0, (0.96, 0.96, 0.95, 1)), (1, (1.02, 1.02, 1.01, 1))])
        col = nt.mix(f, bcol, srgb(ink))
        col = nt.mix(1.0, col, tint, "MULTIPLY")
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        rn = nt.noise(7.0, 3, 0.5, vec)
        nt.inp(nt.bsdf.inputs["Roughness"], nt.maprange(rn, 0.3, 0.7, rough * 0.7, rough * 1.2))
        nt.set(Coat_Weight=0.2, Coat_Roughness=0.25)
        hh = nt.noise(70.0, 3, 0.6, vec)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(hh, 0.08, 0.0006))
        return nt.m
    return cached(("cement", name), mk)


def mat_marble(name, hexs="#f0eee9", vein="#8e8f8d", rough=0.12, scale=1.4):
    """Gepolijste marmerlook: zachte wolken en fijne grillige aders; per tegel een eigen stuk van het patroon."""
    def mk():
        nt = NT(name)
        base = srgb(hexs)
        vec = nt.coord("Object")
        r = nt.attr("rnd")
        off = nt.n("ShaderNodeCombineXYZ")
        nt.l(nt.math("MULTIPLY", r, 23.0), 0, off, "X")
        nt.l(nt.math("MULTIPLY", r, 57.0), 0, off, "Y")
        add = nt.n("ShaderNodeVectorMath", operation="ADD")
        nt.l(vec.node, vec.name, add, 0)
        nt.l(off, 0, add, 1)
        v2 = add.outputs[0]
        cloud = nt.noise(scale * 1.5, 6, 0.6, v2, dist=0.3)
        col = nt.ramp(cloud, [(0.25, tuple(c * 0.93 for c in base[:3]) + (1,)), (0.75, base)])
        wv = nt.n("ShaderNodeTexWave", wave_type="BANDS")
        wv.bands_direction = "DIAGONAL"
        wv.inputs["Scale"].default_value = scale
        wv.inputs["Distortion"].default_value = 14.0
        wv.inputs["Detail"].default_value = 8.0
        wv.inputs["Detail Scale"].default_value = 1.6
        wv.inputs["Detail Roughness"].default_value = 0.62
        nt.l(add, 0, wv, "Vector")
        v = nt.maprange(wv.outputs["Fac"], 0.0, 0.035, 0.75, 0.0)
        wv2 = nt.n("ShaderNodeTexWave", wave_type="BANDS")
        wv2.bands_direction = "Y"
        wv2.inputs["Scale"].default_value = scale * 2.3
        wv2.inputs["Distortion"].default_value = 18.0
        wv2.inputs["Detail"].default_value = 6.0
        wv2.inputs["Detail Scale"].default_value = 2.5
        nt.l(add, 0, wv2, "Vector")
        v_ = nt.maprange(wv2.outputs["Fac"], 0.0, 0.02, 0.3, 0.0)
        vv = nt.math("MAXIMUM", v, v_)
        col = nt.mix(nt.math("MULTIPLY", vv, 0.7), col, srgb(vein))
        nt.inp(nt.bsdf.inputs["Base Color"], col)
        nt.set(Roughness=rough, Coat_Weight=0.6, Coat_Roughness=0.03, Subsurface_Weight=0.03)
        hh = nt.noise(25.0, 2, 0.5, v2)
        nt.inp(nt.bsdf.inputs["Normal"], nt.bump(hh, 0.02, 0.0004))
        return nt.m
    return cached(("marble", name), mk)


def bath(name, loc, rz=0.0, L=1.7, W=0.78, H=0.6, mat=None, z0=0.0, feet=None, roll=False, n=2.5, outer_mat=None):
    """Vrijstaand bad (ovaal-rechthoekig). Lokaal ligt de lengte langs x. z0: hoogte van de bodem (op pootjes).
    roll: dikke afgeronde rand (klassiek bad op pootjes)."""
    mat = mat or mat_ceramic("bad", "#f6f5f1")
    a, b = L / 2, W / 2

    def ring(da, z):
        return [(x, y, z) for x, y in superellipse(a - da, b - da, n, n, 72)]
    hh = H - z0
    outer = [(0.0, 0.16), (0.015, 0.1), (0.06, 0.055), (0.2, 0.025), (hh * 0.65, 0.006), (hh - 0.04, 0.0)]
    if roll:
        rim = [(hh - 0.03, -0.004), (hh - 0.012, -0.012), (hh + 0.004, -0.008), (hh + 0.012, 0.008), (hh + 0.006, 0.03), (hh - 0.006, 0.036)]
    else:
        rim = [(hh - 0.012, 0.0), (hh, 0.004), (hh + 0.002, 0.014), (hh - 0.004, 0.022)]
    inner = [(hh - 0.04, 0.026), (hh * 0.6, 0.04), (0.16, 0.08), (0.08, 0.15), (0.055, 0.23), (0.05, 0.3)]
    secs = [ring(da, z0 + z) for z, da in outer + rim + inner]
    ob = loft(name, secs, mat, cap_bottom=True, cap_top=True)
    modifier(ob, "SUBSURF", levels=2, render_levels=2)
    obs = [ob]
    if outer_mat is not None:
        # buitenkant in een andere kleur: iets grotere schil tot net onder de rand
        sh = loft(name + " buitenkant", [ring(da - 0.0015, z0 + z) for z, da in outer + [(hh - 0.03, -0.002)]], outer_mat, True, False)
        modifier(sh, "SUBSURF", levels=2, render_levels=2)
        obs.append(sh)
    # afvoerplug
    obs.append(lathe(name + " plug", [(0.022, 0), (0.023, 0.002), (0, 0.003)], mat_metal(feet or "chroom"), 32, loc=(a - 0.3, 0, z0 + 0.051)))
    if feet:
        m = mat_metal(feet)
        prof = [(0.0, 0.0), (0.03, 0.0), (0.036, 0.012), (0.03, 0.03), (0.019, 0.055), (0.016, 0.09), (0.022, 0.12), (0.034, z0 + 0.03), (0, z0 + 0.03)]
        for sx in (-1, 1):
            for sy in (-1, 1):
                f = lathe(name + " poot", prof, m, 32, loc=(sx * (a - 0.24), sy * (b - 0.1), 0))
                f.rotation_euler = (sy * 0.12, -sx * 0.12, 0)
                smooth_obj(f, 50)
                obs.append(f)
    g = group(name + " groep", loc, rz)
    return parent_all(g, obs)


def cross_handle(name, c, m, axis=(0, 0, 1), r=0.032):
    """Kruisgreep met vier armpjes en bolletjes; as = richting van de spil."""
    q = Vector(axis).to_track_quat("Z", "Y")
    obs = []
    hub = lathe(name + " naaf", [(0.012, 0), (0.014, 0.012), (0.011, 0.026), (0.006, 0.03), (0, 0.031)], m, 32)
    hub.location = c
    hub.rotation_euler = q.to_euler()
    obs.append(hub)
    R = q.to_matrix()
    for k in range(4):
        aa = k * math.pi / 2 + math.pi / 4
        d = Vector((math.cos(aa), math.sin(aa), 0))
        p0 = Vector(c) + R @ (Vector((0, 0, 0.022)))
        p1 = Vector(c) + R @ (d * r + Vector((0, 0, 0.026)))
        obs.append(tube(name + " arm", [p0, p1], 0.0045, m, 4))
        bol = lathe(name + " bol", [(0, -0.008), (0.006, -0.006), (0.008, 0), (0.006, 0.006), (0, 0.008)], m, 24)
        bol.location = p1
        obs.append(bol)
    return obs


def bath_filler(name, loc, rz=0.0, metal="goud", cross=False, h=0.86, reach=0.24):
    """Vrijstaande badkraan op de vloer: twee staanders, kraanhuis, uitloop met een boog naar -x (lokaal),
    handdouche in een houder."""
    m = mat_metal(metal)
    obs = [lathe(name + " rozet", [(0.06, 0), (0.06, 0.008), (0.05, 0.016), (0.03, 0.02), (0, 0.02)], m, 48)]
    for sy in (-0.022, 0.022):
        obs.append(cyl(name + " staander", 0.012, h - 0.02, m, (0, sy, 0.015), "Z", 32))
    body = cyl(name + " huis", 0.024, 0.15, m, (0, -0.075, h), "Y", 48, bevel=0.003)
    obs.append(body)
    obs.append(cyl(name + " kolom", 0.018, 0.06, m, (0, 0, h), "Z", 32))
    sp = [(0, 0, h + 0.05), (0, 0, h + 0.12)] + [(-reach / 2 + reach / 2 * math.cos(t), 0, h + 0.12 + 0.09 * math.sin(t)) for t in np.linspace(0, math.pi * 0.92, 16)[1:]]
    obs.append(tube(name + " uitloop", sp, 0.012, m, 6))
    for sy in (-1, 1):
        c = (0, sy * 0.075, h)
        if cross:
            obs += cross_handle(name + " greep", c, m, axis=(0, sy, 0))
        else:
            k = cyl(name + " knop", 0.02, 0.025, m, c, "Y", 32, bevel=0.002)
            k.rotation_euler = (-math.pi / 2 * sy, 0, 0)
            obs.append(k)
            obs.append(tube(name + " hendel", [(0, sy * 0.095, h), (0.06, sy * 0.1, h + 0.01)], 0.005, m))
    # handdouche in houder aan de voorkant
    obs.append(tube(name + " houder", [(0.0, 0, h - 0.04), (0.045, 0, h - 0.04)], 0.007, m))
    obs.append(tube(name + " handdouche", [(0.055, 0, h - 0.25), (0.055, 0, h - 0.02)], 0.013, m))
    obs.append(lathe(name + " handkop", [(0, 0), (0.026, 0), (0.03, 0.028), (0, 0.03)], m, 32, loc=(0.055, 0, h - 0.02)))
    obs.append(smooth_tube(name + " slang", [(0.055, 0, h - 0.25), (0.06, 0, h - 0.35), (0.05, 0.02, h - 0.55), (0.02, 0.025, 0.2), (0.0, 0.0, 0.05)], 0.006, m))
    g = group(name, loc, rz)
    return parent_all(g, obs)


def basin_tap_cross(name, loc, rz=0.0, metal="goud", h=0.17, reach=0.13, spread=0.1):
    """Wastafelkraan op het blad: zwanenhals in het midden, twee kruisgrepen opzij (lokaal: uitloop naar -y)."""
    m = mat_metal(metal)
    obs = [cyl(name + " voet", 0.024, 0.02, m, (0, 0, 0), "Z", 48, bevel=0.003),
           cyl(name + " kolom", 0.014, h, m, (0, 0, 0), "Z", 48)]
    pts = [(0, 0, h - 0.02)] + [(0, -reach / 2 + reach / 2 * math.cos(t), h + reach * 0.45 * math.sin(t)) for t in np.linspace(0, math.pi * 0.95, 16)]
    obs.append(tube(name + " uitloop", pts, 0.01, m, 6))
    for sx in (-spread, spread):
        obs.append(cyl(name + " voetje", 0.02, 0.035, m, (sx, 0, 0), "Z", 32, bevel=0.002))
        obs += cross_handle(name + " greep", (sx, 0, 0.034), m, axis=(0, 0, 1), r=0.03)
    g = group(name, loc, rz)
    return parent_all(g, obs)


def sconce(name, w, u, v, metal="goud", color="#ffd9a8", energy=6.0, shade="#f6f1e8", reach=0.13):
    """Wandlampje: rozet, armpje omhoog en een matglazen bol met een lampje erin."""
    m = mat_metal(metal)
    q = w.n.to_track_quat("Z", "Y").to_euler()
    obs = []
    ros = lathe(name + " rozet", [(0.05, 0), (0.05, 0.008), (0.044, 0.014), (0, 0.016)], m, 48)
    ros.location = w.p(u, v, 0)
    ros.rotation_euler = q
    obs.append(ros)
    pts = [w.p(u, v, 0.01), w.p(u, v, reach - 0.04)] + [w.p(u, v + 0.04 - 0.04 * math.cos(t), reach - 0.04 + 0.04 * math.sin(t)) for t in np.linspace(0, math.pi / 2, 8)[1:]] + [w.p(u, v + 0.07, reach)]
    obs.append(tube(name + " arm", pts, 0.006, m, 4))
    c = w.p(u, v + 0.07, reach)
    obs.append(lathe(name + " fitting", [(0.022, 0), (0.024, 0.02), (0.018, 0.03), (0, 0.03)], m, 32, loc=c))
    def mk():
        nt = NT(f"lampbol {shade}")
        nt.set(Base_Color=srgb(shade), Roughness=0.4, Transmission_Weight=0.85, Subsurface_Weight=0.0,
               Emission_Color=srgb(color), Emission_Strength=0.7)
        return nt.m
    gm = cached(("lampbol", shade, color), mk)
    R = 0.07
    prof = [(R * math.sin(t), 0.03 + R - R * math.cos(t)) for t in np.linspace(0.32, math.pi, 22)]
    prof[-1] = (0, prof[-1][1])
    obs.append(lathe(name + " bol", prof, gm, 48, loc=c, cap_bottom=True))
    ld = bpy.data.lights.new(name, "POINT")
    ld.energy = energy
    ld.color = srgb(color)[:3]
    ld.shadow_soft_size = 0.03
    lob = link(bpy.data.objects.new(name + " lamp", ld))
    lob.location = Vector(c) + Vector((0, 0, 0.03 + R))
    obs.append(lob)
    return obs


def mirror_arch(name, w, u, v, mw, mh, metal="goud", gap=0.02, frame_r=0.011):
    """Spiegel met een boog bovenaan (v = midden van de spiegel)."""
    r = mw / 2
    ys = mh / 2 - r
    pts = [(-r, -mh / 2), (r, -mh / 2)] + [(r * math.cos(t), ys + r * math.sin(t)) for t in np.linspace(0, math.pi, 40)]
    def poly(nn, inset, mat, nm):
        k = 1 - inset / r
        vs = [w.p(u + x * k, v + (ys + (y - ys) * k if y >= ys else y + inset), nn) for x, y in pts]
        return mesh_object(nm, vs, [list(range(len(vs)))], mat, smooth=False)
    obs = [poly(gap / 2, 0.004, mat_simple("spiegeldrager", "#1a1a1a", 0.7), name + " drager"),
           poly(gap, 0.002, mat_mirror(), name)]
    ring = [w.p(u + x, v + y, gap + 0.002) for x, y in pts]
    obs.append(tube(name + " lijst", ring, frame_r, mat_metal(metal), 6, closed=True))
    return obs


def vanity_standing(name, loc, rz, w, d, top, body, top_mat, bt=0.03, legs=0.18, drawers=2, panel=False, knob=None,
                    sink="opzet", bowl_mat=None, leg_mat=None, over=0.02, bowl_r=0.2, bowl_sy=1.0, turned=False):
    """Staand meubel op pootjes tegen een wand (lokaal: wand in y = 0, meubel naar -y). sink: 'opzet' (ronde kom)
    of 'geintegreerd' (wasbak in het blad)."""
    obs = []
    leg_mat = leg_mat or body
    kz0, kz1 = legs, top - bt
    kh = kz1 - kz0
    obs.append(rbox(name + " kast", (0, -(d - 0.02) / 2, kz0 + kh / 2), (w - 0.01, d - 0.02, kh), 0.003, body, 2))
    gap = 0.004
    fh = (kh - (drawers + 1) * gap) / drawers
    for i in range(drawers):
        fz = kz0 + gap + fh / 2 + i * (fh + gap)
        obs.append(rbox(f"{name} front {i}", (0, -d + 0.0095, fz), (w - 0.01 - 2 * gap, 0.019, fh), 0.002, body, 2))
        if panel:
            fw_, fh_ = w - 0.01 - 2 * gap - 0.09, fh - 0.08
            for (cx, cz, sx, sz) in ((0, fz + fh_ / 2, fw_, 0.014), (0, fz - fh_ / 2, fw_, 0.014), (-fw_ / 2, fz, 0.014, fh_ + 0.014), (fw_ / 2, fz, 0.014, fh_ + 0.014)):
                obs.append(rbox(f"{name} kader", (cx, -d - 0.002, cz), (sx, 0.008, sz), 0.003, body, 2))
        if knob:
            for kx in ((-w * 0.22, w * 0.22) if w > 0.7 else (0.0,)):
                obs.append(lathe(f"{name} knop", [(0.007, 0), (0.006, 0.012), (0.014, 0.02), (0.015, 0.026), (0.01, 0.031), (0, 0.032)], mat_metal(knob), 32,
                                 loc=(kx, -d, fz)))
                obs[-1].rotation_euler = (math.pi / 2, 0, 0)
    # pootjes
    for sx in (-1, 1):
        for sy in (0, 1):
            px, py = sx * (w / 2 - 0.035), -0.03 - sy * (d - 0.08)
            if turned:
                obs.append(lathe(f"{name} poot", [(0.016, 0), (0.02, 0.012), (0.014, 0.03), (0.018, legs * 0.6), (0.024, legs - 0.02), (0.024, legs), (0, legs)],
                                 leg_mat, 32, loc=(px, py, 0)))
                smooth_obj(obs[-1], 50)
            else:
                obs.append(loft(f"{name} poot", [[(px + x, py + y, 0) for x, y in rounded_rect(0.026, 0.026, 0.003, 2)],
                                                  [(px + x, py + y, legs) for x, y in rounded_rect(0.04, 0.04, 0.004, 2)]], leg_mat, True, True, smooth=False))
    blad = rbox(name + " blad", (0, -(d + over) / 2, top - bt / 2), (w + over * 2, d + over, bt), 0.005, top_mat, 3)
    obs.append(blad)
    if sink == "geintegreerd":
        by = -(d + over) / 2 - 0.01
        bw_, bd_, dep = min(0.5, w - 0.3), 0.32, 0.13
        rr = rounded_rect(bw_, bd_, 0.07, 10)
        cut = loft(name + " uitsparing", [[(x, by + y, top - 0.05) for x, y in rr], [(x, by + y, top + 0.05) for x, y in rr]], None, True, True, smooth=False)
        cutout(blad, cut)
        obs.append(cut)
        secs = []
        for k in range(11):
            t = k / 10
            sh = t ** 2.0
            pts = rounded_rect(bw_ - sh * bw_ * 0.3, bd_ - sh * bd_ * 0.35, 0.07 - sh * 0.03, 10)
            secs.append([(x, by + y, top - 0.001 - t * dep) for x, y in pts])
        secs.reverse()
        kom = loft(name + " kom", secs, bowl_mat or top_mat, cap_bottom=True, cap_top=False)
        modifier(kom, "SOLIDIFY", thickness=0.006, offset=0.0)
        obs.append(kom)
        obs.append(lathe(name + " plug", [(0.018, 0), (0.019, 0.002), (0, 0.0025)], mat_metal(knob or "chroom"), 32, loc=(0, by + 0.02, top - dep - 0.001)))
    elif sink == "opzet":
        r = bowl_r
        q = [(r * 0.42, 0), (r * 0.48, 0.006), (r * 0.8, 0.04), (r * 0.96, 0.095), (r * 0.995, 0.13)]
        for i in range(1, 10):
            a = math.pi * i / 10
            q.append((r * 0.98 + r * 0.016 * math.cos(a), 0.13 + r * 0.016 * math.sin(a)))
        q += [(r * 0.96, 0.128), (r * 0.93, 0.095), (r * 0.76, 0.045), (r * 0.4, 0.024), (0, 0.022)]
        by = -(d + over) / 2 - 0.01
        obs.append(lathe(name + " opzetkom", q, bowl_mat or mat_ceramic(), 128, loc=(0, by, top), scale=(1, bowl_sy, 1)))
        obs.append(lathe(name + " plug", [(0.018, 0), (0.0185, 0.002), (0, 0.0025)], mat_metal(knob or "chroom"), 32, loc=(0, by, top + 0.0225)))
    g = group(name, loc, rz)
    return parent_all(g, obs)


# ---------------------------------------------------------------------------
# Camera, render en nabewerking
# ---------------------------------------------------------------------------

def camera(pos, target, focal=24, fstop=8, focus=None, shift_x=0.0, shift_y=0.0, level=True, res=(1600, 1067), roll=0.0):
    sc = bpy.context.scene
    cd = bpy.data.cameras.new("camera")
    cd.lens = focal
    cd.sensor_fit = "HORIZONTAL"
    cd.sensor_width = 36
    cd.shift_x = shift_x
    cd.shift_y = shift_y
    cd.clip_start = 0.02
    cd.clip_end = 200
    cd.dof.use_dof = fstop is not None
    if fstop:
        cd.dof.aperture_fstop = fstop
        cd.dof.aperture_blades = 7
        cd.dof.aperture_rotation = math.radians(12)
    p, t = Vector(pos), Vector(target)
    cd.dof.focus_distance = focus if focus else (t - p).length
    ob = link(bpy.data.objects.new("camera", cd))
    ob.location = p
    d = t - p
    if level:
        d.z = 0
    e = d.to_track_quat("-Z", "Y").to_euler()
    ob.rotation_euler = e
    if roll:
        ob.rotation_euler.rotate_axis("Z", roll)
    sc.camera = ob
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    return ob


def setup_render(samples=256, threads=3, exposure=0.0, look="AgX - Medium High Contrast", bounces=8):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    cy = sc.cycles
    cy.device = "CPU"
    cy.samples = samples
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = 0.015
    cy.use_denoising = True
    cy.denoiser = "OPENIMAGEDENOISE"
    try:
        cy.denoising_prefilter = "ACCURATE"
        cy.denoising_quality = "HIGH"
    except (AttributeError, TypeError):
        pass
    cy.max_bounces = bounces
    cy.diffuse_bounces = 4
    cy.glossy_bounces = 4
    cy.transmission_bounces = 8
    cy.transparent_max_bounces = 12
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.blur_glossy = 0.8
    cy.sample_clamp_indirect = 6.0
    cy.light_sampling_threshold = 0.01
    sc.render.threads_mode = "FIXED"
    sc.render.threads = threads
    sc.render.use_persistent_data = False
    sc.view_settings.view_transform = "AgX"
    try:
        sc.view_settings.look = look
    except TypeError:
        pass
    sc.view_settings.exposure = exposure
    sc.render.dither_intensity = 1.0
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_depth = "16"
    sc.render.image_settings.color_mode = "RGB"


def _bilinear(ch, X, Y):
    H, W = ch.shape
    X = np.clip(X, 0, W - 1.001)
    Y = np.clip(Y, 0, H - 1.001)
    x0, y0 = X.astype(int), Y.astype(int)
    fx, fy = X - x0, Y - y0
    a, b, c, d = ch[y0, x0], ch[y0, x0 + 1], ch[y0 + 1, x0], ch[y0 + 1, x0 + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def load_png(png):
    """Leest de render als sRGB-waarden 0..1 (Non-Color: geen omzetting naar lineair bij 16-bit PNG)."""
    img = bpy.data.images.load(png)
    img.colorspace_settings.name = "Non-Color"
    W, H = img.size
    a = np.empty(W * H * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    return a.reshape(H, W, 4)[..., :3].astype(np.float64)


def postprocess(a, seed=1, grain=0.014, vignette=0.28, ca=0.0008, dist=0.012, bloom=0.04, wb=(1, 1, 1), gain=1.0, desat=0.0):
    """Nabewerking zoals in een camera, op het (AgX-, sRGB-)beeld: tonvervorming, chromatische aberratie,
    lichte overstraling rond lichtbronnen, vignettering en fijne sensorruis. a: HxWx3 in 0..1."""
    H, W = a.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    asp = W / H
    cx, cy = (xx / W - 0.5) * asp, (yy / H - 0.5)
    r2 = cx * cx + cy * cy
    out = np.empty_like(a)
    for i, k in enumerate((dist + ca, dist, dist - ca)):
        s = 1 + k * r2 - k * 0.3
        X = (cx * s / asp + 0.5) * W
        Y = (cy * s + 0.5) * H
        out[..., i] = _bilinear(a[..., i], X, Y)
    lin = np.where(out <= 0.04045, out / 12.92, ((out + 0.055) / 1.055) ** 2.4)
    if bloom:
        hi = np.maximum(lin - 0.75, 0)
        acc = np.zeros_like(hi)
        cur = hi
        for lvl in range(5):
            # vervaging door herhaald middelen (goedkope gaussische benadering)
            for _ in range(2):
                cur = (np.roll(cur, 1, 0) + np.roll(cur, -1, 0) + np.roll(cur, 1, 1) + np.roll(cur, -1, 1) + cur * 2) / 6
            step = 2 ** lvl
            sm = cur.copy()
            for _ in range(3):
                sm = (np.roll(sm, step, 0) + np.roll(sm, -step, 0) + np.roll(sm, step, 1) + np.roll(sm, -step, 1) + sm * 2) / 6
            acc += sm
        lin = lin + acc * bloom
    rr = np.sqrt(r2) / math.sqrt(asp * asp * 0.25 + 0.25)
    v = 1 - vignette * rr ** 2.4
    lin *= v[..., None]
    lin *= np.array(wb) * gain
    if desat:
        y = (lin * np.array([0.2126, 0.7152, 0.0722])).sum(axis=2, keepdims=True)
        lin = lin + (y - lin) * desat
    out = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.maximum(lin, 0), 1 / 2.4) - 0.055)
    g = np.random.default_rng(seed)
    lum = out.mean(axis=2, keepdims=True)
    n = g.normal(0, 1, (H, W, 1)) * grain * (0.5 + 0.8 * (1 - lum))
    n = n + g.normal(0, 1, (H, W, 3)) * grain * 0.25
    return np.clip(out + n, 0, 1)


def _resample_matrix(n_in, n_out):
    """Oppervlakte-gewogen verkleining (n_out x n_in)."""
    R = np.zeros((n_out, n_in))
    f = n_in / n_out
    for i in range(n_out):
        a, b = i * f, (i + 1) * f
        j0, j1 = int(math.floor(a)), int(math.ceil(b))
        for j in range(j0, min(j1, n_in)):
            R[i, j] = min(b, j + 1) - max(a, j)
        R[i] /= R[i].sum()
    return R


def resize(arr, w, h):
    H, W = arr.shape[:2]
    if (W, H) == (w, h):
        return arr
    Ry, Rx = _resample_matrix(H, h), _resample_matrix(W, w)
    return np.stack([Ry @ arr[..., c] @ Rx.T for c in range(3)], axis=2)


def save_webps(arr, base, sizes, out_dir=None):
    """Schrijft base-<w>.webp; sizes: [(w, h, max_bytes)]. Kwaliteit omlaag tot het past.
    arr is in beeldvolgorde van Blender (onderste rij eerst)."""
    out_dir = out_dir or OUT
    sc = bpy.context.scene
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.view_settings.exposure = 0
    sc.render.image_settings.file_format = "WEBP"
    sc.render.image_settings.color_mode = "RGB"
    sc.render.image_settings.color_depth = "8"
    res = []
    for w, h, mb in sizes:
        a = resize(arr, w, h)
        im = bpy.data.images.new(f"{base}-{w}", w, h, alpha=False)
        im.pixels.foreach_set(np.concatenate([a, np.ones((h, w, 1))], 2).astype(np.float32).ravel())
        path = os.path.join(out_dir, f"{base}-{w}.webp")
        q = 90
        for q in (90, 86, 82, 78, 74, 70, 66, 62):
            sc.render.image_settings.quality = q
            im.save_render(path, scene=sc)
            if os.path.getsize(path) <= mb:
                break
        res.append((path, q, os.path.getsize(path)))
    return res


def render_raw(path):
    sc = bpy.context.scene
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return path
