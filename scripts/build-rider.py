"""Baut assets/fahrer/fahrer.glb und seine Bilder: Körper, Kleidung, Helm, Brille, Schuhe als ein geskinntes Netz.

Läuft nur von Hand, nicht beim Build. Herkunft und Lizenz: assets/LICENSES.md, Ablauf: README.md

  python -m venv /tmp/v && /tmp/v/bin/pip install bpy numpy scipy pillow scikit-image
  git clone --depth 1 https://github.com/makehumancommunity/makehuman /tmp/mh
  node scripts/rider-poses.mjs /tmp/haltungen.json
  /tmp/v/bin/python scripts/build-rider.py /tmp/mh/makehuman/data /tmp/haltungen.json assets/fahrer
"""
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from PIL import Image
from scipy import ndimage, sparse
from scipy.optimize import nnls

from rider_body import CALF, FOOT, FORE, ARM, HAND, HEAD, SEGMENTS, THIGH, Body, load_poses, matrices
from rider_mesh import Glb, Mesh, neighbours, normals_of, relax, skin, smoothstep, srgb, to_srgb, unit
from rider_sdf import blender_mesh, box, capsule, decimate, ellipsoid, gradient, read_mesh, sky, smax, smin, surface, tree

SIZE = 2048
#: Dreiecke des Körpers ohne Helm und Schuhe
BODY, GHOST = 7700, 3200

PETROL, DEEP, ORANGE, EMBER, WHITE, BLACK = (srgb(c) for c in (0x155763, 0x0E3A44, 0xF27A1E, 0xD9501A, 0xF1EEE6, 0x15191C))
SKIN, FLUSH, HAIR = (srgb(c) for c in (0xCF9C7D, 0xB96F55, 0x33241A))


def ramp(value, edge, soft=0.0006):
    """0 darunter, 1 darüber, Kante so schmal wie ein halber Bildpunkt."""
    return smoothstep(edge - soft, edge + soft, value)


def line(value, width, soft=0.0006):
    return 1 - smoothstep(width - soft, width + soft, np.abs(value))


def mix(a, b, share):
    share = np.asarray(share)
    return a + (b - a) * (share[:, None] if share.ndim == 1 else share)


# --- Körper verfeinern ---------------------------------------------------------------------------------------------

def finer(quads, count):
    """Ein Schritt Catmull-Clark: Matrix von alten zu neuen Ecken und die neuen Vierecke."""
    a, b = quads.reshape(-1), np.roll(quads, -1, 1).reshape(-1)
    pairs = np.sort(np.stack([a, b], 1), 1)
    edges, edge_of, uses = np.unique(pairs, axis=0, return_inverse=True, return_counts=True)
    edge_of = edge_of.reshape(-1, 4)
    faces, ne = len(quads), len(edges)
    f_of = sparse.csr_matrix((np.full(faces * 4, 0.25), (np.repeat(np.arange(faces), 4), quads.reshape(-1))), (faces, count))
    middle = sparse.csr_matrix((np.full(ne * 2, 0.5), (np.repeat(np.arange(ne), 2), edges.reshape(-1))), (ne, count))
    touch = sparse.csr_matrix((np.ones(faces * 4), (edge_of.reshape(-1), np.repeat(np.arange(faces), 4))), (ne, faces))
    inner = uses == 2
    e_new = sparse.diags(np.where(inner, 0.5, 1)) @ middle + sparse.diags(np.where(inner, 0.25, 0)) @ touch @ f_of
    valence = np.bincount(edges.reshape(-1), minlength=count).astype(float)
    rim = np.zeros(count, bool)
    rim[edges[~inner].reshape(-1)] = True
    rim |= valence < 3
    n = np.maximum(valence, 1)
    v_f = sparse.csr_matrix((np.ones(faces * 4), (quads.reshape(-1), np.repeat(np.arange(faces), 4))), (count, faces))
    v_e = sparse.csr_matrix((np.ones(ne * 2), (edges.reshape(-1), np.repeat(np.arange(ne), 2))), (count, ne))
    free = np.where(rim, 0, 1)
    v_new = sparse.diags(np.where(rim, 1, (n - 3) / n)) + sparse.diags(free / n ** 2) @ v_f @ f_of + sparse.diags(2 * free / n ** 2) @ v_e @ middle
    e_at, f_at = count + edge_of, count + ne + np.arange(faces)
    fresh = np.stack([np.stack([quads[:, i], e_at[:, i], f_at, e_at[:, i - 1]], 1) for i in range(4)], 1).reshape(-1, 4)
    return sparse.vstack([v_new, e_new, f_of]).tocsr(), fresh


def split(quads):
    return np.concatenate([quads[:, [0, 1, 2]], quads[:, [0, 2, 3]]])


def refit(body, poses):
    """Gewichte, mit denen einfaches Skinning die weich gerechneten Gelenke aller Kurbelstellungen am besten trifft."""
    inverse = np.linalg.inv(body.bind)
    moves = [matrices(pose['segments']) @ inverse for pose in poses]
    goals = [body.posed(body.source, matrices(pose['segments'])) for pose in poses]
    homogeneous = np.c_[body.points, np.ones(len(body.points))]
    order = np.argsort(-body.weights, 1)[:, :4]
    out = np.zeros_like(body.weights)
    for i in range(len(homogeneous)):
        bones = [s for s in order[i] if body.weights[i, s] > 0.004]
        if len(bones) == 1:
            out[i, bones[0]] = 1
            continue
        a = np.concatenate([np.stack([m[s, :3] @ homogeneous[i] for s in bones], 1) for m in moves] + [np.full((1, len(bones)), 3.0), np.eye(len(bones)) * 0.12])
        b = np.concatenate([g[i] for g in goals] + [[3.0], body.weights[i, bones] * 0.12])
        # Mitte abziehen, damit die Summe 1 bleibt und die Rechnung gut gestellt ist
        middle = homogeneous[i, :3]
        for k in range(len(moves)):
            a[k * 3:k * 3 + 3] -= middle[:, None]
            b[k * 3:k * 3 + 3] -= middle
        share, _ = nnls(a, b)
        out[i, bones] = share / max(share.sum(), 1e-9)
    out = relax(out, body.near, 2, 0.4)
    return out / out.sum(1, keepdims=True)


# --- Kleidung ------------------------------------------------------------------------------------------------------

class Cloth:
    """Schnitt in der Ruhehaltung: r = Lage (Arme seitlich), arm = Anteil Arm und Hand, tip = Finger ab dem Mittelglied, skull = Kopf."""

    HEM, SHORTS, SOCK, SLEEVE, CUFF, COLLAR = 0.985, 0.652, 0.232, 0.376, 0.668, 1.532

    def __init__(self, r, arm, tip, skull):
        self.r, self.tip = r, tip
        self.x, self.y, self.z = np.abs(r[:, 0]), r[:, 1], r[:, 2]
        self.arm = arm
        self.skull = skull
        neck = self.y + self.z * 0.32
        self.on_arm = arm > 0.5
        self.sleeve = ramp(self.x, self.SLEEVE) * self.on_arm
        self.neck = ramp(neck, self.COLLAR) * (self.x < 0.115) * ~self.on_arm
        self.neck_line = neck - self.COLLAR
        self.knee = 1 - ramp(self.y, self.SHORTS)
        self.sock = 1 - ramp(self.y, self.SOCK)
        self.glove = ramp(self.x, self.CUFF) * self.on_arm * (1 - smoothstep(0.42, 0.58, tip))
        self.shorts = (1 - ramp(self.y, self.HEM)) * (1 - self.knee)
        self.jersey = (1 - self.sleeve) * (1 - self.neck) * ramp(self.y, self.HEM)
        self.bare = np.clip(1 - self.shorts - self.jersey - self.sock - self.glove, 0, 1)
        self.rear = smoothstep(0.02, -0.03, self.z)
        self.torso = self.jersey * ~self.on_arm

    def height(self):
        """Dicke über der Haut in m, mit Nähten, Taschen und Bündchen."""
        x, y, z = self.x, self.y, self.z
        seam = lambda away, wide=0.0022: np.exp(-(away / wide) ** 2)
        out = 0.0026 * self.jersey + 0.0018 * self.shorts + 0.0016 * self.sock + 0.0018 * self.glove
        back = self.torso * self.rear
        # Drei gefüllte Rückentaschen
        low, high = 0.995, 1.13
        pocket = back * (1 - smoothstep(0.118, 0.128, x)) * smoothstep(low - 0.004, low + 0.012, y) * (1 - ramp(y, high, 0.0015))
        lane = np.abs(x - 0.042)
        fill = smoothstep(0.0, 0.026, lane) * smoothstep(0.128, 0.104, x) * smoothstep(low, low + 0.05, y) * (1 - 0.55 * smoothstep(1.06, high, y))
        out += pocket * (0.0014 + 0.012 * fill)
        out -= 0.0026 * pocket * seam(lane, 0.003) + 0.0014 * back * seam(y - high + 0.011) * (x < 0.125)
        # Bund, Ärmel, Beinabschluss, Kragen, Reißverschluss, Raglan- und Seitennaht
        out += 0.0012 * self.jersey * (smoothstep(self.SLEEVE - 0.026, self.SLEEVE - 0.023, x) * self.on_arm + (1 - smoothstep(0.0, 0.016, y - self.HEM)))
        out += 0.0009 * self.shorts * (1 - smoothstep(self.SHORTS + 0.046, self.SHORTS + 0.05, y))
        out += 0.0016 * self.torso * smoothstep(-0.03, -0.027, self.neck_line)
        front = self.torso * (1 - self.rear)
        out += front * (0.0012 * line(x, 0.0045, 0.001) - 0.001 * seam(x - 0.0065, 0.0015))
        out -= 0.0011 * self.jersey * seam(x - self.raglan(), 0.002) * (y > 1.3)
        out -= 0.0010 * self.torso * seam(z + 0.012, 0.002) * (x > 0.1) * (y < 1.36)
        out -= 0.0009 * self.shorts * np.maximum(seam(z + 0.02 + (y - 0.8) * 0.12, 0.002) * (x > 0.12), seam(z - 0.052 + (y - 0.8) * 0.1, 0.002) * (x > 0.06) * (y > 0.7))
        return out

    def raglan(self):
        return 0.095 + (1.52 - self.y) * 0.55

    def paint(self, grain):
        """Farbe, Rauheit. grain: weiches Rauschen um 0."""
        x, y, z = self.x, self.y, self.z
        # Pfeil in Fahrtrichtung: acht Striche, für jedes Bein von Sleipnir einen, nach oben schmaler
        arrow = y + x * 0.62
        jersey = mix(np.broadcast_to(EMBER, self.r.shape), ORANGE, smoothstep(1.0, 1.24, arrow))
        for index in range(4):
            jersey = mix(jersey, PETROL, line(arrow - (1.262 + index * 0.034), 0.0042 + index * 0.0026) * ramp(x, 0.0045))
        jersey = mix(jersey, WHITE, ramp(arrow, 1.392))
        jersey = mix(jersey, PETROL, ramp(arrow, 1.401))
        jersey = mix(jersey, DEEP, smoothstep(1.401, 1.62, arrow) * 0.55)
        # Seiten aus dunklem Netzstoff, schwingen zur Taille nach innen
        side = 0.104 + 0.05 * smoothstep(1.02, 1.3, y) + 0.018 * smoothstep(1.05, 0.98, y)
        jersey = mix(jersey, DEEP, ramp(x, side) * (1 - ramp(arrow, 1.395)) * ~self.on_arm)
        jersey = mix(jersey, PETROL, self.on_arm * ramp(x, 0.2))
        band = self.on_arm
        jersey = mix(jersey, WHITE, ramp(x, self.SLEEVE - 0.041) * band)
        jersey = mix(jersey, ORANGE, ramp(x, self.SLEEVE - 0.035) * band)
        jersey = mix(jersey, PETROL, ramp(x, self.SLEEVE - 0.0235) * band)
        jersey = mix(jersey, DEEP, self.torso * ramp(self.neck_line, -0.028))
        front = self.torso * (1 - self.rear)
        jersey = mix(jersey, BLACK, front * line(x, 0.0035))
        # Reflektierender Streifen über den Taschen
        jersey = mix(jersey, WHITE * 0.8, self.torso * self.rear * line(y - 1.1335, 0.0022) * (1 - ramp(x, 0.122)))
        shorts = mix(np.broadcast_to(BLACK, self.r.shape), DEEP * 0.75, ramp(-z - 0.02 - (y - 0.8) * 0.12, 0) * ramp(x, 0.12) * 0.8)
        shorts = mix(shorts, PETROL, 1 - ramp(y, self.SHORTS + 0.047))
        shorts = mix(shorts, ORANGE, line(y - self.SHORTS - 0.0505, 0.0035))
        socks = mix(np.broadcast_to(WHITE, self.r.shape), PETROL, np.maximum(line(y - self.SOCK + 0.026, 0.0045), line(y - self.SOCK + 0.041, 0.0045)))
        socks = mix(socks, ORANGE, line(y - self.SOCK + 0.0335, 0.0015))
        glove = mix(np.broadcast_to(BLACK * 1.3, self.r.shape), PETROL, ramp(x, self.CUFF + 0.05))
        glove = mix(glove, ORANGE, line(x - self.CUFF - 0.05, 0.0018))
        # Haut: Knie, Ellbogen, Ohren und Nase etwas röter, Bartschatten, Haar am Hinterkopf
        flush = 0.45 * np.exp(-((y - 0.545) / 0.045) ** 2) * (y < 0.9) + 0.35 * np.exp(-((x - 0.437) / 0.03) ** 2) * self.on_arm + 0.4 * self.skull * smoothstep(0.076, 0.088, x)
        flush = flush + 0.35 * self.skull * smoothstep(0.112, 0.13, z) * (y > 1.62)
        skin_ = mix(np.broadcast_to(SKIN, self.r.shape), FLUSH, np.clip(flush + grain * 0.35, 0, 1))
        beard = self.skull * smoothstep(1.645, 1.61, y) * smoothstep(0.02, 0.06, z)
        skin_ = mix(skin_, HAIR * 2.2, beard * 0.28)
        skin_ = mix(skin_, FLUSH * 0.8, self.skull * np.exp(-((y - 1.613) / 0.006) ** 2 - (x / 0.024) ** 2) * (z > 0.08) * 0.8)
        line_ = 1.622 + np.maximum(0, z + 0.012) * 2.2 + grain * 0.012
        skin_ = mix(skin_, HAIR, self.skull * smoothstep(-0.006, 0.008, y - line_) * (x < 0.083))
        # Helmriemen: vom Schläfenrand unter das Kinn
        strap = np.minimum(np.abs(z - 0.045 + (1.70 - y) * 0.14), np.abs(z + 0.012 - (1.70 - y) * 0.62) + 1 * (y < 1.625))
        skin_ = mix(skin_, BLACK, self.skull * (x > 0.028) * (y > 1.565) * (y < 1.72) * (z > -0.03) * (1 - ramp(strap, 0.0055)))
        color = mix(skin_, socks, self.sock)
        color = mix(color, glove, self.glove)
        color = mix(color, shorts, self.shorts)
        color = mix(color, jersey, self.jersey)
        rough = 0.52 * self.bare + 0.92 * self.sock + 0.7 * self.glove + 0.62 * self.shorts + 0.78 * self.jersey
        return color, rough


def folds(points, source, triangles, cloth, count=900):
    """Falten, wo der Stoff beim Beugen gestaucht wird: kurze Wülste quer zur Stauchung, zufällig verteilt."""
    rng = np.random.default_rng(8)
    a, b, c = (triangles[:, i] for i in range(3))
    before = np.stack([source[b] - source[a], source[c] - source[a]], 2)
    after = np.stack([points[b] - points[a], points[c] - points[a]], 2)
    # Verzerrung in der Fläche der Fahrhaltung
    q, _ = np.linalg.qr(after)
    flat = np.einsum('nji,njk->nik', q, after)
    metric = np.einsum('nji,njk->nik', before, before)
    inverse = np.linalg.inv(flat + np.eye(2) * 1e-9)
    strain = np.einsum('nji,njk,nkl->nil', inverse, metric, inverse)
    values, vectors = np.linalg.eigh(strain)
    squeeze = np.clip(np.sqrt(np.abs(values[:, 1])) - 1.03, 0, 0.6)
    direction = np.einsum('nij,nj->ni', q, vectors[:, :, 1])
    area = np.linalg.norm(np.cross(after[:, :, 0], after[:, :, 1]), axis=1)
    fabric = (cloth.jersey + cloth.shorts * 0.55)[triangles].mean(1)
    chance = area * fabric * (squeeze + 0.012)
    picked = rng.choice(len(triangles), count, p=chance / chance.sum())
    out = np.zeros(len(points))
    from scipy.spatial import cKDTree
    near = cKDTree(points)
    middle = points[triangles].mean(1)
    normals = normals_of(points, triangles)
    for face in picked:
        strong = min(1, squeeze[face] * 4 + 0.12)
        wide = rng.uniform(0.007, 0.013)
        long_ = wide * rng.uniform(2.6, 5)
        index = np.array(near.query_ball_point(middle[face], long_ * 2))
        off = points[index] - middle[face]
        d = direction[face]
        n = normals[triangles[face, 0]]
        e = np.cross(n, d)
        keep = (normals[index] @ n > 0.3)
        u, v = off @ d + rng.normal(0, 4) * (off @ e) ** 2, off @ e
        ridge = np.exp(-(v / long_) ** 2 * 2) * np.exp(-(u / wide) ** 2) * np.cos(u / wide * 2.2)
        out[index] += ridge * keep * strong * rng.uniform(0.5, 1) * wide * 0.34
    return np.clip(out, -0.0035, 0.007) * (cloth.jersey + cloth.shorts * 0.6)


# --- Helm, Brille, Schuhe ------------------------------------------------------------------------------------------

def table(rows):
    rows = np.array(rows)
    from scipy.interpolate import PchipInterpolator
    return lambda at: PchipInterpolator(rows[:, 0], rows[:, 1:], extrapolate=False)(np.clip(at, rows[0, 0], rows[-1, 0]))


EDGE = table([(-0.16, 1.668), (-0.1, 1.672), (-0.03, 1.692), (0.05, 1.704), (0.15, 1.722)])
#: Lüftung: Winkel um die Längsachse, z von bis, halbe Breite
VENTS = [(0.0, 0.1, 0.028, 0.0088), (0.36, 0.108, 0.01, 0.0092), (0.74, 0.098, -0.004, 0.0088), (1.1, 0.07, 0.0, 0.0066),
         (0.17, -0.012, -0.1, 0.0074), (0.55, -0.03, -0.108, 0.0082), (0.93, -0.034, -0.09, 0.0068)]


def helmet_body(p):
    top = ellipsoid(p, [0, 1.7, 0.012], [0.0985, 0.122, 0.142])
    tail = ellipsoid(p, [0, 1.708, -0.045], [0.083, 0.094, 0.122])
    return smin(top, tail, 0.03)


def helmet(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    shell = helmet_body(p)
    around = np.arctan2(x, y - 1.69)
    radius = np.hypot(x, y - 1.69)
    out = shell
    for angle, start, end, half in VENTS:
        along = np.clip(z, end, start)
        # Kanäle laufen hinten zusammen
        middle = angle * (1 - 0.12 * smoothstep(0.02, -0.1, z))
        gap = np.hypot((around - middle) * radius, z - along) - half * (0.55 + 0.45 * smoothstep(end - 0.002, (start + end) / 2, z) if start > 0.02 else 1)
        cut = smax(gap, -(shell + 0.017), 0.004)
        out = smax(out, -cut, 0.0045)
    # Unten geschlossen: Der Kopf füllt ihn aus.
    low = EDGE(z)[:, 0]
    return smax(out, low - y, 0.007)


def helmet_paint(p, n):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    depth = -helmet_body(p)
    low = EDGE(z)[:, 0]
    color = mix(np.broadcast_to(WHITE, p.shape), PETROL, 1 - ramp(y - low - 0.019 - 0.1 * np.maximum(0, -z - 0.03), 0))
    color = mix(color, ORANGE, line(y - low - 0.0205 - 0.1 * np.maximum(0, -z - 0.03), 0.0018))
    around = np.arctan2(x, y - 1.69)
    color = mix(color, PETROL, line(around - 0.172, 0.05, 0.004) * smoothstep(0.04, 0.02, z) * 0)
    dark = np.maximum(smoothstep(0.0035, 0.0075, depth), (n[:, 1] < -0.35) * 1.0)
    return mix(color, BLACK * 0.6, dark), 0.2 + 0.55 * dark, 0 * x


def clasp(p):
    """Verstellrad am Hinterkopf."""
    band = box(p, [0, 1.654, -0.088], [0.036, 0.0075, 0.007], 0.005)
    return smin(band, box(p, [0, 1.654, -0.094], [0.013, 0.012, 0.006], 0.005), 0.006)


SHOE = table([
    # z, halbe Breite, oben, unten, Mitte quer
    (-0.192, 0.012, 0.062, 0.04, 0.0), (-0.184, 0.0235, 0.09, 0.022, 0.0), (-0.168, 0.031, 0.112, 0.013, 0.0), (-0.14, 0.0345, 0.119, 0.011, 0.0), (-0.105, 0.034, 0.119, 0.015, 0.0),
    (-0.075, 0.0345, 0.111, 0.0165, 0.001), (-0.045, 0.037, 0.093, 0.0145, 0.002), (-0.01, 0.0425, 0.076, 0.010, 0.003), (0.025, 0.0465, 0.064, 0.0085, 0.003),
    (0.058, 0.0445, 0.0535, 0.0115, 0.001), (0.084, 0.0345, 0.044, 0.017, -0.003), (0.1, 0.0215, 0.0365, 0.022, -0.006), (0.108, 0.008, 0.031, 0.026, -0.008),
])


def shoe_shape(p):
    wide, top, low, middle = SHOE(p[:, 2]).T
    beyond = np.maximum(0, np.maximum(-0.192 - p[:, 2], p[:, 2] - 0.108))
    half, center = (top - low) / 2, (top + low) / 2
    v = (p[:, 1] - center) / half
    # Oben schmaler: Der Spann ist rund, die Sohle flach.
    wide = wide * (1 - 0.2 * np.clip(v, 0, 1) ** 2)
    k = (np.abs((p[:, 0] - middle) / wide) ** 2.5 + np.abs(v) ** 2.5) ** (1 / 2.5)
    return (k - 1) * np.minimum(wide, half) * 0.8 + beyond


def shoe(p):
    out = shoe_shape(p)
    for z in (-0.022, -0.056):
        top = SHOE(np.array([z]))[0, 1]
        out = smin(out, np.maximum(np.hypot(p[:, 0] - 0.004, p[:, 2] - z) - 0.0105, np.abs(p[:, 1] - top + 0.001 - (z + 0.03) * 0) - 0.0065), 0.0025)
    # Sohle steht leicht über
    low = SHOE(p[:, 2])[:, 2]
    wide = SHOE(p[:, 2])[:, 0]
    sole = np.maximum(np.maximum(np.abs(p[:, 0] - SHOE(p[:, 2])[:, 3]) - wide * 0.93, np.abs(p[:, 1] - low - 0.0035) - 0.003), np.maximum(-0.183 - p[:, 2], p[:, 2] - 0.101))
    return smin(out, sole, 0.002)


def shoe_paint(p, n):
    x, y, z = p.T
    wide, top, low, middle = SHOE(z).T
    color = mix(np.broadcast_to(WHITE, p.shape), PETROL, ramp(-z - 0.142 + (y - 0.05) * 0.5, 0))
    color = mix(color, ORANGE, line(-z - 0.1395 + (y - 0.05) * 0.5, 0.0022))
    color = mix(color, PETROL * 0.6 + WHITE * 0.25, ramp(y, 0.1105) * (z > -0.17) * 0.9)
    # Schnürung zwischen den Drehverschlüssen, Zunge
    lace = np.minimum(np.abs(np.abs(x - 0.004) - 0.5 * np.abs(((z + 0.01) / 0.017) % 2 - 1) * 0.04), 1)
    zone = (n[:, 1] > 0.45) * (z > -0.05) * (z < 0.012) * (np.abs(x - 0.004) < 0.021)
    color = mix(color, BLACK * 1.5, zone * (1 - ramp(lace, 0.0016)) * 1.0)
    dial = np.zeros(len(p))
    for at in (-0.022, -0.056):
        dial = np.maximum(dial, 1 - ramp(np.hypot(x - 0.004, z - at), 0.0115))
    dial = dial * (n[:, 1] > -0.2) * (y > top - 0.004)
    color = mix(color, BLACK * 1.2, dial)
    ring = np.minimum(np.abs(np.hypot(x - 0.004, z + 0.022) - 0.006), np.abs(np.hypot(x - 0.004, z + 0.056) - 0.006))
    color = mix(color, ORANGE, dial * (1 - ramp(ring, 0.0014)))
    sole = 1 - ramp(y - low, 0.0072)
    color = mix(color, BLACK * 0.8, sole)
    return color, 0.3 + 0.1 * sole, 0 * x


def pedal(p):
    body = box(p, [0, -0.002, -0.004], [0.034, 0.0085, 0.031], 0.006)
    return smin(body, box(p, [0, -0.001, 0.022], [0.021, 0.008, 0.02], 0.007), 0.008)


def pedal_paint(p, n):
    plate = (np.abs(p[:, 0]) > 0.0315).astype(float)
    return mix(np.broadcast_to(BLACK * 1.2, p.shape), srgb(0x9AA3A9), plate), 0.42 - 0.1 * plate, 0.6 * plate


def lens(columns=17, rows=5):
    """Scheibenbrille: gewölbtes Gitter vor den Augen. Lage, Dreiecke und je Ecke (Winkel, Höhe von oben)."""
    points, marks = [], []
    for row in range(rows):
        share = row / (rows - 1)
        for column in range(columns):
            angle = 1.3 - column / (columns - 1) * 2.6
            low = 0.037 - 0.017 * np.exp(-(angle / 0.17) ** 2) - 0.016 * smoothstep(0.55, 1.3, abs(angle))
            bulge = np.sin(share * np.pi) * 0.002 - share * 0.005
            points.append([np.sin(angle) * (0.0865 + bulge), 1.7065 - 0.004 * abs(angle) - share * low, 0.02 + np.cos(angle) * (0.1145 + bulge)])
            marks.append([angle, share])
    triangles = []
    for row in range(rows - 1):
        for column in range(columns - 1):
            a = row * columns + column
            triangles += [[a, a + columns, a + 1], [a + 1, a + columns, a + columns + 1]]
    points, triangles = np.array(points), np.array(triangles)
    if normals_of(points, triangles)[columns // 2, 2] < 0:
        triangles = triangles[:, ::-1]
    return points, triangles, np.array(marks)


def temple(p):
    q = np.c_[np.abs(p[:, 0]), p[:, 1:]]
    return np.minimum(capsule(q, [0.0835, 1.703, 0.056], [0.0925, 1.697, -0.02], 0.0026), 1)


# --- Zusammensetzen ------------------------------------------------------------------------------------------------

class Part:
    """Netz mit Quelle für Farbe und Normale. local: Lage der Textur je Ecke, move: von dort in die Bindehaltung."""

    fiddly = None

    def __init__(self, points, triangles, weights, bake, label, density=1.0):
        self.points, self.triangles, self.weights, self.bake, self.label, self.density = points, triangles, weights, bake, label, density


def stiff(shape, paint, bounds, step, goal, segment, move, flip=False, density=1.0, mirror=False, seams=None):
    """Starres Teil aus einer Abstandsfunktion, an einem Abschnitt. move: 4x4 in die Bindehaltung."""
    points, triangles = surface(shape, *bounds, step)
    points, triangles = decimate(points, triangles, goal, mirror=mirror)
    label = None
    if seams is not None:
        a, b, c = (points[triangles[:, i]] for i in range(3))
        label = seams((a + b + c) / 3, unit(np.cross(b - a, c - a)))
    if flip:
        points, triangles = points * [-1, 1, 1], triangles[:, ::-1]
    inverse, sign = np.linalg.inv(move), np.array([-1 if flip else 1, 1, 1])

    def bake(p, _):
        q = (p @ inverse[:3, :3].T + inverse[:3, 3]) * sign
        for _ in range(3):
            q = q - gradient(shape, q) * np.clip(shape(q), -0.004, 0.004)[:, None]
        n = gradient(shape, q)
        color, rough, metal = paint(q, n)
        return (n * sign) @ move[:3, :3].T, color, rough, metal
    weights = np.zeros((len(points), SEGMENTS))
    weights[:, segment] = 1
    return Part(points @ move[:3, :3].T + move[:3, 3], triangles, weights, bake, label, density)


def closest(tree_, points, triangles, p):
    """Nächster Punkt auf einem Netz: Dreieck und Anteile seiner Ecken."""
    find = tree_.find_nearest
    faces, spots = np.empty(len(p), int), np.empty((len(p), 3))
    for i, q in enumerate(p):
        spot, _, face, _ = find(q)
        faces[i], spots[i] = face, spot
    a, b, c = (points[triangles[faces, i]] for i in range(3))
    u, v, w = b - a, c - a, spots - a
    uu, uv, vv, wu, wv = ((x * y).sum(1) for x, y in ((u, u), (u, v), (v, v), (w, u), (w, v)))
    det = np.maximum(uu * vv - uv * uv, 1e-18)
    s, t = (vv * wu - uv * wv) / det, (uu * wv - uv * wu) / det
    share = np.clip(np.stack([1 - s - t, s, t], 1), 0, 1)
    return triangles[faces], share / share.sum(1, keepdims=True)


def unwrap(parts):
    """Legt alle Teile in ein Bild. Körper: an Nähten je Glied in zwei Hälften, der Rest nach Richtung."""
    bpy.ops.object.select_all(action='DESELECT')
    things = []
    for part in parts:
        thing = blender_mesh(part.points * part.density, part.triangles)
        thing.select_set(True)
        bpy.context.view_layer.objects.active = thing
        thing.data.uv_layers.new(name='uv')
        if part.label is not None:
            faces_of = {}
            for face, tri in enumerate(part.triangles):
                for i in range(3):
                    faces_of.setdefault((min(tri[i], tri[i - 1]), max(tri[i], tri[i - 1])), []).append(face)
            for edge in thing.data.edges:
                faces = faces_of.get(tuple(sorted(edge.vertices)), [])
                edge.use_seam = bool(len(faces) != 2 or part.label[faces[0]] != part.label[faces[1]])
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        if part.label is not None:
            bpy.ops.uv.unwrap(method='ANGLE_BASED', margin=0.0)
            if part.fiddly is not None:
                # Hände haben zu viele Zweige für zwei Hälften
                bpy.ops.object.mode_set(mode='OBJECT')
                thing.data.polygons.foreach_set('select', part.fiddly)
                bpy.ops.object.mode_set(mode='EDIT')
                bpy.ops.uv.smart_project(angle_limit=np.radians(60), island_margin=0.0)
        else:
            bpy.ops.uv.smart_project(angle_limit=np.radians(75), island_margin=0.0)
        bpy.ops.object.mode_set(mode='OBJECT')
        thing.select_set(False)
        things.append(thing)
    for thing in things:
        thing.select_set(True)
    bpy.context.view_layer.objects.active = things[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin_method='FRACTION', margin=0.0035)
    bpy.ops.object.mode_set(mode='OBJECT')
    out = []
    for thing in things:
        uv = np.empty(len(thing.data.loops) * 2, np.float32)
        thing.data.uv_layers[0].data.foreach_get('uv', uv)
        out.append(uv.reshape(-1, 3, 2).astype(float))
        bpy.data.objects.remove(thing)
    return out


def main(data, poses_file, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    poses = load_poses(poses_file)
    body = Body(data, poses)
    body.weights = refit(body, poses['poses'])
    tip = np.zeros(len(body.points))
    # Finger ab dem Mittelglied, aus der Lage in der Hand
    tip = finger_tips(body)
    fields = np.c_[body.points, body.rest, body.source, body.weights, tip]
    quads = body.quads
    # Unter Stoff verschwinden kleine Formen der Haut.
    cloth = Cloth(body.rest, body.weights[:, ARM:HAND + 2].sum(1), tip, body.weights[:, HEAD])
    cover = np.clip(cloth.jersey + cloth.shorts, 0, 1)
    smooth = relax(fields[:, :3], body.near, 14, 0.5 * cover * smoothstep(0.24, 0.14, cloth.x))
    rump = cover * smoothstep(0.05, 0.02, cloth.x) * (cloth.y < 1.02)
    fields[:, :3] = relax(smooth, body.near, 25, 0.5 * rump)
    levels = []
    for _ in range(2):
        step, quads = finer(quads, len(fields))
        fields = step @ fields
        levels.append((fields, quads))
    keep = lambda f, q: q[(f[q, 4].mean(1) > 0.098) & ~((f[q, 6 + 3 + HEAD].mean(1) > 0.5) & hidden(f[q, 3:6].mean(1)))]

    def dress(f, q):
        cloth = Cloth(f[:, 3:6], f[:, 9 + ARM:9 + HAND + 2].sum(1), f[:, -1], f[:, 9 + HEAD])
        t = split(q)
        n = normals_of(f[:, :3], t)
        return cloth, t, n
    fine, fine_quads = levels[1]
    cloth, fine_t, n = dress(fine, fine_quads)
    height = cloth.height()
    near = neighbours(len(fine), fine_t)
    height = relax(height[:, None], near, 1, 0.5)[:, 0] + folds(fine[:, :3], fine[:, 6:9], fine_t, cloth)
    dense = fine[:, :3] + n * height[:, None]
    dense_n = normals_of(dense, fine_t)
    dense_tree = tree(dense, fine_t)
    print('fein', len(fine_t))

    # Grobes Netz: halbe Feinheit, angezogen, vereinfacht
    coarse, coarse_quads = levels[0]
    size = len(coarse)
    dressed = dense[:size]
    t = split(keep(coarse, coarse_quads))
    used, t = np.unique(t, return_inverse=True)
    t = t.reshape(-1, 3)
    c = Cloth(coarse[used, 3:6], coarse[used, 9 + ARM:9 + HAND + 2].sum(1), coarse[used, -1], coarse[used, 9 + HEAD])
    protect = np.clip(0.55 + 0.2 * c.on_arm + 0.2 * (c.y < 0.7) - 0.45 * (c.skull > 0.5) * ~((c.z > 0.07) & (c.y < 1.65)) - 0.35 * (coarse[used, 9 + HAND:9 + HAND + 2].sum(1) > 0.6), 0.05, 0.95)

    def body_part(goal):
        p, tri = decimate(dressed[used], t, goal, protect, mirror=True)
        corners, share = closest(dense_tree, dense, fine_t, p)
        blend = lambda field: np.einsum('nij,ni->nj', field[corners], share)
        weights, rest = blend(fine[:, 9:9 + SEGMENTS]), blend(fine[:, 3:6])
        middle, face_n = rest[tri].mean(1), unit(np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]]))
        group = weights[tri].sum(1).argmax(1)
        group = np.where(np.isin(group, (1, 2, 3, 22, 23)), 1, np.where(group == 4, HEAD, group))
        rest_n = unit(np.cross(rest[tri[:, 1]] - rest[tri[:, 0]], rest[tri[:, 2]] - rest[tri[:, 0]]))
        axis = np.where(group == 1, -0.005, np.where(group == 0, -0.02, np.where(group == HEAD, 0.03, np.where(np.isin(group, (6, 7, 8, 9, 10, 11)), -0.066, np.where(np.isin(group, (16, 17)), -0.012, -0.075)))))
        return p, tri, weights, group * 2 + (middle[:, 2] > axis), rest_n

    def wear(p):
        corners, share = closest(dense_tree, dense, fine_t, p)
        blend = lambda field: np.einsum('nij,ni->nj', field[corners], share)
        rest = blend(fine[:, 3:6])
        weight = blend(fine[:, 9:9 + SEGMENTS])
        worn = Cloth(rest, weight[:, ARM:HAND + 2].sum(1), blend(fine[:, -1:])[:, 0], weight[:, HEAD])
        return rest, worn, unit(blend(dense_n))

    def bake(p, _):
        rest, worn, normal = wear(p)
        grain = sum(np.sin(rest @ v + k) for k, v in enumerate(np.random.default_rng(3).normal(0, 90, (6, 3)))) / 6
        color, rough = worn.paint(grain)
        return normal, color, rough, 0 * rough

    def plain(p, _):
        """Für den Geist: Sein grobes Netz trägt kein Muster, nur ruhige Flächen."""
        _, worn, normal = wear(p)
        tone = 0.62 * worn.bare + 0.3 * worn.jersey + 0.05 * worn.shorts + 0.75 * worn.sock + 0.12 * worn.glove
        return normal, np.repeat(tone[:, None], 3, 1), tone, tone

    p, tri, weights, label, _ = body_part(BODY)
    parts = [Part(p, tri, weights, bake, label)]
    parts[0].fiddly = np.isin(label // 2, (HAND, HAND + 1))
    head = body.bind[HEAD]
    parts.append(stiff(helmet, helmet_paint, ([-0.12, 1.63, -0.18], [0.12, 1.84, 0.17]), 0.002, 1900, HEAD, head, density=1.25, mirror=True))
    parts.append(stiff(clasp, lambda p, n: (np.broadcast_to(BLACK, p.shape), 0.5 + 0 * p[:, 0], 0 * p[:, 0]), ([-0.045, 1.63, -0.11], [0.045, 1.68, -0.07]), 0.0015, 120, HEAD, head))
    parts.append(stiff(temple, lambda p, n: (np.broadcast_to(BLACK, p.shape), 0.35 + 0 * p[:, 0], 0 * p[:, 0]), ([-0.1, 1.685, -0.03], [0.1, 1.715, 0.065]), 0.001, 90, HEAD, head))
    lens_p, lens_t, marks = lens()
    lens_n = normals_of(lens_p, lens_t)
    glass = (lens_p @ head[:3, :3].T + head[:3, 3])
    glass_tree = tree(glass, lens_t)

    def lens_bake(p, _):
        corners, share = closest(glass_tree, glass, lens_t, p)
        mark = np.einsum('nij,ni->nj', marks[corners], share)
        normal = unit(np.einsum('nij,ni->nj', lens_n[corners], share)) @ head[:3, :3].T
        color = mix(mix(np.broadcast_to(srgb(0x14324A), p.shape), srgb(0xC75A22), smoothstep(0.15, 1, mark[:, 1])), WHITE, 1 - ramp(mark[:, 1], 0.1, 0.02))
        frame_ = 1 - ramp(mark[:, 1], 0.1, 0.02)
        return normal, color, 0.07 + 0.3 * frame_, 0.55 * (1 - frame_)
    w = np.zeros((len(glass), SEGMENTS))
    w[:, HEAD] = 1
    parts.append(Part(glass, lens_t, w, lens_bake, None))
    shift = np.eye(4)
    for side in (0, 1):
        ankle = body.rest_joints['ankle'] * [1 - 2 * side, 1, 1]
        shift[:3, 3] = ankle - [0.004 * (1 - 2 * side) * -1, 0.1, -0.115]
        foot = body.bind[FOOT + side] @ shift
        parts.append(stiff(shoe, shoe_paint, ([-0.06, 0, -0.2], [0.06, 0.13, 0.12]), 0.0022, 720, FOOT + side, foot, flip=side == 1, density=1.1,
                           seams=lambda p, n: np.where(p[:, 1] < SHOE(p[:, 2])[:, 2] + 0.0055, 0, np.where(p[:, 0] > 0.004, 1, 2))))
        parts.append(stiff(pedal, pedal_paint, ([-0.04, -0.02, -0.04], [0.04, 0.015, 0.05]), 0.002, 110, FOOT + side, foot, flip=side == 1, density=0.7))

    uvs = unwrap(parts)
    count = sum(len(part.triangles) for part in parts)
    print('Dreiecke', count, [len(part.triangles) for part in parts])

    # Licht vom Himmel je Ecke, gemittelt über vier Kurbelstellungen
    corners = np.cumsum([0] + [len(part.points) for part in parts])
    points = np.concatenate([part.points for part in parts])
    triangles = np.concatenate([part.triangles + start for part, start in zip(parts, corners)])
    weights = np.concatenate([part.weights for part in parts])
    inverse = np.linalg.inv(body.bind)
    light = np.zeros(len(points))
    for index in (0, 2, 4, 6):
        posed, _ = skin(points, weights, matrices(poses['poses'][index]['segments']) @ inverse)
        light += sky(posed, normals_of(posed, triangles), tree(posed, triangles), 40, seed=index) / 4
    light = relax(light[:, None], neighbours(len(points), triangles), 1, 0.4)[:, 0]

    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    pictures = paint_all(parts, uvs, corners, light)
    save(pictures, out)
    write(out / 'fahrer.glb', points, triangles, weights, light, np.concatenate(uvs), body, body_part(GHOST), parts[1:], plain)
    if len(sys.argv) > 4:
        np.savez(sys.argv[4], p=points, t=triangles, uv=np.concatenate(uvs))


def hidden(rest):
    """Kopfhaut unter dem Helm und der hintere Teil der Mundhöhle."""
    return (rest[:, 1] > EDGE(rest[:, 2])[:, 0] + 0.012) | ((np.abs(rest[:, 0]) < 0.02) & (rest[:, 1] < 1.63) & (rest[:, 1] > 1.6) & (rest[:, 2] < 0.075) & (rest[:, 2] > 0.03))


def finger_tips(body):
    """1 ab dem Mittelglied der Finger: Weg entlang des Netzes geht über die Lage vor der Beugung."""
    out = np.zeros(len(body.points))
    source = body.open_hand
    for tag, side in (('L', 0), ('R', 1)):
        hand = body.weights[:, HAND + side] > 0.5
        for finger in range(1, 6):
            a, b = body.joint(f'finger{finger}-{2}.{tag}'), body.joint(f'finger{finger}-{3}.{tag}', 'tail')
            run = b - a
            off = source - a
            share = off @ run / (run @ run)
            away = np.linalg.norm(off - np.clip(share, 0, 1.2)[:, None] * run, axis=1)
            out = np.maximum(out, hand * (away < 0.0125) * smoothstep(-0.25, 0.25, share))
    return out


def paint_all(parts, uvs, starts, light):
    """Bilder in voller Größe: Farbe, Normale (Bindehaltung), dazu Himmelslicht, Rauheit, Metall."""
    color = np.zeros((SIZE, SIZE, 3), np.float32)
    normal = np.zeros((SIZE, SIZE, 3), np.float32)
    orm = np.zeros((SIZE, SIZE, 3), np.float32)
    filled = np.zeros((SIZE, SIZE), bool)
    spot = np.zeros((SIZE, SIZE, 3), np.float32)
    double = 0
    for part, uv, start in zip(parts, uvs, starts):
        rows, columns, faces, shares, cores = [], [], [], [], []
        corner = uv * SIZE - 0.5
        corner[:, :, 1] = SIZE - 1 - corner[:, :, 1]
        for face, tri in enumerate(corner):
            low, high = np.floor(tri.min(0) - 0.5).astype(int), np.ceil(tri.max(0) + 0.5).astype(int)
            x, y = np.meshgrid(np.arange(max(low[0], 0), min(high[0], SIZE - 1) + 1), np.arange(max(low[1], 0), min(high[1], SIZE - 1) + 1))
            x, y = x.ravel(), y.ravel()
            a, b, c = tri
            det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
            if abs(det) < 1e-9:
                continue
            s = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det
            t = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det
            slack = 0.7 / np.sqrt(abs(det))
            core = (s > 0) & (t > 0) & (s + t < 1)
            cores.append(core[(s > -slack) & (t > -slack) & (s + t < 1 + slack)])
            inside = (s > -slack) & (t > -slack) & (s + t < 1 + slack)
            rows.append(y[inside]); columns.append(x[inside]); faces.append(np.full(inside.sum(), face))
            shares.append(np.stack([1 - s - t, s, t], 1)[inside])
        row, column, face, share = (np.concatenate(v) for v in (rows, columns, faces, shares))
        tri = part.triangles[face]
        p = np.einsum('nij,ni->nj', part.points[tri], share)
        n, c, rough, metal = part.bake(p, None)
        color[row, column], normal[row, column] = c, n
        orm[row, column] = np.stack([(light[start + tri] * np.clip(share, 0, 1)).sum(1), rough, metal], 1)
        # Liegen zwei Inseln aufeinander, trägt eine Stelle das Bild der anderen.
        core = np.concatenate(cores)
        spot[row[core], column[core]] = p[core]
        wrong = (np.linalg.norm(spot[row[core], column[core]] - p[core], axis=1) > 0.004).sum()
        double += wrong
        if wrong:
            print('  doppelt', wrong, 'Teil mit', len(part.triangles), 'Dreiecken')
        filled[row, column] = True
    index = ndimage.distance_transform_edt(~filled, return_distances=False, return_indices=True)
    print('Bild belegt', round(filled.mean(), 3), 'doppelt belegte Punkte', double)
    return tuple(picture[index[0], index[1]] for picture in (color, normal, orm))


def shrink(picture, by):
    return picture.reshape(SIZE // by, by, SIZE // by, by, 3).mean((1, 3))


def save(pictures, out):
    color, normal, orm = pictures
    small = lambda values: np.round(np.clip(values, 0, 1) * 255).astype(np.uint8)
    Image.fromarray(small(to_srgb(shrink(color, 2)))).save(out / 'farbe.webp', quality=90, method=6)
    Image.fromarray(small(unit(shrink(normal, 2)) * 0.5 + 0.5)).save(out / 'normal.webp', quality=92, method=6)
    Image.fromarray(small(shrink(orm, 4))).save(out / 'stoff.webp', quality=88, method=6)


def strongest(weights):
    """Die vier stärksten Abschnitte je Ecke."""
    order = np.argsort(-weights, 1)[:, :4]
    value = np.take_along_axis(weights, order, 1)
    value[value < 0.01] = 0
    return np.where(value > 0, order, 0), value / value.sum(1, keepdims=True)


def write(path, points, triangles, weights, light, uv, body, ghost, extras, bake):
    glb = Glb()
    # Ecken an den Rändern der Bildinseln verdoppeln
    flat = np.c_[triangles.reshape(-1), np.round(uv.reshape(-1, 2) * 65535)]
    unique, first, index = np.unique(flat, axis=0, return_index=True, return_inverse=True)
    corner = unique[:, 0].astype(int)
    joint, weight = strongest(weights)
    normals = normals_of(points, triangles)
    coordinates = uv.reshape(-1, 2)[first]
    coordinates[:, 1] = 1 - coordinates[:, 1]
    mesh = Mesh(index.reshape(-1, 3), p=points[corner], n=normals[corner], uv=coordinates, j=joint[corner], w=weight[corner])
    extra = {'bind': body.bind.transpose(0, 2, 1).round(6).reshape(-1).tolist()}
    glb.add('Fahrer', mesh, extra)
    # Geist: grober Körper, Helm und Schuhe vereinfacht, Farben als Helligkeit je Ecke
    p, t, w, _, _ = ghost
    all_p, all_t, all_w, all_c, all_n = [p], [t], [w], [], []
    # Glatte Normalen des groben Netzes: Einzelne Falten der feinen Fassung gäben Flecken.
    all_c.append(bake(p, None)[1]); all_n.append(normals_of(p, t))
    for part, goal in zip(extras, (700, 0, 0, 128, 330, 60, 330, 60)):
        if goal == 0:
            continue
        p, t = (part.points, part.triangles) if len(part.triangles) <= goal else decimate(part.points, part.triangles, goal)
        n, c, _, _ = part.bake(p, None)
        w = np.repeat(part.weights[:1], len(p), 0)
        for store, value in zip((all_p, all_t, all_w, all_c, all_n), (p, t, w, c, n)):
            store.append(value)
    base = np.cumsum([0] + [len(p) for p in all_p])
    joint, weight = strongest(np.concatenate(all_w))
    mesh = Mesh(np.concatenate([t + b for t, b in zip(all_t, base)]), p=np.concatenate(all_p), n=np.concatenate(all_n), c=np.concatenate(all_c), j=joint, w=weight)
    glb.add('Geist', mesh)
    print('Geist', len(mesh.t), 'Datei', glb.write(path))


if __name__ == '__main__':
    main(*sys.argv[1:4])
