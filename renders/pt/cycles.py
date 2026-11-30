"""Rendert een geëxporteerde badkamerscène (renders/pt-export.js) met Blender Cycles.

    "/Applications/Blender 4.5.app/Contents/MacOS/Blender" -b --factory-startup -t 3 \
        --python renders/pt/cycles.py -- <map>/<naam>.scene <uit.pfm> [samples] [breedte] [hoogte]

Bouwt de driehoeken, Principled-materialen (met de procedurele texturen uit de
export), het matglazen raam als daglichtbron, de inbouwspots als spotlampen en
de camera (met shift-lens) na in Blender, rendert met Cycles op de CPU met
OpenImageDenoise en schrijft lineair HDR als PFM. De camera-nabewerking
(belichting, AgX, lensgloed, korrel) doet daarna `pt develop --denoise 0`.
"""
import math
import os
import sys

import bpy
import numpy as np

args = sys.argv[sys.argv.index("--") + 1:]
SCENE = args[0]
OUT = args[1]
SAMPLES = int(args[2]) if len(args) > 2 else 512
WIDTH = int(args[3]) if len(args) > 3 else 1600
HEIGHT = int(args[4]) if len(args) > 4 else 1067

WINDOW = 40.0      # emissiesterkte van het matglas (schaal maakt niet uit: develop belicht)
DIR = os.path.dirname(SCENE)
BASE = os.path.basename(SCENE)[:-len(".scene")]


def floats(s):
    return [float(v) for v in s.split(",")]


# ------------------------------------------------------------------ inlezen
cam = {}
texs, mats, opts = {}, {}, {}
for line in open(SCENE):
    parts = line.split()
    if not parts:
        continue
    kind = parts[0]
    rest = parts[1:]
    idx = None
    if kind in ("tex", "mat"):
        idx = int(rest[0])
        rest = rest[1:]
    kv = dict(p.split("=", 1) for p in rest if "=" in p)
    if kind == "camera":
        cam = {k: floats(v) for k, v in kv.items()}
    elif kind == "tex":
        texs[idx] = kv
    elif kind == "mat":
        mats[idx] = kv
    elif kind == "opt":
        opts.update(kv)

down = float(opts.get("down", 6))
generic = float(opts.get("generic", 0.25))

raw = open(os.path.join(DIR, BASE + ".geo"), "rb").read()
nt = int(np.frombuffer(raw, np.int32, 1, 0)[0])
P = np.frombuffer(raw, np.float32, nt * 9, 4).reshape(-1, 3)
N = np.frombuffer(raw, np.float32, nt * 9, 4 + nt * 36).reshape(-1, 3)
UV = np.frombuffer(raw, np.float32, nt * 6, 4 + nt * 72).reshape(-1, 2)
M = np.frombuffer(raw, np.int32, nt, 4 + nt * 96)


def zup(a):
    # three.js (y omhoog) -> Blender (z omhoog)
    return np.stack([a[:, 0], -a[:, 2], a[:, 1]], 1)


P = zup(P)
N = zup(N)

# ------------------------------------------------------------------ scène leeg
bpy.ops.wm.read_factory_settings(use_empty=True)
scn = bpy.context.scene
world = bpy.data.worlds.new("wereld")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[1].default_value = 0.0
scn.world = world

# ------------------------------------------------------------------ texturen
images = {}


def image(i):
    if i in images:
        return images[i]
    t = texs[i]
    w, h = int(t["w"]), int(t["h"])
    px = np.fromfile(os.path.join(DIR, t["file"]), np.uint8)[: w * h * 4].reshape(h, w, 4)
    if int(t.get("flipy", 1)):
        px = px[::-1]  # canvas-rij 0 is boven; Blender begint onder
    img = bpy.data.images.new(f"tex{i}", w, h, alpha=False)
    img.colorspace_settings.name = "sRGB" if int(t["srgb"]) else "Non-Color"
    img.pixels.foreach_set((px.astype(np.float32) / 255.0).ravel())
    img.pack()
    images[i] = img
    return img


def tex_node(nt_, i, link_uv):
    t = texs[i]
    m = floats(t["matrix"])
    n = nt_.nodes.new("ShaderNodeTexImage")
    n.image = image(i)
    n.interpolation = "Linear"
    n.extension = "REPEAT" if int(t["wrap"]) else "EXTEND"
    mp = nt_.nodes.new("ShaderNodeMapping")
    mp.vector_type = "POINT"
    mp.inputs["Location"].default_value = (m[6], m[7], 0)
    mp.inputs["Scale"].default_value = (m[0], m[4], 1)
    nt_.links.new(link_uv, mp.inputs["Vector"])
    nt_.links.new(mp.outputs["Vector"], n.inputs["Vector"])
    return n


# ------------------------------------------------------------------ materialen
def lin(c, t):
    return [1 + (x - 1) * t for x in c]


bmats = {}
for i, kv in mats.items():
    m = bpy.data.materials.new(f"m{i}")
    m.use_nodes = True
    tree = m.node_tree
    nodes, links = tree.nodes, tree.links
    out = nodes["Material Output"]
    bsdf = nodes["Principled BSDF"]
    typ = kv["type"]
    if typ == "mirror":
        bsdf.inputs["Base Color"].default_value = (0.80, 0.83, 0.81, 1)
        bsdf.inputs["Metallic"].default_value = 1.0
        bsdf.inputs["Roughness"].default_value = 0.0
    elif typ == "glass":
        tint = lin(floats(kv["color"]), 0.12)
        bsdf.inputs["Base Color"].default_value = (*tint, 1)
        bsdf.inputs["Transmission Weight"].default_value = 1.0
        bsdf.inputs["Roughness"].default_value = 0.0
        bsdf.inputs["IOR"].default_value = 1.5
        # schaduwstralen gaan door het glas (anders zwarte schaduw achter de douchewand)
        lp = nodes.new("ShaderNodeLightPath")
        tr = nodes.new("ShaderNodeBsdfTransparent")
        tr.inputs["Color"].default_value = (*[x * 0.92 for x in tint], 1)
        mix = nodes.new("ShaderNodeMixShader")
        links.new(lp.outputs["Is Shadow Ray"], mix.inputs["Fac"])
        links.new(bsdf.outputs["BSDF"], mix.inputs[1])
        links.new(tr.outputs["BSDF"], mix.inputs[2])
        links.new(mix.outputs["Shader"], out.inputs["Surface"])
    else:
        uvn = nodes.new("ShaderNodeUVMap")
        uv_out = uvn.outputs["UV"]
        col = floats(kv["color"])
        if int(float(kv.get("map", -1))) >= 0:
            tn = tex_node(tree, int(float(kv["map"])), uv_out)
            mul = nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"
            mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            mul.inputs[6].default_value = (*col, 1)
            links.new(tn.outputs["Color"], mul.inputs[7])
            links.new(mul.outputs[2], bsdf.inputs["Base Color"])
        else:
            bsdf.inputs["Base Color"].default_value = (*col, 1)
        rough = float(kv.get("rough", 1))
        if int(float(kv.get("rmap", -1))) >= 0:
            tn = tex_node(tree, int(float(kv["rmap"])), uv_out)
            sep = nodes.new("ShaderNodeSeparateColor")
            mth = nodes.new("ShaderNodeMath")
            mth.operation = "MULTIPLY"
            mth.inputs[1].default_value = rough
            links.new(tn.outputs["Color"], sep.inputs["Color"])
            links.new(sep.outputs["Green"], mth.inputs[0])
            links.new(mth.outputs["Value"], bsdf.inputs["Roughness"])
        else:
            bsdf.inputs["Roughness"].default_value = max(rough, 0.02)
        bsdf.inputs["Metallic"].default_value = float(kv.get("metal", 0))
        if int(float(kv.get("nmap", -1))) >= 0:
            tn = tex_node(tree, int(float(kv["nmap"])), uv_out)
            nm = nodes.new("ShaderNodeNormalMap")
            nm.uv_map = "UVMap"
            nm.inputs["Strength"].default_value = floats(kv.get("ns", "1,1"))[0]
            links.new(tn.outputs["Color"], nm.inputs["Color"])
            links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
        cc = float(kv.get("cc", 0))
        if cc > 0:
            bsdf.inputs["Coat Weight"].default_value = cc
            bsdf.inputs["Coat Roughness"].default_value = float(kv.get("ccr", 0.03))
        op = float(kv.get("opacity", 1))
        if op < 1:
            bsdf.inputs["Alpha"].default_value = op
        e = floats(kv.get("emit", "0,0,0"))
        light = kv.get("light", "")
        if max(e) > 0:
            if light == "window":
                ec, es = (0.93, 0.98, 1.06), WINDOW
            elif light == "down":
                ec, es = (1.0, 0.74, 0.47), WINDOW * down * 0.6
            elif light == "none":
                ec, es = (1.0, 0.8, 0.6), WINDOW * 0.3
            else:
                ec, es = e, WINDOW * generic
            bsdf.inputs["Emission Color"].default_value = (*ec, 1)
            bsdf.inputs["Emission Strength"].default_value = es
    m.diffuse_color = (0.8, 0.8, 0.8, 1)
    bmats[i] = (m, kv)

# ------------------------------------------------------------------ geometrie
coll = scn.collection
for i in np.unique(M):
    sel = np.where(M == i)[0]
    if i not in bmats:
        continue
    vidx = (sel[:, None] * 3 + np.arange(3)[None, :]).ravel()
    verts = P[vidx]
    me = bpy.data.meshes.new(f"mesh{i}")
    n = len(sel)
    me.vertices.add(n * 3)
    me.vertices.foreach_set("co", verts.ravel())
    me.loops.add(n * 3)
    me.loops.foreach_set("vertex_index", np.arange(n * 3, dtype=np.int32))
    me.polygons.add(n)
    me.polygons.foreach_set("loop_start", np.arange(0, n * 3, 3, dtype=np.int32))
    me.polygons.foreach_set("loop_total", np.full(n, 3, dtype=np.int32))
    uvl = me.uv_layers.new(name="UVMap")
    uvl.data.foreach_set("uv", UV[vidx].ravel())
    me.update(calc_edges=True)
    me.validate(clean_customdata=False)
    me.polygons.foreach_set("use_smooth", np.ones(n, dtype=bool))
    nn = N[vidx]
    nn = nn / np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
    me.normals_split_custom_set(nn.tolist())
    me.materials.append(bmats[i][0])
    ob = bpy.data.objects.new(f"obj{i}", me)
    coll.objects.link(ob)
    kv = bmats[i][1]
    # inbouwspots: spotlamp onder de lens
    if kv.get("light") == "down":
        cen = verts.mean(0)
        for c in [cen]:
            ld = bpy.data.lights.new(f"spot{i}", "SPOT")
            ld.energy = WINDOW * down * 0.016
            ld.color = (1.0, 0.74, 0.47)
            ld.spot_size = math.radians(105)
            ld.spot_blend = 0.85
            ld.shadow_soft_size = 0.025
            lo = bpy.data.objects.new(f"spot{i}", ld)
            lo.location = (c[0], c[1], c[2] - 0.006)
            coll.objects.link(lo)
    if kv.get("type") == "glass" or kv.get("light") in ("window", "down"):
        ob.visible_shadow = kv.get("type") == "glass"

# ------------------------------------------------------------------ camera
W4 = np.array(cam["world"], dtype=np.float64).reshape(4, 4).T     # kolomvolgorde -> rijen
Pinv = np.array(cam["projinv"], dtype=np.float64).reshape(4, 4).T
Pm = np.linalg.inv(Pinv)
C = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], dtype=np.float64)
Wb = C @ W4
cd = bpy.data.cameras.new("camera")
cd.sensor_fit = "HORIZONTAL"
cd.lens_unit = "FOV"
cd.angle = 2 * math.atan(1 / Pm[0, 0])
aspect = WIDTH / HEIGHT
cd.shift_y = Pm[1, 2] / 2 / aspect
cd.shift_x = -Pm[0, 2] / 2
cd.clip_start = 0.02
co = bpy.data.objects.new("camera", cd)
import mathutils  # noqa: E402
co.matrix_world = mathutils.Matrix(Wb.tolist())
coll.objects.link(co)
scn.camera = co

# ------------------------------------------------------------------ render
r = scn.render
r.engine = "CYCLES"
r.resolution_x, r.resolution_y, r.resolution_percentage = WIDTH, HEIGHT, 100
cy = scn.cycles
cy.device = "CPU"
cy.samples = SAMPLES
cy.use_adaptive_sampling = True
cy.adaptive_threshold = 0.006
cy.use_denoising = True
cy.denoiser = "OPENIMAGEDENOISE"
cy.denoising_input_passes = "RGB_ALBEDO_NORMAL"
cy.denoising_prefilter = "ACCURATE"
cy.max_bounces = int(os.environ.get("CY_BOUNCES", 6))
cy.diffuse_bounces = int(os.environ.get("CY_DIFFUSE", 3))
cy.glossy_bounces = 3
cy.transmission_bounces = 6
cy.transparent_max_bounces = 8
cy.sample_clamp_indirect = 12.0
cy.blur_glossy = 0.6
cy.caustics_reflective = False
cy.caustics_refractive = False
cy.use_light_tree = True
r.film_transparent = False
scn.view_settings.view_transform = "Standard"   # lineair opslaan; develop doet de tonemapping
tmp = OUT + ".exr"
r.image_settings.file_format = "OPEN_EXR"
r.image_settings.color_depth = "32"
r.filepath = tmp
bpy.ops.render.render(write_still=True)

# EXR -> PFM (lineair, voor pt develop)
img = bpy.data.images.load(tmp)
px = np.array(img.pixels[:], dtype=np.float32).reshape(HEIGHT, WIDTH, 4)[:, :, :3]
with open(OUT, "wb") as f:
    f.write(f"PF\n{WIDTH} {HEIGHT}\n-1.0\n".encode())
    f.write(np.ascontiguousarray(px).tobytes())   # PFM begint onderaan, net als Blender
print("KLAAR", OUT)
