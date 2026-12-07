// Goal checks (port of handson/goals.py). Run with: node --test tests/goals.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  angleDeg, makeGoal, planeNormal, symmetricEigen3, towardViewer, viewHeightAt,
} from "../goals.js";

const DATA = new URL("../data/", import.meta.url);

// Regular hexagon of radius 1.4 in the plane through the origin with normal `axis` (x, y or z).
function hexagonMolecule(axis = "z") {
  const positions = [];
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3;
    const [u, v] = [1.4 * Math.cos(a), 1.4 * Math.sin(a)];
    positions.push(axis === "z" ? [u, v, 0] : axis === "x" ? [0, u, v] : [v, 0, u]);
  }
  return {
    symbols: Array(6).fill("C"), positions,
    bonds: [0, 1, 2, 3, 4, 5].map((i) => [i, (i + 1) % 6, 1]), rings: [[0, 1, 2, 3, 4, 5]],
  };
}

// C at the origin, O on +x, an NH2 on -x and a bare N on +y.
const amide = {
  symbols: ["C", "O", "N", "H", "H", "N"],
  positions: [[0, 0, 0], [1.2, 0, 0], [-1.3, 0, 0], [-1.8, 0.9, 0], [-1.8, -0.9, 0], [0, 1.3, 0]],
  bonds: [[0, 1, 2], [0, 2, 1], [2, 3, 1], [4, 2, 1], [0, 5, 1]],
  rings: [],
};

const look = (dir, dist = 10, viewAngleDeg = 30) => ({
  position: dir.map((x) => x * dist), focalPoint: [0, 0, 0], viewAngleDeg,
});

test("view helpers", () => {
  const view = { position: [0, 0, 10], focalPoint: [0, 0, 2], viewAngleDeg: 90 };
  assert.deepEqual(towardViewer(view), [0, 0, 1]);
  assert.ok(Math.abs(viewHeightAt(view, [5, 5, 0]) - 20) < 1e-9);  // depth 10, tan(45°) = 1
  assert.ok(Math.abs(angleDeg([1, 0, 0], [0, 2, 0]) - 90) < 1e-9);
  assert.equal(angleDeg([1, 1, 1], [2, 2, 2]), 0);                   // clamped, no NaN
});

test("jacobi eigen-solver diagonalises a symmetric matrix", () => {
  const m = [[4, 1, -2], [1, 3, 0.5], [-2, 0.5, 1]];
  const { values, vectors } = symmetricEigen3(m);
  values.forEach((lambda, k) => {
    const v = vectors[k];
    const mv = m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
    mv.forEach((x, i) => assert.ok(Math.abs(x - lambda * v[i]) < 1e-9));
  });
  assert.ok(Math.abs(values.reduce((a, b) => a + b) - 8) < 1e-9);    // trace kept
});

test("plane normal of a flat ring", () => {
  for (const [axis, i] of [["x", 0], ["y", 1], ["z", 2]]) {
    const n = planeNormal(hexagonMolecule(axis).positions);
    assert.ok(Math.abs(Math.abs(n[i]) - 1) < 1e-9, axis);
  }
});

test("FaceAtom: an O on +x faces a viewer on +x only", () => {
  const goal = makeGoal({ type: "FaceAtom", element: "O", hydrogens: null, maxAngleDeg: 20 });
  assert.ok(goal.met(amide, look([1, 0, 0])));
  assert.ok(goal.met(amide, look([Math.cos(0.3), Math.sin(0.3), 0])));   // 17° off
  assert.ok(!goal.met(amide, look([Math.cos(0.4), Math.sin(0.4), 0])));  // 23° off
  assert.ok(!goal.met(amide, look([0, 0, 1])));
});

test("FaceAtom: the hydrogens filter counts H neighbours from bonds", () => {
  const nh2 = makeGoal({ type: "FaceAtom", element: "N", hydrogens: 2, maxAngleDeg: 20 });
  assert.deepEqual(nh2.candidates(amide), [2]);
  assert.ok(nh2.met(amide, look([-1, 0, 0])));
  assert.ok(!nh2.met(amide, look([0, 1, 0])));      // the bare N is there, but has no H
  const anyN = makeGoal({ type: "FaceAtom", element: "N", hydrogens: null, maxAngleDeg: 20 });
  assert.ok(anyN.met(amide, look([0, 1, 0])));
});

test("RingEdgeOn: edge-on from the side, not from above", () => {
  const ring = hexagonMolecule("z");
  const goal = makeGoal({ type: "RingEdgeOn", size: 6, maxTiltDeg: 15 });
  assert.ok(goal.met(ring, look([1, 0, 0])));
  assert.ok(goal.met(ring, look([Math.cos(0.2), 0, Math.sin(0.2)])));    // tilted 11°
  assert.ok(!goal.met(ring, look([Math.cos(0.3), 0, Math.sin(0.3)])));   // tilted 17°
  assert.ok(!goal.met(ring, look([0, 0, -1])));
  assert.throws(() => makeGoal({ type: "RingEdgeOn", size: 5, maxTiltDeg: 15 }).met(ring, look([1, 0, 0])));
});

test("RingFillsView: diameter against the view height at the ring", () => {
  const ring = hexagonMolecule("z");                 // diameter 2.8
  const goal = makeGoal({ type: "RingFillsView", size: 6, minFraction: 0.5 });
  const heightAt = (d) => 2 * d * Math.tan((30 * Math.PI) / 360);
  assert.ok(goal.met(ring, look([0, 0, 1], 5)));     // 2.8 / 2.68 > 0.5
  assert.ok(!goal.met(ring, look([0, 0, 1], 20)));   // 2.8 / 10.7 < 0.5
  assert.ok(2.8 / heightAt(5) >= 0.5 && 2.8 / heightAt(20) < 0.5);
});

test("MoleculeSmall: zoomed far out", () => {
  const goal = makeGoal({ type: "MoleculeSmall", maxFraction: 0.25 });
  assert.ok(!goal.met(amide, look([0, 0, 1], 10)));  // 4.2 / 5.36 view
  assert.ok(goal.met(amide, look([0, 0, 1], 40)));   // 4.2 / 21.4 view
});

test("unknown goal type is refused", () => {
  assert.throws(() => makeGoal({ type: "Spin" }), /Unknown goal type/);
});

test("parity with the Python goals (data/goal_cases.json)", (t) => {
  const casesUrl = new URL("goal_cases.json", DATA);
  const moleculesUrl = new URL("molecules.json", DATA);
  if (!existsSync(casesUrl) || !existsSync(moleculesUrl)) {
    t.skip("goal_cases.json not generated yet: run python scripts/export_web_data.py");
    return;
  }
  const cases = JSON.parse(readFileSync(casesUrl, "utf8"));
  const { molecules } = JSON.parse(readFileSync(moleculesUrl, "utf8"));
  assert.ok(cases.length > 0);
  const wrong = cases.filter((c) => makeGoal(c.goal).met(molecules[c.molecule], c.view) !== c.met);
  assert.deepEqual(wrong, [], `${wrong.length} of ${cases.length} cases differ from Python`);
});
