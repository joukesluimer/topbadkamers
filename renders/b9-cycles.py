"""Fotorealistische inspiratierenders met Blender Cycles (ronde 6).

De scènes worden gemodelleerd in renders/b4-<stijl>-badkamer.html (three.js, b8-common.js) en met ?gltf als
.glb plus .json (camera, zon, raamportalen, ledlichten) geëxporteerd. Dit script bouwt daar in Blender een
fotografische opname van: Nishita-hemel en zon door het raam (met lichtportaal), Cycles path tracing met
OpenImageDenoise, AgX, en een camera-achtige nabewerking (lichte gloed, chromatische aberratie, vignet).
Alles is procedureel of komt uit de repo; er wordt niets gedownload.

Gebruik (Intel-Mac, CPU):
    "/Applications/Blender 4.5.app/Contents/MacOS/Blender" -b --factory-startup -t 3 \
        --python renders/b9-cycles.py -- <scene.glb> <scene.json> <uitmap> [--samples 512] [--w 1600] [--probe]

Uitvoer: <uitmap>/<base>-1600.png en <base>-{400,800,1600}.webp (met --probe alleen <base>-probe.png).
De volledige keten staat in renders/b9-render.sh.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
GLB, META, UIT = argv[0], argv[1], argv[2]


def opt(naam, std):
    if naam in argv:
        i = argv.index(naam)
        return type(std)(argv[i + 1]) if not isinstance(std, bool) else True
    return std


SAMPLES = opt("--samples", 512)
W = opt("--w", 1600)
PROBE = opt("--probe", False)
meta = json.load(open(META))
BASE = meta["base"]
STIJL = BASE.split("-")[1]

# per stijl: hemelsterkte, zon (factor op de three.js-waarde), belichting (stops) en ledlichten
STIJLEN = {
    "scandinavische": dict(sky=1.3, sun=4.0, exp=1.2, led=1.0),
    "luxe": dict(sky=1.3, sun=4.0, exp=1.2, led=1.0),
    "zwart": dict(sky=1.3, sun=4.0, exp=1.2, led=1.0),
    "marmer": dict(sky=1.3, sun=4.0, exp=1.2, led=1.0),
    "terrazzo": dict(sky=1.3, sun=4.0, exp=1.2, led=1.0),
    "wellness": dict(sky=1.6, sun=0.0, exp=1.3, led=1.6),
}
S = STIJLEN.get(STIJL, STIJLEN["scandinavische"])
for k in ("sky", "sun", "exp", "led"):
    S[k] = opt("--" + k, float(S[k]))


def b(v):
    """three.js (y omhoog) naar Blender (z omhoog)."""
    return Vector((v[0], -v[2], v[1]))


def kleur(hexs):
    h = hexs.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]


# --- scène leegmaken en glTF inladen ---
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.import_scene.gltf(filepath=GLB)
scene = bpy.context.scene

# --- materialen: glas laat schaduwstralen door (geen zwarte schaduw achter de douchewand) ---
for mat in bpy.data.materials:
    if not mat.use_nodes:
        continue
    nt = mat.node_tree
    pr = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not pr or not out:
        continue
    tw = pr.inputs.get("Transmission Weight")
    if tw is not None and not tw.is_linked and tw.default_value > 0.5:
        lp = nt.nodes.new("ShaderNodeLightPath")
        tr = nt.nodes.new("ShaderNodeBsdfTransparent")
        tr.inputs["Color"].default_value = (0.92, 0.95, 0.93, 1)
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(lp.outputs["Is Shadow Ray"], mix.inputs[0])
        nt.links.new(pr.outputs[0], mix.inputs[1])
        nt.links.new(tr.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs["Surface"])

# --- hemel: Nishita, zonneschijf uit (de zon is een aparte lamp met zachte rand) ---
sky = meta.get("sky") or {"sun": [-0.8, 0.6, 0.3], "sunLight": 0, "color": "#fff1dc"}
sd = b(sky["sun"]).normalized()
world = bpy.data.worlds.new("hemel")
scene.world = world
world.use_nodes = True
wn = world.node_tree
wn.nodes.clear()
st = wn.nodes.new("ShaderNodeTexSky")
st.sky_type = "NISHITA"
st.sun_disc = False
st.sun_elevation = math.asin(max(0.02, sd.z))
st.sun_rotation = math.atan2(sd.x, sd.y)  # hoek om de zenit
st.altitude = 20
st.air_density = 1.0
st.dust_density = 0.6
bg = wn.nodes.new("ShaderNodeBackground")
bg.inputs["Strength"].default_value = S["sky"]
bgc = wn.nodes.new("ShaderNodeBackground")  # wat de camera door het raam ziet: feller, zoals een overbelicht raam
bgc.inputs["Strength"].default_value = S["sky"] * 2.5
lp = wn.nodes.new("ShaderNodeLightPath")
mx = wn.nodes.new("ShaderNodeMixShader")
wo = wn.nodes.new("ShaderNodeOutputWorld")
wn.links.new(st.outputs[0], bg.inputs[0])
wn.links.new(st.outputs[0], bgc.inputs[0])
wn.links.new(lp.outputs["Is Camera Ray"], mx.inputs[0])
wn.links.new(bg.outputs[0], mx.inputs[1])
wn.links.new(bgc.outputs[0], mx.inputs[2])
wn.links.new(mx.outputs[0], wo.inputs[0])

# --- lampen ---
for i, l in enumerate(meta["lights"]):
    if l["type"] == "sun":
        if S["sun"] <= 0:
            continue
        ld = bpy.data.lights.new(f"zon{i}", "SUN")
        ld.energy = l["intensity"] * S["sun"]
        ld.angle = math.radians(1.2)
        ld.color = kleur(l["color"])
        ob = bpy.data.objects.new(ld.name, ld)
        ob.rotation_euler = b(l["dir"]).to_track_quat("Z", "Y").to_euler()
        scene.collection.objects.link(ob)
    elif l["type"] == "area":
        ld = bpy.data.lights.new(f"vlak{i}", "AREA")
        ld.shape = "RECTANGLE"
        ld.size, ld.size_y = max(l["w"], 0.005), max(l["h"], 0.005)
        ld.color = kleur(l["color"])
        if l["portal"]:
            ld.cycles.is_portal = True
        else:  # ledlicht: radiantie uit three.js omgerekend naar vermogen (W)
            ld.energy = l["intensity"] * l["w"] * l["h"] * math.pi * S["led"]
        ob = bpy.data.objects.new(ld.name, ld)
        z = -b(l["dir"]).normalized()
        y = b(l["up"]).normalized()
        x = y.cross(z).normalized()
        y = z.cross(x)
        m = Matrix((x, y, z)).transposed().to_4x4()
        m.translation = b(l["pos"])
        ob.matrix_world = m
        scene.collection.objects.link(ob)

# --- camera: waterpas, shift, brandpuntsafstand op kleinbeeld, scherptediepte ---
c = meta["camera"]
cd = bpy.data.cameras.new("camera")
cd.lens = c["focal"]
cd.sensor_fit = "HORIZONTAL"
cd.sensor_width = 36
cd.shift_y = c["shift"] / c["aspect"]
cd.clip_start = 0.02
if c["fStop"] < 16:
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = c["fStop"]
    cd.dof.focus_distance = c["focus"]
    cd.dof.aperture_blades = 7
cam = bpy.data.objects.new("camera", cd)
d = b(c["dir"])
cam.location = b(c["pos"])
cam.rotation_euler = (math.pi / 2, 0, math.atan2(-d.x, d.y))
scene.collection.objects.link(cam)
scene.camera = cam

# --- Cycles ---
r = scene.render
r.engine = "CYCLES"
cy = scene.cycles
cy.device = "CPU"
cy.samples = 32 if PROBE else SAMPLES
cy.use_adaptive_sampling = True
cy.adaptive_threshold = 0.01
cy.use_denoising = True
cy.denoiser = "OPENIMAGEDENOISE"
cy.denoising_input_passes = "RGB_ALBEDO_NORMAL"
cy.denoising_prefilter = "ACCURATE"
cy.max_bounces, cy.diffuse_bounces, cy.glossy_bounces = 8, 5, 4
cy.transmission_bounces, cy.transparent_max_bounces = 12, 16
cy.caustics_reflective = False
cy.caustics_refractive = False
cy.blur_glossy = 0.6
cy.sample_clamp_indirect = 8
cy.use_light_tree = True
r.resolution_x = 480 if PROBE else W
r.resolution_y = round(r.resolution_x / c["aspect"])
r.resolution_percentage = 100
r.film_transparent = False
vs = scene.view_settings
vs.view_transform = "AgX"
try:
    vs.look = "AgX - Medium High Contrast"
except TypeError:
    pass
vs.exposure = math.log2(meta.get("exposure", 1.0)) + S["exp"]

# --- nabewerking zoals een camera: zachte gloed, lichte chromatische aberratie, vignet ---
def nabewerking():
    scene.use_nodes = True
    t = scene.node_tree
    t.nodes.clear()
    rl = t.nodes.new("CompositorNodeRLayers")
    comp = t.nodes.new("CompositorNodeComposite")
    gl = t.nodes.new("CompositorNodeGlare")
    for k, v in (("glare_type", "FOG_GLOW"), ("quality", "HIGH"), ("threshold", 2.0), ("mix", -0.85), ("size", 8)):
        if hasattr(gl, k):
            setattr(gl, k, v)
        elif k.title() in gl.inputs:
            gl.inputs[k.title()].default_value = v
    ld = t.nodes.new("CompositorNodeLensdist")
    if "Dispersion" in ld.inputs:
        ld.inputs["Dispersion"].default_value = 0.012
    if hasattr(ld, "use_fit"):
        ld.use_fit = True
    em = t.nodes.new("CompositorNodeEllipseMask")
    for k, v in (("width", 1.25), ("height", 1.25)):
        if hasattr(em, k):
            setattr(em, k, v)
        elif k.title() in em.inputs:
            em.inputs[k.title()].default_value = v
    bl = t.nodes.new("CompositorNodeBlur")
    for k, v in (("size_x", 400), ("size_y", 400), ("filter_type", "GAUSS")):
        if hasattr(bl, k):
            setattr(bl, k, v)
    if "Size" in bl.inputs:
        bl.inputs["Size"].default_value = (400, 400)
    mr = t.nodes.new("CompositorNodeMapRange")
    mr.inputs["To Min"].default_value = 0.78
    mu = t.nodes.new("CompositorNodeMixRGB")
    mu.blend_type = "MULTIPLY"
    t.links.new(rl.outputs["Image"], gl.inputs["Image"])
    t.links.new(gl.outputs["Image"], ld.inputs["Image"])
    t.links.new(em.outputs[0], bl.inputs[0])
    t.links.new(bl.outputs[0], mr.inputs["Value"])
    t.links.new(ld.outputs["Image"], mu.inputs[1])
    t.links.new(mr.outputs[0], mu.inputs[2])
    t.links.new(mu.outputs[0], comp.inputs["Image"])


try:
    nabewerking()
except Exception as e:  # nabewerking is een extraatje; de render gaat altijd door
    print("NABEWERKING OVERGESLAGEN:", e)
    scene.use_nodes = False

os.makedirs(UIT, exist_ok=True)
png = os.path.join(UIT, f"{BASE}-{'probe' if PROBE else '1600'}.png")
r.image_settings.file_format = "PNG"
r.image_settings.color_depth = "8"
r.filepath = png
bpy.ops.render.render(write_still=True)
print("RENDER KLAAR", png)
if PROBE:
    sys.exit(0)

# --- webp op 400, 800 en 1600 (zonder opnieuw tone mapping) ---
vs.view_transform = "Standard"
vs.look = "None"
vs.exposure = 0
scene.use_nodes = False
r.image_settings.file_format = "WEBP"
GRENS = {1600: 360_000, 800: 110_000, 400: 36_000}
for bw in (1600, 800, 400):
    img = bpy.data.images.load(png)
    img.scale(bw, round(bw / c["aspect"]))
    q = 90
    while True:
        r.image_settings.quality = q
        pad = os.path.join(UIT, f"{BASE}-{bw}.webp")
        img.save_render(pad, scene=scene)
        if os.path.getsize(pad) <= GRENS[bw] or q <= 50:
            break
        q -= 5
    print("WEBP", pad, q, os.path.getsize(pad))
    bpy.data.images.remove(img)
print("KLAAR", BASE)
