"""Netzwerkzeug für build-rider.py und build-bike.py: MakeHuman lesen, verformen, schneiden, glb schreiben."""
import json
import struct
from pathlib import Path

import numpy as np
from scipy import sparse


def unit(v, axis=-1):
    return v / np.maximum(np.linalg.norm(v, axis=axis, keepdims=True), 1e-12)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def srgb(value):
    """Farbe als 0xrrggbb oder 0..1 in linearen Werten."""
    c = np.array([(value >> 16 & 255), (value >> 8 & 255), value & 255]) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


# --- MakeHuman -----------------------------------------------------------------------------------------------------

class MakeHuman:
    """Grundkörper mit Zielformen. Einheiten der Datei: Dezimeter, y oben, z vorn, links +x."""

    def __init__(self, data, targets):
        data = Path(data)
        points, uvs, faces, groups, group = [], [], [], [], ''
        for line in open(data / '3dobjs/base.obj'):
            kind, _, rest = line.partition(' ')
            if kind == 'v':
                points.append([float(x) for x in rest.split()])
            elif kind == 'vt':
                uvs.append([float(x) for x in rest.split()[:2]])
            elif kind == 'g':
                group = rest.strip()
            elif kind == 'f':
                corners = [[int(x) - 1 for x in c.split('/')[:2]] for c in rest.split()]
                faces.append(corners)
                groups.append(group)
        self.points = np.array(points)
        self.uvs = np.array(uvs)
        for name, share in targets.items():
            for line in open(data / 'targets/macrodetails' / f'{name}.target'):
                if line.startswith('#') or not line.strip():
                    continue
                index, *move = line.split()
                self.points[int(index)] += share * np.array([float(x) for x in move])
        self.faces = [f for f, g in zip(faces, groups) if g == 'body']
        skeleton = json.load(open(data / 'rigs/default.mhskel'))
        self.joint = {name: self.points[index].mean(0) for name, index in skeleton['joints'].items()}
        self.bones = skeleton['bones']
        self.weights = json.load(open(data / 'rigs/default_weights.mhw'))['weights']

    def head(self, bone):
        return self.joint[self.bones[bone]['head']]

    def tail(self, bone):
        return self.joint[self.bones[bone]['tail']]


# --- Verformen -----------------------------------------------------------------------------------------------------

def frame(along, up):
    y = unit(np.asarray(along, float))
    up = np.asarray(up, float)
    z = unit(up - y * up.dot(y))
    return np.stack([np.cross(y, z), y, z], 1)


def rigid(rotation, pivot, target, scale=1.0):
    m = np.eye(4)
    m[:3, :3] = rotation * scale
    m[:3, 3] = np.asarray(target) - m[:3, :3] @ np.asarray(pivot)
    return m


def about(pivot, axis, angle):
    axis = unit(np.asarray(axis, float))
    k = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return rigid(np.eye(3) + np.sin(angle) * k + (1 - np.cos(angle)) * k @ k, pivot, pivot)


def skin(points, weights, matrices):
    """weights: (n, Abschnitte); matrices: (Abschnitte, 4, 4)."""
    blend = np.tensordot(weights, matrices, 1)
    return np.einsum('nij,nj->ni', blend[:, :3, :3], points) + blend[:, :3, 3], blend


def neighbours(count, triangles):
    """Mittelwertmatrix der Nachbarn."""
    a = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]])
    a = np.concatenate([a, a[:, ::-1]])
    m = sparse.coo_matrix((np.ones(len(a)), (a[:, 0], a[:, 1])), (count, count)).tocsr()
    m.data[:] = 1
    return sparse.diags(1 / np.maximum(np.asarray(m.sum(1)).ravel(), 1)) @ m


def relax(points, near, steps, share=0.5):
    share = np.asarray(share)
    if share.ndim:
        share = share[:, None]
    for _ in range(steps):
        points = points + share * (near @ points - points)
    return points


def normals_of(points, triangles):
    n = np.zeros_like(points)
    a, b, c = (points[triangles[:, i]] for i in range(3))
    face = np.cross(b - a, c - a)
    for i in range(3):
        np.add.at(n, triangles[:, i], face)
    return unit(n)


def mush(rest, posed, near, triangles, steps=16):
    """Weiche Gelenke („delta mush“): grob glätten, dann die feinen Formen der Ruhelage wieder auftragen."""
    def frames(p, n):
        # Beliebige, aber in beiden Lagen gleiche Richtung: zum ersten Nachbarn
        t = p[first] - p
        t = unit(t - n * (t * n).sum(1, keepdims=True))
        return np.stack([t, np.cross(n, t), n], 2)
    first = near.indices[near.indptr[:-1]]
    a, b = relax(rest, near, steps), relax(posed, near, steps)
    fa, fb = frames(a, normals_of(a, triangles)), frames(b, normals_of(b, triangles))
    local = np.einsum('nji,nj->ni', fa, rest - a)
    return b + np.einsum('nij,nj->ni', fb, local)


# --- Netze mit beliebigen Werten je Ecke ---------------------------------------------------------------------------

class Mesh:
    """Dreiecke und je Ecke benannte Felder. Schneiden und Auswählen nehmen alle Felder mit."""

    def __init__(self, triangles, **fields):
        self.t = np.asarray(triangles, int)
        self.f = {k: np.asarray(v, float) for k, v in fields.items()}

    def __getitem__(self, name):
        return self.f[name]

    def __setitem__(self, name, value):
        self.f[name] = np.asarray(value, float)

    @property
    def count(self):
        return len(next(iter(self.f.values())))

    def pick(self, mask):
        """Nur die gewählten Dreiecke, mit eigenen Ecken."""
        t = self.t[mask]
        used, inverse = np.unique(t, return_inverse=True)
        return Mesh(inverse.reshape(-1, 3), **{k: v[used] for k, v in self.f.items()})

    def cut(self, value, where=None):
        """Teilt Dreiecke entlang value = 0 (Wert je Ecke). where: nur diese Dreiecke."""
        value = np.asarray(value, float).copy()
        value[np.abs(value) < 1e-6] = 0
        sign = np.sign(value)
        where = np.ones(len(self.t), bool) if where is None else where
        new, extra, out = {}, [], []

        def split(a, b):
            key = (min(a, b), max(a, b))
            if key not in new:
                new[key] = self.count + len(extra)
                extra.append((key[0], key[1], value[key[0]] / (value[key[0]] - value[key[1]])))
            return new[key]
        for tri, wanted in zip(self.t, where):
            s = sign[tri]
            if not wanted or s.min() >= 0 or s.max() <= 0:
                out.append(tri)
                continue
            ring = []
            for i in range(3):
                a, b = tri[i], tri[(i + 1) % 3]
                ring.append((a, sign[a]))
                if sign[a] * sign[b] < 0:
                    ring.append((split(a, b), 0))
            for side in (1, -1):
                part = [p for p, q in ring if q * side >= 0]
                for i in range(1, len(part) - 1):
                    out.append([part[0], part[i], part[i + 1]])
        if extra:
            a, b, share = (np.array(x) for x in zip(*extra))
            for k, v in self.f.items():
                w = share.reshape((-1,) + (1,) * (v.ndim - 1))
                self.f[k] = np.concatenate([v, v[a] * (1 - w) + v[b] * w])
        self.t = np.array([list(x) for x in out], int)
        return self

    def middle(self, name):
        return self.f[name][self.t].mean(1)

    def rim(self):
        """Offene Kanten als (a, b) in Umlaufrichtung ihres Dreiecks."""
        e = np.concatenate([self.t[:, [0, 1]], self.t[:, [1, 2]], self.t[:, [2, 0]]])
        have = {tuple(x) for x in e.tolist()}
        return np.array([x for x in e.tolist() if (x[1], x[0]) not in have], int).reshape(-1, 2)

    def weld(self, name='p', digits=5):
        """Legt Ecken am selben Ort zusammen."""
        _, first, inverse = np.unique(np.round(self.f[name], digits), axis=0, return_index=True, return_inverse=True)
        t = inverse.reshape(-1)[self.t]
        keep = (t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 2] != t[:, 0])
        return Mesh(t[keep], **{k: v[first] for k, v in self.f.items()})


def join(meshes):
    base, triangles = 0, []
    for m in meshes:
        triangles.append(m.t + base)
        base += m.count
    names = meshes[0].f.keys()
    return Mesh(np.concatenate(triangles), **{k: np.concatenate([m.f[k] for m in meshes]) for k in names})


# --- Ausgabe -------------------------------------------------------------------------------------------------------

class Glb:
    """Kleiner glTF-Schreiber: ein Netz je Knoten, Ganzzahlen (KHR_mesh_quantization)."""

    def __init__(self):
        self.blob = bytearray()
        self.views, self.accessors, self.meshes, self.nodes = [], [], [], []

    def _put(self, array, kind, normalized, target):
        while len(self.blob) % 4:
            self.blob.append(0)
        array = np.ascontiguousarray(array)
        width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[kind]
        size = array.dtype.itemsize * width
        stride = (size + 3) // 4 * 4 if target == 34962 else size
        start = len(self.blob)
        raw = array.reshape(-1, width)
        if stride != size:
            padded = np.zeros((len(raw), stride), np.uint8)
            padded[:, :size] = raw.view(np.uint8).reshape(len(raw), size)
            raw = padded
        self.blob += raw.tobytes()
        view = {'buffer': 0, 'byteOffset': start, 'byteLength': len(self.blob) - start, 'target': target}
        if target == 34962:
            view['byteStride'] = stride
        self.views.append(view)
        code = {np.dtype('int8'): 5120, np.dtype('uint8'): 5121, np.dtype('int16'): 5122, np.dtype('uint16'): 5123}[array.dtype]
        entry = {'bufferView': len(self.views) - 1, 'componentType': code, 'count': len(array.reshape(-1, width)), 'type': kind}
        if normalized:
            entry['normalized'] = True
        self.accessors.append(entry)
        return len(self.accessors) - 1

    def add(self, name, mesh, extras=None):
        """Felder: p Lage, n Normale; wahlweise c Farbe (linear, 0..1), s Rauheit und Metall, uv, j und w (je vier)."""
        order, f = mesh.t.reshape(-1), mesh.f
        reach = float(np.abs(f['p']).max())
        attributes = {
            'POSITION': self._put(np.round(f['p'] / reach * 32767).astype(np.int16), 'VEC3', True, 34962),
            'NORMAL': self._put(np.round(unit(f['n']) * 127).astype(np.int8), 'VEC3', True, 34962),
        }
        if 'c' in f:
            attributes['COLOR_0'] = self._put(np.round(np.clip(f['c'], 0, 1) * 65535).astype(np.uint16), 'VEC3', True, 34962)
        spot = self.accessors[attributes['POSITION']]
        whole = np.round(f['p'] / reach * 32767)
        spot['min'], spot['max'] = whole.min(0).tolist(), whole.max(0).tolist()
        if 'uv' in f:
            attributes['TEXCOORD_0'] = self._put(np.round(np.clip(f['uv'], 0, 1) * 65535).astype(np.uint16), 'VEC2', True, 34962)
        if 's' in f:
            attributes['TEXCOORD_1'] = self._put(np.round(np.clip(f['s'], 0, 1) * 255).astype(np.uint8), 'VEC2', True, 34962)
        if 'j' in f:
            weights = np.round(f['w'] * 255).astype(int)
            weights[np.arange(len(weights)), weights.argmax(1)] += 255 - weights.sum(1)
            attributes['JOINTS_0'] = self._put(f['j'].astype(np.uint8), 'VEC4', False, 34962)
            attributes['WEIGHTS_0'] = self._put(weights.astype(np.uint8), 'VEC4', True, 34962)
        assert mesh.count < 65536
        indices = self._put(order.astype(np.uint16), 'SCALAR', False, 34963)
        self.meshes.append({'name': name, 'primitives': [{'attributes': attributes, 'indices': indices}]})
        self.nodes.append({'name': name, 'mesh': len(self.meshes) - 1, 'scale': [reach] * 3} | ({'extras': extras} if extras else {}))

    def write(self, path):
        while len(self.blob) % 4:
            self.blob.append(0)
        head = {
            'asset': {'version': '2.0', 'generator': 'Sleipnir'}, 'scene': 0, 'scenes': [{'nodes': list(range(len(self.nodes)))}],
            'extensionsUsed': ['KHR_mesh_quantization'], 'extensionsRequired': ['KHR_mesh_quantization'],
            'nodes': self.nodes, 'meshes': self.meshes, 'accessors': self.accessors, 'bufferViews': self.views, 'buffers': [{'byteLength': len(self.blob)}],
        }
        text = json.dumps(head, separators=(',', ':')).encode()
        text += b' ' * (-len(text) % 4)
        with open(path, 'wb') as file:
            file.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(self.blob)))
            file.write(struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(self.blob), 0x004E4942) + bytes(self.blob))
        return 28 + len(text) + len(self.blob)
