import test from "node:test";
import assert from "node:assert/strict";
import { GestureController } from "../controller.js";
import { GESTURES } from "../gestures.js";

// Hand with every landmark at (x, y): the palm centre is then (x, y).
const handAt = (x, y) => Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("first frame of a gesture never moves", () => {
  const c = new GestureController();
  assert.deepEqual(c.update(GESTURES.FIST, handAt(0.5, 0.5), 0), { action: "rotate", command: null, holdProgress: 0 });
});

test("fist: hand right turns right, hand up turns up", () => {
  const c = new GestureController();
  c.update(GESTURES.FIST, handAt(0.5, 0.5), 0);
  const { action, command } = c.update(GESTURES.FIST, handAt(0.6, 0.45), 0.1);
  assert.equal(action, "rotate");
  assert.equal(command.type, "rotate");
  close(command.azimuthDeg, 30);   // 0.1 * 300
  close(command.elevationDeg, 15); // image y went down by 0.05 -> +15 degrees
});

test("pinch: hand up zooms in by exp(-dy * 3)", () => {
  const c = new GestureController();
  c.update(GESTURES.PINCH, handAt(0.5, 0.5), 0);
  const { action, command } = c.update(GESTURES.PINCH, handAt(0.5, 0.4), 0.1);
  assert.equal(action, "zoom");
  close(command.factor, Math.exp(0.3));
  assert.ok(command.factor > 1);
  close(c.update(GESTURES.PINCH, handAt(0.5, 0.5), 0.2).command.factor, Math.exp(-0.3));
});

test("sensitivities are injectable", () => {
  const c = new GestureController({ rotateDegPerUnit: 100, zoomPerUnit: 1 });
  c.update(GESTURES.FIST, handAt(0.5, 0.5), 0);
  close(c.update(GESTURES.FIST, handAt(0.6, 0.5), 0).command.azimuthDeg, 10);
});

test("movement under the deadzone keeps the old reference so slow drifts add up", () => {
  const c = new GestureController();
  c.update(GESTURES.FIST, handAt(0.5, 0.5), 0);
  assert.equal(c.update(GESTURES.FIST, handAt(0.501, 0.5), 0.1).command, null);
  const { command } = c.update(GESTURES.FIST, handAt(0.5025, 0.5), 0.2);
  close(command.azimuthDeg, 0.0025 * 300, 1e-6); // measured from 0.5, not 0.501
  assert.equal(c.update(GESTURES.FIST, handAt(0.5035, 0.5), 0.3).command, null);
});

test("palm held: progress, then one reset per hold", () => {
  const c = new GestureController();
  const h = handAt(0.5, 0.5);
  assert.deepEqual(c.update(GESTURES.PALM, h, 10), { action: "hold to reset", command: null, holdProgress: 0 });
  const half = c.update(GESTURES.PALM, h, 10.5);
  assert.equal(half.action, "hold to reset");
  close(half.holdProgress, 0.5);
  assert.deepEqual(c.update(GESTURES.PALM, h, 11.1), { action: "reset", command: { type: "reset" }, holdProgress: 0 });
  assert.deepEqual(c.update(GESTURES.PALM, h, 12.5), { action: "idle", command: null, holdProgress: 0 });
  // A new hold after the hand changes shape resets again.
  c.update(GESTURES.UNKNOWN, h, 13);
  c.update(GESTURES.PALM, h, 13);
  assert.equal(c.update(GESTURES.PALM, h, 14).action, "reset");
});

test("custom hold time", () => {
  const c = new GestureController({ resetHoldS: 2 });
  c.update(GESTURES.PALM, handAt(0.5, 0.5), 0);
  close(c.update(GESTURES.PALM, handAt(0.5, 0.5), 1).holdProgress, 0.5);
});

test("losing the hand releases the clutch", () => {
  const c = new GestureController();
  c.update(GESTURES.FIST, handAt(0.5, 0.5), 0);
  assert.deepEqual(c.update(GESTURES.FIST, null, 0.1), { action: "idle", command: null, holdProgress: 0 });
  // When the hand comes back somewhere else, that is the new reference: no jump.
  assert.equal(c.update(GESTURES.FIST, handAt(0.9, 0.9), 0.2).command, null);
});

test("switching gesture releases the clutch and the palm hold", () => {
  const c = new GestureController();
  c.update(GESTURES.FIST, handAt(0.5, 0.5), 0);
  assert.equal(c.update(GESTURES.PINCH, handAt(0.6, 0.6), 0.1).command, null);
  c.update(GESTURES.PALM, handAt(0.6, 0.6), 1);
  c.update(GESTURES.UNKNOWN, handAt(0.6, 0.6), 1.5);
  const r = c.update(GESTURES.PALM, handAt(0.6, 0.6), 1.9);
  assert.equal(r.action, "hold to reset");
  assert.equal(r.holdProgress, 0);
});

test("unknown shape is idle", () => {
  const c = new GestureController();
  assert.equal(c.update(GESTURES.UNKNOWN, handAt(0.5, 0.5), 0).action, "idle");
});
