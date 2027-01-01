"""Baut assets/fahrer/rad.glb: Rennrad für den geladenen Fahrer. Läuft nur von Hand, Umgebung wie bei build-rider.py.

  python scripts/build-bike.py assets/fahrer

Alles selbst geformt, keine fremde Vorlage. Maße, Achsen und Berührpunkte wie in src/scene/bike.ts: Dort stehen auch
Kette, Speichen und Bremsscheiben, die der Shader zeichnet. Je Ecke Farbe, Rauheit, Metallanteil, Verdeckung, Leuchten.
"""
import sys
from pathlib import Path

import bpy
import numpy as np

from rider_mesh import Glb, Mesh, normals_of, smoothstep, srgb, unit
from rider_sdf import box, capsule, decimate, ellipsoid, gradient, sky, smin, spline, surface, tree, tube

WHEEL, CRANK, TEETH = 0.345, 0.17, 40
REAR, FRONT, BB = np.array([0, WHEEL, -0.5]), np.array([0, WHEEL, 0.53]), np.array([0, 0.275, -0.08])
CHAIN_X, RING = -0.049, TEETH * 0.0127 / (2 * np.pi)
GUIDE, TENSION = np.array([CHAIN_X, 0.262, -0.49]), np.array([CHAIN_X, 0.186, -0.452])
SEAT, HEAD_LOW, HEAD_TOP = np.array([0, 0.752, -0.2281]), np.array([0, 0.705, 0.3585]), np.array([0, 0.846, 0.3115])
POST_TOP = np.array([0, 0.952, -0.29])

#: Farbe, Rauheit, Metallanteil
PAINT = lambda c: (srgb(c), 0.14, 0.12)
PETROL, DEEP, TEAL, ORANGE, WHITE = PAINT(0x10606A), PAINT(0x0A3B45), PAINT(0x45BDB4), PAINT(0xF27A1E), PAINT(0xF1EEE6)
CARBON, GLOSS_CARBON = (srgb(0x17191B), 0.42, 0.0), (srgb(0x131517), 0.2, 0.05)
TAPE, RUBBER, WALL = (srgb(0x1B1E21), 0.86, 0.0), (srgb(0x1E2022), 0.9, 0.0), (srgb(0xA87E50), 0.82, 0.0)
METAL, STEEL, DARK = (srgb(0xC9CFD4), 0.24, 0.85), (srgb(0x8B949B), 0.32, 0.8), (srgb(0x33383C), 0.4, 0.6)
PLASTIC, GLASS = (srgb(0x1A1D20), 0.5, 0.0), (srgb(0x1C3038), 0.06, 0.3)
LAMP = (srgb(0x8A0D0D), 0.3, 0.0)


class Bike:
    """Sammelt Teile als lose Dreiecke. fine < 1 spart Dreiecke (Geist)."""

    def __init__(self, fine=1.0):
        self.fine = fine
        self.store = []

    def _put(self, corners, normals, look, glow=0.0):
        """look: ein Eintrag oder Funktion(Mitten) -> Liste je Dreieck."""
        n = len(corners)
        if callable(look):
            table, pick = look(corners.mean(1), unit(normals.mean(1)))
            color = np.array([t[0] for t in table])[pick]
            finish = np.array([t[1:] for t in table])[pick]
        else:
            color, finish = np.tile(look[0], (n, 1)), np.tile(look[1:], (n, 1))
        self.store.append((corners.reshape(-1, 3), normals.reshape(-1, 3), np.repeat(color, 3, 0), np.repeat(finish, 3, 0), np.full(n * 3, glow)))

    def mesh(self, points, triangles, look, crease=40, glow=0.0):
        """Netz mit weichen Normalen, an Kanten über crease Grad hart."""
        points, triangles = np.asarray(points, float), np.asarray(triangles, int)
        _, first, same = np.unique(np.round(points, 5), axis=0, return_index=True, return_inverse=True)
        points, triangles = points[first], same.reshape(-1)[triangles]
        a, b, c = (points[triangles[:, i]] for i in range(3))
        face = np.cross(b - a, c - a)
        size = np.linalg.norm(face, axis=1)
        triangles, face = triangles[size > 1e-10], face[size > 1e-10]
        flat = unit(face)
        around = [[] for _ in points]
        for index, tri in enumerate(triangles):
            for corner in tri:
                around[corner].append(index)
        limit = np.cos(np.radians(crease))
        normals = np.empty((len(triangles), 3, 3))
        for index, tri in enumerate(triangles):
            for k, corner in enumerate(tri):
                near = around[corner]
                normals[index, k] = face[near][flat[near] @ flat[index] > limit].sum(0)
        self._put(points[triangles], unit(normals), look, glow)

    def shape(self, f, low, high, step, goal, look, cuts=(), glow=0.0, mirror=False):
        """Fläche f = 0; cuts: Funktionen der Lage, an deren Null die Farbe scharf wechselt."""
        points, triangles = surface(f, low, high, step)
        points, triangles = decimate(points, triangles, max(24, int(goal * self.fine)), mirror=mirror)
        mesh = Mesh(triangles, p=points)
        if self.fine >= 1:
            for cut in cuts:
                cut, only = cut if isinstance(cut, tuple) else (cut, None)
                mesh.cut(cut(mesh['p']), None if only is None else only(mesh['p'])[mesh.t].any(1))
        points = mesh['p']
        normals = gradient(f, points)
        flat = normals_of(points, mesh.t)
        # An scharfen Kanten ist die Richtung der Funktion unsicher.
        normals = np.where((normals * flat).sum(1, keepdims=True) > 0.2, normals, flat)
        self._put(points[mesh.t], normals[mesh.t], look, glow)

    def lathe(self, profile, center, sides, look, axis=0, crease=40):
        """Drehkörper: profile = [Halbmesser, Lage auf der Achse], Fläche links der Laufrichtung."""
        sides = max(8, int(sides * (self.fine ** 0.5)))
        profile = np.asarray(profile, float)
        angle = np.arange(sides) / sides * 2 * np.pi
        r, x = profile[:, 0][:, None], profile[:, 1][:, None]
        points = np.stack([np.broadcast_to(x, (len(profile), sides)), r * np.cos(angle), r * np.sin(angle)], -1).reshape(-1, 3)
        triangles = []
        for i in range(len(profile) - 1):
            for k in range(sides):
                a, b = i * sides + k, i * sides + (k + 1) % sides
                triangles += [[a, b, a + sides], [b, b + sides, a + sides]]
        self.mesh(points + center, triangles, look, crease)

    def pipe(self, path, look, sides=8, count=12, square=2.0, caps=True, follow=False):
        """Rohr entlang einer weichen Linie; Zeilen: x, y, z, Halbmesser quer (x) und in der Rahmenebene."""
        path = spline(path, max(2, int(count * (self.fine ** 0.5))))
        sides = max(5, int(sides * (self.fine ** 0.5)))
        run = np.gradient(path[:, :3], axis=0)
        run = unit(run)
        across = np.array([1.0, 0, 0]) - run * run[:, :1]
        weak = np.linalg.norm(across, axis=1) < 0.2
        across[weak] = np.array([0, 0, 1.0]) - run[weak] * run[weak][:, 2:]
        across = unit(across)
        if follow:
            # Der Querschnitt dreht sich nicht mit: für runde Rohre, die quer zum Rad beginnen
            across[0] = unit(np.cross(run[0], [0, 1.0, 0]))
            for i in range(1, len(run)):
                across[i] = unit(across[i - 1] - run[i] * run[i].dot(across[i - 1]))
        out = np.cross(run, across)
        angle = np.arange(sides) / sides * 2 * np.pi
        c, s = np.cos(angle), np.sin(angle)
        c, s = np.sign(c) * np.abs(c) ** (2 / square), np.sign(s) * np.abs(s) ** (2 / square)
        points = path[:, None, :3] + across[:, None] * (c[None, :, None] * path[:, None, 3:4]) + out[:, None] * (s[None, :, None] * path[:, None, 4:5])
        points, triangles = points.reshape(-1, 3), []
        for i in range(len(path) - 1):
            for k in range(sides):
                a, b = i * sides + k, i * sides + (k + 1) % sides
                triangles += [[a, b, a + sides], [b, b + sides, a + sides]]
        if caps:
            last = (len(path) - 1) * sides
            triangles += [[0, k + 1, k] for k in range(1, sides - 1)] + [[last, last + k, last + k + 1] for k in range(1, sides - 1)]
        self.mesh(points, triangles, look)

    def result(self, shade_with=()):
        p, n, c, s, glow = (np.concatenate(v) for v in zip(*self.store))
        t = np.arange(len(p)).reshape(-1, 3)
        # Drehsinn nach den Normalen ausrichten
        a, b, d = p[t[:, 0]], p[t[:, 1]], p[t[:, 2]]
        wrong = (np.cross(b - a, d - a) * n[t].mean(1)).sum(1) < 0
        t[wrong] = t[wrong][:, ::-1]
        key, first, back = np.unique(np.round(np.c_[p, n], 4), axis=0, return_index=True, return_inverse=True)
        solid = np.concatenate([p, *shade_with]) if shade_with else p
        light = sky(p[first], n[first], tree(solid, np.arange(len(solid)).reshape(-1, 3)), 40, reach=0.3)[back.reshape(-1)]
        every = np.c_[np.round(p, 5), np.round(n, 2), c, s, glow]
        _, first, index = np.unique(every, axis=0, return_index=True, return_inverse=True)
        return Mesh(index.reshape(-1)[t], p=p[first], n=n[first], c=c[first], s=s[first], uv=np.stack([light, glow], 1)[first]), p


def wheel(bike, hub):
    sides = 46
    bike.lathe([(0.3275, -0.0156), (0.3395, -0.0108), (0.345, 0), (0.3395, 0.0108), (0.3275, 0.0156)], hub, sides, RUBBER)
    for s in (-1, 1):
        bike.lathe([(0.3125, s * 0.0122), (0.3275, s * 0.0156)][::-s], hub, sides, WALL)
        # Hochprofil: bauchig, zur Speiche spitz
        bike.lathe([(0.2665, 0), (0.2715, s * 0.0072), (0.2905, s * 0.0132)][::-s], hub, sides, GLOSS_CARBON)
        bike.lathe([(0.2905, s * 0.0132), (0.2935, s * 0.01365)][::-s], hub, sides, TEAL)
        bike.lathe([(0.2935, s * 0.01365), (0.3125, s * 0.013)][::-s], hub, sides, GLOSS_CARBON)
    bike.lathe([(0.007, -0.039), (0.0265, -0.033), (0.0265, -0.029), (0.0135, -0.019), (0.0135, 0.019), (0.0265, 0.029), (0.0265, 0.033), (0.007, 0.039)], hub, 16, DARK)


def mirrored(p):
    return np.c_[np.abs(p[:, 0]), p[:, 1:]]


def frame(bike):
    down_to = np.array([0, 0.735, 0.346])
    seat = np.array([[*BB, 0.021, 0.021], [0, 0.45, -0.1343, 0.0165, 0.025], [0, 0.62, -0.187, 0.014, 0.0245], [*(SEAT + [0, 0.012, -0.0037]), 0.0135, 0.0225]])
    down = np.array([[*(BB + [0, 0.004, 0.006]), 0.031, 0.026], [0, 0.42, 0.055, 0.0265, 0.0315], [0, 0.6, 0.214, 0.0235, 0.0315], [*down_to, 0.0185, 0.03]])
    top = np.array([[0, 0.752, -0.222, 0.0115, 0.0125], [0, 0.781, 0.02, 0.0155, 0.0135], [0, 0.812, 0.315, 0.0185, 0.0215]])
    head = np.array([[*HEAD_LOW, 0.0225, 0.029], [0, 0.775, 0.335, 0.0185, 0.0275], [*HEAD_TOP, 0.0195, 0.0255]])
    chain = spline([[0.02, 0.278, -0.1, 0.012, 0.018], [0.036, 0.288, -0.17, 0.009, 0.016], [0.05, 0.315, -0.33, 0.0075, 0.0125], [0.0685, 0.343, -0.488, 0.0065, 0.0105]], 24)
    stay = spline([[0.006, 0.655, -0.2, 0.0085, 0.011], [0.026, 0.618, -0.247, 0.0065, 0.0105], [0.046, 0.51, -0.352, 0.0055, 0.0095], [0.0685, 0.352, -0.494, 0.0055, 0.0095]], 24)

    def f(p):
        q = mirrored(p)
        out = smin(tube(p, seat, square=2.3), tube(p, down, square=2.8), 0.014)
        out = smin(out, smin(tube(p, top, square=2.8), tube(p, head, square=2.2), 0.02), 0.014)
        out = smin(out, capsule(p, [-0.03, *BB[1:]], [0.03, *BB[1:]], 0.0255), 0.012)
        out = smin(out, smin(tube(q, chain, square=2.4), tube(q, stay, square=2.4), 0.008), 0.009)
        # Ausfallenden und Schaltauge
        out = smin(out, np.maximum(np.hypot(p[:, 1] - REAR[1], p[:, 2] - REAR[2]) - 0.0145, np.abs(q[:, 0] - 0.0685) - 0.0045), 0.008)
        return out

    rear = lambda p: p[:, 2] + 0.2 + (p[:, 1] - 0.45) * 0.62
    look = lambda p, n: ([PETROL, DEEP], (rear(p) < 0).astype(int))
    if bike.fine < 1:
        look = PETROL
    bike.shape(f, [-0.082, 0.23, -0.53], [0.082, 0.89, 0.41], 0.003, 1700, look, [rear], mirror=True)
    # Acht Streifen, für jedes Bein von Sleipnir einen, als dünne Banderolen
    if bike.fine >= 1:
        for k in range(8):
            ends = np.array([0.5 + k * 0.0262, 0.5 + k * 0.0262 + 0.0142])
            spots = (BB + [0, 0.004, 0.006]) * (1 - ends[:, None]) + down_to * ends[:, None]
            share = np.stack([np.interp(ends, [0, 0.36, 0.72, 1], down[:, 3 + axis]) for axis in (0, 1)], 1) + 0.0007
            bike.pipe(np.c_[spots, share], WHITE if k % 2 else ORANGE, 14, 2, 2.8, caps=False)

    leg = spline([[0.004, 0.712, 0.357, 0.018, 0.027], [0.029, 0.682, 0.374, 0.0145, 0.027], [0.0425, 0.59, 0.409, 0.0095, 0.0235], [0.0505, 0.46, 0.4625, 0.0075, 0.0185], [0.0555, FRONT[1] + 0.004, FRONT[2] - 0.004, 0.006, 0.0125]], 24)

    def fork(p):
        q = mirrored(p)
        out = smin(tube(q, leg, square=2.3), ellipsoid(p, [0, 0.707, 0.3585], [0.026, 0.014, 0.031]), 0.012)
        return smin(out, np.maximum(np.hypot(p[:, 1] - FRONT[1], p[:, 2] - FRONT[2]) - 0.0135, np.abs(q[:, 0] - 0.0555) - 0.0045), 0.006)
    split = [lambda p: p[:, 1] - 0.5 - (p[:, 2] - 0.45) * 0.6, lambda p: p[:, 1] - 0.488 - (p[:, 2] - 0.45) * 0.6]

    def fork_look(p, n):
        return [PETROL, WHITE, DEEP], np.where(split[0](p) > 0, 0, np.where(split[1](p) > 0, 1, 2))
    bike.shape(fork, [-0.068, 0.325, 0.32], [0.068, 0.735, 0.55], 0.0032, 620, fork_look if bike.fine >= 1 else PETROL, split, mirror=True)
    for s in (-1, 1):
        bike.lathe([(0, s * 0.0765), (0.0062, s * 0.076), (0.0062, s * 0.07)][::-s], REAR * [0, 1, 1], 10, STEEL)
        bike.lathe([(0, s * 0.064), (0.0062, s * 0.0635), (0.0062, s * 0.058)][::-s], FRONT * [0, 1, 1], 10, STEEL)
    # Bremssättel links, an Kettenstrebe und Gabel
    for center, tilt in (([0.049, 0.372, -0.42], 0.25), ([0.047, 0.412, 0.452], -1.15)):
        turn = np.array([[1, 0, 0], [0, np.cos(tilt), np.sin(tilt)], [0, -np.sin(tilt), np.cos(tilt)]])
        c = np.array(center)
        bike.shape(lambda p: box((p - c) @ turn, [0, 0, 0], [0.0125, 0.0135, 0.025], 0.006), c - 0.034, c + 0.034, 0.0025, 90, PLASTIC)


def seat(bike):
    run = unit(POST_TOP - SEAT)
    bike.pipe([[*(SEAT + run * 0.008), 0.0112, 0.0185], [*(SEAT + run * 0.12), 0.0108, 0.0175], [*(POST_TOP - run * 0.012), 0.0108, 0.0165]], CARBON, 14, 4, 2.4)
    bike.pipe([[*(SEAT + run * 0.012), 0.0145, 0.0225], [*(SEAT + run * 0.02), 0.0145, 0.0225]], DARK, 14, 2, 2.4)
    clamp = POST_TOP + [0, 0.004, 0.0]
    bike.shape(lambda p: smin(box(p, clamp, [0.024, 0.0095, 0.018], 0.007), capsule(p, clamp + [-0.022, 0.003, 0], clamp + [0.022, 0.003, 0], 0.0105), 0.004), clamp - 0.036, clamp + 0.036, 0.0028, 110, DARK)
    for s in (-1, 1):
        bike.pipe([[s * 0.026, 0.984, -0.395, 0.0036, 0.0036], [s * 0.0215, 0.958, -0.335, 0.0036, 0.0036], [s * 0.0215, 0.957, -0.25, 0.0036, 0.0036], [s * 0.01, 0.982, -0.155, 0.0036, 0.0036]], METAL, 6, 8, caps=False)

    from scipy.interpolate import PchipInterpolator
    rows = np.array([  # z, halbe Breite, oben, unten
        (-0.412, 0.03, 1.013, 1.0), (-0.402, 0.056, 1.0165, 0.986), (-0.375, 0.0705, 1.0165, 0.976), (-0.335, 0.069, 1.0115, 0.973), (-0.295, 0.052, 1.006, 0.973),
        (-0.255, 0.034, 1.002, 0.973), (-0.2, 0.0225, 0.9995, 0.973), (-0.155, 0.019, 0.9975, 0.973), (-0.14, 0.0135, 0.994, 0.976), (-0.134, 0.006, 0.989, 0.981)])
    table = PchipInterpolator(rows[:, 0], rows[:, 1:])

    def saddle(p):
        z = np.clip(p[:, 2], rows[0, 0], rows[-1, 0])
        wide, top, low = table(z).T
        # Zu den Seiten hängt die Schale herunter, in der Mitte läuft eine Entlastungsrinne.
        across = np.abs(p[:, 0]) / wide
        drop = 0.5 * (top - low) * np.clip(across, 0, 1) ** 2.6 * smoothstep(-0.14, -0.3, z)
        groove = 0.0055 * np.exp(-(p[:, 0] / 0.0085) ** 2) * smoothstep(-0.15, -0.19, z) * smoothstep(-0.4, -0.36, z)
        top, low = top - drop - groove, low - drop * 0.3
        half, center = (top - low) / 2, (top + low) / 2
        k = (across ** 2.8 + np.abs((p[:, 1] - center) / half) ** 2.4) ** (1 / 2.6)
        return (k - 1) * np.minimum(half, wide) * 0.8 + np.abs(p[:, 2] - z)
    edge = lambda p: p[:, 2] + 0.392 + np.abs(p[:, 0]) * 0.25
    bike.shape(saddle, [-0.08, 0.94, -0.42], [0.08, 1.03, -0.125], 0.0032, 440, lambda p, n: ([PLASTIC, ORANGE], (edge(p) < 0).astype(int)), [edge], mirror=True)
    lamp = SEAT + run * 0.115 + [0, 0, -0.0245]
    bike.shape(lambda p: box(p, lamp, [0.0125, 0.024, 0.009], 0.008), lamp - 0.03, lamp + 0.03, 0.0025, 90, LAMP, glow=1.0)
    bike.pipe([[*(lamp + [0, 0.0, 0.004]), 0.0135, 0.012], [*(lamp + [0, 0.001, 0.02]), 0.012, 0.01]], PLASTIC, 10, 2)


BAR = spline([
    [0, 0.914, 0.385, 0.0098, 0.018], [0.08, 0.915, 0.384, 0.0092, 0.019], [0.15, 0.918, 0.386, 0.0105, 0.0175], [0.192, 0.921, 0.398, 0.0145, 0.0155], [0.2085, 0.921, 0.43, 0.0155, 0.0155],
    [0.2125, 0.903, 0.474, 0.0152, 0.0152], [0.219, 0.862, 0.491, 0.0152, 0.0152], [0.226, 0.818, 0.472, 0.0152, 0.0152], [0.23, 0.795, 0.425, 0.0152, 0.0152], [0.233, 0.789, 0.37, 0.0152, 0.0152]], 30)
#: Griffgummi: x, y, z, halbe Breite, halbe Höhe
HOOD = spline([[0.2075, 0.922, 0.412, 0.0115, 0.0085], [0.2085, 0.9325, 0.44, 0.0155, 0.0155], [0.2095, 0.9405, 0.474, 0.0162, 0.0195], [0.2095, 0.9505, 0.506, 0.0158, 0.022], [0.209, 0.971, 0.5315, 0.0138, 0.0195], [0.2085, 0.992, 0.542, 0.0105, 0.013]], 26)


def bar(p):
    q = mirrored(p)
    return tube(q, BAR, up=(0, 1, 0.02), square=2.1)


def cockpit(bike):
    stem = spline([[0, 0.852, 0.3095, 0.0195, 0.0235], [0, 0.878, 0.3035, 0.0185, 0.0225], [0, 0.898, 0.325, 0.0175, 0.017], [0, 0.913, 0.383, 0.0215, 0.0115]], 20)

    def tops(p):
        return smin(np.maximum(bar(p), np.abs(p[:, 0]) - 0.105), tube(p, stem, square=2.5), 0.016)
    bike.shape(tops, [-0.12, 0.835, 0.27], [0.12, 0.94, 0.42], 0.003, 420, GLOSS_CARBON, mirror=True)
    ring = lambda p: tube(p, np.array([[0, 0.845, 0.3118, 0.0212, 0.0268], [0, 0.852, 0.3095, 0.0212, 0.0265]]))
    bike.shape(ring, [-0.03, 0.835, 0.275], [0.03, 0.86, 0.345], 0.0025, 130, DARK)
    tape = BAR[np.abs(BAR[:, 0]) > 0.098]
    for s in (-1, 1):
        bike.pipe(tape * [s, 1, 1, 1, 1], TAPE, 10, 17, caps=False, follow=True)
        bike.lathe([(0, -0.0035), (0.0125, -0.003), (0.0145, 0)], np.zeros(3), 12, ORANGE)
        self_end(bike, s)

        def hood(p, s=s):
            q = p * [s, 1, 1]
            out = tube(q, HOOD, square=2.4)
            return smin(out, ellipsoid(q, [0.2085, 0.991, 0.539], [0.0125, 0.0185, 0.0145]), 0.008)
        ends = np.sort(np.stack([np.array([0.185, 0.895, 0.395]) * [s, 1, 1], np.array([0.232, 1.02, 0.565]) * [s, 1, 1]]), 0)
        bike.shape(hood, ends[0], ends[1], 0.003, 300, TAPE)
        lever = spline([[0.21, 0.968, 0.545, 0.0105, 0.009], [0.2115, 0.935, 0.556, 0.0095, 0.0062], [0.2155, 0.888, 0.557, 0.0088, 0.0048], [0.222, 0.845, 0.558, 0.0082, 0.0044], [0.226, 0.822, 0.567, 0.0065, 0.004]], 10)
        lever[:, 0] *= s
        bike.pipe(lever, DARK, 8, 9, 2.4)
    # Radcomputer am Ausleger
    bike.pipe([[0, 0.92, 0.395, 0.007, 0.003], [0, 0.9365, 0.425, 0.009, 0.003], [0, 0.94, 0.452, 0.012, 0.003]], PLASTIC, 8, 5)
    screen = lambda p: np.where((np.abs(p[:, 0]) < 0.0205) & (np.abs(p[:, 2] - 0.452) < 0.0335), -1.0, 1.0)
    bike.shape(lambda p: box(p, [0, 0.948, 0.452], [0.0255, 0.0072, 0.041], 0.006), [-0.032, 0.935, 0.405], [0.032, 0.96, 0.5], 0.0025, 130, PLASTIC)
    bike.mesh([[-0.0215, 0.9556, 0.418], [0.0215, 0.9556, 0.418], [0.0215, 0.9556, 0.486], [-0.0215, 0.9556, 0.486]], [[0, 2, 1], [0, 3, 2]], GLASS)


def self_end(bike, s):
    """Lenkerstopfen: der zuletzt gedrehte Körper wandert ans Ende des Unterlenkers."""
    p, n, *rest = bike.store.pop()
    turn = np.array([[0, 0, 1.0], [0, 1, 0], [-1, 0, 0]]).T
    bike.store.append((p @ turn.T * [1, 1, 1] + [0.233 * s, 0.789, 0.37], n @ turn.T, *rest))


def bottles(bike):
    for foot, top, body in (((0, 0.44, 0.002), (0, 0.575, 0.1235), WHITE), ((0, 0.428, -0.068), (0, 0.598, -0.1215), TEAL)):
        foot, top = np.array(foot, float), np.array(top, float)
        run = unit(top - foot)
        across = np.array([1.0, 0, 0])
        basis = np.stack([run, across, np.cross(run, across)], 1)
        before = len(bike.store)
        z = np.zeros(3)
        shell = lambda c: (c[0], 0.38, 0.0)
        bike.lathe([(0, 0), (0.032, 0), (0.0355, 0.04)], z, 13, shell(body))
        bike.lathe([(0.0355, 0.04), (0.0355, 0.052)], z, 13, shell(ORANGE))
        bike.lathe([(0.0355, 0.052), (0.0355, 0.1), (0.0325, 0.108), (0.0355, 0.12), (0.0355, 0.148), (0.03, 0.16)], z, 13, shell(body))
        bike.lathe([(0.0305, 0.16), (0.0305, 0.174), (0.0115, 0.186), (0.0105, 0.199), (0, 0.201)], z, 14, PLASTIC)
        # Halter: Bodenring, Bügel, Rücken
        for a, b in ((-0.003, 0.004), (0.084, 0.091)):
            bike.lathe([(0.0362, a), (0.0382, a), (0.0382, b), (0.0362, b)], z, 13, CARBON)
        for store in range(before, len(bike.store)):
            p, n, *rest = bike.store[store]
            bike.store[store] = (p @ basis.T + foot, n @ basis.T, *rest)
        back = np.cross(run, across)
        back = back if back @ (np.array([0, 0.4, 0.03]) - foot) > 0 else -back
        for s in (-1, 1):
            bike.pipe([[*(foot + back * 0.033 + across * s * 0.016), 0.004, 0.0022], [*(foot + run * 0.09 + back * 0.035 + across * s * 0.013), 0.004, 0.0022]], CARBON, 6, 2)


def shifting(bike):
    cogs = 6 if bike.fine >= 1 else 4
    for gear in range(cogs):
        share = gear / (cogs - 1)
        radius, x = 0.0835 - 0.0605 * share ** 0.8, -0.0365 - share * 0.0275
        inner = 0.018 if gear == 0 else radius * 0.62
        bike.lathe([(inner, x + 0.0011), (radius - 0.002, x + 0.0011), (radius, x - 0.0004), (radius * 0.62, x - 0.0011)][0 if gear == 0 else 1:][::-1], REAR, 22, STEEL if gear % 2 else METAL)
    bike.lathe([(0.007, -0.067), (0.018, -0.0662), (0.018, -0.036)], REAR, 14, DARK)
    arm = spline([[-0.0705, 0.333, -0.506, 0.0055, 0.011], [-0.073, 0.309, -0.52, 0.0095, 0.0135], [-0.0745, 0.287, -0.515, 0.0105, 0.0155], [-0.0655, 0.266, -0.492, 0.0085, 0.0135]], 18)
    bike.shape(lambda p: tube(p, arm, square=2.5), [-0.09, 0.24, -0.545], [-0.05, 0.352, -0.465], 0.0026, 200, GLOSS_CARBON)
    bike.lathe([(0, -0.0855), (0.006, -0.085), (0.006, -0.078)], np.array([0, 0.309, -0.52]), 10, ORANGE)
    for s in (-1, 1):
        x = CHAIN_X + s * 0.0075
        bike.pipe([[x, GUIDE[1] + 0.012, GUIDE[2] - 0.004, 0.0014, 0.0135], [x, 0.223, -0.4675, 0.0014, 0.0085], [x, TENSION[1] - 0.011, TENSION[2] + 0.004, 0.0014, 0.013]], CARBON, 8, 7)
    for pulley in (GUIDE, TENSION):
        bike.lathe([(0, CHAIN_X - 0.003), (0.0145, CHAIN_X - 0.003), (0.0145, CHAIN_X + 0.003), (0, CHAIN_X + 0.003)], pulley * [0, 1, 1], 14, STEEL)


def crank(bike):
    """Ursprung = Tretlager, linker Arm zeigt nach oben."""
    near, far = CHAIN_X + 0.0018, CHAIN_X - 0.0018
    count = TEETH * 2 if bike.fine >= 1 else TEETH
    points, triangles = [], []
    for step in range(count):
        angle = (step + 0.5) / count * 2 * np.pi
        c, s = np.cos(angle), np.sin(angle)
        outer = RING + ((0.0032 if step % 2 else -0.0022) if bike.fine >= 1 else 0)
        points += [[x, r * c, r * s] for r, x in ((RING - 0.0125, near), (outer, near), (outer, far), (RING - 0.0125, far))]
    for step in range(count):
        a, b = step * 4, (step + 1) % count * 4
        # Die Innenkante sieht man nicht.
        for k in range(3):
            triangles += [[a + k, b + k, a + (k + 1) % 4], [b + k, b + (k + 1) % 4, a + (k + 1) % 4]]
    ring = np.array(points)
    middle = ring[np.array(triangles)].mean(1)
    tri = np.array(triangles)
    n = np.cross(ring[tri[:, 1]] - ring[tri[:, 0]], ring[tri[:, 2]] - ring[tri[:, 0]])
    inside = np.array([0, *(0 * middle[0, 1:])])
    radial = middle * [0, 1, 1]
    radial = radial - unit(radial) * (RING - 0.006) + (middle - [CHAIN_X, 0, 0]) * [1, 0, 0]
    if ((n * radial).sum(1) < 0).mean() > 0.5:
        tri = tri[:, ::-1]
    bike.mesh(ring + inside, tri, DARK, crease=30)

    def right(p):
        out = tube(p, spline([[-0.066, 0.017, 0, 0.0065, 0.0145], [-0.0675, -0.025, 0, 0.0078, 0.0165], [-0.074, -0.1, 0, 0.0068, 0.0132], [-0.0785, -CRANK - 0.004, 0, 0.0062, 0.0125]], 8), square=2.8)
        for k in range(4):
            angle = np.pi / 4 + k * np.pi / 2
            c, s = np.cos(angle), np.sin(angle)
            out = smin(out, capsule(p, [-0.059, c * 0.012, s * 0.012], [-0.0535, c * (RING - 0.009), s * (RING - 0.009)], 0.0085, 0.0048), 0.008)
        return out

    def left(p):
        return tube(p, spline([[0.066, -0.017, 0, 0.0065, 0.0145], [0.0675, 0.025, 0, 0.0078, 0.0165], [0.074, 0.1, 0, 0.0068, 0.0132], [0.0785, CRANK + 0.004, 0, 0.0062, 0.0125]], 8), square=2.8)
    bike.shape(right, [-0.092, -0.19, -0.09], [-0.045, 0.09, 0.09], 0.0028, 420, GLOSS_CARBON)
    bike.shape(left, [0.054, -0.04, -0.022], [0.092, 0.19, 0.022], 0.0028, 150, GLOSS_CARBON)
    bike.lathe([(0.0145, -0.062), (0.0145, 0.062)], np.zeros(3), 14, STEEL)
    for s in (-1, 1):
        bike.lathe([(0, s * 0.0775), (0.0088, s * 0.077), (0.0088, s * 0.07)][::-s], np.zeros(3), 12, ORANGE)
        bike.lathe([(0, s * 0.0865), (0.0062, s * 0.086), (0.0062, s * 0.079)][::-s], np.array([0, s * CRANK, 0]), 8, STEEL)
        bike.lathe([(0.0052, s * 0.083), (0.0052, s * 0.128)][::s], np.array([0, s * CRANK, 0]), 8, STEEL)


def main(out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    glb = Glb()
    for tag, fine in (('', 1.0), ('_Geist', 0.33)):
        whole = Bike(fine)
        counts = {}
        for hub in (REAR, FRONT):
            wheel(whole, hub)
        for build in (frame, seat, cockpit, bottles, shifting):
            before = len(whole.store)
            build(whole)
            counts[build.__name__] = sum(len(part[0]) // 3 for part in whole.store[before:])
        print(counts)
        mesh, points = whole.result()
        glb.add(f'Rahmen{tag}', mesh)
        turning = Bike(fine)
        crank(turning)
        part, moving = turning.result()
        glb.add(f'Kurbel{tag}', part)
        print(tag or 'Rad', 'Rahmen', len(mesh.t), 'Kurbel', len(part.t))
        if not tag and len(sys.argv) > 2:
            np.savez(sys.argv[2], p=np.concatenate([mesh['p'], part['p'] + BB]), t=np.concatenate([mesh.t, part.t + mesh.count]), c=np.concatenate([mesh['c'], part['c']]), l=np.concatenate([mesh['uv'], part['uv']]))
    Path(out).mkdir(parents=True, exist_ok=True)
    print('Datei', glb.write(Path(out) / 'rad.glb'))


if __name__ == '__main__':
    main(sys.argv[1])
