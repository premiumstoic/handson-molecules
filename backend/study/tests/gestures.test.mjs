import test from "node:test";
import assert from "node:assert/strict";
import { classifyHand, palmCenter, GestureFilter, GESTURES, THRESHOLDS } from "../gestures.js";

// Builds a synthetic upright hand (y grows downward, like image coordinates).
// Each finger is given as the positions of [mcp, pip, dip, tip] relative to the wrist.
function hand({ thumb, index, middle, ring, pinky }, at = [0.5, 0.8]) {
  const pts = [{ x: at[0], y: at[1], z: 0 }];
  const add = (arr) => arr.forEach(([x, y]) => pts.push({ x: at[0] + x, y: at[1] + y, z: 0 }));
  add(thumb); add(index); add(middle); add(ring); add(pinky);
  return pts;
}

const extended = (x) => [[x, -0.2], [x, -0.28], [x, -0.33], [x, -0.38]];
const curled = (x) => [[x, -0.2], [x, -0.26], [x, -0.2], [x, -0.15]];
const thumbOut = [[-0.06, -0.06], [-0.12, -0.1], [-0.17, -0.13], [-0.22, -0.15]];
const thumbTucked = [[-0.05, -0.06], [-0.07, -0.12], [-0.04, -0.16], [0.0, -0.18]];

const palm = hand({ thumb: thumbOut, index: extended(-0.06), middle: extended(0), ring: extended(0.05), pinky: extended(0.1) });
const fist = hand({ thumb: thumbTucked, index: curled(-0.06), middle: curled(0), ring: curled(0.05), pinky: curled(0.1) });
// Pinch: index bent forward so its tip meets the thumb tip; other fingers curled.
const pinch = hand({
  thumb: [[-0.06, -0.06], [-0.11, -0.12], [-0.13, -0.18], [-0.12, -0.23]],
  index: [[-0.06, -0.2], [-0.08, -0.27], [-0.11, -0.27], [-0.12, -0.245]],
  middle: curled(0), ring: curled(0.05), pinky: curled(0.1),
});
// Loosened pinch: thumb pulled away, index and pinky half bent; the per-frame rule calls it unknown.
const loosePinch = hand({
  thumb: [[-0.06, -0.06], [-0.12, -0.12], [-0.17, -0.17], [-0.2, -0.2]],
  index: [[-0.06, -0.2], [-0.08, -0.27], [-0.08, -0.285], [-0.08, -0.295]],
  middle: curled(0), ring: curled(0.05),
  pinky: [[0.1, -0.2], [0.1, -0.26], [0.1, -0.27], [0.1, -0.28]],
});

const aspect = 1; // synthetic coords are already square

test("classifyHand recognises palm, fist and pinch", () => {
  assert.equal(classifyHand(palm, aspect).gesture, GESTURES.PALM);
  assert.equal(classifyHand(fist, aspect).gesture, GESTURES.FIST);
  assert.equal(classifyHand(pinch, aspect).gesture, GESTURES.PINCH);
  assert.equal(classifyHand(loosePinch, aspect).gesture, GESTURES.UNKNOWN);
});

test("classifyHand uses injected thresholds", () => {
  assert.equal(classifyHand(pinch, aspect, { ...THRESHOLDS, pinchMax: 0.01 }).gesture, GESTURES.FIST);
});

test("palmCenter is the mean of the wrist and knuckles", () => {
  const c = palmCenter(palm);
  const ids = [0, 5, 9, 13, 17];
  assert.ok(Math.abs(c.x - ids.reduce((s, i) => s + palm[i].x, 0) / 5) < 1e-12);
  assert.ok(Math.abs(c.y - ids.reduce((s, i) => s + palm[i].y, 0) / 5) < 1e-12);
  assert.equal(palmCenter(null), null);
});

const feed = (f, frames) => frames.map((h) => f.update(h, aspect)).at(-1);
const times = (h, n) => Array(n).fill(h);

test("filter needs 5 of 7 votes before a gesture shows", () => {
  const f = new GestureFilter();
  assert.equal(feed(f, times(fist, 4)), GESTURES.UNKNOWN);
  assert.equal(f.update(fist, aspect), GESTURES.FIST);
});

test("filter ignores a single stray frame", () => {
  const f = new GestureFilter();
  feed(f, times(palm, 5));
  assert.equal(f.update(fist, aspect), GESTURES.PALM);
  assert.equal(f.update(palm, aspect), GESTURES.PALM);
});

test("filter releases after 2 disagreeing frames and the new shape still needs its votes", () => {
  const f = new GestureFilter();
  feed(f, times(palm, 7));
  assert.equal(f.update(fist, aspect), GESTURES.PALM);
  assert.equal(f.update(fist, aspect), GESTURES.UNKNOWN, "fast release");
  assert.deepEqual(f.history, [GESTURES.FIST, GESTURES.FIST]);
  assert.equal(feed(f, times(fist, 2)), GESTURES.UNKNOWN);
  assert.equal(f.update(fist, aspect), GESTURES.FIST, "5 fist votes");
});

test("pinch is latched while it loosens and released by a fist", () => {
  const f = new GestureFilter();
  assert.equal(feed(f, times(pinch, 5)), GESTURES.PINCH);
  assert.equal(feed(f, times(loosePinch, 10)), GESTURES.PINCH, "latched");
  assert.equal(f.raw, GESTURES.UNKNOWN);
  assert.equal(feed(f, times(fist, 2)), GESTURES.UNKNOWN);
  assert.equal(f.pinchLatched, false);
  assert.equal(feed(f, times(loosePinch, 7)), GESTURES.UNKNOWN, "latch is gone");
});

test("no hand resets the filter at once", () => {
  const f = new GestureFilter();
  feed(f, times(pinch, 7));
  assert.equal(f.update(null, aspect), GESTURES.UNKNOWN);
  assert.equal(f.pinchLatched, false);
  assert.deepEqual(f.history, []);
  assert.equal(feed(f, times(loosePinch, 7)), GESTURES.UNKNOWN);
});

test("filter options are injectable", () => {
  const f = new GestureFilter({ window: 3, minVotes: 2, releaseFrames: 1 });
  assert.equal(f.update(fist, aspect), GESTURES.UNKNOWN);
  assert.equal(f.update(fist, aspect), GESTURES.FIST);
  assert.equal(f.update(palm, aspect), GESTURES.UNKNOWN);
});
