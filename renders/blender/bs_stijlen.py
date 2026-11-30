"""Fotorealistische stijlrenders voor Top Badkamers (Blender 4.5, Cycles op de CPU).

Gebruik (vanuit de hoofdmap van de repo):

    "/Applications/Blender 4.5.app/Contents/MacOS/Blender" -b --factory-startup -t 3 \\
        --python renders/blender/bs_stijlen.py -- <scène> [samples] [--test] [--uit MAP]

Scènes: moderne, japandi, kleine, industriele, klassieke, landelijke en poster (de beginstand van
/tools/badkamer-3d/).
Zonder --test komen bs-<scène>-badkamer-{400,800,1600}.webp (poster: badkamer-3d-{800,1600}.webp)
in fotos/renders. Met --test komt er een kleine PNG in --uit (of de tijdelijke map).
De ruwe render (PNG, 16 bit) wordt bewaard naast de uitvoer als BS_KEEP is gezet.
Alles is procedureel; er wordt niets gedownload.
"""
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bs_lib as L  # noqa: E402
from mathutils import Vector  # noqa: E402

# ---------------------------------------------------------------------------
# Moderne badkamer, 3,2 x 3,6 x 2,6 m
# Grote witte wandtegels 60x120, antraciet 60x60 op de vloer en in de douche, zwevend eiken meubel met
# geïntegreerde wastafel, mat zwarte inbouwkranen, inloopdouche met helder glas, hangtoilet, handdoekradiator.
# Licht: daglicht door matglas (links) + warme inbouwspots.
# ---------------------------------------------------------------------------


def moderne():
    W, D, H = 3.2, 3.6, 2.6
    walls = L.room_walls(W, D)
    wit = L.mat_tile("wit 60x120", "#eeece7", rough=0.07, var=0.02, coat=0.5, wave=0.18)
    antr = L.mat_stone_tile("antraciet 60x60", "#4a4b4c", rough=0.5, var=0.05, cloud=0.14, speck=0.04)
    voeg_w = L.mat_simple("voeg wit", "#d3d0c9", 0.9)
    voeg_a = L.mat_simple("voeg antraciet", "#36373a", 0.9)
    pleister = L.mat_plaster("plafond", "#f2f1ee", 0.015)
    eiken = L.mat_wood("eiken", "#b98c5f", rough=0.5, contrast=0.2, along="X")
    solid = L.mat_solid_surface()
    zwart = L.mat_metal("zwart")

    # schil: vloer, plafond, wanden met openingen (gaten in u, v)
    L.boxmm("vloerplaat", (-0.2, -D - 0.2, -0.1), (W + 0.2, 0.2, 0.0), voeg_a)
    L.boxmm("plafond", (-0.2, -D - 0.2, H), (W + 0.2, 0.2, H + 0.12), pleister)
    nis = (0.2, 1.0, 0.84, 1.32)
    raam = (1.45, 1.35, 2.3, 2.25)
    deur = (2.05, 0.0, 2.88, 2.1)
    shell = L.MB()
    L.wall_solid("achterwand", walls["back"], W, H, None, [nis], mb=shell, mi=0)
    L.wall_solid("linkerwand", walls["left"], D, H, None, [raam], mb=shell, mi=0)
    L.wall_solid("rechterwand", walls["right"], D, H, None, [], mb=shell, mi=0)
    L.wall_solid("voorwand", walls["front"], W, H, None, [deur], mb=shell, mi=0)
    shell.build("wanden", [voeg_w])

    # tegels
    tw = L.MB()
    ta = L.MB()
    z0 = 0.01
    L.tiles(ta, walls["back"], (0.011, z0, 1.02, H), 0.6, 0.6, 0.0025, holes=[nis], seed=11)
    L.tiles(tw, walls["back"], (1.02, z0, W - 0.011, H), 0.6, 1.2, 0.002, holes=[], seed=12, offset=(0.0, 0.0))
    L.tiles(ta, walls["left"], (0.0, z0, 1.0, H), 0.6, 0.6, 0.0025, holes=[], seed=13)
    L.tiles(tw, walls["left"], (1.0, z0, D, H), 0.6, 1.2, 0.002, holes=[raam], seed=14)
    L.tiles(tw, walls["right"], (0.0, z0, D, H), 0.6, 1.2, 0.002, holes=[], seed=15)
    L.tiles(tw, walls["front"], (0.011, z0, W - 0.011, H), 0.6, 1.2, 0.002, holes=[deur], seed=16)
    L.floor_tiles(ta, 0.0, W, -D, 0.0, 0.6, 0.6, 0.003, seed=17, offset=(0.0, 0.0))
    tw.build("wandtegels wit", [wit], bevel=0.0015)
    ta.build("tegels antraciet", [antr], bevel=0.0015)

    # nis in de douchewand
    bw = walls["back"]
    n0, n1, m0, m1 = nis[0], nis[2], nis[1], nis[3]
    nb = L.MB()
    M = bw.M()
    dep = 0.09
    nb.box(bw.p((n0 + n1) / 2, (m0 + m1) / 2, -dep - 0.01), (n1 - n0, 0.02, m1 - m0), 0, 0.3, M)
    nb.box(bw.p((n0 + n1) / 2, m0 - 0.005, -dep / 2 + 0.0045), (n1 - n0, dep + 0.009, 0.01), 0, 0.6, M)
    nb.box(bw.p((n0 + n1) / 2, m1 + 0.005, -dep / 2 + 0.0045), (n1 - n0, dep + 0.009, 0.01), 0, 0.2, M)
    nb.box(bw.p(n0 - 0.005, (m0 + m1) / 2, -dep / 2 + 0.0045), (0.01, dep + 0.009, m1 - m0 + 0.02), 0, 0.8, M)
    nb.box(bw.p(n1 + 0.005, (m0 + m1) / 2, -dep / 2 + 0.0045), (0.01, dep + 0.009, m1 - m0 + 0.02), 0, 0.4, M)
    nb.build("nis", [antr], bevel=0.002)
    L.soap_pump("pomp licht", (0.36, -0.045, m0), h=0.18, r=0.03, mat=L.mat_simple("fles licht", "#e9e4dc", 0.35))
    L.soap_pump("pomp donker", (0.48, -0.045, m0), h=0.15, r=0.028, mat=L.mat_simple("fles donker", "#3c3936", 0.35))

    # raam met matglas, zwart kozijn
    L.window(walls["left"], raam, depth=0.15, frame_mat=L.mat_simple("kozijn zwart", "#232324", 0.45),
             glass=L.mat_glass("matglas", "#f2f5f4", frosted=True, window=True), sill_mat=L.mat_simple("vensterbank", "#e9e7e2", 0.3))
    # deur in de voorwand (zichtbaar in de spiegel)
    fw = walls["front"]
    L.box("deur", fw.p((deur[0] + deur[2]) / 2, 1.04, -0.05), (deur[2] - deur[0] - 0.01, 0.04, 2.08), L.mat_simple("deur", "#f1f0ec", 0.35), bevel=0.002, M=fw.M())
    for (a, b, c, d) in ((deur[0] - 0.06, 0, deur[0], 2.16), (deur[2], 0, deur[2] + 0.06, 2.16), (deur[0] - 0.06, 2.1, deur[2] + 0.06, 2.16)):
        L.box("deurkozijn", fw.p((a + c) / 2, (b + d) / 2, 0.012), (c - a, 0.03, d - b), L.mat_simple("kozijn wit", "#efeeea", 0.35), bevel=0.002, M=fw.M())
    L.tube("deurkruk", [fw.p(deur[2] - 0.07, 1.02, -0.02), fw.p(deur[2] - 0.07, 1.02, 0.05), fw.p(deur[2] - 0.2, 1.02, 0.05)], 0.009, zwart)

    # inloopdouche linksachter
    L.rain_shower("douche", bw, 0.52, H, arm_z=2.12, reach=0.4, head_r=0.15, mix_z=1.08, mix_w=0.3)
    L.drain("goot", 0.12, 0.92, -0.1, z0)
    L.glass_panel("douchewand", bw, 1.02, 1.05, 2.0, z0=z0)
    L.stabilizer("stabilisatiestang", (1.02, -0.95, 1.96), (0.009, -0.95, 1.96))

    # zwevend eiken meubel met solid-surface blad en geïntegreerde wastafel
    mx, mw, md, top, bt, kh = 2.02, 1.2, 0.46, 0.86, 0.025, 0.42
    y0 = top - bt - kh
    L.rbox("meubel", (mx, -(md - 0.02) / 2 - 0.009, y0 + kh / 2), (mw - 0.004, md - 0.02, kh), 0.003, eiken, 2)
    gap = 0.004
    fh = (kh - 3 * gap) / 2
    for i in range(2):
        fz = y0 + gap + fh / 2 + i * (fh + gap)
        L.rbox(f"lade {i}", (mx, -md + 0.0005, fz - 0.011), (mw - 2 * gap, 0.019, fh - 0.022), 0.002, eiken, 2)
        L.box(f"greepsleuf {i}", (mx, -md + 0.008, fz + fh / 2 - 0.011), (mw - 2 * gap, 0.012, 0.022), L.mat_simple("sleuf", "#151515", 0.6))
    blad = L.rbox("wastafelblad", (mx, -md / 2 - 0.009, top - bt / 2), (mw, md, bt), 0.004, solid, 3)
    bz = -0.23
    rr = L.rounded_rect(0.5, 0.3, 0.05, 8)
    cut = L.loft("uitsparing", [[(mx + x, bz + y, top - 0.05) for x, y in rr], [(mx + x, bz + y, top + 0.05) for x, y in rr]], None, True, True, smooth=False)
    L.cutout(blad, cut)
    secs = []
    for k in range(11):
        t = k / 10
        z = top - 0.001 - t * 0.125
        sh = t ** 2.2
        pts = L.rounded_rect(0.5 - sh * 0.12, 0.3 - sh * 0.1, 0.05 - sh * 0.012, 8)
        secs.append([(mx + x, bz + y, z) for x, y in pts])
    secs.reverse()
    kom = L.loft("kom", secs, solid, cap_bottom=True, cap_top=False)
    L.modifier(kom, "SOLIDIFY", thickness=0.006, offset=0.0)
    L.lathe("plug", [(0.02, 0), (0.021, 0.002), (0, 0.0025)], zwart, 32, loc=(mx, bz + 0.04, top - 0.126))
    # led-strip onder het meubel
    L.box("ledstrip", (mx, -md * 0.6, y0 - 0.003), (mw - 0.1, 0.012, 0.002), L.mat_emit("led warm", "#ffcf9a", 9.0))
    L.wall_spout("kraan", bw, mx, 1.05, 0.18, "zwart", lever=False)
    k2 = L.cyl("kraan hendel rozet", 0.026, 0.008, zwart, bw.p(mx + 0.16, 1.05, 0), "Z", 48, bevel=0.002)
    k2.rotation_euler = bw.n.to_track_quat("Z", "Y").to_euler()
    L.tube("kraan hendel", [bw.p(mx + 0.16, 1.05, 0.004), bw.p(mx + 0.16, 1.05, 0.05)], 0.007, zwart)
    L.tube("kraan hendelstaaf", [bw.p(mx + 0.16, 1.05, 0.045), bw.p(mx + 0.16, 0.99, 0.05)], 0.0045, zwart)

    # spiegel met dun zwart kader
    L.mirror_rect("spiegel", bw, mx, 1.62, 1.1, 0.75, "zwart", 0.008, 0.02)
    doek = lambda h: L.mat_terry(f"badstof {h}", h)  # noqa: E731
    L.towel_stack("handdoeken", [doek("#a39886"), doek("#e8e3da"), doek("#e8e3da")], (mx - 0.4, -0.2, top), 0.29, 0.21, 0.04, 0.06)
    L.soap_pump("zeeppomp", (mx + 0.4, -0.13, top), h=0.17, r=0.03, mat=L.mat_simple("pompfles zwart", "#262626", 0.45))
    L.tumbler("beker", (mx + 0.48, -0.27, top), mat=L.mat_simple("beker zwart", "#2a2a2a", 0.6))

    # hangtoilet tegen de linkerwand, bedieningsplaat en rolhouder
    lw = walls["left"]
    L.toilet("toilet", (0.009, -1.88, 0.0), rz=math.pi / 2)
    L.flush_plate("bedieningsplaat", lw, 1.88, 1.05, "zwart")
    L.roll_holder("rolhouder", lw, 2.32, 0.72, "zwart")

    # handdoekradiator aan de rechterwand met een handdoek erover
    rw = walls["right"]
    L.towel_rail("radiator", rw, 2.55, 0.45, 0.5, 1.2, 9)
    bar_z = 0.45 + 0.06 + 7 * (1.2 - 0.12) / 8
    L.draped_towel("handdoek radiator", doek("#d8d0c3"), rw.p(2.55, bar_z, 0.06), rw.u, 0.44, 0.6, 0.48, bar_r=0.0095, seed=4, out_dir=rw.n)

    L.sansevieria("sansevieria", (2.88, -0.28, z0), h=0.72, seed=4, pot_r=0.13, pot_h=0.32)
    L.bath_mat("badmat", (mx, -0.82, z0), 0.7, 0.45, doek("#d9d3c9"))
    L.vent_valve("ventiel", 1.6, -1.2, H)

    # licht: daglicht (bewolkt) door het matglas, warme inbouwspots
    L.world_sky(sun_elev_deg=30, sun_rot_deg=200, strength=0.9)
    for (x, y, e) in ((0.52, -0.42, 40), (mx - 0.35, -0.36, 40), (mx + 0.35, -0.36, 40), (1.6, -2.2, 32)):
        L.downlight(x, y, H, energy=e, color="#ffdcb8")

    cam = L.camera((2.78, -3.38, 1.32), (0.95, -0.3, 1.32), focal=24, fstop=7.0, focus=2.9, shift_y=-0.03)
    return dict(base="bs-moderne-badkamer", exposure=1.5, res=(1600, 1067), post=dict(wb=(0.95, 1.0, 1.09), gain=1.22, desat=0.12))


# ---------------------------------------------------------------------------
# Japandi-badkamer, 3,0 x 3,4 x 2,6 m
# Gebroken witte langwerpige tegel (30 x 7,5) in visgraat tot 1,25 m achter het meubel, zandkleurige kalkverf
# erboven, warme terrazzo op de vloer en in de douche, licht eiken meubel met ovale opzetkom, ronde spiegel,
# mat zwarte accenten. Licht: laag middagzonlicht door het raam links, geen kunstlicht aan.
# ---------------------------------------------------------------------------


def japandi():
    W, D, H = 3.0, 3.4, 2.6
    walls = L.room_walls(W, D)
    bw, lw, rw, fw = walls["back"], walls["left"], walls["right"], walls["front"]
    visgraat = L.mat_tile("visgraat", "#ebe5da", rough=0.1, var=0.06, coat=0.45, wave=0.45, mottle=0.03)
    terrazzo = L.mat_terrazzo("terrazzo", "#e6dfd3", chips=("#b08866", "#8f8a82", "#d2c2ad", "#6f6a63", "#c7a183"), rough=0.3)
    zand = L.mat_plaster("kalkverf zand", "#d6c9b4", cloud=0.045, rough=0.95, lime=True)
    plafond = L.mat_plaster("plafond", "#efe9df", 0.015)
    voeg = L.mat_simple("voeg", "#d2cabd", 0.9)
    eiken = L.mat_wood("eiken licht", "#c9a57b", rough=0.6, contrast=0.16, along="X")
    eikenZ = L.mat_wood("eiken licht staand", "#c9a57b", rough=0.6, contrast=0.16, along="Z")
    zwart = L.mat_metal("zwart")
    steen = L.mat_stone_tile("kom steen", "#e1d8cb", rough=0.6, var=0.0, cloud=0.08, speck=0.02, scale=3.0)

    L.boxmm("vloerplaat", (-0.2, -D - 0.2, -0.1), (W + 0.2, 0.2, 0.0), voeg)
    L.boxmm("plafond", (-0.2, -D - 0.2, H), (W + 0.2, 0.2, H + 0.12), plafond)
    nis = (0.22, 1.05, 0.82, 1.38)
    raam = (1.6, 1.3, 2.45, 2.25)
    deur = (1.9, 0.0, 2.73, 2.1)
    z0 = 0.01
    shell = L.MB()
    L.wall_solid("achterwand", bw, W, H, None, [nis], mb=shell, mi=0)
    L.wall_solid("linkerwand", lw, D, H, None, [raam], mb=shell, mi=0)
    L.wall_solid("rechterwand", rw, D, H, None, [], mb=shell, mi=0)
    L.wall_solid("voorwand", fw, W, H, None, [deur], mb=shell, mi=0)
    shell.build("wanden", [zand])
    # voegbed achter de tegels (anders zie je de kalkverf in de voegen)
    L.box("voegbed visgraat", bw.p((1.02 + W) / 2, 0.635, 0.001), (W - 1.02, 0.002, 1.25), voeg, M=bw.M())
    L.box("voegbed douche achter", bw.p(0.51, H / 2, 0.001), (1.02, 0.002, H), voeg, M=bw.M())
    L.box("voegbed douche links", lw.p(0.5, H / 2, 0.001), (1.0, 0.002, H), voeg, M=lw.M())

    tt = L.MB()
    L.tiles(tt, bw, (0.011, z0, 1.02, H), 0.6, 0.6, 0.002, holes=[nis], seed=21, nn=0.002)
    L.tiles(tt, lw, (0.0, z0, 1.0, H), 0.6, 0.6, 0.002, seed=22, nn=0.002)
    L.floor_tiles(tt, 0.0, W, -D, 0.0, 0.6, 0.6, 0.0022, seed=23)
    tt.build("terrazzo tegels", [terrazzo], bevel=0.0015)
    hb = L.MB()
    L.herringbone(hb, bw, (1.02, z0, W, 1.25), 0.3, 0.075, 0.0022, 0.008, seed=24)
    hob = hb.build("visgraat", [visgraat], bevel=0.0012)
    hob.location = (0, -0.002, 0)
    L.clip_box(hob, (1.024, -0.05, z0), (W - 0.002, 0.01, 1.25))
    L.box("tegellijst eiken", (1.02 + (W - 1.02) / 2, -0.008, 1.26), (W - 1.02, 0.016, 0.02), eiken, bevel=0.002)

    # nis
    n0, m0, n1, m1 = nis
    nb = L.MB()
    M = bw.M()
    dep = 0.09
    nb.box(bw.p((n0 + n1) / 2, (m0 + m1) / 2, -dep - 0.01), (n1 - n0, 0.02, m1 - m0), 0, 0.3, M)
    nb.box(bw.p((n0 + n1) / 2, m0 - 0.005, -dep / 2 + 0.005), (n1 - n0, dep + 0.01, 0.01), 0, 0.6, M)
    nb.box(bw.p((n0 + n1) / 2, m1 + 0.005, -dep / 2 + 0.005), (n1 - n0, dep + 0.01, 0.01), 0, 0.2, M)
    nb.box(bw.p(n0 - 0.005, (m0 + m1) / 2, -dep / 2 + 0.005), (0.01, dep + 0.01, m1 - m0 + 0.02), 0, 0.8, M)
    nb.box(bw.p(n1 + 0.005, (m0 + m1) / 2, -dep / 2 + 0.005), (0.01, dep + 0.01, m1 - m0 + 0.02), 0, 0.4, M)
    nb.build("nis", [terrazzo], bevel=0.002)
    L.soap_pump("pomp licht", (0.4, -0.045, m0), h=0.17, r=0.029, mat=L.mat_simple("fles creme", "#efe8dc", 0.45))
    L.soap_pump("pomp bruin", (0.52, -0.045, m0), h=0.14, r=0.027, mat=L.mat_simple("fles taupe", "#8a7f70", 0.45))

    # raam met eiken kozijn en helder glas, laag zonlicht
    L.window(lw, raam, depth=0.15, frame_mat=eiken, glass=L.mat_glass("raamglas", window=True), sill_mat=eiken)
    L.box("deur", fw.p((deur[0] + deur[2]) / 2, 1.04, -0.05), (deur[2] - deur[0] - 0.01, 0.04, 2.08), eikenZ, bevel=0.002, M=fw.M())
    for (a, b, c, d) in ((deur[0] - 0.06, 0, deur[0], 2.16), (deur[2], 0, deur[2] + 0.06, 2.16), (deur[0] - 0.06, 2.1, deur[2] + 0.06, 2.16)):
        L.box("deurkozijn", fw.p((a + c) / 2, (b + d) / 2, 0.012), (c - a, 0.03, d - b), L.mat_simple("kozijn", "#ece6dc", 0.5), bevel=0.002, M=fw.M())
    L.tube("deurkruk", [fw.p(deur[2] - 0.07, 1.02, -0.02), fw.p(deur[2] - 0.07, 1.02, 0.05), fw.p(deur[2] - 0.2, 1.02, 0.05)], 0.009, zwart)

    # inloopdouche
    L.rain_shower("douche", bw, 0.52, H, arm_z=2.1, reach=0.4, head_r=0.15, mix_z=1.0, mix_w=0.3)
    L.drain("goot", 0.12, 0.92, -0.1, z0)
    L.glass_panel("douchewand", bw, 1.02, 1.0, 2.0, z0=z0)
    L.stabilizer("stabilisatiestang", (1.02, -0.9, 1.96), (0.011, -0.9, 1.96))

    # zwevend eiken meubel met eiken blad en ovale opzetkom
    mx, mw, md, top, bt = 1.98, 1.1, 0.46, 0.85, 0.035
    L.rbox("meubel", (mx, -(md - 0.02) / 2 - 0.004, top - bt - 0.15), (mw, md - 0.02, 0.3), 0.004, eiken, 2)
    L.rbox("lade", (mx, -md + 0.006, top - bt - 0.15), (mw - 0.008, 0.02, 0.29), 0.003, eiken, 2)
    L.box("greepnaad", (mx, -md - 0.003, top - bt - 0.004), (mw - 0.008, 0.006, 0.004), L.mat_simple("naad", "#2a2119", 0.9))
    L.rbox("blad", (mx, -(md + 0.01) / 2 - 0.002, top - bt / 2), (mw + 0.02, md + 0.01, bt), 0.006, eiken, 3)
    r = 0.2
    q = [(r * 0.42, 0), (r * 0.48, 0.006), (r * 0.8, 0.035), (r * 0.96, 0.085), (r * 0.995, 0.118)]
    for i in range(1, 10):
        a = math.pi * i / 10
        q.append((r * 0.98 + r * 0.016 * math.cos(a), 0.118 + r * 0.016 * math.sin(a)))
    q += [(r * 0.96, 0.116), (r * 0.93, 0.085), (r * 0.76, 0.04), (r * 0.4, 0.022), (0, 0.02)]
    L.lathe("waskom", q, steen, 128, loc=(mx - 0.05, -(md / 2 + 0.02), top), scale=(1, 0.82, 1))
    L.lathe("plug", [(0.018, 0), (0.0185, 0.002), (0, 0.0025)], zwart, 32, loc=(mx - 0.05, -(md / 2 + 0.02), top + 0.0205))
    L.basin_mixer("kraan", (mx - 0.05, -0.06, top), 0.0, h=0.3, reach=0.18)
    L.mirror_round("spiegel", bw, mx - 0.05, 1.66, 0.36, "zwart", 0.006, 0.024)
    L.branches("takjes", (mx + 0.38, -0.16, top), n=5, h=0.5, seed=8, vase_mat=L.mat_simple("vaasje", "#b4a48f", 0.85), vase_h=0.2, vase_r=0.055, leaf_hex="#7f8f78")
    L.soap_pump("zeeppomp", (mx - 0.4, -0.13, top), h=0.15, r=0.033, mat=L.mat_simple("pomp zand", "#d9cfbf", 0.55))

    doek = lambda h: L.mat_terry(f"badstof {h}", h)  # noqa: E731
    L.stool("krukje", (2.7, -0.75, z0), eikenZ, 0.45, 0.16)
    L.towel_stack("handdoeken", [doek("#a2ab93"), doek("#efe9de")], (2.7, -0.75, z0 + 0.45), 0.26, 0.2, 0.045, 0.3)
    # linnen handdoek aan een zwart stangetje (rechterwand)
    L.tube("handdoekstang", [rw.p(1.45, 1.45, 0.07), rw.p(1.95, 1.45, 0.07)], 0.008, zwart)
    for u in (1.47, 1.93):
        L.tube("stangsteun", [rw.p(u, 1.45, 0.0), rw.p(u, 1.45, 0.07)], 0.006, zwart)
    L.draped_towel("linnen handdoek", L.mat_linen("linnen", "#d7cbb7"), rw.p(1.7, 1.45, 0.07), rw.u, 0.4, 0.6, 0.45, bar_r=0.008, thick=0.003, seed=9, out_dir=rw.n)
    L.branches("takken", (2.78, -0.3, z0), n=7, h=1.0, seed=21, vase_mat=L.mat_simple("vaas donker", "#3b3631", 0.8), vase_h=0.42, vase_r=0.13,
               leaf_hex="#8b8a73", spread=0.45)
    L.bath_mat("badmat", (mx, -0.85, z0), 0.6, 0.42, L.mat_terry("badmat", "#e2d9ca"))

    # hangtoilet onder het raam
    L.toilet("toilet", (0.002, -2.05, 0.0), rz=math.pi / 2)
    L.flush_plate("bedieningsplaat", lw, 2.05, 1.05, "zwart")
    L.vent_valve("ventiel", 1.5, -1.4, H)
    for (x, y) in ((0.52, -0.4), (mx, -0.35), (1.5, -2.2)):
        L.downlight(x, y, H, energy=0)

    # licht: laag zonlicht van links-voor door het raam, hemel door portaal
    to_sun = (-1.0, -0.8, 0.89)
    L.world_sky(sun_elev_deg=36, sun_rot_deg=0, strength=2.6)
    L.sun(to_sun, strength=4.5, color="#ffe2bf", angle=0.8)
    L.camera((2.45, -3.18, 1.25), (1.78, 0.0, 1.25), focal=28, fstop=5.6, focus=2.7, shift_y=-0.09)
    return dict(base="bs-japandi-badkamer", exposure=1.9, look="AgX - Base Contrast", res=(1600, 1067), post=dict(wb=(1.0, 0.99, 0.97)))


# ---------------------------------------------------------------------------
# Kleine badkamer, 1,8 x 2,2 x 2,6 m, gefotografeerd vanuit de deuropening.
# Inloopdouche met helder glas in de hoek, hangtoilet ernaast, smal zwevend meubel (60 x 40) met grote spiegel
# aan de zijwand. Glanzend witte tegels 30 x 60, lichtgrijze vloer 60 x 60 ook in de douche, chroom.
# Licht: klein bovenraam met matglas boven de douche + twee neutraalwitte spots.
# ---------------------------------------------------------------------------


def kleine():
    W, D, H = 1.8, 2.2, 2.6
    walls = L.room_walls(W, D)
    bw, lw, rw, fw = walls["back"], walls["left"], walls["right"], walls["front"]
    wit = L.mat_tile("wit 30x60", "#f2f1ee", rough=0.06, var=0.02, coat=0.6, wave=0.3)
    vloer = L.mat_stone_tile("lichtgrijs 60x60", "#adaba5", rough=0.45, var=0.04, cloud=0.1, speck=0.03)
    voeg = L.mat_simple("voeg licht", "#d6d4cf", 0.9)
    voegv = L.mat_simple("voeg grijs", "#9b9993", 0.9)
    plafond = L.mat_plaster("plafond", "#f4f3f0", 0.012)
    gang = L.mat_plaster("gang", "#e9e6e0", 0.02)
    witMeubel = L.mat_simple("wit hoogglans", "#f4f4f2", 0.14, coat=1.0, coat_rough=0.05)
    solid = L.mat_solid_surface("solid wit", "#f5f4f1")
    chroom = L.mat_metal("chroom")

    L.boxmm("vloerplaat", (-0.6, -D - 1.6, -0.1), (W + 0.6, 0.2, 0.0), voegv)
    L.boxmm("plafond", (-0.6, -D - 1.6, H), (W + 0.6, 0.2, H + 0.12), plafond)
    nis = (0.18, 1.05, 0.72, 1.35)
    raam = (0.2, 1.85, 0.78, 2.4)
    deur = (0.5, 0.0, 1.33, 2.12)
    z0 = 0.01
    shell = L.MB()
    L.wall_solid("achterwand", bw, W, H, None, [nis], mb=shell)
    L.wall_solid("linkerwand", lw, D, H, None, [raam], mb=shell)
    L.wall_solid("rechterwand", rw, D, H, None, [], mb=shell)
    L.wall_solid("voorwand", fw, W, H, None, [deur], mb=shell)
    shell.build("wanden", [voeg])
    # gang achter de camera
    L.boxmm("gang achter", (-0.5, -D - 1.5, 0), (W + 0.5, -D - 1.4, H), gang)
    L.boxmm("gang links", (-0.5, -D - 1.4, 0), (-0.4, -D - 0.15, H), gang)
    L.boxmm("gang rechts", (W + 0.4, -D - 1.4, 0), (W + 0.5, -D - 0.15, H), gang)
    L.boxmm("gangvloer", (-0.5, -D - 1.5, 0), (W + 0.5, -D - 0.15, 0.005), L.mat_wood("gangvloer", "#a88a68", 0.5, 0.2, "Y"))
    # deurkozijn (deur staat open, buiten beeld)
    for (a, b, c, d) in ((deur[0] - 0.06, 0, deur[0], 2.18), (deur[2], 0, deur[2] + 0.06, 2.18), (deur[0] - 0.06, 2.12, deur[2] + 0.06, 2.18)):
        L.box("deurkozijn", fw.p((a + c) / 2, (b + d) / 2, 0.012), (c - a, 0.03, d - b), L.mat_simple("kozijn wit", "#f1f0ec", 0.35), bevel=0.002, M=fw.M())

    tt = L.MB()
    L.tiles(tt, bw, (0.011, z0, W - 0.011, H), 0.3, 0.6, 0.0022, holes=[nis], seed=81)
    L.tiles(tt, lw, (0.0, z0, D, H), 0.3, 0.6, 0.0022, holes=[raam], seed=82)
    L.tiles(tt, rw, (0.0, z0, D, H), 0.3, 0.6, 0.0022, seed=83)
    L.tiles(tt, fw, (0.011, z0, W - 0.011, H), 0.3, 0.6, 0.0022, holes=[deur], seed=84)
    tt.build("wandtegels", [wit], bevel=0.0016)
    ft = L.MB()
    L.floor_tiles(ft, 0.0, W, -D, 0.0, 0.6, 0.6, 0.0025, seed=85, offset=(0.0, 0.0))
    ft.build("vloertegels", [vloer], bevel=0.0015)

    n0, m0, n1, m1 = nis
    nb = L.MB()
    M = bw.M()
    dep = 0.09
    nb.box(bw.p((n0 + n1) / 2, (m0 + m1) / 2, -dep - 0.01), (n1 - n0, 0.02, m1 - m0), 0, 0.3, M)
    nb.box(bw.p((n0 + n1) / 2, m0 - 0.005, -dep / 2 + 0.0045), (n1 - n0, dep + 0.009, 0.01), 0, 0.6, M)
    nb.box(bw.p((n0 + n1) / 2, m1 + 0.005, -dep / 2 + 0.0045), (n1 - n0, dep + 0.009, 0.01), 0, 0.2, M)
    nb.box(bw.p(n0 - 0.005, (m0 + m1) / 2, -dep / 2 + 0.0045), (0.01, dep + 0.009, m1 - m0 + 0.02), 0, 0.8, M)
    nb.box(bw.p(n1 + 0.005, (m0 + m1) / 2, -dep / 2 + 0.0045), (0.01, dep + 0.009, m1 - m0 + 0.02), 0, 0.4, M)
    nb.build("nis", [wit], bevel=0.002)
    L.soap_pump("pomp wit", (0.32, -0.045, m0), h=0.17, r=0.028, mat=L.mat_simple("fles wit", "#ffffff", 0.3), pump_mat=chroom)
    L.soap_pump("pomp blauw", (0.43, -0.045, m0), h=0.14, r=0.026, mat=L.mat_simple("fles blauw", "#9fb7c4", 0.3), pump_mat=chroom)

    L.window(lw, raam, depth=0.15, frame_mat=L.mat_simple("kozijn", "#f2f1ee", 0.35),
             glass=L.mat_glass("matglas", "#f4f6f6", frosted=True, window=True), sill_mat=None)

    # inloopdouche in de hoek, chroom
    L.rain_shower("douche", bw, 0.45, H, arm_z=2.1, reach=0.36, head_r=0.13, metal="chroom", mix_z=1.0, mix_w=0.28)
    L.drain("goot", 0.1, 0.8, -0.08, z0, "rvs")
    L.glass_panel("douchewand", bw, 0.92, 0.85, 2.0, metal="chroom", z0=z0)
    L.stabilizer("stabilisatiestang", (0.92, -0.78, 1.96), (0.011, -0.78, 1.96), "chroom")
    teak = L.mat_wood("teak", "#a7784c", rough=0.6, contrast=0.22, along="Y")
    for i in range(7):
        L.rbox(f"teak lat {i}", (0.24 + i * 0.075, -0.45, z0 + 0.026), (0.058, 0.5, 0.02), 0.004, teak, 2)
    for yy in (-0.25, -0.65):
        L.rbox("teak drager", (0.465, yy, z0 + 0.008), (0.5, 0.04, 0.016), 0.003, teak, 2)

    # hangtoilet naast de douche
    L.toilet("toilet", (1.36, -0.009, 0.0), rz=0.0, w=0.35, L=0.5)
    L.flush_plate("bedieningsplaat", bw, 1.36, 1.05, "chroom")
    L.roll_holder("rolhouder", bw, 1.6, 0.7, "chroom")

    # smal zwevend meubel met grote spiegel aan de rechterwand
    mz = 1.42
    L.vanity_integrated("meubel", (W - 0.009, -mz, 0.0), -math.pi / 2, 0.6, 0.4, 0.86, witMeubel, solid, 0.03, 0.4, 1, 0.4, 0.24, 0.11, handle=chroom)
    L.basin_mixer("kraan", (W - 0.07, -mz, 0.86), -math.pi / 2, h=0.17, reach=0.13, metal="chroom")
    L.box("spiegel", rw.p(mz, 1.55, 0.02), (0.6, 0.004, 0.95), L.mat_mirror(), M=rw.M())
    L.box("spiegeldrager", rw.p(mz, 1.55, 0.009), (0.58, 0.018, 0.93), L.mat_simple("drager", "#cfd6d3", 0.3), M=rw.M())
    L.soap_pump("zeeppomp", (W - 0.12, -mz - 0.22, 0.86), h=0.15, r=0.028, mat=L.mat_simple("pomp wit", "#ffffff", 0.3), pump_mat=chroom)
    L.tumbler("beker", (W - 0.1, -mz + 0.24, 0.86), mat=L.mat_simple("beker wit", "#f2f2f0", 0.2))

    # handdoek aan een stang naast de deur (linkerwand)
    L.tube("handdoekstang", [lw.p(1.42, 1.5, 0.06), lw.p(1.78, 1.5, 0.06)], 0.008, chroom)
    for u in (1.44, 1.76):
        L.tube("stangsteun", [lw.p(u, 1.5, 0.0), lw.p(u, 1.5, 0.06)], 0.006, chroom)
    L.draped_towel("handdoek", L.mat_terry("badstof blauwgrijs", "#9fb3c0"), lw.p(1.6, 1.5, 0.06), lw.u, 0.34, 0.55, 0.45, bar_r=0.008, seed=6, out_dir=lw.n)
    L.vent_valve("ventiel", 1.3, -0.6, H)

    L.world_sky(sun_elev_deg=30, sun_rot_deg=120, strength=1.6)
    for (x, y) in ((0.45, -0.45), (1.35, -1.4)):
        L.downlight(x, y, H, energy=38, color="#ffe6cc")
    L.camera((0.9, -2.27, 1.38), (0.98, 0.0, 1.38), focal=18, fstop=8, focus=1.9, shift_y=-0.1)
    return dict(base="bs-kleine-badkamer", exposure=1.3, res=(1600, 1067))


# ---------------------------------------------------------------------------
# Poster voor /tools/badkamer-3d/ (badkamer-3d-{800,1600}.webp, 4:3)
# Zelfde kamer, indeling, beginkeuzes en beginstand van de camera als de 3D-planner: kamer 2,6 x 2,4 x 2,5 m,
# groene zellige 10 x 10 op de wanden, betonlook 60 x 60 op de vloer, mat zwarte kranen, eiken meubel met
# rechthoekige opzetkom, ronde spiegel met ledrand, inloopdouche, handdoekradiator. Poppenhuis: alleen
# achter- en linkerwand. Coördinaten: planner + (1,3; 0; 1,2), omgezet naar Blender (x, -z, y).
# ---------------------------------------------------------------------------


def poster():
    Wk, Dk, Hk = 2.6, 2.4, 2.5
    walls = L.room_walls(Wk, Dk)
    bw, lw = walls["back"], walls["left"]
    zellige = L.mat_tile("zellige groen", "#5b8a75", rough=0.05, var=0.13, coat=0.9, wave=0.5, zellige=0.55)
    beton = L.mat_stone_tile("betonlook", "#8e8c87", rough=0.5, var=0.04, cloud=0.16, speck=0.05)
    stuc = L.mat_simple("stuc", "#f3f1ec", 0.92)
    voeg = L.mat_simple("voeg", "#e6e3dc", 0.9)
    eiken = L.mat_wood("eiken", "#c49a6c", rough=0.55, contrast=0.16, along="X")
    keramiek = L.mat_ceramic()
    zwart = L.mat_metal("zwart")

    # casco: vloerplaat, achter- en linkerwand (wit gestuukte kopse kanten), voegbed
    L.boxmm("vloerplaat", (-0.12, -Dk, -0.12), (Wk + 0.12, 0.12, 0.0), stuc)
    L.boxmm("achterwand", (-0.12, 0.0, 0.0), (Wk, 0.12, Hk), stuc)
    L.boxmm("linkerwand", (-0.12, -Dk, 0.0), (0.0, 0.0, Hk), stuc)
    L.boxmm("voegbed achter", (0.0, -0.002, 0.0), (Wk, 0.0, Hk), voeg)
    L.boxmm("voegbed links", (0.0, -Dk, 0.0), (0.002, 0.0, Hk), voeg)
    L.boxmm("studiovloer", (-12, -12, -0.14), (12, 12, -0.12), L.mat_simple("studiovloer", "#ece9e3", 0.9))
    z0 = 0.01
    zt = L.MB()
    L.tiles(zt, bw, (0.012, z0, Wk, Hk), 0.1, 0.1, 0.0028, thick=0.01, lip=0.006, seed=31, nn=0.002)
    L.tiles(zt, lw, (0.0, z0, Dk, Hk), 0.1, 0.1, 0.0028, thick=0.01, lip=0.006, seed=32, nn=0.002)
    zt.build("zellige", [zellige], bevel=0.0028, seg=3)
    ft = L.MB()
    L.floor_tiles(ft, 0.0, Wk, -Dk, 0.0, 0.6, 0.6, 0.0025, seed=33)
    L.boxmm("voeg vloer", (0.0, -Dk, 0.0), (Wk, 0.0, 0.004), L.mat_simple("voeg vloer", "#7d7b77", 0.9))
    ft.build("vloertegels", [beton], bevel=0.0015)

    # meubel met twee lades, keramisch blad, rechthoekige opzetkom
    mx, mb, md = 1.5, 0.8, 0.46
    L.rbox("meubel", (mx, -(md - 0.03) / 2 - 0.012, 0.6), (mb - 0.01, md - 0.03, 0.44), 0.004, eiken, 2)
    for zz in (0.712, 0.49):
        L.rbox("lade", (mx, -(md - 0.02) - 0.012, zz), (mb - 0.008, 0.02, 0.2), 0.003, eiken, 2)
    L.rbox("blad", (mx, -(md + 0.01) / 2 - 0.012, 0.84), (mb + 0.02, md + 0.01, 0.04), 0.005, keramiek, 3)
    y0, bz = 0.86, 0.272
    secs = []
    for (dz, w, d, r) in ((0, 0.47, 0.33, 0.045), (0.004, 0.495, 0.355, 0.05), (0.11, 0.5, 0.36, 0.05), (0.12, 0.496, 0.356, 0.049),
                          (0.122, 0.486, 0.346, 0.045), (0.118, 0.476, 0.336, 0.04), (0.03, 0.46, 0.32, 0.038), (0.016, 0.43, 0.29, 0.03)):
        secs.append([(mx + x, -(y + bz), y0 + dz) for x, y in L.rounded_rect(w, d, r, 8)])
    kom = L.loft("opzetkom", secs, keramiek, True, True)
    L.smooth_obj(kom, 60)
    L.lathe("plug", [(0.018, 0), (0.0185, 0.002), (0, 0.0025)], zwart, 32, loc=(mx, -bz, y0 + 0.016))
    L.wall_spout("kraan", bw, mx, 1.12, 0.22, "zwart", lever=False)
    k2 = L.cyl("kraan hendel rozet", 0.022, 0.012, zwart, bw.p(mx + 0.13, 1.12, 0.012), "Z", 48, bevel=0.002)
    k2.rotation_euler = bw.n.to_track_quat("Z", "Y").to_euler()
    L.tube("kraan hendel", [bw.p(mx + 0.13, 1.12, 0.01), bw.p(mx + 0.13, 1.12, 0.08)], 0.007, zwart)
    # ronde spiegel met ledrand
    L.mirror_round("spiegel", bw, mx, 1.62, 0.305, frame=None, gap=0.03)
    ring = [bw.p(mx + 0.311 * math.cos(a), 1.62 + 0.311 * math.sin(a), 0.029) for a in [2 * math.pi * k / 96 for k in range(96)]]
    L.tube("ledrand", ring, 0.007, L.mat_emit("led ring", "#fff1d6", 5.0), 4, closed=True)
    L.bath_mat("badmat", (mx, -(md + 0.36), z0), 0.75, 0.48, L.mat_terry("badmat", "#cfc3ae"))
    L.towel_stack("handdoeken", [L.mat_terry("badstof zand", "#e1d4bf")] * 2, (mx - 0.28, -0.2, 0.86), 0.2, 0.17, 0.04, 0.05)
    L.soap_pump("zeeppomp", (mx + 0.3, -0.12, 0.86), h=0.15, r=0.028, mat=L.mat_simple("pomp donker", "#2a2a2a", 0.45))

    # hangtoilet met bedieningsplaat (zwart met witte toetsen)
    L.toilet("toilet", (2.22, -0.012, 0.0), rz=0.0, L=0.52)
    L.rbox("bedieningsplaat", (2.22, -0.018, 1.05), (0.25, 0.012, 0.16), 0.004, zwart, 3)
    for dx in (-0.058, 0.058):
        L.rbox("toets", (2.22 + dx, -0.026, 1.05), (0.105, 0.006, 0.13), 0.003, keramiek, 3)

    # inloopdouche: helder glas, zwart profiel, stang naar de linkerwand, goot langs de linkerwand
    gx, gl, gh = 0.95, 0.9, 2.0
    L.glass_panel("douchewand", bw, gx, gl, gh, z0=z0)
    L.box("bovenprofiel", (gx, -gl / 2, z0 + gh - 0.005), (0.014, gl, 0.03), zwart, bevel=0.002)
    L.stabilizer("stabilisatiestang", (gx, -gl + 0.02, z0 + gh - 0.1), (0.012, -gl + 0.02, z0 + gh - 0.1))
    g = L.MB()
    g.box((0.08, -0.7, z0 + 0.002), (0.06, 1.25, 0.004), 0, 0.5)
    g.build("douchegoot", [zwart], bevel=0.001)
    L.rain_shower("douche", lw, 0.65, Hk, arm_z=2.14, reach=0.38, head_r=0.15, metal="zwart", mix_z=1.03, mix_w=0.36, hand=False)
    # handdoekradiator aan de linkerwand met handdoek
    L.towel_rail("radiator", lw, 2.05, 0.3, 0.46, 1.2, 11, "zwart")
    bar_z = 0.3 + 0.06 + 9 * (1.2 - 0.12) / 10
    L.draped_towel("handdoek", L.mat_terry("badstof zand", "#e1d4bf"), lw.p(2.05, bar_z, 0.06), lw.u, 0.4, 0.55, 0.18, bar_r=0.0095, seed=3, out_dir=lw.n)
    L.sansevieria("sansevieria", (2.35, -2.1, z0), h=0.62, seed=3, pot_r=0.13, pot_h=0.32, pot_mat=L.mat_simple("pot licht", "#f1ede6", 0.6))

    # licht: studiokoepel + zachte zon van rechtsvoor (zoals in de planner)
    L.world_studio(top="#f6f4f0", horizon="#f1eee8", bottom="#e8e4dc", strength=1.0)
    L.sun((3.0, -4.2, 4.6), strength=2.6, color="#fff4e6", angle=6.0)
    L.camera((3.755, -5.647, 3.428), (1.3, -1.15, 0.82), focal=37, fstop=11, focus=4.9, level=False, res=(1600, 1200))
    return dict(base="badkamer-3d", exposure=0.6, res=(1600, 1200), sizes=[(1600, 1200, 200_000), (800, 600, 70_000)],
                post=dict(vignette=0.12, dist=0.0, ca=0.0008))


# ---------------------------------------------------------------------------
# Hulpjes voor de volgende drie scènes
# ---------------------------------------------------------------------------


def _deur(fw, deur, door_mat, frame_mat, metal):
    L.box("deur", fw.p((deur[0] + deur[2]) / 2, 1.04, -0.05), (deur[2] - deur[0] - 0.01, 0.04, 2.08), door_mat, bevel=0.002, M=fw.M())
    for (a, b, c, d) in ((deur[0] - 0.06, 0, deur[0], 2.16), (deur[2], 0, deur[2] + 0.06, 2.16), (deur[0] - 0.06, 2.1, deur[2] + 0.06, 2.16)):
        L.box("deurkozijn", fw.p((a + c) / 2, (b + d) / 2, 0.012), (c - a, 0.03, d - b), frame_mat, bevel=0.002, M=fw.M())
    L.tube("deurkruk", [fw.p(deur[2] - 0.07, 1.02, -0.02), fw.p(deur[2] - 0.07, 1.02, 0.05), fw.p(deur[2] - 0.2, 1.02, 0.05)], 0.009, L.mat_metal(metal))


def _tussenstijl(w, raam, mat, depth=0.15, inset=0.05):
    u0, v0, u1, v1 = raam
    L.box("tussenstijl", w.p((u0 + u1) / 2, (v0 + v1) / 2, -depth + inset), (0.045, 0.07, v1 - v0 - 0.1), mat, bevel=0.003, M=w.M())


def _lijst(w, length, v, h, t, mat, u0=0.0):
    """Doorlopende lijst (tegelbies, plint, kroonlijst) langs wand w op hoogte v (onderkant)."""
    return L.box("lijst", w.p(u0 + length / 2, v + h / 2, t / 2), (length, t, h), mat, bevel=0.002, M=w.M())


# ---------------------------------------------------------------------------
# Industriële badkamer, 3,2 x 3,6 x 2,6 m
# Grote tegels in betonlook (60 x 120 op de wand, 120 x 60 halfsteens op de vloer), douchewand met zwart
# stalen raster, opbouwregendouche in mat zwart, antraciet zwevend meubel met eiken blad en betonnen kom,
# zwarte wandlampjes. Licht: grijs daglicht door het raam links + neutraalwitte spots.
# ---------------------------------------------------------------------------


def industriele():
    W, D, H = 3.2, 3.6, 2.6
    walls = L.room_walls(W, D)
    bw, lw, rw, fw = walls["back"], walls["left"], walls["right"], walls["front"]
    betonW = L.mat_stone_tile("betonlook wand", "#9d9b95", rough=0.42, var=0.04, cloud=0.2, speck=0.05, scale=1.1)
    betonV = L.mat_stone_tile("betonlook vloer", "#a3a19b", rough=0.5, var=0.04, cloud=0.2, speck=0.05, scale=1.1)
    voeg = L.mat_simple("voeg beton", "#86847e", 0.9)
    plafond = L.mat_plaster("betonplafond", "#bdbbb5", cloud=0.07, rough=0.85)
    antr = L.mat_simple("antraciet", "#34373a", 0.5, coat=0.15, coat_rough=0.4)
    eiken = L.mat_wood("eiken donker", "#a2754a", rough=0.55, contrast=0.24, along="X")
    zwart = L.mat_metal("zwart")
    kozijn = L.mat_simple("kozijn zwart", "#1f1f20", 0.45)
    kom = L.mat_stone_tile("betonnen kom", "#8d8b86", rough=0.6, var=0.0, cloud=0.18, speck=0.06, scale=4.0)

    L.boxmm("vloerplaat", (-0.2, -D - 0.2, -0.1), (W + 0.2, 0.2, 0.0), voeg)
    L.boxmm("plafond", (-0.2, -D - 0.2, H), (W + 0.2, 0.2, H + 0.12), plafond)
    raam = (1.55, 1.25, 2.45, 2.3)
    deur = (2.05, 0.0, 2.88, 2.1)
    z0 = 0.01
    shell = L.MB()
    L.wall_solid("achterwand", bw, W, H, None, [], mb=shell)
    L.wall_solid("linkerwand", lw, D, H, None, [raam], mb=shell)
    L.wall_solid("rechterwand", rw, D, H, None, [], mb=shell)
    L.wall_solid("voorwand", fw, W, H, None, [deur], mb=shell)
    shell.build("wanden", [voeg])
    tw = L.MB()
    L.tiles(tw, bw, (0.011, z0, W - 0.011, H), 0.6, 1.2, 0.002, seed=41, lip=0.0012)
    L.tiles(tw, lw, (0.0, z0, D, H), 0.6, 1.2, 0.002, holes=[raam], seed=42, lip=0.0012)
    L.tiles(tw, rw, (0.0, z0, D, H), 0.6, 1.2, 0.002, seed=43, lip=0.0012)
    L.tiles(tw, fw, (0.011, z0, W - 0.011, H), 0.6, 1.2, 0.002, holes=[deur], seed=44, lip=0.0012)
    tw.build("wandtegels beton", [betonW], bevel=0.0015)
    ft = L.MB()
    L.floor_tiles(ft, 0.0, W, -D, 0.0, 1.2, 0.6, 0.0025, seed=45, pattern="half")
    ft.build("vloertegels beton", [betonV], bevel=0.0015)

    L.window(lw, raam, depth=0.15, frame_mat=kozijn, glass=L.mat_glass("raamglas", window=True), sill_mat=None)
    _tussenstijl(lw, raam, kozijn)
    _deur(fw, deur, L.mat_simple("deur antraciet", "#2d2f31", 0.45), kozijn, "zwart")

    # inloopdouche: opbouwregendouche, douchewand met zwart stalen raster
    L.rain_shower("douche", bw, 0.6, H, arm_z=2.12, reach=0.38, head_r=0.15, metal="zwart", mix_z=1.05, hand=False, mix_w=0.3)
    L.drain("goot", 0.12, 0.92, -0.1, z0)
    gx, gl, gh = 1.02, 1.05, 2.05
    L.glass_panel("douchewand", bw, gx, gl, gh, z0=z0, profile=False)
    M = bw.M()
    zb = z0 + 0.01
    for zz in (zb + 0.012, zb + gh * 0.36, zb + gh * 0.68, zb + gh - 0.012):
        L.box("raster liggend", bw.p(gx, zz, gl / 2), (0.022, gl, 0.024), zwart, bevel=0.002, M=M)
    for nn in (0.012, gl / 2, gl - 0.012):
        L.box("raster staand", bw.p(gx, zb + gh / 2, nn), (0.022, 0.024, gh), zwart, bevel=0.002, M=M)
    L.stabilizer("stabilisatiestang", (gx, -gl + 0.012, zb + gh - 0.012), (0.011, -gl + 0.012, zb + gh - 0.012))
    L.box("planchet", (0.25, -0.065, 1.35), (0.36, 0.13, 0.028), eiken, bevel=0.003)
    for (x, hh, r, c) in ((0.15, 0.17, 0.028, "#2a2a2a"), (0.25, 0.15, 0.026, "#b9a58a"), (0.34, 0.12, 0.024, "#e6e1d8")):
        L.soap_pump("fles", (x, -0.07, 1.364), h=hh, r=r, mat=L.mat_simple(f"fles {c}", c, 0.4), pump_mat=zwart)

    # antraciet zwevend meubel met eiken blad en betonnen opzetkom
    mx, mw, md, top, bt, kh = 1.98, 1.2, 0.46, 0.86, 0.04, 0.4
    y0 = top - bt - kh
    L.rbox("meubel", (mx, -(md - 0.02) / 2 - 0.004, y0 + kh / 2), (mw - 0.004, md - 0.02, kh), 0.003, antr, 2)
    gap = 0.004
    fh = (kh - 3 * gap) / 2
    for i in range(2):
        fz = y0 + gap + fh / 2 + i * (fh + gap)
        L.rbox(f"lade {i}", (mx, -md + 0.0055, fz), (mw - 2 * gap, 0.019, fh), 0.002, antr, 2)
        L.tube(f"greep {i}", [(mx - 0.2, -md - 0.024, fz + fh * 0.32), (mx + 0.2, -md - 0.024, fz + fh * 0.32)], 0.0065, zwart)
        for sx in (-0.18, 0.18):
            L.tube("greepvoet", [(mx + sx, -md + 0.004, fz + fh * 0.32), (mx + sx, -md - 0.024, fz + fh * 0.32)], 0.005, zwart)
    L.rbox("blad", (mx, -(md + 0.01) / 2 - 0.002, top - bt / 2), (mw + 0.02, md + 0.01, bt), 0.004, eiken, 3)
    r = 0.21
    q = [(r * 0.45, 0), (r * 0.5, 0.006), (r * 0.82, 0.03), (r * 0.97, 0.08), (r, 0.12), (r - 0.012, 0.122), (r - 0.014, 0.11),
         (r * 0.92, 0.075), (r * 0.74, 0.035), (r * 0.4, 0.022), (0, 0.02)]
    by = -0.24
    L.lathe("betonnen kom", q, kom, 128, loc=(mx, by, top), scale=(1, 0.85, 1))
    L.lathe("plug", [(0.018, 0), (0.0185, 0.002), (0, 0.0025)], zwart, 32, loc=(mx, by, top + 0.0205))
    L.wall_spout("kraan", bw, mx, 1.1, 0.2, "zwart", lever=True)
    L.mirror_rect("spiegel", bw, mx, 1.68, 0.9, 0.7, "zwart", 0.012, 0.025)
    for s in (-1, 1):
        L.sconce("wandlamp", bw, mx + s * 0.64, 1.6, "zwart", color="#ffe6c8", energy=3.5, shade="#f3efe8", reach=0.12)
    doek = lambda h: L.mat_terry(f"badstof {h}", h)  # noqa: E731
    L.towel_stack("handdoeken", [doek("#5c5e60"), doek("#d8d4cc")], (mx + 0.4, -0.2, top), 0.26, 0.2, 0.045, 0.08)
    L.soap_pump("zeeppomp", (mx - 0.42, -0.14, top), h=0.17, r=0.03, mat=L.mat_simple("pompfles amber", "#6b4a2b", 0.25), pump_mat=zwart)

    # hangtoilet onder het raam
    L.toilet("toilet", (0.009, -2.0, 0.0), rz=math.pi / 2)
    L.flush_plate("bedieningsplaat", lw, 2.0, 1.05, "zwart")
    L.roll_holder("rolhouder", lw, 2.45, 0.72, "zwart")
    # ladderrek met handdoek aan de rechterwand, plant
    L.towel_rail("ladderrek", rw, 1.25, 0.5, 0.5, 1.3, 5, "zwart")
    bar_z = 0.5 + 0.06 + 3 * (1.3 - 0.12) / 4
    L.draped_towel("handdoek", doek("#cfcac1"), rw.p(1.25, bar_z, 0.06), rw.u, 0.42, 0.6, 0.45, bar_r=0.0095, seed=5, out_dir=rw.n)
    L.sansevieria("sansevieria", (2.88, -0.32, z0), h=0.78, seed=6, pot_r=0.15, pot_h=0.34, pot_mat=L.mat_stone_tile("pot beton", "#6f6d68", 0.8, 0.0, 0.15, 0.05, 3.0))
    L.bath_mat("badmat", (mx, -0.85, z0), 0.7, 0.45, doek("#7b7d7f"))
    L.vent_valve("ventiel", 1.6, -1.3, H)

    L.world_sky(sun_elev_deg=28, sun_rot_deg=210, strength=1.3)
    for (x, y, e) in ((0.52, -0.42, 34), (mx - 0.38, -0.34, 30), (mx + 0.38, -0.34, 30), (1.6, -2.0, 28)):
        L.downlight(x, y, H, energy=e, color="#fff0e0", trim="#1d1d1e")
    L.camera((2.72, -3.38, 1.32), (0.95, -0.3, 1.32), focal=24, fstop=7.0, focus=2.9, shift_y=-0.035)
    return dict(base="bs-industriele-badkamer", exposure=1.4, res=(1600, 1067), post=dict(wb=(0.98, 1.0, 1.03), desat=0.05))


# ---------------------------------------------------------------------------
# Klassieke badkamer, 3,4 x 3,8 x 2,7 m
# Witte metrotegels (15 x 7,5) in halfsteens verband tot 1,5 m met een tegelbies, grijsgroene verf erboven,
# kroonlijst, marmerlook vloer 60 x 60, bad op gouden pootjes met staande badkraan, wit meubel met kaders op
# gedraaide pootjes, marmer blad met wasbak, kruiskraan, boogspiegel, gouden wandlampjes.
# ---------------------------------------------------------------------------


def klassieke():
    W, D, H = 3.4, 3.8, 2.7
    walls = L.room_walls(W, D)
    bw, lw, rw, fw = walls["back"], walls["left"], walls["right"], walls["front"]
    metro = L.mat_tile("metro wit", "#f4f2ec", rough=0.05, var=0.025, coat=0.85, wave=0.4)
    voeg = L.mat_simple("voeg grijs", "#bdbab3", 0.9)
    verf = L.mat_plaster("grijsgroen", "#c3cbc2", cloud=0.025, rough=0.85)
    marmer = L.mat_marble("marmer vloer", "#efede8", "#8f908d", rough=0.1, scale=1.3)
    marmerB = L.mat_marble("marmer blad", "#f2f0eb", "#9a9a97", rough=0.08, scale=2.2)
    plafond = L.mat_plaster("plafond", "#f4f3ef", 0.015)
    witLak = L.mat_simple("wit lak", "#f1efe9", 0.28, coat=0.6, coat_rough=0.12)
    bies = L.mat_simple("tegelbies", "#f3f1eb", 0.06, coat=0.9, coat_rough=0.03)

    L.boxmm("vloerplaat", (-0.2, -D - 0.2, -0.1), (W + 0.2, 0.2, 0.0), L.mat_simple("voeg licht", "#d9d7d2", 0.9))
    L.boxmm("plafond", (-0.2, -D - 0.2, H), (W + 0.2, 0.2, H + 0.12), plafond)
    raam = (1.35, 1.6, 2.25, 2.45)
    deur = (2.2, 0.0, 3.03, 2.1)
    z0 = 0.01
    tegelH = 1.5
    shell = L.MB()
    L.wall_solid("achterwand", bw, W, H, None, [], mb=shell)
    L.wall_solid("linkerwand", lw, D, H, None, [raam], mb=shell)
    L.wall_solid("rechterwand", rw, D, H, None, [], mb=shell)
    L.wall_solid("voorwand", fw, W, H, None, [deur], mb=shell)
    shell.build("wanden", [verf])
    for (w, ln) in ((bw, W), (lw, D), (rw, D)):
        L.box("voegbed", w.p(ln / 2, tegelH / 2, 0.001), (ln, 0.002, tegelH), voeg, M=w.M())
    mt = L.MB()
    L.tiles(mt, bw, (0.011, z0, W - 0.011, tegelH), 0.15, 0.075, 0.0022, thick=0.008, pattern="half", seed=71, lip=0.002, nn=0.002)
    L.tiles(mt, lw, (0.0, z0, D, tegelH), 0.15, 0.075, 0.0022, thick=0.008, pattern="half", seed=72, lip=0.002, nn=0.002)
    L.tiles(mt, rw, (0.0, z0, D, tegelH), 0.15, 0.075, 0.0022, thick=0.008, pattern="half", seed=73, lip=0.002, nn=0.002)
    mt.build("metrotegels", [metro], bevel=0.0024, seg=3)
    for (w, ln) in ((bw, W), (lw, D), (rw, D)):
        _lijst(w, ln, tegelH, 0.032, 0.026, bies)
        _lijst(w, ln, H - 0.075, 0.075, 0.05, witLak)
    _lijst(fw, W, H - 0.075, 0.075, 0.05, witLak)
    ft = L.MB()
    L.floor_tiles(ft, 0.0, W, -D, 0.0, 0.6, 0.6, 0.0015, seed=74)
    ft.build("vloer marmer", [marmer], bevel=0.0012)

    kozijn = L.mat_simple("kozijn wit", "#f4f2ec", 0.35)
    L.window(lw, raam, depth=0.15, frame_mat=kozijn, glass=L.mat_glass("raamglas", window=True), sill_mat=marmerB)
    _tussenstijl(lw, raam, kozijn)
    _deur(fw, deur, witLak, kozijn, "goud")

    # bad op gouden pootjes, buitenkant in de wandkleur, staande badkraan met kruisgrepen
    L.bath("bad", (1.15, -0.62, 0.0), 0.0, 1.7, 0.76, 0.66, z0=0.15, feet="goud", roll=True, n=2.3,
           outer_mat=L.mat_simple("bad buiten", "#a9b4ab", 0.3, coat=0.5, coat_rough=0.1))
    L.bath_filler("badkraan", (2.13, -0.62, 0.0), 0.0, metal="goud", cross=True, h=0.88, reach=0.25)

    # wit meubel met kaders op gedraaide pootjes, marmer blad met wasbak, kruiskraan
    mx = 2.82
    L.vanity_standing("meubel", (mx, 0.0, 0.0), 0.0, 0.9, 0.5, 0.86, witLak, marmerB, bt=0.03, legs=0.16, drawers=2, panel=True, knob="goud",
                      sink="geintegreerd", bowl_mat=L.mat_ceramic("wasbak", "#f6f5f1"), over=0.02, turned=True)
    L.basin_tap_cross("kraan", (mx, -0.06, 0.86), 0.0, metal="goud", h=0.16, reach=0.14, spread=0.1)
    L.mirror_arch("spiegel", bw, mx, 1.98, 0.62, 0.9, "goud", gap=0.04, frame_r=0.012)
    L.sconce("wandlamp", bw, mx - 0.52, 1.82, "goud", color="#ffd7a3", energy=5.0, shade="#f7f1e6")
    L.sconce("wandlamp", bw, W - 0.1, 1.82, "goud", color="#ffd7a3", energy=4.0, shade="#f7f1e6")
    L.soap_pump("zeeppomp", (mx - 0.33, -0.12, 0.86), h=0.15, r=0.03, mat=L.mat_simple("pompfles creme", "#f2efe8", 0.25), pump_mat=L.mat_metal("goud"))

    # gouden handdoekradiator, krukje met handdoeken, plant
    doek = lambda h: L.mat_terry(f"badstof {h}", h)  # noqa: E731
    L.towel_rail("radiator", rw, 1.5, 0.55, 0.55, 1.1, 7, "goud")
    bar_z = 0.55 + 0.06 + 5 * (1.1 - 0.12) / 6
    L.draped_towel("handdoek", doek("#f1ede4"), rw.p(1.5, bar_z, 0.06), rw.u, 0.45, 0.6, 0.45, bar_r=0.0095, seed=5, out_dir=rw.n)
    L.stool("krukje", (0.42, -1.45, z0), witLak, 0.45, 0.16)
    L.towel_stack("handdoeken", [doek("#c3cbc2"), doek("#f2eee6")], (0.42, -1.45, z0 + 0.45), 0.27, 0.2, 0.045, 0.25)
    L.sansevieria("sansevieria", (0.35, -2.85, z0), h=0.62, seed=12, pot_r=0.14, pot_h=0.3, pot_mat=L.mat_simple("pot wit", "#f0ede6", 0.25, coat=0.6))
    L.bath_mat("badmat", (1.15, -1.3, z0), 0.75, 0.48, doek("#ebe5da"))
    L.vent_valve("ventiel", 1.7, -1.6, H)

    L.world_sky(sun_elev_deg=32, sun_rot_deg=0, strength=2.0)
    L.sun((-1.0, -0.45, 0.85), strength=3.2, color="#fff0dc", angle=1.2)
    for (x, y, e) in ((1.15, -0.4, 26), (1.7, -2.1, 24)):
        L.downlight(x, y, H, energy=e, color="#ffd9b0")
    L.camera((2.95, -3.6, 1.35), (1.2, -0.3, 1.35), focal=22, fstop=7.0, focus=3.0, shift_y=-0.03)
    return dict(base="bs-klassieke-badkamer", exposure=1.5, res=(1600, 1067), post=dict(wb=(1.0, 1.0, 0.99)))


# ---------------------------------------------------------------------------
# Landelijke badkamer, 3,4 x 3,8 x 2,6 m
# Groene handgemaakte tegels (10 x 10, zellige-achtig) tot 1,25 m, kalkverf erboven, cementtegels 20 x 20
# met motief op de vloer, vrijstaand bad met messing staande kraan, eiken meubel op pootjes met opzetkom,
# ronde spiegel met messing rand, wandlampje. Licht: warm middagzonlicht door het raam links + warme spots.
# ---------------------------------------------------------------------------


def landelijke():
    W, D, H = 3.4, 3.8, 2.6
    walls = L.room_walls(W, D)
    bw, lw, rw, fw = walls["back"], walls["left"], walls["right"], walls["front"]
    zellige = L.mat_tile("zellige groen landelijk", "#3d775f", rough=0.05, var=0.12, coat=0.9, wave=0.5, zellige=0.55)
    voeg = L.mat_simple("voeg creme", "#e1dbce", 0.9)
    kalk = L.mat_plaster("kalkverf", "#ebe4d6", cloud=0.04, rough=0.93, lime=True)
    cement = L.mat_cement("cementtegel", ink="#56695f", base="#ebe5d8", tile=0.2)
    plafond = L.mat_plaster("plafond", "#f1ece3", 0.02)
    eiken = L.mat_wood("eiken landelijk", "#b48756", rough=0.6, contrast=0.22, along="X")
    eikenZ = L.mat_wood("eiken landelijk staand", "#b48756", rough=0.6, contrast=0.22, along="Z")
    lijstmat = L.mat_simple("tegellijst groen", "#36694f", 0.08, coat=0.9, coat_rough=0.03)

    L.boxmm("vloerplaat", (-0.2, -D - 0.2, -0.1), (W + 0.2, 0.2, 0.0), L.mat_simple("voeg vloer", "#cfc8ba", 0.9))
    L.boxmm("plafond", (-0.2, -D - 0.2, H), (W + 0.2, 0.2, H + 0.12), plafond)
    raam = (1.3, 1.4, 2.2, 2.3)
    deur = (2.2, 0.0, 3.03, 2.1)
    z0 = 0.01
    tegelH = 1.25
    shell = L.MB()
    L.wall_solid("achterwand", bw, W, H, None, [], mb=shell)
    L.wall_solid("linkerwand", lw, D, H, None, [raam], mb=shell)
    L.wall_solid("rechterwand", rw, D, H, None, [], mb=shell)
    L.wall_solid("voorwand", fw, W, H, None, [deur], mb=shell)
    shell.build("wanden", [kalk])
    for (w, ln) in ((bw, W), (lw, D), (rw, D)):
        L.box("voegbed", w.p(ln / 2, tegelH / 2, 0.001), (ln, 0.002, tegelH), voeg, M=w.M())
    zt = L.MB()
    L.tiles(zt, bw, (0.012, z0, W - 0.012, tegelH), 0.1, 0.1, 0.0026, thick=0.01, lip=0.006, seed=51, nn=0.002)
    L.tiles(zt, lw, (0.0, z0, D, tegelH), 0.1, 0.1, 0.0026, thick=0.01, lip=0.006, seed=52, nn=0.002)
    L.tiles(zt, rw, (0.0, z0, D, tegelH), 0.1, 0.1, 0.0026, thick=0.01, lip=0.006, seed=53, nn=0.002)
    zt.build("zellige", [zellige], bevel=0.0028, seg=3)
    for (w, ln) in ((bw, W), (lw, D), (rw, D)):
        _lijst(w, ln, tegelH, 0.024, 0.024, lijstmat)
    ft = L.MB()
    L.floor_tiles(ft, 0.0, W, -D, 0.0, 0.2, 0.2, 0.0018, seed=54, lip=0.0015)
    ft.build("cementtegels", [cement], bevel=0.0012)

    kozijn = L.mat_simple("kozijn creme", "#f1ece2", 0.4)
    L.window(lw, raam, depth=0.15, frame_mat=kozijn, glass=L.mat_glass("raamglas", window=True), sill_mat=eiken)
    _tussenstijl(lw, raam, kozijn)
    _deur(fw, deur, L.mat_simple("deur creme", "#e9e3d6", 0.45), kozijn, "messing")

    # vrijstaand bad met messing staande badkraan
    L.bath("bad", (1.15, -0.62, 0.0), 0.0, 1.7, 0.78, 0.6, n=2.6)
    L.bath_filler("badkraan", (2.12, -0.62, 0.0), 0.0, metal="messing", cross=False, h=0.84, reach=0.25)
    doek = lambda h: L.mat_terry(f"badstof {h}", h)  # noqa: E731
    L.stool("krukje", (0.42, -1.42, z0), eikenZ, 0.42, 0.17)
    L.towel_stack("handdoeken", [doek("#b9a68a"), doek("#f1ece2")], (0.42, -1.42, z0 + 0.42), 0.28, 0.2, 0.045, 0.1)
    L.bath_mat("badmat", (1.05, -1.28, z0), 0.72, 0.46, doek("#e6dccb"))

    # eiken meubel op pootjes met opzetkom, messing kraan, ronde spiegel met messing rand, wandlampje
    mx = 2.82
    L.vanity_standing("meubel", (mx, 0.0, 0.0), 0.0, 0.9, 0.48, 0.84, eiken, eiken, bt=0.035, legs=0.2, drawers=2, knob="messing",
                      sink="opzet", bowl_mat=L.mat_ceramic("kom", "#f4f2ec"), bowl_r=0.2, over=0.015)
    L.basin_mixer("kraan", (mx, -0.07, 0.84), 0.0, h=0.32, reach=0.19, metal="messing")
    L.mirror_round("spiegel", bw, mx, 1.7, 0.36, frame="messing", frame_r=0.01, gap=0.035)
    L.sconce("wandlamp", bw, mx - 0.56, 1.7, "messing", color="#ffd29a", energy=5.0, shade="#f6efe2")
    L.soap_pump("zeeppomp", (mx - 0.32, -0.14, 0.84), h=0.15, r=0.03, mat=L.mat_simple("pompfles creme", "#e8e1d3", 0.4), pump_mat=L.mat_metal("messing"))
    L.branches("takjes", (mx + 0.32, -0.15, 0.84), n=4, h=0.4, seed=5, vase_mat=L.mat_simple("vaasje groen", "#6f8a76", 0.2, coat=0.8), vase_h=0.16, vase_r=0.045, leaf_hex="#71865f")

    # messing handdoekrek aan de rechterwand, plant voor het raam
    L.towel_rail("handdoekrek", rw, 1.45, 0.6, 0.55, 1.1, 6, "messing")
    bar_z = 0.6 + 0.06 + 4 * (1.1 - 0.12) / 5
    L.draped_towel("handdoek", doek("#e6dccb"), rw.p(1.45, bar_z, 0.06), rw.u, 0.45, 0.6, 0.45, bar_r=0.0095, seed=5, out_dir=rw.n)
    L.sansevieria("sansevieria", (0.3, -2.45, z0), h=0.66, seed=8, pot_r=0.14, pot_h=0.3, pot_mat=L.mat_simple("pot terracotta", "#b2714a", 0.85))
    L.vent_valve("ventiel", 1.7, -1.6, H)

    to_sun = (-1.0, -0.55, 1.05)
    L.world_sky(sun_elev_deg=34, sun_rot_deg=0, strength=2.2)
    L.sun(to_sun, strength=5.5, color="#ffe0b8", angle=0.9)
    for (x, y, e) in ((1.15, -0.4, 24), (mx, -0.34, 22), (1.7, -2.1, 20)):
        L.downlight(x, y, H, energy=e, color="#ffd5a8")
    L.camera((2.95, -3.6, 1.32), (1.2, -0.3, 1.32), focal=22, fstop=7.0, focus=3.0, shift_y=-0.04)
    return dict(base="bs-landelijke-badkamer", exposure=1.6, res=(1600, 1067), post=dict(wb=(1.0, 0.995, 0.98)))


SCENES = {"moderne": moderne, "japandi": japandi, "kleine": kleine, "poster": poster,
          "industriele": industriele, "klassieke": klassieke, "landelijke": landelijke}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    name = argv[0]
    samples = int(argv[1]) if len(argv) > 1 and argv[1].isdigit() else 256
    test = "--test" in argv
    uit = argv[argv.index("--uit") + 1] if "--uit" in argv else None
    threads = int(os.environ.get("BS_THREADS", "3"))
    L.reset()
    t0 = time.time()
    info = SCENES[name]()
    w, h = info["res"]
    L.setup_render(samples=samples, threads=threads, exposure=info.get("exposure", 0.0), look=info.get("look", "AgX - Medium High Contrast"))
    sc = L.bpy.context.scene
    if test:
        tw = int(os.environ.get("BS_TESTW", "640"))
        sc.render.resolution_x, sc.render.resolution_y = tw, round(tw * h / w)
    print(f"scène {name} gebouwd in {time.time() - t0:.1f} s", flush=True)
    out_dir = uit or L.bpy.app.tempdir or "/tmp"
    os.makedirs(out_dir, exist_ok=True)
    raw = os.path.join(out_dir, f"{info['base']}-{'test' if test else 'raw'}.png")
    L.render_raw(raw)
    print(f"render klaar in {time.time() - t0:.1f} s: {raw}", flush=True)
    if test:
        return
    arr = L.load_png(raw)
    arr = L.postprocess(arr, seed=len(name), **info.get("post", {}))
    sizes = info.get("sizes", [(1600, 1067, 260_000), (800, 533, 90_000), (400, 267, 30_000)])
    for r in L.save_webps(arr, info["base"], sizes):
        print("OPGESLAGEN", *r, flush=True)


if not os.environ.get("BS_ALLEEN_INFO"):
    main()
