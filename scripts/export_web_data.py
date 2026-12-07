"""Export molecules, study settings and goal test cases for the browser client (backend/study).

The browser client must show the same molecules, gestures, tasks, intro and status card as the
Python app, and its goals must agree with goals.py. The Python app stays the single source of
truth: this script writes it out as JSON, and tests/test_web_export.py fails when the committed
files are out of date. Run it after changing molecules, thresholds, tasks or texts:

    python scripts/export_web_data.py [--out DIR]

DIR defaults to backend/study/data; the intro and status images go next to it, in ../assets.
"""

import argparse
import json
import math
import shutil
import sys
from dataclasses import replace
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from handson import controller, gestures, molecule, status, study  # noqa: E402
from handson.gestures import GestureFilter, HandShape  # noqa: E402
from handson.goals import CameraView, FaceAtom, MoleculeSmall, RingEdgeOn, RingFillsView  # noqa: E402

DEFAULT_OUT = ROOT / "backend" / "study" / "data"
ASSETS = ROOT / "handson" / "assets"
VERSION = 1
VIEW_ANGLE_DEG = 30  # PyVista's default camera view angle, which the app never changes
DIGITS = 4           # positions in Angstrom; plenty for drawing and for the goal checks
CASES_SEED = 4250
RANDOM_VIEWS_PER_TASK = 8
GESTURE_IDS = {"open palm": "palm", "none": "unknown"}  # Python HandShape value -> browser gesture id

# (tracking, shape, action) for every status card the browser can show.
STATUS_STATES = {
    "mouse": ("mouse", HandShape.NONE, "idle"),
    "off": ("off", HandShape.NONE, "idle"),
    "waiting": ("waiting", HandShape.NONE, "idle"),
    "lost": ("lost", HandShape.NONE, "idle"),
    "unknown": ("detected", HandShape.NONE, "idle"),
    "fist": ("detected", HandShape.FIST, "rotate"),
    "pinch": ("detected", HandShape.PINCH, "zoom"),
    "palm": ("detected", HandShape.OPEN, "hold to reset"),
    "palm_reset": ("detected", HandShape.OPEN, "reset"),
}


def camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(word.title() for word in rest)


def rounded(values) -> list:
    return [round(float(v), DIGITS) for v in values]


def load_molecules() -> dict[str, molecule.Molecule]:
    """Molecules with positions rounded as exported, so goal cases are computed on what the browser loads."""
    out = {}
    for name in molecule.MOLECULES:
        m = molecule.load(name)
        out[name] = replace(m, positions=np.round(m.positions, DIGITS))
    return out


def goal_json(goal) -> dict:
    if isinstance(goal, FaceAtom):
        return {"type": "FaceAtom", "element": goal.element, "hydrogens": goal.hydrogens,
                "maxAngleDeg": goal.max_angle_deg}
    if isinstance(goal, RingEdgeOn):
        return {"type": "RingEdgeOn", "size": goal.size, "maxTiltDeg": goal.max_tilt_deg}
    if isinstance(goal, RingFillsView):
        return {"type": "RingFillsView", "size": goal.size, "minFraction": goal.min_fraction}
    if isinstance(goal, MoleculeSmall):
        return {"type": "MoleculeSmall", "maxFraction": goal.max_fraction}
    raise TypeError(f"No browser version of goal {type(goal).__name__}; add it here and in study/goals.js")


def molecules_json(molecules: dict) -> dict:
    return {
        "version": VERSION,
        "element_colors": molecule.ELEMENT_COLORS,
        "fallback_color": molecule.FALLBACK_COLOR,
        "atom_radius": molecule.ATOM_RADIUS,
        "default_atom_radius": molecule.DEFAULT_ATOM_RADIUS,
        "bond_radius": molecule.BOND_RADIUS,
        "bond_color": molecule.BOND_COLOR,
        "molecules": {name: {
            "symbols": m.symbols,
            "positions": [rounded(p) for p in m.positions],
            "bonds": [[int(a), int(b), float(order)] for a, b, order in m.bonds],
            "rings": [[int(i) for i in ring] for ring in m.rings],
        } for name, m in molecules.items()},
    }


class _NoLog:
    def log(self, *args) -> None:
        pass


def study_json() -> dict:
    gesture_filter = GestureFilter()
    return {
        "version": VERSION,
        "goal_hold_s": study.GOAL_HOLD_S,
        "time_limit_s": study.TIME_LIMIT_S,
        "view_angle_deg": VIEW_ANGLE_DEG,
        "thresholds": {camel(k): v for k, v in gestures.THRESHOLDS.items()},
        "filter": {"window": gesture_filter.history.maxlen, "minVotes": gesture_filter.min_votes,
                   "releaseFrames": gesture_filter.release_frames},
        "controller": {"rotateDegPerUnit": controller.ROTATE_DEG_PER_UNIT, "zoomPerUnit": controller.ZOOM_PER_UNIT,
                       "moveDeadzone": controller.MOVE_DEADZONE, "resetHoldS": controller.RESET_HOLD_S},
        "tasks": [{"molecule": t.molecule, "text": t.text, "goal": goal_json(t.goal)} for t in study.TASKS],
        "intro": {condition: [{"title": p.title, "text": p.text, "image": p.image,
                               "tryGesture": GESTURE_IDS.get(p.try_gesture, p.try_gesture)}
                              for p in study.StudySession(_NoLog(), "P00", condition).intro_pages()]
                  for condition in study.CONDITIONS},
        "status": {state: vars(status.card_view(*args)) for state, args in STATUS_STATES.items()},
        "status_styles": {name: {"background": bg, "border": border} for name, (bg, border) in status.STYLES.items()},
        "ink": status.INK,
    }


def _unit(v: np.ndarray) -> np.ndarray:
    return v / np.linalg.norm(v)


def _perpendicular(v: np.ndarray) -> np.ndarray:
    other = np.array([1.0, 0, 0]) if abs(v[0]) < 0.9 else np.array([0, 1.0, 0])
    return _unit(np.cross(v, other))


def _distance_for_fraction(diameter: float, center: np.ndarray, direction: np.ndarray, fraction: float) -> float:
    """Camera distance along `direction` at which an object of `diameter` at `center` fills `fraction` of the view."""
    depth = diameter / fraction / (2 * math.tan(math.radians(VIEW_ANGLE_DEG) / 2))
    return depth + float(np.dot(center, direction))


def constructed_views(goal, m: molecule.Molecule, rng: np.random.Generator) -> list[np.ndarray]:
    """Camera positions built to meet the goal, and some just outside it."""
    if isinstance(goal, FaceAtom):
        views = []
        for i in goal.candidates(m)[:3]:
            d = _unit(m.positions[i])
            views.append(d * 12)                                                  # straight at it
            tilted = math.radians(goal.max_angle_deg * 0.5)
            views.append((d * math.cos(tilted) + _perpendicular(d) * math.sin(tilted)) * 9)
            views.append(-d * 12)                                                 # from behind
        return views
    if isinstance(goal, (RingEdgeOn, RingFillsView)):
        ring = m.positions[list(next(r for r in m.rings if len(r) == goal.size))]
        center = ring.mean(axis=0)
        normal = np.linalg.svd(ring - center)[2][2]
        in_plane = _perpendicular(normal)
        if isinstance(goal, RingEdgeOn):
            return [in_plane * 10, _unit(np.cross(normal, in_plane)) * 25, normal * 10, -normal * 15,
                    _unit(in_plane + normal) * 10]
        diameter = max(np.linalg.norm(a - b) for a in ring for b in ring)
        return [normal * _distance_for_fraction(diameter, center, normal, goal.min_fraction * f)
                for f in (1.6, 1.1, 0.9, 0.4)]
    if isinstance(goal, MoleculeSmall):
        diameter = 2 * float(np.linalg.norm(m.positions, axis=1).max())
        d = _unit(rng.normal(size=3))
        return [d * _distance_for_fraction(diameter, np.zeros(3), d, goal.max_fraction * f) for f in (0.5, 0.9, 1.1, 3)]
    raise TypeError(f"No constructed views for goal {type(goal).__name__}")


def _nudged(goal) -> list:
    """The goal with its threshold moved a hair either way, to drop views that sit right on the edge."""
    field = {FaceAtom: "max_angle_deg", RingEdgeOn: "max_tilt_deg", RingFillsView: "min_fraction",
             MoleculeSmall: "max_fraction"}[type(goal)]
    value = getattr(goal, field)
    return [replace(goal, **{field: value * (1 + s)}) for s in (-1e-3, 1e-3)]


def goal_cases(molecules: dict) -> list[dict]:
    """Views around each task's molecule with whether its goal is met, by the Python goals.

    The browser goals (study/goals.js) must give the same answers. Views that land within a hair
    of a threshold are skipped, so rounding differences between the two cannot flip a case.
    """
    rng = np.random.default_rng(CASES_SEED)
    cases = []
    for task in study.TASKS:
        m, goal = molecules[task.molecule], task.goal
        positions = [_unit(rng.normal(size=3)) * math.exp(rng.uniform(math.log(4), math.log(60)))
                     for _ in range(RANDOM_VIEWS_PER_TASK)]
        positions += constructed_views(goal, m, rng)
        for position in positions:
            view = CameraView(np.array(rounded(position)), np.zeros(3), VIEW_ANGLE_DEG)
            met = bool(goal.met(m, view))
            if any(bool(g.met(m, view)) != met for g in _nudged(goal)):
                continue
            cases.append({"molecule": task.molecule, "goal": goal_json(goal),
                          "view": {"position": rounded(view.position), "focalPoint": [0.0, 0.0, 0.0],
                                   "viewAngleDeg": VIEW_ANGLE_DEG},
                          "met": met})
    return cases


def asset_names(study_data: dict) -> list[str]:
    names = {page["image"] for pages in study_data["intro"].values() for page in pages}
    names |= {card["icon"] for card in study_data["status"].values()}
    return sorted(n for n in names if n)


def dump(data) -> str:
    return json.dumps(data, indent=1, sort_keys=False, ensure_ascii=False) + "\n"


def export(out: Path) -> list[Path]:
    """Write the three JSON files to `out` and the images to `out/../assets`; return what was written."""
    molecules = load_molecules()
    study_data = study_json()
    out.mkdir(parents=True, exist_ok=True)
    written = []
    for name, data in (("molecules.json", molecules_json(molecules)), ("study.json", study_data),
                       ("goal_cases.json", goal_cases(molecules))):
        path = out / name
        path.write_text(dump(data), encoding="utf-8")
        written.append(path)
    assets = out.parent / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    for name in asset_names(study_data):
        written.append(Path(shutil.copyfile(ASSETS / name, assets / name)))
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="folder for the JSON files")
    args = parser.parse_args()
    for path in export(args.out):
        print(path)


if __name__ == "__main__":
    main()
