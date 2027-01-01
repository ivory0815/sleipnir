"""Körper für build-rider.py: MakeHuman-Grundkörper in der Bindehaltung der App, mit Gewichten für ihre 24 Abschnitte."""
import json

import numpy as np

from rider_mesh import MakeHuman, about, frame, mush, neighbours, relax, rigid, skin, unit

PELVIS, S1, S2, S3, NECK, HEAD, ARM, FORE, HAND, THIGH, CALF, FOOT, CLAV = 0, 1, 2, 3, 4, 5, 6, 8, 10, 16, 18, 20, 22
SEGMENTS = 24
Y, Z = np.array([0, 1, 0.0]), np.array([0, 0, 1.0])

UNIVERSAL, SHAPE = 'universal-male-young-', 'proportions/male-young-'
#: Schlank, drahtig: zwischen durchschnittlichem und geringem Gewicht, etwas mehr Muskeln.
TARGETS = {
    'caucasian-male-young': 1,
    UNIVERSAL + 'averagemuscle-averageweight': 0.2, UNIVERSAL + 'averagemuscle-minweight': 0.4,
    UNIVERSAL + 'maxmuscle-averageweight': 0.15, UNIVERSAL + 'maxmuscle-minweight': 0.25,
    SHAPE + 'averagemuscle-averageweight-idealproportions': 0.2, SHAPE + 'averagemuscle-minweight-idealproportions': 0.3,
}
#: Beugung der Finger um den Griff: Grund-, Mittel-, Endglied in Grad, dazu Spreizung.
CURL = {2: (18, 42, 25, 4), 3: (30, 48, 30, 0), 4: (36, 50, 30, -3), 5: (38, 48, 30, -7)}
THUMB = (4, 12, 18)


def matrices(rows):
    """Three.js speichert spaltenweise."""
    return np.array(rows).reshape(-1, 4, 4).transpose(0, 2, 1)


def segment_of(bone):
    name, _, side = bone.partition('.')
    right = side == 'R'
    if name in ('root', 'spine05', 'pelvis'):
        return PELVIS
    if name in ('spine04', 'spine03'):
        return S1
    if name == 'spine02':
        return S2
    if name in ('spine01', 'breast'):
        return S3
    if name.startswith('neck'):
        return NECK
    for start, segment in (('clavicle', CLAV), ('shoulder', CLAV), ('upperarm', ARM), ('lowerarm', FORE), ('wrist', HAND), ('metacarpal', HAND),
                           ('finger', HAND), ('upperleg', THIGH), ('lowerleg', CALF), ('foot', FOOT), ('toe', FOOT)):
        if name.startswith(start):
            return segment + right
    return HEAD


class Body:
    def __init__(self, data, poses):
        human = MakeHuman(data, TARGETS)
        used = np.unique([c[0] for f in human.faces for c in f])
        slot = -np.ones(len(human.points), int)
        slot[used] = np.arange(len(used))
        self.quads = np.array([[slot[c[0]] for c in f] for f in human.faces])
        self.triangles = np.concatenate([self.quads[:, [0, 1, 2]], self.quads[:, [0, 2, 3]]])
        low, high = human.points[used, 1].min(), human.points[used, 1].max()
        scale = 1.785 / (high - low)
        move = np.array([0, -low * scale, 0])
        points = human.points[used] * scale + move
        joint = lambda bone, end='head': getattr(human, end)(bone) * scale + move
        bones = list(human.weights)
        weights = np.zeros((len(used), len(bones)))
        for column, bone in enumerate(bones):
            for index, share in human.weights[bone]:
                if slot[index] >= 0:
                    weights[slot[index], column] = share
        weights /= np.maximum(weights.sum(1, keepdims=True), 1e-9)
        self.near = neighbours(len(points), self.triangles)
        #: Lage der Hände vor dem Greifen
        self.open_hand = points
        points = self.grip(points, weights, bones, joint)

        merged = np.zeros((len(points), SEGMENTS))
        for column, bone in enumerate(bones):
            merged[:, segment_of(bone)] += weights[:, column]
        # Weichere Übergänge, außer an Kopf und Händen
        calm = 1 - np.clip(merged[:, HEAD] + merged[:, HAND] + merged[:, HAND + 1], 0, 1)
        merged = relax(merged, self.near, 8, 0.5 * calm)
        self.weights = merged / merged.sum(1, keepdims=True)

        rest = {key: np.array(value) for key, value in poses['rest'].items()}
        self.rest_joints = rest
        self.fit = self.align(rest, joint)
        self.bind = matrices(poses['bind'])
        #: Lage in der gedachten Ruhehaltung (Arme seitlich): Darin sind Schnitt und Farben der Kleidung beschrieben.
        self.rest, _ = skin(points, self.weights, self.fit)
        self.points = self.posed(points, self.bind)
        self.source = points
        self.joint = joint

    def posed(self, points, pose):
        flat, _ = skin(points, self.weights, pose @ self.fit)
        soft = mush(points, flat, self.near, self.triangles, 14)
        # Kopf, Hände und Füße bleiben starr.
        firm = np.clip(self.weights[:, [HEAD, HAND, HAND + 1, FOOT, FOOT + 1]].sum(1) * 1.5 - 0.5, 0, 1)[:, None]
        return soft * (1 - firm) + flat * firm

    def grip(self, points, weights, bones, joint):
        """Schließt die Finger um einen Griff, noch in der Haltung der Vorlage."""
        column = {bone: index for index, bone in enumerate(bones)}
        chain = np.tile(np.eye(4), (len(bones), 1, 1))
        for side in 'LR':
            wrist = joint(f'wrist.{side}')
            along = unit(joint(f'finger3-1.{side}') - wrist)
            across = unit(joint(f'finger5-1.{side}') - joint(f'finger2-1.{side}'))
            back = unit(np.cross(across, along)) * (1 if side == 'L' else -1)
            if back[1] < 0:
                back = -back
            hinge = unit(np.cross(back, along))
            for finger, (*bends, spread) in CURL.items():
                matrix = np.eye(4)
                for part, bend in enumerate(bends, 1):
                    name = f'finger{finger}-{part}.{side}'
                    pivot = joint(name)
                    run = unit(joint(name, 'tail') - pivot)
                    axis = unit(hinge - run * hinge.dot(run))
                    turn = about(pivot, axis, np.radians(bend))
                    if part == 1:
                        turn = about(pivot, back, np.radians(spread) * (-1 if side == 'L' else 1)) @ turn
                    matrix = matrix @ turn
                    chain[column[name]] = matrix
            matrix = np.eye(4)
            for part, bend in enumerate(THUMB, 1):
                name = f'finger1-{part}.{side}'
                pivot = joint(name)
                run = unit(joint(name, 'tail') - pivot)
                axis = unit(np.cross(run, unit(across - along * 0.2)))
                matrix = matrix @ about(pivot, axis, np.radians(bend))
                chain[column[name]] = matrix
        flat, _ = skin(points, weights, chain)
        return flat

    def align(self, rest, joint):
        """Je Abschnitt eine Matrix von der Vorlage in die Ruhehaltung der App; Gliedmaßen auf deren Länge."""
        fit = np.tile(np.eye(4), (SEGMENTS, 1, 1))
        hips = (joint('upperleg01.L') + joint('upperleg01.R')) / 2
        shift = np.eye(4)
        shift[:3, 3] = [0, rest['hip'][1] - hips[1], rest['hip'][2] - hips[2]]
        fit[:] = shift
        fit[HEAD, 2, 3] -= 0.012
        for offset, (side, tag) in enumerate(((1, 'L'), (-1, 'R'))):
            flip = np.array([side, 1, 1])
            to = {key: rest[key] * flip for key in ('clavicle', 'shoulder', 'elbow', 'wrist', 'knuckle', 'hip', 'knee', 'ankle')}
            at = {
                'shoulder': joint(f'upperarm01.{tag}'), 'elbow': joint(f'lowerarm01.{tag}'), 'wrist': joint(f'wrist.{tag}'),
                'knuckle': joint(f'finger3-1.{tag}'), 'hip': joint(f'upperleg01.{tag}'), 'knee': joint(f'lowerleg01.{tag}'), 'ankle': joint(f'foot.{tag}'),
            }
            reach = at['wrist'] - at['shoulder']
            back = at['elbow'] - at['shoulder']
            back = unit(back - reach * back.dot(reach) / reach.dot(reach))
            across = joint(f'finger5-1.{tag}') - joint(f'finger2-1.{tag}')
            knuckles = unit(np.cross(across, at['knuckle'] - at['wrist'])) * side
            if knuckles[1] < 0:
                knuckles = -knuckles

            def limb(start, end, up_from, up_to, stretch=True):
                (a, b), (c, d) = (at[start], at[end]), (to[start], to[end])
                length = np.linalg.norm(d - c) / np.linalg.norm(b - a) if stretch else 1
                turn = frame(d - c, up_to) @ np.diag([1, length, 1]) @ frame(b - a, up_from).T
                return rigid(turn, a, c)
            fit[ARM + offset] = limb('shoulder', 'elbow', back, -Z)
            fit[FORE + offset] = limb('elbow', 'wrist', back, -Z)
            fit[HAND + offset] = limb('wrist', 'knuckle', knuckles, Y, False)
            fit[THIGH + offset] = limb('hip', 'knee', Z, Z)
            fit[CALF + offset] = limb('knee', 'ankle', Z, Z)
            fit[FOOT + offset] = rigid(np.eye(3), at['ankle'], to['ankle'])
            # Schulterblatt: gleitet mit dem Schultergelenk, dreht sich nur halb mit.
            start = joint(f'clavicle.{tag}')
            goal = to['shoulder'] - (shift[:3, :3] @ start + shift[:3, 3])
            now = at['shoulder'] - start
            axis = np.cross(now, goal)
            angle = np.arctan2(np.linalg.norm(axis), now.dot(goal)) * 0.6
            turn = about(np.zeros(3), axis, angle)[:3, :3]
            fit[CLAV + offset] = rigid(turn, at['shoulder'], to['shoulder'])
        return fit


def load_poses(path):
    return json.load(open(path))
