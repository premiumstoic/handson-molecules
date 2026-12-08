"""The browser client's data (backend/study/data) must match what the Python app would export now."""

import importlib.util
import json
import re
from pathlib import Path

import numpy as np
import pytest
import rdkit

from handson import study
from handson.goals import CameraView
from handson.molecule import Molecule

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "backend" / "study" / "data"
ASSETS = ROOT / "backend" / "study" / "assets"
FILES = ("molecules.json", "study.json")  # goal_cases.json is checked case by case below
GOAL_TYPES = {"FaceAtom", "RingEdgeOn", "RingFillsView", "MoleculeSmall"}

_spec = importlib.util.spec_from_file_location("export_web_data", ROOT / "scripts" / "export_web_data.py")
export_web_data = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(export_web_data)


def load(name: str):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


def pinned_rdkit() -> str:
    return re.search(r"^rdkit==(\S+)", (ROOT / "requirements.txt").read_text(), re.M).group(1)


def same_version(a: str, b: str) -> bool:
    """RDKit reports "2026.03.6" while pip pins "2026.3.6"."""
    return [int(part) for part in a.split(".")] == [int(part) for part in b.split(".")]


def matches(fresh, committed, tol: float = 0.01) -> bool:
    """Equal, except that numbers may differ by tol: the same RDKit gives coordinates that differ
    by about 0.001 Angstrom on Intel Linux and Apple silicon, far below anything on screen."""
    if isinstance(fresh, dict) and isinstance(committed, dict):
        return fresh.keys() == committed.keys() and all(matches(fresh[k], committed[k], tol) for k in fresh)
    if isinstance(fresh, list) and isinstance(committed, list):
        return len(fresh) == len(committed) and all(matches(a, b, tol) for a, b in zip(fresh, committed))
    if isinstance(fresh, float) or isinstance(committed, float):
        return isinstance(fresh, (int, float)) and isinstance(committed, (int, float)) \
            and not isinstance(fresh, bool) and not isinstance(committed, bool) and abs(fresh - committed) <= tol
    return fresh == committed


def test_committed_data_is_up_to_date(tmp_path):
    # RDKit's 3D embedding changes between releases, so only the pinned version reproduces the files.
    if not same_version(rdkit.__version__, pinned_rdkit()):
        pytest.skip(f"RDKit {rdkit.__version__} is installed; the data was exported with {pinned_rdkit()}")
    export_web_data.export(tmp_path / "data")
    for name in FILES:
        fresh = json.loads((tmp_path / "data" / name).read_text(encoding="utf-8"))
        assert matches(fresh, load(name)), \
            f"backend/study/data/{name} is out of date: run `python scripts/export_web_data.py`"
    for image in (tmp_path / "assets").iterdir():
        assert image.read_bytes() == (ASSETS / image.name).read_bytes(), \
            f"backend/study/assets/{image.name} is out of date: run `python scripts/export_web_data.py`"


def test_every_task_goal_has_a_browser_version():
    study = load("study.json")
    molecules = load("molecules.json")["molecules"]
    for task in study["tasks"]:
        assert task["goal"]["type"] in GOAL_TYPES
        assert task["molecule"] in molecules


def test_every_image_the_browser_shows_is_there():
    study = load("study.json")
    images = {page["image"] for pages in study["intro"].values() for page in pages if page["image"]}
    images |= {card["icon"] for card in study["status"].values()}
    for image in images:
        assert (ASSETS / image).is_file(), image
    assert {card["style"] for card in study["status"].values()} <= study["status_styles"].keys()


def test_goal_cases_cover_both_outcomes_for_every_task():
    cases = load("goal_cases.json")
    assert len(cases) >= 40
    for task in load("study.json")["tasks"]:
        outcomes = {case["met"] for case in cases
                    if case["molecule"] == task["molecule"] and case["goal"] == task["goal"]}
        assert outcomes == {True, False}, task["text"]


def test_goal_cases_agree_with_the_python_goals():
    """Each committed case, rechecked by goals.py on the committed coordinates.

    Regenerating the cases is not compared, because the views are built from the geometry and
    can come out mirrored or drop a near-threshold case on another platform.
    """
    data = load("molecules.json")["molecules"]
    molecules = {name: Molecule(name, m["symbols"], np.array(m["positions"]),
                                [tuple(b) for b in m["bonds"]], [tuple(r) for r in m["rings"]])
                 for name, m in data.items()}
    goals = {(t.molecule, json.dumps(export_web_data.goal_json(t.goal), sort_keys=True)): t.goal
             for t in study.TASKS}
    for case in load("goal_cases.json"):
        goal = goals[(case["molecule"], json.dumps(case["goal"], sort_keys=True))]
        view = CameraView(np.array(case["view"]["position"]), np.array(case["view"]["focalPoint"]),
                          case["view"]["viewAngleDeg"])
        assert bool(goal.met(molecules[case["molecule"]], view)) == case["met"], case
