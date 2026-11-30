# -*- coding: utf-8 -*-
"""Voor/na-renders van Top Badkamers in Blender Cycles (fotorealistisch, alles procedureel).

Gebruik (Intel-Mac: de x86-versie van Blender 4.5, niet /Applications/Blender.app):
  "/Applications/Blender 4.5.app/Contents/MacOS/Blender" -b --factory-startup -t 3 \
      --python renders/b5-blender.py -- <scene> <voor|na> [--samples 512] [--w 1600] [--out fotos/renders] [--preview]

Scènes: gezinsbadkamer, kleine-badkamer, toiletruimte, zolderbadkamer. Uitvoer: b5-<scene>-<versie>-{400,800,1600}.webp
(of met --preview één b5-<scene>-<versie>-preview.webp). Vóór en na: zelfde kamer, maten en camera.
Niets gedownload: geen HDRI's, geen modellen; tegels, marmer, hout en stof zijn shader-nodes,
het sanitair is in dit script gemodelleerd. Op de site altijd als "Illustratie (3D-render)".

Coördinaten: x = breedte (linkerwand x=0), y = diepte (camera bij y=0, achterwand y=D), z = hoogte.
"""
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["gezinsbadkamer", "voor"]
SCENE, V = ARGS[0], ARGS[1]


def arg(name, default):
    return type(default)(ARGS[ARGS.index(name) + 1]) if name in ARGS else default


SAMPLES = arg("--samples", 512)
WIDTH = arg("--w", 1600)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = arg("--out", os.path.join(ROOT, "fotos", "renders"))
PREVIEW = "--preview" in ARGS
SEED = 7

# ---------------------------------------------------------------------------
# Basis
# ---------------------------------------------------------------------------

bpy.ops.wm.read_factory_settings(use_empty=True)
SC = bpy.context.scene
COL = SC.collection


def link(ob):
    COL.objects.link(ob)
    return ob


def rgb(h):
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*lin, 1.0)


def mesh_from_bm(name, bm, mat=None):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    if mat:
        me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = True
    # scherpe randen (> 40 graden) blijven scherp; anders buigen de normalen van platte vlakken (vlekken op wanden)
    me.set_sharp_from_angle(angle=math.radians(40))
    return link(ob)


def bevel(ob, width=0.003, seg=2, angle=40):
    m = ob.modifiers.new("bevel", "BEVEL")
    m.width = width
    m.segments = seg
    m.limit_method = "ANGLE"
    m.angle_limit = math.radians(angle)
    m.harden_normals = False
    return ob


def subsurf(ob, lvl=2):
    m = ob.modifiers.new("sub", "SUBSURF")
    m.levels = lvl
    m.render_levels = lvl
    return ob


def box(name, x0, y0, z0, x1, y1, z1, mat, bev=0.002, seg=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector(((v.co.x + 0.5) * (x1 - x0) + x0, (v.co.y + 0.5) * (y1 - y0) + y0, (v.co.z + 0.5) * (z1 - z0) + z0))
    ob = mesh_from_bm(name, bm, mat)
    if bev:
        bevel(ob, bev, seg)
    return ob


def rounded(name, cx, cy, cz, sx, sy, sz, r, mat, seg=4, sub=0):
    """Afgeronde balk (sanitair, kussens, handdoeken)."""
    ob = box(name, cx - sx / 2, cy - sy / 2, cz - sz / 2, cx + sx / 2, cy + sy / 2, cz + sz / 2, mat, bev=r, seg=seg)
    ob.modifiers["bevel"].limit_method = "NONE"
    if sub:
        subsurf(ob, sub)
    return ob


def cyl(name, x, y, z, r, h, mat, seg=48, axis="z", r2=None, bev=0.001):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r2 if r2 is not None else r, depth=h)
    ob = mesh_from_bm(name, bm, mat)
    if axis == "x":
        ob.rotation_euler = (0, math.pi / 2, 0)
    elif axis == "y":
        ob.rotation_euler = (math.pi / 2, 0, 0)
    ob.location = (x, y, z)
    if bev:
        bevel(ob, bev, 2, 30)
    return ob


def lathe(name, prof, mat, seg=64, loc=(0, 0, 0), scale=(1, 1, 1)):
    """Draaivorm uit een profiel [(r, z), ...] (flessen, kommen, glas)."""
    bm = bmesh.new()
    vs = [bm.verts.new((r, 0, z)) for r, z in prof]
    for a, b in zip(vs, vs[1:]):
        bm.edges.new((a, b))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 0, 1), angle=2 * math.pi, steps=seg)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = mesh_from_bm(name, bm, mat)
    ob.location = loc
    ob.scale = scale
    return ob


def tube(name, pts, r, mat):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = r
    cu.bevel_resolution = 6
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(len(pts) - 1)
    for bp, p in zip(sp.bezier_points, pts):
        bp.co = p
        bp.handle_left_type = bp.handle_right_type = "AUTO"
    cu.use_fill_caps = True
    ob = bpy.data.objects.new(name, cu)
    ob.data.materials.append(mat)
    return link(ob)


def carve(target, cutter):
    """Boolean-uitsparing (kuip in bad, kom in wastafel)."""
    m = target.modifiers.new("carve", "BOOLEAN")
    m.operation = "DIFFERENCE"
    m.solver = "EXACT"
    m.object = cutter
    # de uitsnede beweegt mee als het object later met plaats() op de wand wordt gezet
    cutter.parent = target
    cutter.matrix_parent_inverse = target.matrix_world.inverted()
    cutter.hide_render = True
    cutter.hide_viewport = True
    # bevel na de boolean, zodat de rand van de kuip zacht wordt
    if "bevel" in target.modifiers:
        target.modifiers.move(target.modifiers.find("carve"), 0)
    return target


def group(obs, loc=(0, 0, 0), rotz=0.0):
    """Zet losse objecten samen onder een lege ouder (lokaal bouwen, daarna plaatsen)."""
    e = bpy.data.objects.new("groep", None)
    link(e)
    for o in obs:
        o.parent = e
    e.location = loc
    e.rotation_euler = (0, 0, rotz)
    return e


# ---------------------------------------------------------------------------
# Materialen (Principled BSDF + procedurele nodes)
# ---------------------------------------------------------------------------

def new_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    return m, nt, out


def principled(name, color, rough=0.5, metal=0.0, coat=0.0, spec=0.5, sheen=0.0, trans=0.0, ior=1.45, sss=0.0):
    m, nt, out = new_mat(name)
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = rgb(color) if isinstance(color, str) else color
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = 0.05
    b.inputs["Specular IOR Level"].default_value = spec
    b.inputs["Sheen Weight"].default_value = sheen
    b.inputs["Transmission Weight"].default_value = trans
    b.inputs["IOR"].default_value = ior
    if sss:
        b.inputs["Subsurface Weight"].default_value = sss
    nt.links.new(b.outputs[0], out.inputs[0])
    return m


def add_noise_rough(m, base, amp, scale=6.0):
    """Ruwheid die over het oppervlak varieert (vlekken, vingers, kalk)."""
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    n = nt.nodes.new("ShaderNodeTexNoise")
    n.inputs["Scale"].default_value = scale
    n.inputs["Detail"].default_value = 4
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.3
    mr.inputs["From Max"].default_value = 0.7
    mr.inputs["To Min"].default_value = max(0.0, base - amp)
    mr.inputs["To Max"].default_value = base + amp
    nt.links.new(n.outputs["Fac"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], b.inputs["Roughness"])
    return m


def add_bump_noise(m, scale=200.0, strength=0.08, dist=0.0005):
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    n = nt.nodes.new("ShaderNodeTexNoise")
    n.inputs["Scale"].default_value = scale
    n.inputs["Detail"].default_value = 4
    bp = nt.nodes.new("ShaderNodeBump")
    bp.inputs["Strength"].default_value = strength
    bp.inputs["Distance"].default_value = dist
    nt.links.new(n.outputs["Fac"], bp.inputs["Height"])
    nt.links.new(bp.outputs["Normal"], b.inputs["Normal"])
    return m


def uv_from_axes(nt, axes, rot=0.0, offset=(0.0, 0.0)):
    """Tegelcoördinaten in meters uit de wereldpositie (wand xz, zijwand yz, vloer xy)."""
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Position"], sep.inputs[0])
    com = nt.nodes.new("ShaderNodeCombineXYZ")
    nt.links.new(sep.outputs[axes[0].upper()], com.inputs[0])
    nt.links.new(sep.outputs[axes[1].upper()], com.inputs[1])
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Location"].default_value = (offset[0], offset[1], 0)
    mp.inputs["Rotation"].default_value = (0, 0, rot)
    nt.links.new(com.outputs[0], mp.inputs[0])
    return mp.outputs[0]


def tile_mat(name, axes, tw, th, joint, c1, c2, grout, rough=0.08, mottle=None, speck=0.0, wavy=0.25,
             grout_dirt=0.0, offset=(0.0, 0.0), decor_img=None, marble=None, bond=0.0, grain=None, chips=None):
    """Geglazuurde tegels: verzonken voegen met afgeronde randen, kleurverschil per tegel,
    lichte golving (spiegelingen breken iets), vlekkerige ruwheid. mottle = (kleur, sterkte, schaal)."""
    m, nt, out = new_mat(name)
    L = nt.links
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    L.new(b.outputs[0], out.inputs[0])
    uv = uv_from_axes(nt, axes, offset=offset)
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = bond  # 0,5 = halfsteens (vloer in houtlook)
    br.squash = 1.0
    br.inputs["Color1"].default_value = rgb(c1)
    br.inputs["Color2"].default_value = rgb(c2)
    br.inputs["Mortar"].default_value = rgb(grout)
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Mortar Size"].default_value = joint / 2
    br.inputs["Mortar Smooth"].default_value = 0.35
    br.inputs["Bias"].default_value = 0.0
    br.inputs["Brick Width"].default_value = tw
    br.inputs["Row Height"].default_value = th
    L.new(uv, br.inputs["Vector"])
    col = br.outputs["Color"]
    fac = br.outputs["Fac"]  # 1 in de voeg
    if decor_img is not None:
        # sierstrook: eigen tegelbeeld, herhaald per tegel
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        L.new(uv, sep.inputs[0])
        dx = nt.nodes.new("ShaderNodeMath"); dx.operation = "DIVIDE"; dx.inputs[1].default_value = tw
        dy = nt.nodes.new("ShaderNodeMath"); dy.operation = "DIVIDE"; dy.inputs[1].default_value = th
        L.new(sep.outputs[0], dx.inputs[0]); L.new(sep.outputs[1], dy.inputs[0])
        cm = nt.nodes.new("ShaderNodeCombineXYZ")
        L.new(dx.outputs[0], cm.inputs[0]); L.new(dy.outputs[0], cm.inputs[1])
        it = nt.nodes.new("ShaderNodeTexImage")
        it.image = decor_img
        it.extension = "REPEAT"
        L.new(cm.outputs[0], it.inputs[0])
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"
        L.new(fac, mx.inputs["Factor"]); L.new(it.outputs["Color"], mx.inputs[6]); mx.inputs[7].default_value = rgb(grout)
        col = mx.outputs[2]
    if marble is not None:
        # marmeren platen: dunne aders waar vervormde ruis door 0,5 gaat (grof + fijn), zachte wolken
        def veins(scale, width, dist, seed):
            nz = nt.nodes.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = scale; nz.inputs["Detail"].default_value = 6
            nz.inputs["Roughness"].default_value = 0.55; nz.inputs["Distortion"].default_value = dist
            nz.noise_dimensions = "4D"; nz.inputs["W"].default_value = seed
            L.new(uv, nz.inputs["Vector"])
            sb = nt.nodes.new("ShaderNodeMath"); sb.operation = "SUBTRACT"; sb.inputs[1].default_value = 0.5
            L.new(nz.outputs["Fac"], sb.inputs[0])
            ab = nt.nodes.new("ShaderNodeMath"); ab.operation = "ABSOLUTE"; L.new(sb.outputs[0], ab.inputs[0])
            mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = 0.0; mr.inputs["From Max"].default_value = width
            mr.inputs["To Min"].default_value = 1.0; mr.inputs["To Max"].default_value = 0.0
            L.new(ab.outputs[0], mr.inputs["Value"])
            return mr.outputs["Result"]
        v1 = veins(0.9, 0.012, 0.6, 1.3)
        v2 = veins(2.6, 0.006, 0.9, 4.7)
        w2 = nt.nodes.new("ShaderNodeMath"); w2.operation = "MULTIPLY"; w2.inputs[1].default_value = 0.45; L.new(v2, w2.inputs[0])
        vm = nt.nodes.new("ShaderNodeMath"); vm.operation = "MAXIMUM"; L.new(v1, vm.inputs[0]); L.new(w2.outputs[0], vm.inputs[1])
        cl = nt.nodes.new("ShaderNodeTexNoise"); cl.inputs["Scale"].default_value = 0.8; cl.inputs["Detail"].default_value = 4
        L.new(uv, cl.inputs["Vector"])
        cm = nt.nodes.new("ShaderNodeMapRange"); cm.inputs["From Min"].default_value = 0.4; cm.inputs["From Max"].default_value = 0.7
        cm.inputs["To Min"].default_value = 0.0; cm.inputs["To Max"].default_value = 0.18
        L.new(cl.outputs["Fac"], cm.inputs["Value"])
        tot = nt.nodes.new("ShaderNodeMath"); tot.operation = "ADD"; tot.use_clamp = True
        sv = nt.nodes.new("ShaderNodeMath"); sv.operation = "MULTIPLY"; sv.inputs[1].default_value = 0.75; L.new(vm.outputs[0], sv.inputs[0])
        L.new(sv.outputs[0], tot.inputs[0]); L.new(cm.outputs["Result"], tot.inputs[1])
        inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
        L.new(fac, inv.inputs[1])
        mf = nt.nodes.new("ShaderNodeMath"); mf.operation = "MULTIPLY"; L.new(tot.outputs[0], mf.inputs[0]); L.new(inv.outputs[0], mf.inputs[1])
        mm = nt.nodes.new("ShaderNodeMix"); mm.data_type = "RGBA"
        L.new(mf.outputs[0], mm.inputs["Factor"]); L.new(col, mm.inputs[6]); mm.inputs[7].default_value = rgb(marble)
        col = mm.outputs[2]
    if grain is not None:
        # houtnerf in keramische houtlooktegels: vervormde banden langs de lengte
        gw = nt.nodes.new("ShaderNodeTexWave"); gw.wave_type = "BANDS"; gw.bands_direction = "Y"
        gw.inputs["Scale"].default_value = 9.0; gw.inputs["Distortion"].default_value = 9.0; gw.inputs["Detail"].default_value = 4
        gw.inputs["Detail Scale"].default_value = 1.5
        gm = nt.nodes.new("ShaderNodeMapping"); gm.inputs["Scale"].default_value = (0.25, 4.0, 1.0)
        L.new(uv, gm.inputs[0]); L.new(gm.outputs[0], gw.inputs["Vector"])
        gr = nt.nodes.new("ShaderNodeMapRange"); gr.inputs["To Max"].default_value = 0.45; L.new(gw.outputs["Fac"], gr.inputs["Value"])
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"
        L.new(gr.outputs["Result"], mx.inputs["Factor"]); L.new(col, mx.inputs[6]); mx.inputs[7].default_value = rgb(grain)
        col = mx.outputs[2]
    if chips is not None:
        # terrazzo: steenslag in een paar kleuren
        vo = nt.nodes.new("ShaderNodeTexVoronoi"); vo.inputs["Scale"].default_value = 70
        L.new(uv, vo.inputs["Vector"])
        lt = nt.nodes.new("ShaderNodeMath"); lt.operation = "LESS_THAN"; lt.inputs[1].default_value = 0.3
        L.new(vo.outputs["Distance"], lt.inputs[0])
        sc = nt.nodes.new("ShaderNodeSeparateColor"); L.new(vo.outputs["Color"], sc.inputs[0])
        cr = nt.nodes.new("ShaderNodeValToRGB"); cr.color_ramp.interpolation = "CONSTANT"
        els = cr.color_ramp.elements
        els[0].color = rgb(chips[0]); els[1].position = 1.0 / len(chips); els[1].color = rgb(chips[1])
        for i, c in enumerate(chips[2:], 2):
            e = els.new(i / len(chips)); e.color = rgb(c)
        L.new(sc.outputs[0], cr.inputs[0])
        inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0; L.new(fac, inv.inputs[1])
        mf = nt.nodes.new("ShaderNodeMath"); mf.operation = "MULTIPLY"; L.new(lt.outputs[0], mf.inputs[0]); L.new(inv.outputs[0], mf.inputs[1])
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"
        L.new(mf.outputs[0], mx.inputs["Factor"]); L.new(col, mx.inputs[6]); L.new(cr.outputs[0], mx.inputs[7])
        col = mx.outputs[2]
    if mottle:
        mc, ms, msc = mottle
        n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = msc; n.inputs["Detail"].default_value = 4
        L.new(uv, n.inputs["Vector"])
        cr = nt.nodes.new("ShaderNodeMapRange"); cr.inputs["From Min"].default_value = 0.45; cr.inputs["From Max"].default_value = 0.75
        L.new(n.outputs["Fac"], cr.inputs["Value"])
        mul = nt.nodes.new("ShaderNodeMath"); mul.operation = "MULTIPLY"; mul.inputs[1].default_value = ms
        L.new(cr.outputs["Result"], mul.inputs[0])
        inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
        L.new(fac, inv.inputs[1])
        mf = nt.nodes.new("ShaderNodeMath"); mf.operation = "MULTIPLY"
        L.new(mul.outputs[0], mf.inputs[0]); L.new(inv.outputs[0], mf.inputs[1])
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"
        L.new(mf.outputs[0], mx.inputs["Factor"]); L.new(col, mx.inputs[6]); mx.inputs[7].default_value = rgb(mc)
        col = mx.outputs[2]
    if speck:
        vo = nt.nodes.new("ShaderNodeTexVoronoi"); vo.inputs["Scale"].default_value = 420
        L.new(uv, vo.inputs["Vector"])
        lt = nt.nodes.new("ShaderNodeMath"); lt.operation = "LESS_THAN"; lt.inputs[1].default_value = 0.12
        L.new(vo.outputs["Distance"], lt.inputs[0])
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"; mx.blend_type = "MULTIPLY"
        sk = nt.nodes.new("ShaderNodeMath"); sk.operation = "MULTIPLY"; sk.inputs[1].default_value = speck
        L.new(lt.outputs[0], sk.inputs[0])
        L.new(sk.outputs[0], mx.inputs["Factor"]); L.new(col, mx.inputs[6]); mx.inputs[7].default_value = (0.35, 0.3, 0.25, 1)
        col = mx.outputs[2]
    if grout_dirt:
        # vuilere voegen onderaan (oude badkamer)
        geo = nt.nodes.new("ShaderNodeNewGeometry"); sp = nt.nodes.new("ShaderNodeSeparateXYZ")
        L.new(geo.outputs["Position"], sp.inputs[0])
        n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 30
        L.new(uv, n.inputs["Vector"])
        mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = 1.2; mr.inputs["From Max"].default_value = 0.0
        L.new(sp.outputs["Z"], mr.inputs["Value"])
        mul = nt.nodes.new("ShaderNodeMath"); mul.operation = "MULTIPLY"
        L.new(mr.outputs["Result"], mul.inputs[0]); L.new(n.outputs["Fac"], mul.inputs[1])
        mul2 = nt.nodes.new("ShaderNodeMath"); mul2.operation = "MULTIPLY"; mul2.inputs[1].default_value = grout_dirt
        L.new(mul.outputs[0], mul2.inputs[0])
        mul3 = nt.nodes.new("ShaderNodeMath"); mul3.operation = "MULTIPLY"
        L.new(mul2.outputs[0], mul3.inputs[0]); L.new(fac, mul3.inputs[1])
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"
        L.new(mul3.outputs[0], mx.inputs["Factor"]); L.new(col, mx.inputs[6]); mx.inputs[7].default_value = (0.18, 0.15, 0.11, 1)
        col = mx.outputs[2]
    L.new(col, b.inputs["Base Color"])
    # ruwheid: tegel glanzend met vlekken, voeg mat
    n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 3.0; n.inputs["Detail"].default_value = 5
    L.new(uv, n.inputs["Vector"])
    mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["To Min"].default_value = rough * 0.6; mr.inputs["To Max"].default_value = rough * 1.8
    mr.inputs["From Min"].default_value = 0.35; mr.inputs["From Max"].default_value = 0.65
    L.new(n.outputs["Fac"], mr.inputs["Value"])
    mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "FLOAT"
    L.new(fac, mx.inputs["Factor"]); L.new(mr.outputs["Result"], mx.inputs[2]); mx.inputs[3].default_value = 0.85
    L.new(mx.outputs[0], b.inputs["Roughness"])
    b.inputs["Specular IOR Level"].default_value = 0.5
    # reliëf: voeg dieper, tegel licht golvend
    w = nt.nodes.new("ShaderNodeTexNoise"); w.inputs["Scale"].default_value = 1.5; w.inputs["Detail"].default_value = 2
    L.new(uv, w.inputs["Vector"])
    ws = nt.nodes.new("ShaderNodeMath"); ws.operation = "MULTIPLY"; ws.inputs[1].default_value = wavy
    L.new(w.outputs["Fac"], ws.inputs[0])
    inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
    L.new(fac, inv.inputs[1])
    h = nt.nodes.new("ShaderNodeMath"); h.operation = "ADD"
    L.new(inv.outputs[0], h.inputs[0]); L.new(ws.outputs[0], h.inputs[1])
    bp = nt.nodes.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = 1.0; bp.inputs["Distance"].default_value = 0.0012
    L.new(h.outputs[0], bp.inputs["Height"])
    L.new(bp.outputs["Normal"], b.inputs["Normal"])
    return m


def plaster(name, color, rough=0.9, cloud=0.04):
    m = principled(name, color, rough)
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 2.0; n.inputs["Detail"].default_value = 4
    mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"; mx.blend_type = "MULTIPLY"; mx.inputs["Factor"].default_value = cloud * 4
    mx.inputs[6].default_value = rgb(color)
    nt.links.new(n.outputs["Color"], mx.inputs[7])
    mx2 = nt.nodes.new("ShaderNodeMix"); mx2.data_type = "RGBA"; mx2.inputs["Factor"].default_value = 0.75
    nt.links.new(mx.outputs[2], mx2.inputs[7]); mx2.inputs[6].default_value = rgb(color)
    nt.links.new(mx2.outputs[2], b.inputs["Base Color"])
    add_bump_noise(m, 90, 0.12, 0.001)
    return m


def wood(name, color, rough=0.45, axis="X", scale=1.0, coat=0.2):
    m, nt, out = new_mat(name)
    L = nt.links
    b = nt.nodes.new("ShaderNodeBsdfPrincipled"); L.new(b.outputs[0], out.inputs[0])
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.0 * scale, 18.0 * scale, 18.0 * scale) if axis == "X" else (18.0 * scale, 1.0 * scale, 18.0 * scale)
    L.new(tc.outputs["Object"], mp.inputs[0])
    nz = nt.nodes.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = 2.0; nz.inputs["Detail"].default_value = 6; nz.inputs["Distortion"].default_value = 1.5
    L.new(mp.outputs[0], nz.inputs["Vector"])
    wv = nt.nodes.new("ShaderNodeTexWave"); wv.wave_type = "RINGS"; wv.inputs["Scale"].default_value = 1.5
    wv.inputs["Distortion"].default_value = 6.0; wv.inputs["Detail"].default_value = 4
    L.new(nz.outputs["Color"], wv.inputs["Vector"])
    cr = nt.nodes.new("ShaderNodeValToRGB")
    c = rgb(color)
    cr.color_ramp.elements[0].color = (c[0] * 0.62, c[1] * 0.58, c[2] * 0.55, 1)
    cr.color_ramp.elements[1].color = c
    cr.color_ramp.elements[0].position = 0.2
    L.new(wv.outputs["Fac"], cr.inputs[0])
    L.new(cr.outputs[0], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = rough
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = 0.25
    bp = nt.nodes.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = 0.15; bp.inputs["Distance"].default_value = 0.0005
    L.new(wv.outputs["Fac"], bp.inputs["Height"]); L.new(bp.outputs["Normal"], b.inputs["Normal"])
    return m


def fabric(name, color, rough=0.95):
    m = principled(name, color, rough, sheen=0.8)
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Sheen Roughness"].default_value = 0.5
    b.inputs["Specular IOR Level"].default_value = 0.2
    add_bump_noise(m, 900, 0.6, 0.0015)
    return m


def emission(name, color, strength):
    m, nt, out = new_mat(name)
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = rgb(color)
    e.inputs["Strength"].default_value = strength
    nt.links.new(e.outputs[0], out.inputs[0])
    return m


def milk_glass(name, color, strength):
    """Melkglas dat zelf licht geeft (bollamp, tl-kap)."""
    m, nt, out = new_mat(name)
    e = nt.nodes.new("ShaderNodeEmission"); e.inputs["Color"].default_value = rgb(color); e.inputs["Strength"].default_value = strength
    d = nt.nodes.new("ShaderNodeBsdfPrincipled"); d.inputs["Base Color"].default_value = rgb("#f4efe6"); d.inputs["Roughness"].default_value = 0.3
    ad = nt.nodes.new("ShaderNodeAddShader")
    nt.links.new(e.outputs[0], ad.inputs[0]); nt.links.new(d.outputs[0], ad.inputs[1]); nt.links.new(ad.outputs[0], out.inputs[0])
    return m


def window_glass(name):
    """Helder glas; schaduwstralen gaan er recht doorheen (anders geen zonlicht binnen zonder ruis)."""
    m, nt, out = new_mat(name)
    g = nt.nodes.new("ShaderNodeBsdfGlass"); g.inputs["Roughness"].default_value = 0.0; g.inputs["IOR"].default_value = 1.5
    g.inputs["Color"].default_value = (0.95, 0.98, 0.97, 1)
    t = nt.nodes.new("ShaderNodeBsdfTransparent")
    lp = nt.nodes.new("ShaderNodeLightPath")
    # glas alleen voor camera en spiegelingen; voor diffuus licht en schaduw doorzichtig
    # (anders kaatst de zon via het glas in vlekken op de wanden en geeft het veel ruis)
    mxv = nt.nodes.new("ShaderNodeMath"); mxv.operation = "MAXIMUM"
    nt.links.new(lp.outputs["Is Camera Ray"], mxv.inputs[0]); nt.links.new(lp.outputs["Is Glossy Ray"], mxv.inputs[1])
    mx = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(mxv.outputs[0], mx.inputs[0])
    nt.links.new(t.outputs[0], mx.inputs[1]); nt.links.new(g.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], out.inputs[0])
    return m


def shower_glass(name):
    m = window_glass(name)
    m.node_tree.nodes["Glass BSDF"].inputs["Color"].default_value = (0.93, 0.97, 0.96, 1)
    return m


def flower_image(name, ground, petal, heart, frame):
    """Sierstrooktegel met bloem, getekend met numpy (jaren 80)."""
    N = 256
    y, x = np.mgrid[0:N, 0:N] / N - 0.5
    img = np.ones((N, N, 4), np.float32)
    g = np.array(rgb(ground)); p = np.array(rgb(petal)); h = np.array(rgb(heart)); f = np.array(rgb(frame))
    img[:] = g
    r = np.hypot(x, y)
    a = np.arctan2(y, x)
    petals = r < (0.2 + 0.09 * np.cos(6 * a))
    img[petals] = p
    img[r < 0.075] = h
    edge = (np.maximum(abs(x), abs(y)) > 0.42) & (np.maximum(abs(x), abs(y)) < 0.445)
    img[edge] = f
    return _image(name, img)


def ruit_image(name, ground, ruit):
    """Sierstrooktegel met een ruit (toiletruimte jaren 80)."""
    N = 256
    y, x = np.mgrid[0:N, 0:N] / N - 0.5
    img = np.ones((N, N, 4), np.float32)
    img[:] = np.array(rgb(ground))
    img[(abs(x) + abs(y)) < 0.3] = np.array(rgb(ruit))
    return _image(name, img)


def _image(name, img):
    N = img.shape[0]
    im = bpy.data.images.new(name, N, N, alpha=True, float_buffer=True)
    im.colorspace_settings.name = "Linear Rec.709"
    im.pixels.foreach_set(img[::-1].ravel())
    im.update()
    im.pack()
    return im


# gedeelde materialen
CHROOM = principled("chroom", "#f4f5f6", 0.04, metal=1.0)
add_noise_rough(CHROOM, 0.05, 0.03, 40)
ZWART = principled("zwart mat", "#151515", 0.42, metal=0.6)
KERAMIEK = principled("keramiek wit", "#f3f2ee", 0.06, coat=0.6)
SPIEGEL = principled("spiegel", "#f0f2f1", 0.0, metal=1.0)
RUBBER = principled("kit", "#e8e6e0", 0.6)
MESSING = principled("messing geborsteld", "#d8b06a", 0.26, metal=1.0)
add_noise_rough(MESSING, 0.26, 0.08, 30)


# ---------------------------------------------------------------------------
# Ruimte
# ---------------------------------------------------------------------------

class Room:
    def __init__(self, W, D, H):
        self.W, self.D, self.H = W, D, H

    def floor_ceiling(self, floor, ceil):
        box("vloer", -0.2, -0.3, -0.1, self.W + 0.2, self.D + 0.2, 0.0, floor, bev=0)
        box("plafond", -0.2, -0.3, self.H, self.W + 0.2, self.D + 0.2, self.H + 0.1, ceil, bev=0)

    def wall(self, side, low, top, split, holes=(), T=0.12):
        """side: back (y=D), left (x=0), right (x=W), front (y=0, achter de camera)."""
        L = self.W if side in ("back", "front") else self.D
        vs = sorted({0.0, self.H, split, *[h[2] for h in holes], *[h[3] for h in holes]})
        vs = [v for v in vs if 0 <= v <= self.H]
        for v0, v1 in zip(vs, vs[1:]):
            if v1 - v0 < 1e-4:
                continue
            vm = (v0 + v1) / 2
            segs = [(0.0, L)]
            for (u0, u1, hv0, hv1) in holes:
                if hv0 < vm < hv1:
                    ns = []
                    for a, b in segs:
                        if u0 > a:
                            ns.append((a, min(b, u0)))
                        if u1 < b:
                            ns.append((max(a, u1), b))
                    segs = ns
            mat = low if vm < split else top
            for a, b in segs:
                if b - a < 1e-4:
                    continue
                if side == "back":
                    box("wand", a, self.D, v0, b, self.D + T, v1, mat, bev=0)
                elif side == "front":
                    box("wand", a, -T, v0, b, 0, v1, mat, bev=0)
                elif side == "left":
                    box("wand", -T, a, v0, 0, b, v1, mat, bev=0)
                else:
                    box("wand", self.W, a, v0, self.W + T, b, v1, mat, bev=0)

    def window_left(self, y0, y1, z0, z1, frame_mat, reveal_mat, sill_mat=None, mullion=True, glass=None):
        T = 0.12
        # dagkanten
        box("dagkant", -T, y0, z0, 0, y1, z0 + 0.012, reveal_mat, bev=0.001)
        box("dagkant", -T, y0, z1 - 0.004, 0, y1, z1, reveal_mat, bev=0)
        box("dagkant", -T, y0, z0, 0, y0 + 0.004, z1, reveal_mat, bev=0)
        box("dagkant", -T, y1 - 0.004, z0, 0, y1, z1, reveal_mat, bev=0)
        if sill_mat:
            box("vensterbank", -0.02, y0 - 0.03, z0 - 0.02, 0.035, y1 + 0.03, z0 + 0.005, sill_mat, bev=0.003)
        fw, fx0, fx1 = 0.056, -0.10, -0.04
        box("kozijn", fx0, y0, z0, fx1, y1, z0 + fw, frame_mat, bev=0.003)
        box("kozijn", fx0, y0, z1 - fw, fx1, y1, z1, frame_mat, bev=0.003)
        box("kozijn", fx0, y0, z0, fx1, y0 + fw, z1, frame_mat, bev=0.003)
        box("kozijn", fx0, y1 - fw, z0, fx1, y1, z1, frame_mat, bev=0.003)
        if mullion:
            ym = (y0 + y1) / 2
            box("kozijn", fx0, ym - fw * 0.4, z0, fx1, ym + fw * 0.4, z1, frame_mat, bev=0.003)
        g = box("glas", -0.072, y0 + 0.01, z0 + 0.01, -0.068, y1 - 0.01, z1 - 0.01, glass or window_glass("raamglas"), bev=0)
        # portaal: helpt Cycles het daglicht door de opening te vinden (veel minder ruis)
        ld = bpy.data.lights.new("portaal", "AREA")
        ld.shape = "RECTANGLE"
        ld.size = y1 - y0
        ld.size_y = z1 - z0
        ld.cycles.is_portal = True
        lo = bpy.data.objects.new("portaal", ld)
        lo.location = (-0.13, (y0 + y1) / 2, (z0 + z1) / 2)
        lo.rotation_euler = (0, -math.pi / 2, 0)
        link(lo)
        # buiten: grond en een haag op afstand (door het raam zichtbaar, overbelicht)
        box("tuin", -12, -6, -0.6, -0.15, 12, -0.5, principled("gras", "#4d5a3a", 0.9), bev=0)
        box("haag", -4.5, -6, -0.6, -3.8, 12, 1.4, principled("haag", "#33452a", 0.9), bev=0)
        box("buurhuis", -9, -2, -0.6, -8, 6, 4.5, principled("baksteen", "#8a5a46", 0.9), bev=0)
        # de zonnige tuin kaatst anders een harde lichtboog op het plafond; alleen zichtbaar voor camera en spiegels
        for o in bpy.data.objects:
            if o.name.startswith(("tuin", "haag", "buurhuis")):
                o.visible_diffuse = False
        return g


def world_and_sun(sun_elev=32, sun_azi=200, sun_strength=3.5, sky_strength=0.35):
    w = bpy.data.worlds.new("lucht")
    SC.world = w
    w.use_nodes = True
    nt = w.node_tree
    bg = nt.nodes["Background"]
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_disc = False
    sky.sun_elevation = math.radians(sun_elev)
    sky.sun_rotation = math.radians(sun_azi)
    sky.altitude = 50
    sky.air_density = 1.2
    sky.dust_density = 2.0
    nt.links.new(sky.outputs[0], bg.inputs[0])
    bg.inputs[1].default_value = sky_strength
    sd = bpy.data.lights.new("zon", "SUN")
    sd.energy = sun_strength
    sd.angle = math.radians(0.6)
    sd.color = (1.0, 0.95, 0.88)
    so = bpy.data.objects.new("zon", sd)
    # richting: van buiten (x < 0) schuin naar binnen en omlaag
    so.rotation_euler = Euler((math.radians(90 - sun_elev), 0, math.radians(sun_azi)), "XYZ")
    link(so)
    return so


def point_light(name, loc, watts, color="#ffd8a8", radius=0.04):
    ld = bpy.data.lights.new(name, "POINT")
    ld.energy = watts
    ld.shadow_soft_size = radius
    ld.color = rgb(color)[:3]
    o = bpy.data.objects.new(name, ld)
    o.location = loc
    return link(o)


def spot_light(name, x, y, H, watts, color="#ffe4c4"):
    ld = bpy.data.lights.new(name, "SPOT")
    ld.energy = watts
    ld.spot_size = math.radians(100)
    ld.spot_blend = 0.6
    ld.shadow_soft_size = 0.025
    ld.color = rgb(color)[:3]
    o = bpy.data.objects.new(name, ld)
    o.location = (x, y, H - 0.03)
    link(o)
    cyl("spotring", x, y, H - 0.004, 0.042, 0.008, principled("spotring", "#e9e8e4", 0.4), bev=0.001)
    cyl("spotglas", x, y, H - 0.009, 0.03, 0.003, emission("spotglas", "#fff3e2", 25), bev=0)
    return o


def area_light(name, loc, rot, sx, sy, watts, color="#ffffff"):
    ld = bpy.data.lights.new(name, "AREA")
    ld.shape = "RECTANGLE"
    ld.size, ld.size_y = sx, sy
    ld.energy = watts
    ld.color = rgb(color)[:3]
    o = bpy.data.objects.new(name, ld)
    o.location = loc
    o.rotation_euler = rot
    return link(o)


# ---------------------------------------------------------------------------
# Sanitair en aankleding (lokaal: achterkant tegen de wand bij y=0, voorkant naar -y)
# ---------------------------------------------------------------------------

def wc_hang(mat):
    obs = []
    pot = rounded("pot", 0, -0.27, 0.33, 0.36, 0.54, 0.30, 0.1, mat, seg=6)
    # voorkant smaller: taper via simple deform
    sd = pot.modifiers.new("taper", "SIMPLE_DEFORM"); sd.deform_method = "TAPER"; sd.factor = -0.5; sd.deform_axis = "Y"
    obs.append(pot)
    ring = rounded("zitting", 0, -0.285, 0.497, 0.355, 0.5, 0.03, 0.014, KERAMIEK if mat is KERAMIEK else mat, seg=4)
    sd = ring.modifiers.new("taper", "SIMPLE_DEFORM"); sd.deform_method = "TAPER"; sd.factor = -0.4; sd.deform_axis = "Y"
    obs.append(ring)
    obs.append(box("naad", -0.16, -0.5, 0.479, 0.16, -0.03, 0.482, principled("naad", "#9a9893", 0.6), bev=0))
    return obs


def wc_oud(mat, seat):
    obs = []
    obs.append(rounded("voet", 0, -0.34, 0.16, 0.22, 0.4, 0.32, 0.07, mat, seg=5))
    pot = lathe("pot", [(0.0, 0.0), (0.15, 0.0), (0.185, 0.07), (0.19, 0.13), (0.18, 0.135), (0.15, 0.06), (0.0, 0.05)], mat, 64,
                loc=(0, -0.44, 0.27), scale=(1, 1.3, 1))
    obs.append(pot)
    obs.append(lathe("zitting", [(0.0, 0.0), (0.185, 0.0), (0.195, 0.012), (0.19, 0.03), (0.0, 0.035)], seat, 64, loc=(0, -0.44, 0.405), scale=(1, 1.28, 1)))
    obs.append(lathe("deksel", [(0.0, 0.0), (0.18, 0.0), (0.185, 0.01), (0.17, 0.022), (0.0, 0.026)], seat, 64, loc=(0, -0.44, 0.44), scale=(1, 1.28, 1)))
    obs.append(rounded("reservoir", 0, -0.095, 0.6, 0.41, 0.18, 0.36, 0.03, mat, seg=4))
    obs.append(rounded("reservoirdeksel", 0, -0.095, 0.795, 0.43, 0.2, 0.035, 0.012, mat, seg=3))
    obs.append(cyl("knop", 0, -0.095, 0.815, 0.022, 0.012, CHROOM))
    obs.append(box("hendel", -0.25, -0.17, 0.71, -0.2, -0.155, 0.722, CHROOM, bev=0.002))
    obs.append(tube("aanvoer", [(0.17, -0.02, 0.1), (0.17, -0.02, 0.5), (0.15, -0.06, 0.58)], 0.007, CHROOM))
    return obs


def inbouwbad(L, W, H, bath_mat, front_mat, rim_mat=None, kit=True):
    """Ingebouwd bad tegen de achterwand: betegelde ommanteling, keramische kuip uitgespaard."""
    obs = []
    rim_mat = rim_mat or bath_mat
    obs.append(box("ommanteling", -L / 2, -W, 0, L / 2, -W + 0.06, H - 0.03, front_mat, bev=0.001))
    top = box("badrand", -L / 2, -W, H - 0.04, L / 2, 0, H, rim_mat, bev=0.006, seg=3)
    kuip = rounded("kuipvorm", 0.05, -W / 2, H - 0.2, L - 0.22, W - 0.18, 0.5, 0.12, bath_mat, seg=6)
    carve(top, kuip)
    obs.append(top)
    # binnenkant van de kuip
    inner = rounded("kuip", 0.05, -W / 2, H - 0.24, L - 0.22, W - 0.18, 0.44, 0.12, bath_mat, seg=6)
    hol = rounded("kuiphol", 0.05, -W / 2, H - 0.2, L - 0.25, W - 0.21, 0.44, 0.11, bath_mat, seg=6)
    carve(inner, hol)
    obs.append(inner)
    obs.append(cyl("afvoer", 0.05 + (L - 0.22) / 2 - 0.12, -W / 2, H - 0.455, 0.022, 0.004, CHROOM))
    if kit:
        obs.append(box("kitvoeg", -L / 2, -0.004, H, L / 2, 0.0, H + 0.006, RUBBER, bev=0.002))
    return obs


def zuilwastafel(mat, w=0.6, d=0.46, top=0.85):
    obs = []
    kom = rounded("wastafel", 0, -d / 2, top - 0.08, w, d, 0.16, 0.05, mat, seg=5)
    hol = lathe("komvorm", [(0.0, -0.12), (0.17, -0.11), (0.21, -0.04), (0.22, 0.05), (0.0, 0.05)], mat, 64, loc=(0, -d / 2 - 0.02, top), scale=(1.0, 0.8, 1))
    carve(kom, hol)
    obs.append(kom)
    obs.append(rounded("zuil", 0, -0.12, (top - 0.16) / 2, 0.18, 0.16, top - 0.16, 0.06, mat, seg=5))
    obs.append(cyl("afvoer", 0, -d / 2 - 0.02, top - 0.118, 0.018, 0.004, CHROOM))
    return obs


def kruiskraan(x=0.0, top=0.85, reach=0.12):
    obs = [cyl("kraanvoet", x, -0.06, top + 0.06, 0.022, 0.12, CHROOM, r2=0.018)]
    obs.append(tube("uitloop", [(x, -0.06, top + 0.11), (x, -0.08, top + 0.2), (x, -0.06 - reach * 0.8, top + 0.19), (x, -0.06 - reach, top + 0.13)], 0.012, CHROOM))
    for sx in (-0.09, 0.09):
        obs.append(cyl("knopvoet", x + sx, -0.06, top + 0.03, 0.02, 0.06, CHROOM, r2=0.016))
        obs.append(box("kruis", x + sx - 0.035, -0.064, top + 0.066, x + sx + 0.035, -0.056, top + 0.074, CHROOM, bev=0.002))
        obs.append(box("kruis", x + sx - 0.004, -0.095, top + 0.066, x + sx + 0.004, -0.025, top + 0.074, CHROOM, bev=0.002))
        obs.append(cyl("dop", x + sx, -0.06, top + 0.08, 0.008, 0.01, principled("dop" + str(sx), "#c33b2e" if sx < 0 else "#2f62b5", 0.3)))
    return obs


def wandkraan(x, z, metal, reach=0.17):
    obs = [rounded("rozet", x, -0.004, z, 0.07, 0.008, 0.07, 0.003, metal, seg=3)]
    obs.append(cyl("uitloop", x, -reach / 2, z, 0.011, reach, metal, axis="y"))
    obs.append(cyl("greep", x + 0.11, -0.025, z, 0.013, 0.05, metal, axis="y"))
    obs.append(rounded("greeprozet", x + 0.11, -0.003, z, 0.035, 0.006, 0.035, 0.002, metal, seg=2))
    obs.append(box("hendel", x + 0.105, -0.06, z + 0.012, x + 0.115, -0.03, z + 0.05, metal, bev=0.002))
    return obs


def opbouw_badkraan(x, z, uitloop=True, hand=True):
    obs = [rounded("mengkraan", x, -0.03, z, 0.24, 0.05, 0.05, 0.02, CHROOM, seg=3)]
    for sx in (-0.13, 0.13):
        obs.append(cyl("knop", x + sx, -0.06, z, 0.026, 0.045, principled("knopwit", "#f3f0e9", 0.25), axis="y", seg=6))
    if uitloop:
        obs.append(tube("uitloop", [(x, -0.05, z - 0.015), (x, -0.11, z - 0.04), (x, -0.16, z - 0.07)], 0.011, CHROOM))
    if not hand:
        return obs
    obs.append(tube("slang", [(x, -0.05, z - 0.02), (x + 0.12, -0.2, z - 0.18), (x + 0.3, -0.3, z - 0.12), (x + 0.32, -0.2, z + 0.25), (x + 0.26, -0.08, z + 0.66)], 0.007, CHROOM))
    obs.append(cyl("glijstang", x + 0.26, -0.04, z + 0.68, 0.011, 0.7, CHROOM))
    obs.append(cyl("handdouche", x + 0.26, -0.08, z + 0.86, 0.017, 0.2, CHROOM, r2=0.024))
    return obs


def regendouche(x, armz, metal, reach=0.36, r=0.15, mixz=1.05, hand=True):
    obs = [cyl("rozet", x, -0.005, armz, 0.03, 0.01, metal, axis="y")]
    obs.append(cyl("arm", x, -reach / 2, armz, 0.01, reach, metal, axis="y"))
    obs.append(cyl("douchekop", x, -reach, armz - 0.025, r, 0.012, metal, seg=64))
    obs.append(cyl("sproeivlak", x, -reach, armz - 0.032, r * 0.92, 0.002, principled("sproei", "#2b2b2b", 0.5), seg=64, bev=0))
    obs.append(rounded("thermostaat", x, -0.025, mixz, 0.3, 0.05, 0.07, 0.02, metal, seg=3))
    for sx in (-0.12, 0.12):
        obs.append(cyl("knop", x + sx, -0.06, mixz, 0.026, 0.035, metal, axis="y"))
    if hand:
        obs.append(cyl("glijstang", x + 0.3, -0.045, mixz + 0.45, 0.011, 0.8, metal))
        obs.append(cyl("handdouche", x + 0.3, -0.07, mixz + 0.62, 0.016, 0.22, metal, r2=0.021))
    return obs


def spiegelkast(w=0.6, h=0.6, d=0.14):
    m = principled("kastwit", "#efeae0", 0.35)
    obs = [rounded("kast", 0, -d / 2, 0, w, d, h, 0.006, m, seg=2)]
    for sx in (-w / 4, w / 4):
        obs.append(box("spiegeldeur", sx - w / 4 + 0.006, -d - 0.004, -h / 2 + 0.008, sx + w / 4 - 0.006, -d - 0.001, h / 2 - 0.008, SPIEGEL, bev=0))
    return obs


def tl_armatuur(len_=0.6):
    obs = [rounded("tlkap", 0, -0.035, 0, len_ + 0.04, 0.07, 0.05, 0.008, principled("tlkap", "#ece9df", 0.4), seg=2)]
    obs.append(cyl("tlbuis", 0, -0.04, -0.035, 0.013, len_, emission("tl", "#eef7ff", 18), axis="x", bev=0))
    return obs


def bollamp(x, y, H, color="#ffd2a0"):
    bol = lathe("bol", [(0.0, 0.0), (0.06, 0.004), (0.11, 0.03), (0.135, 0.08), (0.13, 0.12), (0.12, 0.13), (0.0, 0.13)],
          milk_glass("melkglas", color, 6.0), 48, loc=(x, y, H - 0.15))
    cyl("bolring", x, y, H - 0.012, 0.11, 0.022, principled("bolring", "#ece8df", 0.4))
    bol.visible_shadow = False  # het lampje binnenin schijnt door het melkglas heen (anders een harde rand op het plafond)
    point_light("lamp", (x, y, H - 0.09), 35, color, 0.05)


def douchegordijn(x0, x1, y, top, bottom, base, stripes, folds=0.09, rail_x=None, rail_len=None):
    bm = bmesh.new()
    nx, nz = 220, 30
    L, H = x1 - x0, top - bottom
    verts = []
    for j in range(nz + 1):
        row = []
        for i in range(nx + 1):
            u = i / nx
            xx = x0 + u * L
            zz = bottom + j / nz * H
            amp = 0.028 * (0.7 + 0.3 * j / nz)
            yy = y + math.sin(u * L / folds * 2 * math.pi) * amp + 0.012 * math.sin(u * 7.3) * (1 - j / nz)
            row.append(bm.verts.new((xx, yy, zz - 0.012 * math.sin(u * 23) * (1 - j / nz) ** 3)))
        verts.append(row)
    for j in range(nz):
        for i in range(nx):
            bm.faces.new((verts[j][i], verts[j][i + 1], verts[j + 1][i + 1], verts[j + 1][i]))
    m, nt, out = new_mat("gordijn")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Roughness"].default_value = 0.55
    b.inputs["Subsurface Weight"].default_value = 0.0
    b.inputs["Transmission Weight"].default_value = 0.0
    geo = nt.nodes.new("ShaderNodeNewGeometry"); sp = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Position"], sp.inputs[0])
    # strepen langs x
    cr = nt.nodes.new("ShaderNodeValToRGB")
    cr.color_ramp.interpolation = "CONSTANT"
    els = cr.color_ramp.elements
    els[0].position = 0.0; els[0].color = rgb(base)
    els[1].position = 0.3; els[1].color = rgb(stripes[0])
    e = els.new(0.38); e.color = rgb(base)
    e = els.new(0.6); e.color = rgb(stripes[1])
    e = els.new(0.66); e.color = rgb(base)
    md = nt.nodes.new("ShaderNodeMath"); md.operation = "MODULO"; md.inputs[1].default_value = 0.42
    nt.links.new(sp.outputs["X"], md.inputs[0])
    dv = nt.nodes.new("ShaderNodeMath"); dv.operation = "DIVIDE"; dv.inputs[1].default_value = 0.42
    nt.links.new(md.outputs[0], dv.inputs[0]); nt.links.new(dv.outputs[0], cr.inputs[0])
    nt.links.new(cr.outputs[0], b.inputs["Base Color"])
    # doorschijnend plastic: licht van achteren schijnt een beetje door
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent"); nt.links.new(cr.outputs[0], tr.inputs["Color"])
    mx = nt.nodes.new("ShaderNodeMixShader"); mx.inputs[0].default_value = 0.25
    nt.links.new(b.outputs[0], mx.inputs[1]); nt.links.new(tr.outputs[0], mx.inputs[2]); nt.links.new(mx.outputs[0], out.inputs[0])
    ob = mesh_from_bm("gordijn", bm, m)
    so = ob.modifiers.new("dikte", "SOLIDIFY"); so.thickness = 0.0015
    rl = rail_len or L
    rx = rail_x if rail_x is not None else (x0 + x1) / 2
    cyl("roede", rx, y, top + 0.04, 0.011, rl, CHROOM, axis="x")
    n = int(L / 0.11)
    ringm = principled("ring", "#f4f3f0", 0.3)
    for i in range(n + 1):
        t = bpy.data.meshes.new("ring")
        bm2 = bmesh.new()
        bmesh.ops.create_circle(bm2, cap_ends=False, radius=0.018, segments=20)
        bm2.to_mesh(t); bm2.free()
        o = bpy.data.objects.new("ring", t); link(o)
        o.location = (x0 + i * L / n, y, top + 0.025); o.rotation_euler = (math.pi / 2, 0, 0)
        o.data.materials.append(ringm)
        sk = o.modifiers.new("skin", "SKIN")
        for v in o.data.skin_vertices[0].data:
            v.radius = (0.003, 0.003)
        subsurf(o, 1)
    return ob


def fles(x, y, z, h, r, color, cap="#f2f2f0", rough=0.3, pump=False):
    m = principled("fles" + color, color, rough, coat=0.3)
    lathe("fles", [(0.0, 0.0), (r * 0.9, 0.0), (r, 0.01), (r, h * 0.78), (r * 0.6, h * 0.9), (r * 0.35, h * 0.93), (0.0, h * 0.93)], m, 40, loc=(x, y, z))
    cm = principled("dop" + cap, cap, 0.35)
    cyl("dop", x, y, z + h * 0.93 + 0.012, r * 0.42, 0.028, cm, seg=24)
    if pump:
        cyl("pomp", x, y, z + h * 0.93 + 0.04, r * 0.15, 0.03, cm, seg=16)
        box("pompkop", x - 0.008, y - 0.03, z + h * 0.93 + 0.05, x + 0.008, y + 0.008, z + h * 0.93 + 0.062, cm, bev=0.003)


def handdoek_gevouwen(x, y, z, w, d, n, mats):
    for i in range(n):
        o = rounded("handdoek", x, y, z + 0.022 + i * 0.044, w, d, 0.042, 0.018, mats[i % len(mats)], seg=4)
        dm = o.modifiers.new("plooi", "DISPLACE")
        tx = bpy.data.textures.new("plooi", "CLOUDS"); tx.noise_scale = 0.05
        dm.texture = tx; dm.strength = 0.004


def handdoek_hangend(x, y, z, w, h, mat, rotz=0.0, thick=0.012):
    """Over een stang: voor- en achterpand met een ronde vouw bovenaan (lokaal langs x)."""
    bm = bmesh.new()
    nx, nz = 24, 30
    rows = []
    for j in range(nz + 1):
        t = j / nz
        row = []
        for i in range(nx + 1):
            u = i / nx - 0.5
            if t < 0.45:  # achterpand
                zz, yy = -(0.45 - t) / 0.45 * h * 0.8, 0.018
            elif t < 0.55:  # vouw over de stang
                a = (t - 0.45) / 0.1 * math.pi
                zz, yy = math.sin(a) * 0.02, 0.018 * math.cos(a)
            else:
                zz, yy = -(t - 0.55) / 0.45 * h, -0.018 - 0.004 * math.sin(u * 9)
            row.append(bm.verts.new((u * w, yy + 0.004 * math.sin(zz * 30 + u * 5), zz)))
        rows.append(row)
    for j in range(nz):
        for i in range(nx):
            bm.faces.new((rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]))
    ob = mesh_from_bm("handdoek", bm, mat)
    so = ob.modifiers.new("dikte", "SOLIDIFY"); so.thickness = thick; so.offset = 0
    subsurf(ob, 1)
    ob.location = (x, y, z)
    ob.rotation_euler = (0, 0, rotz)
    return ob


def plant(x, y, z, h=0.32, n=9, pot="#d9d2c4", potr=0.07, poth=0.14, seed=3):
    rng = np.random.default_rng(seed)
    lathe("pot", [(0.0, 0.0), (potr * 0.8, 0.0), (potr, poth), (potr * 0.92, poth), (potr * 0.75, 0.01), (0.0, 0.01)],
          principled("pot", pot, 0.8), 40, loc=(x, y, z))
    cyl("aarde", x, y, z + poth - 0.012, potr * 0.92, 0.01, principled("aarde", "#3b2c21", 1.0), bev=0)
    lm = principled("blad", "#2f5636", 0.45, sss=0.05)
    nt = lm.node_tree
    b = nt.nodes["Principled BSDF"]
    # gele randen en donkere banden van een sansevieria
    tc = nt.nodes.new("ShaderNodeTexCoord"); wv = nt.nodes.new("ShaderNodeTexWave")
    wv.inputs["Scale"].default_value = 6; wv.inputs["Distortion"].default_value = 4
    nt.links.new(tc.outputs["Generated"], wv.inputs["Vector"])
    cr = nt.nodes.new("ShaderNodeValToRGB")
    cr.color_ramp.elements[0].color = rgb("#24432a"); cr.color_ramp.elements[1].color = rgb("#5c8a55")
    nt.links.new(wv.outputs["Fac"], cr.inputs[0]); nt.links.new(cr.outputs[0], b.inputs["Base Color"])
    for i in range(n):
        hh = h * (0.55 + rng.random() * 0.45)
        wd = 0.035 + rng.random() * 0.02
        bm = bmesh.new()
        rows = []
        for j in range(13):
            t = j / 12
            ww = wd * math.sin(math.pi * min(0.98, t * 0.9 + 0.08)) * (1 - t * 0.3)
            row = [bm.verts.new((-ww / 2, (t ** 2) * 0.05, t * hh)), bm.verts.new((0, (t ** 2) * 0.05 - 0.006, t * hh)), bm.verts.new((ww / 2, (t ** 2) * 0.05, t * hh))]
            rows.append(row)
        for j in range(12):
            for k in range(2):
                bm.faces.new((rows[j][k], rows[j][k + 1], rows[j + 1][k + 1], rows[j + 1][k]))
        o = mesh_from_bm("blad", bm, lm)
        so = o.modifiers.new("dikte", "SOLIDIFY"); so.thickness = 0.002
        a = rng.random() * 2 * math.pi
        rr = rng.random() * potr * 0.5
        o.location = (x + math.cos(a) * rr, y + math.sin(a) * rr, z + poth - 0.02)
        o.rotation_euler = ((rng.random() - 0.5) * 0.4, (rng.random() - 0.5) * 0.4, a)


def radiator(metal, w=0.5, h=1.0, bars=9, z0=0.4):
    obs = []
    for sx in (-w / 2, w / 2):
        obs.append(cyl("stijl", sx, -0.06, z0 + h / 2, 0.014, h, metal))
    for i in range(bars):
        obs.append(cyl("buis", 0, -0.06, z0 + 0.06 + i * (h - 0.12) / (bars - 1), 0.0095, w, metal, axis="x"))
    for sx in (-w / 2, w / 2):
        for zz in (z0 + 0.1, z0 + h - 0.1):
            obs.append(cyl("beugel", sx, -0.03, zz, 0.008, 0.06, metal, axis="y"))
    return obs


def mat_vloer(x, y, w, d, color, rotz=0.0):
    o = rounded("badmat", x, y, 0.008, w, d, 0.016, 0.007, fabric("badmat" + color, color), seg=3)
    o.rotation_euler = (0, 0, rotz)
    dm = o.modifiers.new("plooi", "DISPLACE")
    tx = bpy.data.textures.new("matplooi", "CLOUDS"); tx.noise_scale = 0.15
    dm.texture = tx; dm.strength = 0.003
    return o


def wastafelmeubel(w, d, h, top, front, blad, bowl="opzet", sinks=(0.0,), legs=False):
    obs = []
    y0 = top - 0.03 - h
    obs.append(box("korpus", -w / 2, -d, y0, w / 2, 0, top - 0.03, front, bev=0.002))
    obs.append(box("greeplijst", -w / 2 + 0.004, -d - 0.001, top - 0.03 - 0.02, w / 2 - 0.004, -d + 0.01, top - 0.03 - 0.006, principled("greep", "#1a1714", 0.7), bev=0.001))
    obs.append(box("ladenaad", -w / 2 + 0.004, -d - 0.0015, y0 + h * 0.48, w / 2 - 0.004, -d + 0.001, y0 + h * 0.48 + 0.003, principled("naad2", "#1a1714", 0.7), bev=0))
    if bowl == "opzet":
        obs.append(box("blad", -w / 2 - 0.005, -d - 0.01, top - 0.03, w / 2 + 0.005, 0, top, blad, bev=0.003))
        for sx in sinks:
            k = lathe("kom", [(0.0, 0.0), (0.08, 0.0), (0.15, 0.03), (0.185, 0.09), (0.19, 0.125), (0.182, 0.127), (0.176, 0.09), (0.14, 0.04), (0.06, 0.02), (0.0, 0.02)], KERAMIEK, 72, loc=(sx, -d / 2 - 0.01, top))
            obs.append(k)
            obs.append(cyl("afvoer", sx, -d / 2 - 0.01, top + 0.022, 0.02, 0.004, CHROOM))
    else:
        b = box("blad", -w / 2 - 0.005, -d - 0.01, top - 0.04, w / 2 + 0.005, 0, top, blad, bev=0.004, seg=3)
        for sx in sinks:
            cw = min(0.48, w * 0.75)
            c = rounded("wasbak", sx, -d / 2 - 0.02, top - 0.06, cw, 0.3, 0.14, 0.05, blad, seg=5)
            carve(b, c)
            # binnenbak: de uitsparing in het blad krijgt een bodem en wanden van hetzelfde materiaal
            k = rounded("binnenbak", sx, -d / 2 - 0.02, top - 0.075, cw + 0.02, 0.32, 0.13, 0.055, blad, seg=5)
            carve(k, rounded("binnenhol", sx, -d / 2 - 0.02, top - 0.055, cw - 0.004, 0.296, 0.13, 0.048, blad, seg=5))
            obs.append(k)
            carve(obs[0], rounded("meubelhol", sx, -d / 2 - 0.02, top - 0.075, cw + 0.021, 0.321, 0.131, 0.055, blad, seg=5))
            obs.append(cyl("afvoer", sx, -d / 2 - 0.02, top - 0.118, 0.02, 0.004, CHROOM))
        obs.append(b)
    return obs


def plaats(obs, x, y, rotz=0.0, z=0.0):
    """Lokaal gebouwd (wand bij y=0, voorkant -y) en op de wand gezet. rotz: 0 = achterwand, pi/2 = rechterwand."""
    return group(obs, (x, y, z), rotz)


def fonteintje(mat, w=0.36, d=0.24, top=0.85, h=0.13):
    """Klein keramisch fonteintje (jaren 80) met uitgespaarde kom en sifon."""
    kom = rounded("fontein", 0, -d / 2, top - h / 2, w, d, h, 0.04, mat, seg=5)
    hol = lathe("fonteinkom", [(0.0, -0.09), (0.1, -0.085), (0.13, -0.03), (0.135, 0.05), (0.0, 0.05)], mat, 64,
                loc=(0, -d / 2 - 0.005, top), scale=(w / 0.36, 0.7, 1))
    carve(kom, hol)
    obs = [kom, cyl("afvoer", 0, -d / 2 - 0.005, top - 0.088, 0.016, 0.004, CHROOM)]
    obs.append(tube("sifon", [(0, -d / 2, top - h), (0, -d / 2, top - h - 0.12), (0, -0.04, top - h - 0.2), (0, 0.0, top - h - 0.2)], 0.014, CHROOM))
    return obs


def fonteinkraan(top, metal=None, reach=0.1):
    metal = metal or CHROOM
    obs = [cyl("kraanvoet", 0, -0.035, top + 0.05, 0.016, 0.1, metal, r2=0.013)]
    obs.append(tube("uitloop", [(0, -0.035, top + 0.09), (0, -0.05, top + 0.115), (0, -0.035 - reach, top + 0.1), (0, -0.035 - reach - 0.01, top + 0.06)], 0.009, metal))
    obs.append(box("kruis", -0.03, -0.039, top + 0.104, 0.03, -0.031, top + 0.112, metal, bev=0.002))
    obs.append(box("kruis", -0.004, -0.065, top + 0.104, 0.004, -0.005, top + 0.112, metal, bev=0.002))
    return obs


def fontein_blok(blad, w=0.4, d=0.22, top=0.86, h=0.1):
    """Strakke rechthoekige fontein op een eiken plank."""
    kom = rounded("fontein", 0, -d / 2, top - h / 2, w, d, h, 0.012, KERAMIEK, seg=4)
    hol = rounded("fonteinkom", 0, -d / 2 - 0.004, top + 0.02, w - 0.05, d - 0.05, h + 0.04 - 0.012, 0.03, KERAMIEK, seg=5)
    hol.location.z -= 0.012
    carve(kom, hol)
    obs = [kom, box("plank", -w / 2 - 0.06, -d - 0.03, top - h - 0.03, w / 2 + 0.06, 0, top - h, blad, bev=0.003),
           cyl("afvoer", 0, -d / 2 - 0.004, top - h + 0.013, 0.016, 0.003, CHROOM)]
    return obs


def wandlamp(x, z, metal, color="#ffd2a0", watts=5.0):
    """Wandlampje: rozet, armpje en een melkglazen bol met een lampje erin (lokaal, wand bij y=0)."""
    obs = [cyl("lamprozet", x, -0.006, z, 0.04, 0.012, metal, axis="y"),
           cyl("lamparm", x, -0.05, z, 0.007, 0.08, metal, axis="y")]
    prof = [(0.065 * math.sin(t * math.pi / 16), -0.065 * math.cos(t * math.pi / 16)) for t in range(17)]
    bol = lathe("lampbol", prof, milk_glass("lampglas" + color, color, 4.0), 40, loc=(x, -0.13, z))
    bol.visible_shadow = False
    obs.append(bol)
    obs.append(cyl("lamphals", x, -0.13, z + 0.07, 0.022, 0.025, metal))
    obs.append(point_light("wandlamp", (x, -0.13, z), watts, color, 0.03))
    return obs


def ronde_spiegel(r, frame, z=0.0):
    """Ronde spiegel met een smalle rand (lokaal, wand bij y=0)."""
    return [cyl("spiegelrand", 0, -0.011, z, r + 0.012, 0.022, frame, seg=96, axis="y"),
            cyl("spiegel", 0, -0.0235, z, r, 0.003, SPIEGEL, seg=96, axis="y", bev=0)]


def vrijstaand_bad(x, y, mat, L=1.66, W=0.77, H=0.58):
    """Ovaal vrijstaand bad, lengte langs y."""
    r = W / 2
    prof = [(0.0, 0.0), (r * 0.78, 0.0), (r * 0.93, 0.04), (r * 0.985, H * 0.5), (r, H - 0.01), (r - 0.006, H),
            (r - 0.022, H - 0.004), (r - 0.03, H * 0.6), (r * 0.82, 0.12), (r * 0.6, 0.08), (0.0, 0.075)]
    b = lathe("vrijstaand bad", prof, mat, 128, loc=(x, y, 0), scale=(1, L / W, 1))
    cyl("badafvoer", x, y + L * 0.25, 0.077, 0.022, 0.003, CHROOM)
    return b


def badvuller(x, y, metal, toward=1.0, H=0.95):
    """Vrijstaande badkraan vanaf de vloer, uitloop richting +x (toward=1) of -x."""
    cyl("vullerrozet", x, y, 0.005, 0.045, 0.01, metal)
    cyl("vullerbuis", x, y, H / 2, 0.016, H, metal)
    tube("vulleruitloop", [(x, y, H - 0.02), (x, y, H + 0.06), (x + toward * 0.08, y, H + 0.09), (x + toward * 0.2, y, H + 0.05), (x + toward * 0.23, y, H - 0.01)], 0.012, metal)
    cyl("vullergreep", x - toward * 0.035, y, H - 0.12, 0.012, 0.07, metal, axis="x")
    cyl("houder", x, y + 0.03, H - 0.3, 0.018, 0.05, metal, axis="y")
    cyl("handdouche", x, y + 0.065, H - 0.25, 0.017, 0.2, metal, r2=0.022)


def kunststof_paneel(name, color):
    """Doorschijnend kunststof douchepaneel met reliëf (jaren 80)."""
    m, nt, out = new_mat(name)
    L = nt.links
    gl = nt.nodes.new("ShaderNodeBsdfPrincipled"); gl.inputs["Base Color"].default_value = rgb(color); gl.inputs["Roughness"].default_value = 0.3
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent"); tr.inputs["Color"].default_value = rgb(color)
    tp = nt.nodes.new("ShaderNodeBsdfTransparent")
    n = nt.nodes.new("ShaderNodeTexVoronoi"); n.inputs["Scale"].default_value = 90
    bp = nt.nodes.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = 0.5; bp.inputs["Distance"].default_value = 0.001
    L.new(n.outputs["Distance"], bp.inputs["Height"]); L.new(bp.outputs["Normal"], gl.inputs["Normal"]); L.new(bp.outputs["Normal"], tr.inputs["Normal"])
    m1 = nt.nodes.new("ShaderNodeMixShader"); m1.inputs[0].default_value = 0.5
    L.new(gl.outputs[0], m1.inputs[1]); L.new(tr.outputs[0], m1.inputs[2])
    m2 = nt.nodes.new("ShaderNodeMixShader"); m2.inputs[0].default_value = 0.7
    L.new(tp.outputs[0], m2.inputs[1]); L.new(m1.outputs[0], m2.inputs[2]); L.new(m2.outputs[0], out.inputs[0])
    return m


def behang(name, axis, base="#e3d0a2", dark="#d2bb8a", light="#ece0bd", period=0.03125):
    """Fijn gestreept papierbehang, licht vergeeld."""
    m, nt, out = new_mat(name)
    L = nt.links
    b = nt.nodes.new("ShaderNodeBsdfPrincipled"); L.new(b.outputs[0], out.inputs[0])
    geo = nt.nodes.new("ShaderNodeNewGeometry"); sp = nt.nodes.new("ShaderNodeSeparateXYZ"); L.new(geo.outputs["Position"], sp.inputs[0])
    dv = nt.nodes.new("ShaderNodeMath"); dv.operation = "DIVIDE"; dv.inputs[1].default_value = period
    L.new(sp.outputs[axis.upper()], dv.inputs[0])
    fr = nt.nodes.new("ShaderNodeMath"); fr.operation = "FRACT"; L.new(dv.outputs[0], fr.inputs[0])
    cr = nt.nodes.new("ShaderNodeValToRGB"); cr.color_ramp.interpolation = "CONSTANT"
    els = cr.color_ramp.elements
    els[0].color = rgb(base); els[1].position = 0.125; els[1].color = rgb(dark)
    for pos, c in ((0.22, base), (0.44, light), (0.69, base)):
        e = els.new(pos); e.color = rgb(c)
    L.new(fr.outputs[0], cr.inputs[0])
    n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 1.5; n.inputs["Detail"].default_value = 3
    mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = 0.5; mr.inputs["From Max"].default_value = 0.75
    mr.inputs["To Max"].default_value = 0.25; L.new(n.outputs["Fac"], mr.inputs["Value"])
    mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"; mx.blend_type = "MULTIPLY"
    L.new(mr.outputs["Result"], mx.inputs["Factor"]); L.new(cr.outputs[0], mx.inputs[6]); mx.inputs[7].default_value = rgb("#d9bf8a")
    L.new(mx.outputs[2], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = 0.85
    b.inputs["Specular IOR Level"].default_value = 0.3
    add_bump_noise(m, 500, 0.12, 0.0006)
    return m


def matglas(name):
    m = window_glass(name)
    m.node_tree.nodes["Glass BSDF"].inputs["Roughness"].default_value = 0.4
    return m


# ---------------------------------------------------------------------------
# Camera, render en export
# ---------------------------------------------------------------------------

def camera(pos, target, lens=20.0, shift_y=-0.04, fstop=8.0):
    cd = bpy.data.cameras.new("camera")
    cd.lens = lens
    cd.sensor_width = 36
    cd.sensor_fit = "HORIZONTAL"
    cd.shift_y = shift_y
    cd.clip_start = 0.02
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = fstop
    co = bpy.data.objects.new("camera", cd)
    link(co)
    co.location = pos
    dx, dy = target[0] - pos[0], target[1] - pos[1]
    co.rotation_euler = (math.pi / 2, 0, math.atan2(-dx, dy))  # horizontaal: verticalen blijven verticaal
    cd.dof.focus_distance = math.hypot(dx, dy) * 0.7
    SC.camera = co
    return co


def render_settings(exposure=0.0):
    r = SC.render
    r.engine = "CYCLES"
    SC.cycles.device = "CPU"
    SC.cycles.samples = SAMPLES
    SC.cycles.use_adaptive_sampling = True
    SC.cycles.adaptive_threshold = 0.02
    SC.cycles.adaptive_min_samples = 32
    SC.cycles.use_denoising = True
    SC.cycles.denoiser = "OPENIMAGEDENOISE"
    SC.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    SC.cycles.denoising_prefilter = "ACCURATE"
    SC.cycles.max_bounces = 8
    SC.cycles.diffuse_bounces = 4
    SC.cycles.glossy_bounces = 4
    SC.cycles.transmission_bounces = 10
    SC.cycles.transparent_max_bounces = 16
    SC.cycles.caustics_reflective = False
    SC.cycles.caustics_refractive = False
    SC.cycles.blur_glossy = 0.6
    SC.cycles.sample_clamp_indirect = 8.0
    SC.cycles.seed = SEED
    SC.cycles.light_tree = True
    r.resolution_x = WIDTH
    r.resolution_y = round(WIDTH / 1.5)
    r.resolution_percentage = 100
    r.film_transparent = False
    vs = SC.view_settings
    vs.view_transform = "AgX"
    vs.look = "AgX - Medium High Contrast"
    vs.exposure = exposure + 3.0  # binnenruimte: zoals een camera die op het interieur belicht
    SC.display_settings.display_device = "sRGB"


def photo_finish(px, W, H, warm=(1.0, 1.0, 1.0)):
    """Camera-nabewerking op het weergegeven beeld (sRGB 0..1): lichte bloei, chromatische afwijking aan de rand,
    vignettering en sensorruis die sterker is in de schaduwen."""
    img = px.reshape(H, W, 4)[:, :, :3].copy()
    rng = np.random.default_rng(SEED)
    # bloei: heldere delen, vervaagd op lage resolutie
    s = 8
    h2, w2 = H // s, W // s
    small = img[: h2 * s, : w2 * s].reshape(h2, s, w2, s, 3).mean(axis=(1, 3))
    lum = small @ np.array([0.2126, 0.7152, 0.0722])
    bright = small * np.clip((lum - 0.85) / 0.15, 0, 1)[..., None]
    for _ in range(3):
        bright = (np.roll(bright, 1, 0) + np.roll(bright, -1, 0) + np.roll(bright, 1, 1) + np.roll(bright, -1, 1) + bright * 2) / 6
    bl = np.repeat(np.repeat(bright, s, 0), s, 1)
    pad = np.zeros_like(img); pad[: bl.shape[0], : bl.shape[1]] = bl
    img = img + pad * 0.12
    # chromatische afwijking (rood iets naar buiten, blauw naar binnen)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    cx, cy = (W - 1) / 2, (H - 1) / 2
    k = 0.0007
    def shift(ch, f):
        sx = np.clip(np.round(cx + (xx - cx) * f), 0, W - 1).astype(int)
        sy = np.clip(np.round(cy + (yy - cy) * f), 0, H - 1).astype(int)
        return ch[sy, sx]
    img[:, :, 0] = shift(img[:, :, 0], 1 - k)
    img[:, :, 2] = shift(img[:, :, 2], 1 + k)
    # vignettering
    r = np.hypot((xx - cx) / cx, (yy - cy) / cy) / math.sqrt(2)
    img *= (1 - 0.22 * r ** 2.4)[..., None]
    img *= np.array(warm)
    # iets meer verzadiging (AgX haalt veel kleur weg)
    L0 = (img @ np.array([0.2126, 0.7152, 0.0722]))[..., None]
    img = L0 + (img - L0) * 1.15
    # ruis
    L = img @ np.array([0.2126, 0.7152, 0.0722])
    amp = (0.008 + 0.014 * (1 - np.clip(L, 0, 1)))[..., None]
    img += rng.normal(0, 1, (H, W, 1)) * amp + rng.normal(0, 1, (H, W, 3)) * amp * 0.35
    out = np.ones((H, W, 4), np.float32)
    out[:, :, :3] = np.clip(img, 0, 1)
    return out.ravel()


def save_webp(img, path, max_bytes):
    SC.render.image_settings.file_format = "WEBP"
    SC.render.image_settings.color_mode = "RGB"
    q = 88
    while True:
        SC.render.image_settings.quality = q
        img.save_render(path, scene=SC)
        if os.path.getsize(path) <= max_bytes or q <= 50:
            return q, os.path.getsize(path)
        q -= 4


def render_and_export(base, warm=(1.0, 1.0, 1.0)):
    os.makedirs(OUT, exist_ok=True)
    tmp = os.path.join(OUT, base + "-tmp.png")
    SC.render.filepath = tmp
    SC.render.image_settings.file_format = "PNG"
    SC.render.image_settings.color_depth = "16"
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(tmp)
    W, H = im.size
    px = np.empty(W * H * 4, np.float32)
    im.pixels.foreach_get(px)
    px = photo_finish(px, W, H, warm)
    # beeld zonder kleurbeheer opnieuw opslaan (de pixels zijn al weergave-sRGB)
    SC.view_settings.view_transform = "Standard"
    SC.view_settings.look = "None"
    SC.view_settings.exposure = 0
    fin = bpy.data.images.new(base, W, H)
    fin.colorspace_settings.name = "sRGB"
    fin.pixels.foreach_set(px)
    sizes = [("preview", W, 600 * 1024)] if PREVIEW else [(1600, 1600, 245 * 1024), (800, 800, 90 * 1024), (400, 400, 32 * 1024)]
    for tag, w, mb in sizes:
        if w != fin.size[0]:
            fin.scale(w, round(w / 1.5))
        q, n = save_webp(fin, os.path.join(OUT, f"{base}-{tag}.webp"), mb)
        print(f"EXPORT {base}-{tag}.webp q={q} {n} bytes", flush=True)
    os.remove(tmp)


# ---------------------------------------------------------------------------
# Scènes
# ---------------------------------------------------------------------------

def gezinsbadkamer(v):
    """3,0 x 2,7 x 2,6 m. Bad links tegen de achterwand, toilet rechts daarvan, wastafel(s) aan de rechterwand,
    raam in de linkerwand. Vóór: crème tegels met bruine strook, bad met gordijn, staand toilet, zuilwastafel.
    Na: marmerlook achterwand, bad met glazen wand en regendouche, hangtoilet, dubbel meubel van 140 cm."""
    R = Room(3.0, 2.7, 2.6)
    D = R.D
    raam = (1.2, 2.0, 1.3, 2.2)  # y0, y1, z0, z1 in de linkerwand
    mz = D - 1.08  # midden wastafel aan de rechterwand
    if v == "voor":
        creme = lambda ax: tile_mat("creme" + ax, ax, 0.15, 0.2, 0.003, "#e9dcbf", "#e2d3b2", "#cfc4ad", rough=0.07,
                                    mottle=("#c7ab7d", 0.35, 9.0), speck=0.25, grout_dirt=0.5)
        band = lambda ax: tile_mat("band" + ax, ax, 0.15, 0.075, 0.003, "#7a472b", "#6e3f26", "#d9cfbb", rough=0.06)
        vloer = tile_mat("vloer", "xy", 0.15, 0.15, 0.004, "#9b5b3b", "#8c5033", "#6a5646", rough=0.35, speck=0.4, wavy=0.1)
        verf = plaster("verf", "#efe6d1")
        R.floor_ceiling(vloer, plaster("plafond", "#f0e9d8"))
        R.wall("front", verf, verf, 2.6)
        R.wall("back", creme("xz"), verf, 2.0)
        R.wall("left", creme("yz"), verf, 2.0, [raam])
        R.wall("right", creme("yz"), verf, 2.0)
        # bruine strook rondom op 1,2 m
        box("strook", 0, D - 0.004, 1.2, R.W, D, 1.275, band("xz"), bev=0)
        box("strook", 0, 0, 1.2, 0.004, raam[0], 1.275, band("yz"), bev=0)
        box("strook", 0, raam[1], 1.2, 0.004, D, 1.275, band("yz"), bev=0)
        box("strook", R.W - 0.004, 0, 1.2, R.W, D, 1.275, band("yz"), bev=0)
        R.window_left(*raam, frame_mat=wood("kozijnhout", "#8d6744", 0.5, axis="Y"), reveal_mat=creme("xy"),
                      sill_mat=tile_mat("bank", "xy", 0.15, 0.15, 0.003, "#7a472b", "#6e3f26", "#d9cfbb"))
        world_and_sun(sun_elev=38, sun_azi=292, sun_strength=3.2)
        bahama = principled("bahama", "#d6bf95", 0.08, coat=0.5)
        add_noise_rough(bahama, 0.1, 0.06, 5)
        plaats(inbouwbad(1.7, 0.75, 0.56, bahama, creme("xz")), 0.85, D)
        plaats(opbouw_badkraan(0.05, 0.78), 0.85, D)
        douchegordijn(1.0, 1.68, D - 0.72, 2.0, 0.62, "#f0e8d6", ("#c27f4a", "#7f9b78"), folds=0.085, rail_x=0.85, rail_len=1.7)
        plaats(wc_oud(bahama, principled("zitting", "#cbb187", 0.35)), 2.35, D)
        plaats([*zuilwastafel(bahama), *kruiskraan()], R.W, mz, rotz=-math.pi / 2)
        plaats(spiegelkast(), R.W, mz, rotz=-math.pi / 2, z=1.5)
        plaats(tl_armatuur(), R.W, mz, rotz=-math.pi / 2, z=1.86)
        cyl("rolhouder", 2.75, D - 0.07, 0.75, 0.006, 0.13, CHROOM, axis="x")
        cyl("rol", 2.77, D - 0.07, 0.74, 0.055, 0.1, principled("papier", "#f5f4f0", 0.9), axis="x")
        mat_vloer(1.1, D - 1.0, 0.62, 0.42, "#b48a58")
        mat_vloer(2.35, D - 0.68, 0.46, 0.42, "#b48a58")
        for x, h, r, c in ((0.18, 0.21, 0.032, "#2f6f9a"), (0.27, 0.17, 0.028, "#e3a83c"), (0.35, 0.12, 0.033, "#f1ece0")):
            fles(x, D - 0.05, 0.56, h, r, c)
        rounded("zeep", 1.55, D - 0.045, 0.575, 0.09, 0.06, 0.028, 0.012, principled("zeep", "#e8c7a0", 0.5), seg=3)
        handdoek_hangend(R.W - 0.03, mz + 0.55, 1.05, 0.28, 0.42, fabric("handdoek oud", "#b9784a"), rotz=-math.pi / 2)
        cyl("handdoekring", R.W - 0.04, mz + 0.55, 1.06, 0.006, 0.3, CHROOM, axis="y")
        tb = principled("tandglas", "#f3f6f4", 0.02, trans=1.0, ior=1.5)
        lathe("tandglas", [(0.0, 0.0), (0.028, 0.0), (0.032, 0.1), (0.029, 0.1), (0.025, 0.004), (0.0, 0.004)], tb, 40, loc=(R.W - 0.07, mz - 0.22, 0.85))
        cyl("tandenborstel", R.W - 0.07, mz - 0.215, 0.96, 0.005, 0.18, principled("borstel", "#3a8fd0", 0.4), seg=12)
        bollamp(1.5, D - 1.4, R.H)
        exposure, warm = 0.2, (0.98, 1.0, 1.04)
    else:
        wit = lambda ax: tile_mat("wit" + ax, ax, 0.3, 0.6, 0.002, "#efede8", "#ebe9e3", "#c9c5bd", rough=0.06, wavy=0.15)
        marmer = tile_mat("marmer", "xz", 0.6, 1.2, 0.0015, "#f1efeb", "#eeebe6", "#e0ddd6", rough=0.05, marble="#8a857e", wavy=0.08)
        vloer = tile_mat("vloer", "xy", 0.6, 0.6, 0.002, "#bdb6aa", "#b6afa3", "#a29b90", rough=0.35, mottle=("#a59d90", 0.4, 3.0), wavy=0.05)
        verf = plaster("verf", "#f3f2ef", cloud=0.02)
        R.floor_ceiling(vloer, verf)
        R.wall("front", wit("xz"), wit("xz"), 2.6)
        R.wall("back", marmer, marmer, 2.6)
        R.wall("left", wit("yz"), wit("yz"), 2.6, [raam])
        R.wall("right", wit("yz"), wit("yz"), 2.6)
        R.window_left(*raam, frame_mat=principled("kozijn zwart", "#232323", 0.45), reveal_mat=wit("xy"),
                      sill_mat=principled("bank", "#e8e3d9", 0.3))
        world_and_sun(sun_elev=38, sun_azi=292, sun_strength=3.2)
        plaats(inbouwbad(1.7, 0.75, 0.56, KERAMIEK, wit("xz"), rim_mat=principled("composiet", "#ece8e1", 0.25)), 0.85, D)
        plaats(regendouche(-0.4, 2.15, ZWART, mixz=1.0), 0.85, D)
        plaats(wandkraan(0.2, 0.78, ZWART, 0.16), 0.85, D)
        # glazen badwand met zwart wandprofiel
        box("badwand", 0.945, D - 0.75, 0.58, 0.953, D - 0.004, 2.03, shower_glass("douchglas"), bev=0.001)
        box("wandprofiel", 0.94, D - 0.025, 0.58, 0.958, D, 2.03, ZWART, bev=0.001)
        # voorzetwand met hangtoilet en eiken plank
        box("voorzetwand", 1.9, D - 0.18, 0, R.W, D, 1.1, wit("xz"), bev=0.002)
        eiken = wood("eiken", "#b88c5e", 0.45)
        box("plank", 1.9, D - 0.2, 1.1, R.W, D, 1.13, eiken, bev=0.003)
        plaats(wc_hang(KERAMIEK), 2.35, D - 0.18)
        rounded("bedieningsplaat", 2.35, D - 0.186, 0.92, 0.24, 0.012, 0.16, 0.004, ZWART, seg=3)
        plant(2.75, D - 0.1, 1.13, h=0.36, n=10)
        # dubbel meubel van 140 cm met twee opzetkommen en een lange spiegel
        plaats(wastafelmeubel(1.4, 0.46, 0.45, 0.88, eiken, principled("blad", "#ece8e1", 0.22), sinks=(-0.35, 0.35)), R.W, mz, rotz=-math.pi / 2)
        for dz in (-0.35, 0.35):
            plaats(wandkraan(0.0, 1.08, ZWART, 0.17), R.W, mz + dz, rotz=-math.pi / 2)
        plaats([box("spiegel", -0.65, -0.012, -0.375, 0.65, -0.006, 0.375, SPIEGEL, bev=0.001),
                box("spiegelplaat", -0.64, -0.006, -0.37, 0.64, 0.0, 0.37, principled("plaat", "#222222", 0.6), bev=0)], R.W, mz, rotz=-math.pi / 2, z=1.6)
        area_light("led", (R.W - 0.25, mz, 0.41), (math.pi, 0, 0), 0.04, 1.3, 6, "#ffd9b0")
        plaats(radiator(ZWART, 0.5, 1.0, 9), 0, 0.65, rotz=math.pi / 2)
        handdoek_hangend(0.06, 0.65, 1.32, 0.42, 0.55, fabric("handdoek", "#e8e3d8"), rotz=math.pi / 2, thick=0.014)
        spot_light("spot", 0.85, D - 0.5, R.H, 14)
        spot_light("spot", 2.35, D - 0.6, R.H, 12)
        spot_light("spot", 2.4, mz, R.H, 14)
        mat_vloer(1.15, D - 1.02, 0.7, 0.45, "#d8d0c2")
        handdoek_gevouwen(2.68, mz + 0.5, 0.88, 0.28, 0.2, 2, [fabric("hd1", "#e9e4da"), fabric("hd2", "#c4bcad")])
        fles(2.78, mz - 0.02, 0.88, 0.17, 0.03, "#3d3a36", cap="#1b1b1b", pump=True)
        fles(2.8, mz + 0.08, 0.88, 0.13, 0.026, "#c9bfae", cap="#1b1b1b")
        fles(0.3, D - 0.05, 0.56, 0.19, 0.03, "#f4f2ee", cap="#2a2a2a")
        fles(0.38, D - 0.05, 0.56, 0.15, 0.027, "#6b7a62", cap="#2a2a2a")
        exposure, warm = 0.35, (1.0, 1.0, 1.0)
    camera((1.5, 0.06, 1.35), (1.5, 1.0), lens=17.5, shift_y=-0.05)
    return exposure, warm


def kleine_badkamer(v):
    """1,8 x 2,3 x 2,5 m. Vóór: bad over de volle breedte met gordijn, beige tegels met bloemstrook, bruine vloer,
    zuilwastafel met tl-buis. Na: inloopdouche op de plek van het bad, groene staande tegels, zwevend eiken meubel."""
    R = Room(1.8, 2.3, 2.5)
    D = R.D
    raam = (D - 0.75, D - 0.3, 1.8, 2.3)
    mz = D - 1.3
    if v == "voor":
        beige = lambda ax: tile_mat("beige" + ax, ax, 0.15, 0.15, 0.003, "#dbc8a2", "#d2bd94", "#cbbfa8", rough=0.07,
                                    mottle=("#b9996a", 0.4, 8.0), speck=0.3, grout_dirt=0.6)
        bloem = flower_image("bloemtegel", "#dccaa4", "#7b4a2a", "#c99a4a", "#7b4a2a")
        decor = lambda ax: tile_mat("decor" + ax, ax, 0.15, 0.15, 0.003, "#ffffff", "#f6f6f6", "#cbbfa8", rough=0.06, decor_img=bloem)
        vloer = tile_mat("vloer", "xy", 0.1, 0.1, 0.003, "#7a4c30", "#6c4229", "#4b3a2e", rough=0.3, speck=0.4, wavy=0.1)
        verf = plaster("verf", "#eee4cc")
        R.floor_ceiling(vloer, plaster("plafond", "#f1ead8"))
        R.wall("front", verf, verf, 2.5)
        R.wall("back", beige("xz"), verf, 2.0)
        R.wall("left", beige("yz"), verf, 2.0, [raam])
        R.wall("right", beige("yz"), verf, 2.0)
        box("strook", 0, D - 0.004, 1.35, R.W, D, 1.5, decor("xz"), bev=0)
        box("strook", 0, 0, 1.35, 0.004, D, 1.5, decor("yz"), bev=0)
        box("strook", R.W - 0.004, 0, 1.35, R.W, D, 1.5, decor("yz"), bev=0)
        R.window_left(*raam, frame_mat=wood("kozijnhout", "#8d6744", 0.5, axis="Y"), reveal_mat=beige("xy"), mullion=False)
        world_and_sun(sun_elev=56, sun_azi=255, sun_strength=3.0)
        perg = principled("pergamon", "#e3d4b3", 0.08, coat=0.5)
        add_noise_rough(perg, 0.1, 0.06, 5)
        plaats(inbouwbad(R.W, 0.75, 0.56, perg, beige("xz")), R.W / 2, D)
        plaats(opbouw_badkraan(0.4, 0.78), R.W / 2, D)
        douchegordijn(0.04, 0.95, D - 0.72, 2.0, 0.6, "#efe3cb", ("#b98c5e", "#8fb0b6"), folds=0.08, rail_x=R.W / 2, rail_len=R.W)
        fles(0.95, D - 0.05, 0.56, 0.2, 0.03, "#3f7fa8")
        fles(1.05, D - 0.05, 0.56, 0.16, 0.028, "#e8b04a")
        plaats([*zuilwastafel(perg, 0.52, 0.42), *kruiskraan()], R.W, mz, rotz=-math.pi / 2)
        plaats([box("spiegel", -0.25, -0.008, -0.3, 0.25, -0.003, 0.3, SPIEGEL, bev=0.0015)], R.W, mz, rotz=-math.pi / 2, z=1.48)
        plaats(tl_armatuur(), R.W, mz, rotz=-math.pi / 2, z=1.86)
        glas_pl = principled("planchet", "#d5e8df", 0.02, trans=1.0)
        box("planchet", R.W - 0.12, mz - 0.25, 1.1, R.W, mz + 0.25, 1.108, glas_pl, bev=0.002)
        fles(R.W - 0.05, mz - 0.12, 1.108, 0.13, 0.022, "#d24b6a")
        fles(R.W - 0.05, mz + 0.1, 1.108, 0.09, 0.03, "#f2f0e8")
        rounded("zeep", R.W - 0.06, mz + 0.2, 0.86, 0.08, 0.06, 0.026, 0.011, principled("zeep", "#efd9b8", 0.5), seg=3)
        cyl("haakje", 0.02, 0.35, 1.62, 0.008, 0.05, CHROOM, axis="x")
        handdoek_hangend(0.03, 0.35, 1.62, 0.32, 0.55, fabric("handdoek oud", "#c26d4a"), rotz=math.pi / 2)
        mat_vloer(0.7, D - 1.15, 0.6, 0.42, "#c6a26a")
        bollamp(R.W / 2, D - 1.3, R.H)
        exposure, warm = 0.0, (0.97, 1.0, 1.05)
    else:
        wit = lambda ax: tile_mat("wit" + ax, ax, 0.3, 0.6, 0.002, "#efede8", "#ebe9e3", "#c9c5bd", rough=0.06, wavy=0.15)
        groen = tile_mat("groen", "xz", 0.075, 0.3, 0.002, "#b3c0b0", "#bfcabb", "#d8dad3", rough=0.05, wavy=0.5,
                         mottle=("#9aab98", 0.5, 14.0))
        vloer = tile_mat("vloer", "xy", 0.6, 0.6, 0.002, "#b5b0a8", "#aea9a0", "#9f9b94", rough=0.35, mottle=("#a39e95", 0.4, 3.0), wavy=0.05)
        verf = plaster("verf", "#f3f2ef", cloud=0.02)
        R.floor_ceiling(vloer, verf)
        nis = (0.25, 0.75, 1.0, 1.3)
        R.wall("front", wit("xz"), wit("xz"), 2.5)
        # achterwand met nis
        for (a, b, c, d) in ((0, R.W, 0, nis[2]), (0, R.W, nis[3], R.H), (0, nis[0], nis[2], nis[3]), (nis[1], R.W, nis[2], nis[3])):
            box("wand", a, D, c, b, D + 0.12, d, groen, bev=0)
        box("nis", nis[0], D + 0.09, nis[2], nis[1], D + 0.1, nis[3], groen, bev=0)
        box("nisbodem", nis[0], D, nis[2] - 0.01, nis[1], D + 0.09, nis[2], groen, bev=0.002)
        box("niskant", nis[0], D, nis[3], nis[1], D + 0.09, nis[3] + 0.01, groen, bev=0)
        box("niskant", nis[0] - 0.01, D, nis[2], nis[0], D + 0.09, nis[3], groen, bev=0)
        box("niskant", nis[1], D, nis[2], nis[1] + 0.01, D + 0.09, nis[3], groen, bev=0)
        R.wall("left", wit("yz"), wit("yz"), 2.5, [raam])
        R.wall("right", wit("yz"), wit("yz"), 2.5)
        R.window_left(*raam, frame_mat=principled("kozijn", "#f2f1ee", 0.4), reveal_mat=wit("xy"), mullion=False)
        world_and_sun(sun_elev=56, sun_azi=255, sun_strength=3.0)
        plaats(regendouche(-0.35, 2.12, ZWART, mixz=1.05), 0.9, D)
        box("goot", 0.1, D - 0.115, 0.0, 1.0, D - 0.045, 0.002, ZWART, bev=0.0005)
        box("douchewand", 1.116, D - 0.95, 0.0, 1.124, D - 0.004, 2.0, shower_glass("douchglas"), bev=0.001)
        box("wandprofiel", 1.11, D - 0.025, 0.0, 1.13, D, 2.0, ZWART, bev=0.001)
        eiken = wood("eiken", "#b88c5e", 0.45)
        box("plank", 1.18, D - 0.18, 1.18, R.W, D, 1.22, eiken, bev=0.003)
        plant(1.36, D - 0.09, 1.22, h=0.28, n=8)
        handdoek_gevouwen(1.62, D - 0.1, 1.22, 0.24, 0.16, 2, [fabric("hd1", "#e9e4da"), fabric("hd2", "#c9cfc4")])
        fles(0.4, D + 0.045, 1.0, 0.15, 0.026, "#ffffff", cap="#1b1b1b", pump=True)
        fles(0.52, D + 0.045, 1.0, 0.13, 0.024, "#5b6b5a", cap="#1b1b1b")
        plaats(wastafelmeubel(0.6, 0.42, 0.42, 0.86, eiken, principled("solid", "#f4f3f0", 0.32), bowl="geintegreerd"), R.W, mz, rotz=-math.pi / 2)
        kr = [cyl("kraan", 0, -0.06, 1.0, 0.016, 0.28, ZWART, r2=0.018),
              tube("uitloop", [(0, -0.06, 1.13), (0, -0.09, 1.18), (0, -0.18, 1.17), (0, -0.22, 1.12)], 0.011, ZWART)]
        plaats(kr, R.W, mz, rotz=-math.pi / 2)
        plaats([box("spiegel", -0.3, -0.012, -0.4, 0.3, -0.006, 0.4, SPIEGEL, bev=0.001)], R.W, mz, rotz=-math.pi / 2, z=1.5)
        area_light("led", (R.W - 0.24, mz, 0.4), (math.pi, 0, 0), 0.03, 0.5, 4, "#ffd9b0")
        fles(R.W - 0.08, mz + 0.2, 0.86, 0.15, 0.028, "#3d3a36", cap="#1b1b1b", pump=True)
        lathe("beker", [(0.0, 0.0), (0.027, 0.0), (0.03, 0.09), (0.027, 0.09), (0.024, 0.006), (0.0, 0.006)], principled("beker", "#d9d3c8", 0.6), 40, loc=(R.W - 0.08, mz - 0.22, 0.86))
        plaats(radiator(ZWART, 0.45, 0.9, 7, 0.45), 0, D - 1.45, rotz=math.pi / 2)
        handdoek_hangend(0.06, D - 1.45, 1.2, 0.38, 0.5, fabric("handdoek", "#e8e3d8"), rotz=math.pi / 2, thick=0.014)
        teak = wood("teak", "#a7784c", 0.6, axis="Y")
        for i in range(7):
            box("lat", 0.62 + i * 0.075, D - 1.42, 0.0, 0.68 + i * 0.075, D - 0.97, 0.022, teak, bev=0.003)
        spot_light("spot", 0.9, D - 0.45, R.H, 13)
        spot_light("spot", 1.3, D - 1.55, R.H, 11)
        exposure, warm = 0.6, (1.0, 1.0, 1.0)
    camera((0.86, 0.06, 1.32), (0.95, 1.0), lens=16.5, shift_y=-0.04)
    return exposure, warm


def toiletruimte(v):
    """1,0 x 1,6 x 2,5 m, klein matglazen raampje hoog in de linkerwand. Vóór: bruine tegels tot 1,5 m met een
    ruitjesstrook, geel behang, staand toilet met reservoir, fonteintje met één kraan. Na: groene staande tegels
    op de achterwand, hangtoilet in een voorzetwand met eiken plank, fontein op een plank, ronde spiegel."""
    R = Room(1.0, 1.6, 2.5)
    D = R.D
    raam = (0.95, 1.4, 1.78, 2.25)
    fy = 0.55  # fontein aan de linkerwand
    if v == "voor":
        bruin = lambda ax: tile_mat("bruin" + ax, ax, 0.15, 0.15, 0.003, "#6f4428", "#674026", "#d8cfbd", rough=0.07,
                                    mottle=("#583520", 0.4, 7.0), speck=0.25, grout_dirt=0.5)
        ruit = ruit_image("ruittegel", "#dcc9a0", "#6f4428")
        decor = lambda ax: tile_mat("decor" + ax, ax, 0.15, 0.15, 0.003, "#ffffff", "#f6f6f6", "#e0d8c8", rough=0.06, decor_img=ruit)
        vloer = tile_mat("vloer", "xy", 0.2, 0.2, 0.004, "#5e3d2a", "#553624", "#3f3229", rough=0.35, speck=0.4, wavy=0.1)
        R.floor_ceiling(vloer, plaster("plafond", "#efe8d6"))
        verf = plaster("verf", "#ede5d0")
        R.wall("front", verf, verf, 2.5)
        R.wall("back", bruin("xz"), behang("behang x", "x"), 1.5)
        R.wall("left", bruin("yz"), behang("behang y", "y"), 1.5, [raam])
        R.wall("right", bruin("yz"), behang("behang y2", "y"), 1.5)
        box("strook", 0, D - 0.004, 1.2, R.W, D, 1.35, decor("xz"), bev=0)
        box("strook", 0, 0, 1.2, 0.004, D, 1.35, decor("yz"), bev=0)
        box("strook", R.W - 0.004, 0, 1.2, R.W, D, 1.35, decor("yz"), bev=0)
        grenen = wood("grenen", "#c08a52", 0.5, axis="X", coat=0.3)
        grenen_y = wood("grenen y", "#c08a52", 0.5, axis="Y", coat=0.3)
        box("lat", 0, D - 0.02, 1.5, R.W, D, 1.53, grenen, bev=0.004)
        box("lat", 0, 0, 1.5, 0.02, D, 1.53, grenen_y, bev=0.004)
        box("lat", R.W - 0.02, 0, 1.5, R.W, D, 1.53, grenen_y, bev=0.004)
        R.window_left(*raam, frame_mat=wood("kozijnhout", "#8d6744", 0.5, axis="Y"), reveal_mat=verf, mullion=False, glass=matglas("matglas"))
        world_and_sun(sun_elev=48, sun_azi=300, sun_strength=3.0)
        bahama = principled("bahama", "#d6bf95", 0.08, coat=0.5)
        add_noise_rough(bahama, 0.1, 0.06, 5)
        plaats(wc_oud(bahama, principled("zitting", "#cbb187", 0.35)), 0.5, D)
        plaats([*fonteintje(bahama, 0.34, 0.22, 0.85), *fonteinkraan(0.85)], 0, fy, rotz=math.pi / 2)
        # rolhouder aan de rechterwand
        box("rolbeugel", R.W - 0.07, 1.04, 0.745, R.W, 1.06, 0.755, CHROOM, bev=0.002)
        cyl("rolhouder", R.W - 0.07, 1.1, 0.75, 0.006, 0.13, CHROOM, axis="y")
        cyl("rol", R.W - 0.07, 1.11, 0.74, 0.055, 0.1, principled("papier", "#f5f4f0", 0.9), axis="y")
        fles(0.36, D - 0.09, 0.813, 0.17, 0.03, "#7fb07a", cap="#e9e6dd")
        mat_vloer(0.5, D - 0.5, 0.46, 0.34, "#b77b4a")
        bollamp(0.5, 0.75, R.H)
        exposure, warm = -0.1, (0.98, 1.0, 1.04)
    else:
        groen = tile_mat("groen", "xz", 0.075, 0.3, 0.002, "#3f5d4c", "#456452", "#aab3a8", rough=0.05, wavy=0.5,
                         mottle=("#34503f", 0.45, 14.0))
        verf = plaster("verf", "#efebe4", cloud=0.02)
        vloer = tile_mat("vloer", "xy", 0.6, 0.6, 0.002, "#d9d2c6", "#d5cec2", "#c7c0b3", rough=0.3, wavy=0.05,
                         chips=("#8b8070", "#b9ab95", "#6f6a63", "#f2eee7", "#a99c88"))
        R.floor_ceiling(vloer, plaster("plafond", "#f4f3f0", cloud=0.015))
        R.wall("front", verf, verf, 2.5)
        R.wall("back", groen, groen, 2.5)
        R.wall("left", verf, verf, 2.5, [raam])
        R.wall("right", verf, verf, 2.5)
        R.window_left(*raam, frame_mat=principled("kozijn", "#f2f1ee", 0.4), reveal_mat=verf, mullion=False, glass=matglas("matglas"))
        world_and_sun(sun_elev=48, sun_azi=300, sun_strength=3.0)
        box("voorzetwand", 0, D - 0.2, 0, R.W, D, 1.15, groen, bev=0.002)
        eiken = wood("eiken", "#b88c5e", 0.45)
        box("plank", 0, D - 0.22, 1.15, R.W, D, 1.18, eiken, bev=0.003)
        plaats(wc_hang(KERAMIEK), 0.5, D - 0.2)
        rounded("bedieningsplaat", 0.5, D - 0.206, 0.98, 0.24, 0.012, 0.16, 0.004, ZWART, seg=3)
        plant(0.2, D - 0.1, 1.18, h=0.34, n=9, pot="#c9b9a3")
        fles(0.82, D - 0.1, 1.18, 0.16, 0.03, "#2b2b2b", cap="#151515", pump=True)
        plaats([*fontein_blok(eiken), *wandkraan(0.0, 0.98, ZWART, 0.13)], 0, fy, rotz=math.pi / 2)
        plaats(ronde_spiegel(0.21, ZWART), 0, fy, rotz=math.pi / 2, z=1.45)
        plaats(wandlamp(0.0, 1.93, ZWART), 0, fy, rotz=math.pi / 2)
        box("rolbeugel", R.W - 0.07, 1.04, 0.745, R.W, 1.06, 0.755, ZWART, bev=0.002)
        cyl("rolhouder", R.W - 0.07, 1.1, 0.75, 0.006, 0.13, ZWART, axis="y")
        cyl("rol", R.W - 0.07, 1.11, 0.74, 0.055, 0.1, principled("papier", "#f5f4f0", 0.9), axis="y")
        handdoek_hangend(0.03, fy - 0.33, 1.05, 0.22, 0.3, fabric("gastendoekje", "#d9d3c6"), rotz=math.pi / 2)
        cyl("handdoekhaak", 0.02, fy - 0.33, 1.06, 0.006, 0.04, ZWART, axis="x")
        spot_light("spot", 0.5, D - 0.4, R.H, 9)
        spot_light("spot", 0.5, 0.7, R.H, 8)
        exposure, warm = 0.4, (1.0, 1.0, 1.0)
    camera((0.5, 0.05, 1.28), (0.5, 1.0), lens=15.0, shift_y=-0.11)
    return exposure, warm


def zolderbadkamer(v):
    """2,8 x 2,4 m, knieschot van 1,0 m aan de rechterkant, dak loopt op tot 2,5 m bij x = 1,4 m, dakraam boven het bad.
    Vóór: grenen schrootjes, douchecabine met kunststof panelen, ingebouwd bad langs het knieschot, zuilwastafel.
    Na: gestuct dak, inloopdouche met glaswand, vrijstaand bad onder het dakraam, zwevend eiken meubel, messing."""
    R = Room(2.8, 2.4, 2.5)
    W, D, H = R.W, R.D, R.H
    knie, xk = 1.0, 1.4
    a = math.atan2(H - knie, W - xk)
    Ls = math.hypot(H - knie, W - xk)
    hu0, hu1, hy0, hy1 = 0.55, 1.55, 1.0, 1.75  # dakraam (langs de helling vanaf de knik, en in de diepte)
    T = 0.16

    def dak(name, u0, u1, y0, y1, t0, t1, mat, bev=0.0):
        o = box(name, u0, y0, t0, u1, y1, t1, mat, bev=bev)
        o.location = (xk, 0, H)
        o.rotation_euler = (0, a, 0)
        return o

    def dakvlak(mat):
        for (u0, u1, y0, y1) in ((-0.1, Ls + 0.2, -0.3, hy0), (-0.1, Ls + 0.2, hy1, D + 0.2), (-0.1, hu0, hy0, hy1), (hu1, Ls + 0.2, hy0, hy1)):
            dak("dak", u0, u1, y0, y1, 0, T, mat)

    def dakraam(frame):
        fw = 0.055
        for (u0, u1, y0, y1) in ((hu0, hu1, hy0, hy0 + fw), (hu0, hu1, hy1 - fw, hy1), (hu0, hu0 + fw, hy0, hy1), (hu1 - fw, hu1, hy0, hy1)):
            dak("dakraamkozijn", u0, u1, y0, y1, 0.06, 0.13, frame, bev=0.003)
        dak("dakraamglas", hu0 + 0.01, hu1 - 0.01, hy0 + 0.01, hy1 - 0.01, 0.1, 0.104, window_glass("dakglas"))
        ld = bpy.data.lights.new("portaal", "AREA")
        ld.shape = "RECTANGLE"; ld.size = hu1 - hu0; ld.size_y = hy1 - hy0; ld.cycles.is_portal = True
        lo = bpy.data.objects.new("portaal", ld)
        uc, yc, t = (hu0 + hu1) / 2, (hy0 + hy1) / 2, T + 0.05
        lo.location = (xk + uc * math.cos(a) + t * math.sin(a), yc, H - uc * math.sin(a) + t * math.cos(a))
        lo.rotation_euler = (0, a, 0)
        link(lo)

    box("vloerplaat", -0.2, -0.3, -0.1, W + 0.2, D + 0.2, -0.02, principled("ondervloer", "#555555", 0.9), bev=0)
    if v == "voor":
        beige = lambda ax: tile_mat("beige" + ax, ax, 0.15, 0.15, 0.003, "#dccaa6", "#d4c19b", "#efe8da", rough=0.07,
                                    mottle=("#b89a6c", 0.4, 8.0), speck=0.25, grout_dirt=0.5)
        bruin = lambda ax: tile_mat("bruin" + ax, ax, 0.15, 0.03, 0.003, "#8a5a38", "#80522f", "#e3dccd", rough=0.06)
        vloer = tile_mat("vloer", "xy", 0.2, 0.2, 0.004, "#6e4630", "#653f2a", "#4a3a2e", rough=0.35, speck=0.4, wavy=0.1)
        verf = plaster("verf", "#efe6cf")
        box("vloer", -0.2, -0.3, -0.02, W + 0.2, D + 0.2, 0.0, vloer, bev=0)
        R.wall("front", verf, verf, H)
        R.wall("back", beige("xz"), verf, 1.2)
        R.wall("left", beige("yz"), verf, 1.2)
        box("knieschot", W, -0.12, 0, W + 0.12, D + 0.12, knie + 0.06, beige("yz"), bev=0)
        box("strook", 0, D - 0.004, 1.2, W, D, 1.23, bruin("xz"), bev=0)
        box("strook", 0, 0, 1.2, 0.004, D, 1.23, bruin("yz"), bev=0)
        # dakbeschot en grenen schrootjes (echte planken met een v-groef ertussen), plafond en schuinte
        beschot = principled("beschot", "#4a3422", 0.8)
        box("plafond", -0.12, -0.3, H, xk + 0.12, D + 0.2, H + T, beschot, bev=0)
        dakvlak(beschot)
        tints = [wood("schroot%d" % i, c, 0.42, axis="Y", coat=0.35) for i, c in enumerate(("#c99a62", "#c2915a", "#cfa36c", "#bf8d55"))]
        pw, gap = 0.092, 0.005
        n = 0
        x = 0.0
        while x < xk:
            box("schroot", x, -0.12, H - 0.012, min(x + pw, xk), D + 0.12, H, tints[n % 4], bev=0.002); x += pw + gap; n += 1
        u = 0.0
        while u < Ls:
            u1 = min(u + pw, Ls)
            if u1 > hu0 and u < hu1:
                spans = ((-0.12, hy0), (hy1, D + 0.12))
            else:
                spans = ((-0.12, D + 0.12),)
            for y0, y1 in spans:
                dak("schroot", u, u1, y0, y1, -0.012, 0.0, tints[n % 4], bev=0.002)
            u += pw + gap; n += 1
        # dagkanten van het dakraam in grenen
        dk = wood("dagkant", "#c99a62", 0.42, axis="Y", coat=0.35)
        for (u0, u1, y0, y1) in ((hu0, hu1, hy0, hy0 + 0.012), (hu0, hu1, hy1 - 0.012, hy1), (hu0, hu0 + 0.012, hy0, hy1), (hu1 - 0.012, hu1, hy0, hy1)):
            dak("dagkant", u0, u1, y0, y1, -0.012, 0.07, dk)
        dakraam(wood("dakraamhout", "#a8784a", 0.45, axis="Y"))
        world_and_sun(sun_elev=55, sun_azi=70, sun_strength=3.0)
        perg = principled("pergamon", "#e3d4b3", 0.08, coat=0.5)
        add_noise_rough(perg, 0.1, 0.06, 5)
        # douchecabine 80 x 80 met verhoogde bak en kunststof panelen in aluminium profiel
        bak = box("douchebak", 0, D - 0.82, 0, 0.82, D, 0.1, perg, bev=0.01, seg=3)
        carve(bak, rounded("bakvorm", 0.41, D - 0.41, 0.12, 0.72, 0.72, 0.06, 0.03, perg, seg=4))
        cyl("bakafvoer", 0.41, D - 0.41, 0.081, 0.03, 0.003, CHROOM)
        alu = principled("aluminium", "#c9ccd0", 0.3, metal=1.0)
        pan = kunststof_paneel("paneel", "#ddd2b9")
        box("paneel", 0.807, D - 0.8, 0.1, 0.813, D - 0.02, 1.84, pan, bev=0)
        box("paneel", 0.02, D - 0.813, 0.1, 0.8, D - 0.807, 1.84, pan, bev=0)
        for (x0, y0, x1, y1) in ((0.79, D - 0.83, 0.83, D - 0.79), (0.79, D - 0.04, 0.83, D), (0.0, D - 0.83, 0.04, D - 0.79)):
            box("profiel", x0, y0, 0.1, x1, y1, 1.86, alu, bev=0.002)
        box("profiel", 0.79, D - 0.83, 1.83, 0.83, D, 1.86, alu, bev=0.002)
        box("profiel", 0.0, D - 0.83, 1.83, 0.83, D - 0.79, 1.86, alu, bev=0.002)
        box("profiel", 0.04, D - 0.83, 0.95, 0.79, D - 0.79, 0.97, alu, bev=0.002)
        plaats(opbouw_badkraan(0.0, 1.0, uitloop=False), 0.35, D)
        # ingebouwd bad langs het knieschot, kraan aan de kopse kant
        plaats(inbouwbad(1.7, 0.75, 0.56, perg, beige("yz")), W, D - 0.85, rotz=-math.pi / 2)
        plaats(opbouw_badkraan(0.0, 0.76, hand=False), W - 0.375, D)
        fles(W - 0.66, D - 0.05, 0.56, 0.2, 0.03, "#3f7fa8")
        fles(W - 0.58, D - 0.05, 0.56, 0.15, 0.028, "#e8b04a")
        # zuilwastafel met spiegelkastje en tl-buis
        wx = 1.45
        plaats([*zuilwastafel(perg, 0.55, 0.42), *kruiskraan()], wx, D)
        plaats(spiegelkast(0.5, 0.55, 0.13), wx, D, z=1.5)
        plaats(tl_armatuur(0.5), wx, D, z=1.86)
        rounded("zeep", wx + 0.2, D - 0.05, 0.86, 0.08, 0.06, 0.026, 0.011, principled("zeep", "#efd9b8", 0.5), seg=3)
        cyl("handdoekring", 1.88, D - 0.04, 1.06, 0.006, 0.3, CHROOM, axis="x")
        handdoek_hangend(1.88, D - 0.03, 1.05, 0.28, 0.45, fabric("handdoek oud", "#c78a4a"))
        mat_vloer(1.62, 1.25, 0.6, 0.42, "#9a6b45", rotz=math.pi / 2)
        bollamp(0.8, 1.0, H)
        exposure, warm = 0.15, (0.98, 1.0, 1.04)
    else:
        zel = lambda ax: tile_mat("zellige" + ax, ax, 0.1, 0.1, 0.002, "#ebe4d5", "#e1d7c3", "#d9d2c4", rough=0.04, wavy=0.9,
                                  mottle=("#d2c3a6", 0.55, 12.0))
        verf = plaster("verf", "#f3f1ec", cloud=0.02)
        vloer = tile_mat("vloer", "xy", 1.2, 0.2, 0.002, "#b89470", "#a8835f", "#8f7a64", rough=0.4, wavy=0.05, bond=0.5,
                         grain="#8a6a48", mottle=("#9c7a55", 0.3, 4.0))
        box("vloer", -0.2, -0.3, -0.02, W + 0.2, D + 0.2, 0.0, vloer, bev=0)
        R.wall("front", verf, verf, H)
        R.wall("back", verf, verf, H)
        R.wall("left", verf, verf, H)
        box("knieschot", W, -0.12, 0, W + 0.12, D + 0.12, knie + 0.06, verf, bev=0)
        box("plafond", -0.12, -0.3, H, xk + 0.12, D + 0.2, H + T, verf, bev=0)
        dakvlak(verf)
        dakraam(principled("dakraamkozijn", "#ecebe7", 0.35))
        world_and_sun(sun_elev=55, sun_azi=70, sun_strength=3.0)
        # inloopdouche in de hoek met lichte handgemaakte tegels en een glaswand in zwart profiel
        box("zellige", 0, D - 0.008, 0, 0.95, D, H, zel("xz"), bev=0)
        box("zellige", 0, D - 0.95, 0, 0.008, D, H, zel("yz"), bev=0)
        plaats(regendouche(0.0, 2.12, MESSING, reach=0.34, r=0.14, mixz=1.05), 0.42, D - 0.008)
        box("goot", 0.1, D - 0.11, 0.0, 0.8, D - 0.05, 0.002, MESSING, bev=0.0005)
        box("douchewand", 0.946, D - 0.95, 0.0, 0.954, D - 0.008, 2.0, shower_glass("douchglas"), bev=0.001)
        for (x0, y0, z0, x1, y1, z1) in ((0.94, D - 0.03, 0, 0.96, D, 2.0), (0.94, D - 0.95, 0, 0.96, D - 0.932, 2.0),
                                         (0.94, D - 0.95, 1.985, 0.96, D, 2.0), (0.94, D - 0.95, 0, 0.96, D, 0.015)):
            box("wandprofiel", x0, y0, z0, x1, y1, z1, ZWART, bev=0.001)
        fles(0.2, D - 0.05, 0.0, 0.2, 0.03, "#f4f2ee", cap="#2a2a2a")
        fles(0.29, D - 0.05, 0.0, 0.16, 0.027, "#6b7a62", cap="#2a2a2a")
        # vrijstaand bad onder het dakraam met staande badkraan
        vrijstaand_bad(2.2, 1.4, principled("composiet", "#f2f0eb", 0.15, coat=0.4))
        badvuller(1.7, 1.4, MESSING)
        # zwevend eiken meubel met ronde opzetkom, wandkraan, ronde spiegel en twee wandlampjes
        eiken = wood("eiken", "#b88c5e", 0.45)
        wx = 1.45
        plaats(wastafelmeubel(0.8, 0.45, 0.38, 0.86, eiken, principled("blad", "#e9e4da", 0.3), sinks=(0.0,)), wx, D)
        plaats(wandkraan(0.0, 1.1, MESSING, 0.17), wx, D)
        plaats(ronde_spiegel(0.29, MESSING), wx, D, z=1.58)
        plaats([*wandlamp(-0.37, 1.6, MESSING), *wandlamp(0.37, 1.6, MESSING)], wx, D)
        handdoek_gevouwen(wx + 0.3, D - 0.24, 0.86, 0.17, 0.26, 2, [fabric("hd1", "#e9e4da"), fabric("hd2", "#cdbfa8")])
        fles(wx - 0.3, D - 0.15, 0.86, 0.16, 0.03, "#3d3a36", cap="#b08a4a", pump=True)
        plant(2.55, D - 0.22, 0.0, h=0.5, n=12, pot="#d6cfc2", potr=0.11, poth=0.24)
        mat_vloer(1.45, 1.35, 0.42, 0.65, "#e2dbcd")
        spot_light("spot", 0.45, D - 0.45, H, 10)
        spot_light("spot", 1.0, 0.95, H, 9)
        exposure, warm = 0.3, (1.0, 1.0, 1.0)
    camera((1.5, 0.06, 1.38), (1.45, 1.0), lens=16.5, shift_y=-0.03)
    return exposure, warm


SCENES = {"gezinsbadkamer": gezinsbadkamer, "kleine-badkamer": kleine_badkamer, "toiletruimte": toiletruimte,
          "zolderbadkamer": zolderbadkamer}
exposure, warm = SCENES[SCENE](V)
render_settings(exposure + arg("--exp", 0.0))
render_and_export(f"b5-{SCENE}-{V}", warm)
