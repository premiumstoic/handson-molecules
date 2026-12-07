"""The browser client's data (backend/study/data) must match what the Python app would export now."""

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "backend" / "study" / "data"
ASSETS = ROOT / "backend" / "study" / "assets"
FILES = ("molecules.json", "study.json", "goal_cases.json")
GOAL_TYPES = {"FaceAtom", "RingEdgeOn", "RingFillsView", "MoleculeSmall"}

_spec = importlib.util.spec_from_file_location("export_web_data", ROOT / "scripts" / "export_web_data.py")
export_web_data = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(export_web_data)


def load(name: str):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


def test_committed_data_is_up_to_date(tmp_path):
    export_web_data.export(tmp_path / "data")
    for name in FILES:
        assert (tmp_path / "data" / name).read_bytes() == (DATA / name).read_bytes(), \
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
