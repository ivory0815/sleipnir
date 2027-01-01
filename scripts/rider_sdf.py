"""Formen aus Abstandsfunktionen für build-rider.py und build-bike.py: weiche Übergänge, exakte Normalen, wenig Dreiecke."""
import bpy
import numpy as np
from mathutils.bvhtree import BVHTree
from skimage.measure import marching_cubes

from rider_mesh import smoothstep, unit


# --- Grundformen, p = (n, 3) ---------------------------------------------------------------------------------------

def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b * (1 - h) + a * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def ellipsoid(p, center, half):
    q = (p - center) / half
    k0 = np.linalg.norm(q, axis=1)
    return k0 * (k0 - 1) / np.maximum(np.linalg.norm(q / half, axis=1), 1e-9)


def box(p, center, half, round_=0.0):
    q = np.abs(p - center) - np.asarray(half) + round_
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - round_


def capsule(p, a, b, start, end=None):
    """Strecke mit Halbmesser start bis end."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    run = b - a
    share = np.clip((p - a) @ run / (run @ run), 0, 1)
    return np.linalg.norm(p - a - share[:, None] * run, axis=1) - (start + ((start if end is None else end) - start) * share)


def spline(points, count=24):
    """Weiche Linie durch die Punkte (Catmull-Rom); Zeilen dürfen neben der Lage weitere Werte tragen."""
    points = np.asarray(points, float)
    if len(points) == 2:
        return points[0] + (points[1] - points[0]) * np.linspace(0, 1, count)[:, None]
    ext = np.concatenate([[2 * points[0] - points[1]], points, [2 * points[-1] - points[-2]]])
    out = []
    at = np.linspace(0, len(points) - 1, count)
    for value in at:
        i = min(int(value), len(points) - 2)
        t = value - i
        a, b, c, d = ext[i:i + 4]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return np.array(out)


def tube(p, path, up=(1, 0, 0), square=2.0):
    """Rohr mit Superellipse als Querschnitt. path-Zeilen: x, y, z, Halbmesser entlang up, Halbmesser quer dazu.
    Zwischen zwei Abschnitten klafft außen am Bogen ein Keil: Dort zählt der Punkt noch als innen, die Enden runden sich dafür etwas."""
    path = np.asarray(path, float)
    best = np.full(len(p), 1e9)
    up = np.asarray(up, float)
    for a, b in zip(path[:-1], path[1:]):
        run = b[:3] - a[:3]
        share = np.clip((p - a[:3]) @ run / max(run @ run, 1e-12), 0, 1)[:, None]
        here = a + (b - a) * share
        off = p - here[:, :3]
        along = unit(run)
        first = unit(up - along * up.dot(along))
        second = np.cross(along, first)
        u, v, w = off @ first, off @ second, off @ along
        wide, deep = here[:, 3], here[:, 4]
        k = (np.abs(u / wide) ** square + np.abs(v / deep) ** square) ** (1 / square)
        flat = np.hypot(u, v)
        side = np.where(k > 1e-6, flat * (1 - 1 / np.maximum(k, 1e-6)), -np.minimum(wide, deep))
        best = np.minimum(best, np.where(side > 0, np.hypot(side, w), np.maximum(side, np.abs(w) - 0.35 * np.minimum(wide, deep))))
    return best


def gradient(f, p, step=4e-4):
    return unit(np.stack([f(p + np.eye(3)[i] * step) - f(p - np.eye(3)[i] * step) for i in range(3)], 1))


# --- Netze ---------------------------------------------------------------------------------------------------------

def surface(f, low, high, step):
    """Netz der Fläche f = 0, Ecken genau auf der Fläche."""
    # Krumm versetzt: Punkte genau auf der Fläche gäben entartete Dreiecke.
    low, high = np.asarray(low, float) - np.array([0.37, 0.41, 0.29]) * step, np.asarray(high, float)
    size = np.ceil((high - low) / step).astype(int) + 1
    axes = [low[i] + np.arange(size[i]) * step for i in range(3)]
    values = np.empty(size, np.float32)
    grid = np.stack(np.meshgrid(axes[1], axes[2], indexing='ij'), -1).reshape(-1, 2)
    block = max(1, 400_000 // len(grid))
    for start in range(0, size[0], block):
        xs = axes[0][start:start + block]
        p = np.concatenate([np.repeat(xs, len(grid))[:, None], np.tile(grid, (len(xs), 1))], 1)
        values[start:start + block] = f(p).reshape(len(xs), size[1], size[2])
    points, triangles, _, _ = marching_cubes(values, 0, spacing=(step,) * 3)
    points = points + low
    for _ in range(2):
        points = points - gradient(f, points) * np.clip(f(points), -step, step)[:, None]
    # Dreiecke nach außen
    a, b, c = (points[triangles[:, i]] for i in range(3))
    if (np.cross(b - a, c - a) * gradient(f, (a + b + c) / 3)).sum() < 0:
        triangles = triangles[:, ::-1]
    return points, triangles.astype(int)


def blender_mesh(points, triangles):
    mesh = bpy.data.meshes.new('netz')
    mesh.from_pydata(np.asarray(points).tolist(), [], np.asarray(triangles).tolist())
    thing = bpy.data.objects.new('netz', mesh)
    bpy.context.scene.collection.objects.link(thing)
    return thing


def read_mesh(mesh):
    mesh.calc_loop_triangles()
    points = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get('co', points)
    triangles = np.empty(len(mesh.loop_triangles) * 3, np.int32)
    mesh.loop_triangles.foreach_get('vertices', triangles)
    return points.reshape(-1, 3).astype(float), triangles.reshape(-1, 3).astype(int)


def decimate(points, triangles, goal, protect=None, mirror=False):
    """Vereinfacht auf goal Dreiecke. protect (0..1 je Ecke): 1 = eher behalten."""
    thing = blender_mesh(points, triangles)
    change = thing.modifiers.new('weniger', 'DECIMATE')
    change.ratio = min(1, goal / len(triangles))
    change.use_symmetry = mirror
    change.symmetry_axis = 'X'
    if protect is not None:
        group = thing.vertex_groups.new(name='schutz')
        for level in np.unique(np.round(protect, 2)):
            group.add(np.flatnonzero(np.round(protect, 2) == level).tolist(), float(1 - level), 'REPLACE')
        change.vertex_group = 'schutz'
        change.vertex_group_factor = 1.0
    out = read_mesh(thing.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh())
    bpy.data.objects.remove(thing)
    return out


def tree(points, triangles):
    return BVHTree.FromPolygons(np.asarray(points).tolist(), np.asarray(triangles).tolist())


def sky(points, normals, tree_, rays=48, reach=0.6, seed=1):
    """Anteil des Himmels, den jede Ecke sieht (1 = frei), Strahlen nach dem Kosinus verteilt."""
    k = np.arange(rays) + 0.5
    radius, angle = np.sqrt(k / rays), k * 2.399963
    local = np.stack([radius * np.cos(angle), radius * np.sin(angle), np.sqrt(1 - radius ** 2)], 1)
    helper = np.where(np.abs(normals[:, :1]) > 0.7, [[0, 1.0, 0]], [[1.0, 0, 0]])
    s = unit(np.cross(normals, helper))
    t = np.cross(normals, s)
    out = np.empty(len(points))
    cast = tree_.ray_cast
    for i, (p, n) in enumerate(zip(points + normals * 0.0015, normals)):
        blocked = 0.0
        for d in local @ np.stack([s[i], t[i], n]):
            hit = cast(p, d, reach)[3]
            if hit is not None:
                blocked += 1 - (hit / reach) ** 2 * 0.8
        out[i] = 1 - blocked / rays
    return out


__all__ = [name for name in dir() if not name.startswith('_')]
