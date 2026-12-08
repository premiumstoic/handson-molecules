// Gesture classification from MediaPipe hand landmarks.
// Landmark indices: https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker
//   0 wrist | thumb 1-4 | index 5-8 | middle 9-12 | ring 13-16 | pinky 17-20

export const GESTURES = {
  FIST: "fist",
  PINCH: "pinch",
  PALM: "palm",
  UNKNOWN: "unknown",
};

// Tunable thresholds (all distances are relative to hand size, so they work at any camera distance).
export const THRESHOLDS = {
  pinchMax: 0.3,          // thumb tip ↔ index tip must be closer than this
  pinchIndexReach: 0.85,  // index tip must still be out from the wrist (separates pinch from a fist)
  extendRatio: 1.1,       // finger tip must be this much farther from wrist than its middle joint
  curlRatio: 1.0,         // finger tip closer to wrist than this × middle joint = curled
  thumbOut: 0.55,         // thumb tip ↔ index knuckle distance for an open thumb
};

const FINGERS = [
  { tip: 8, pip: 6 },   // index
  { tip: 12, pip: 10 }, // middle
  { tip: 16, pip: 14 }, // ring
  { tip: 20, pip: 18 }, // pinky
];

function makeDist(landmarks, aspect) {
  // Landmarks are normalized to image width/height; scale x so distances are in true proportion.
  return (a, b) => {
    const p = landmarks[a], q = landmarks[b];
    const dx = (p.x - q.x) * aspect;
    const dy = p.y - q.y;
    const dz = (p.z - q.z) * aspect;
    return Math.hypot(dx, dy, dz);
  };
}

/**
 * Classify one hand.
 * @param {{x:number,y:number,z:number}[]} landmarks 21 normalized landmarks
 * @param {number} aspect video width / height
 * @returns {{gesture:string, features:object}}
 */
export function classifyHand(landmarks, aspect = 4 / 3, t = THRESHOLDS) {
  const d = makeDist(landmarks, aspect);
  const size = d(0, 9) || 1e-6; // wrist → middle knuckle

  let extended = 0;
  let curled = 0;
  for (const f of FINGERS) {
    const tipDist = d(0, f.tip);
    const pipDist = d(0, f.pip);
    if (tipDist > pipDist * t.extendRatio) extended++;
    else if (tipDist < pipDist * t.curlRatio) curled++;
  }

  const pinchDist = d(4, 8) / size;
  const indexReach = d(0, 8) / size;
  const thumbOpen = d(4, 5) / size > t.thumbOut;

  const features = { extended, curled, pinchDist, indexReach, thumbOpen };

  let gesture = GESTURES.UNKNOWN;
  if (pinchDist < t.pinchMax && indexReach > t.pinchIndexReach) {
    gesture = GESTURES.PINCH;
  } else if (extended === 4 && thumbOpen) {
    gesture = GESTURES.PALM;
  } else if (curled >= 4 || (curled >= 3 && extended === 0)) {
    gesture = GESTURES.FIST;
  }
  return { gesture, features };
}

// Wrist and the four knuckles: they do not move when the fingers curl or spread.
const PALM_POINTS = [0, 5, 9, 13, 17];

/**
 * Hand position for movement-based actions: mean (x, y) of the wrist and knuckles.
 * Steadier than the wrist alone, and changing shape does not count as moving the hand.
 * @returns {{x:number,y:number}|null}
 */
export function palmCenter(landmarks) {
  if (!landmarks) return null;
  let x = 0, y = 0;
  for (const i of PALM_POINTS) { x += landmarks[i].x; y += landmarks[i].y; }
  return { x: x / PALM_POINTS.length, y: y / PALM_POINTS.length };
}

/**
 * Turns per-frame shapes into a stable gesture (port of handson/gestures.py GestureFilter).
 * - A shape becomes the gesture once it wins `minVotes` of the last `window` frames (no flicker).
 * - Pinch is latched: a loosening pinch (seen as "unknown") stays a pinch until the hand opens,
 *   makes a fist or disappears, so zooming does not cut out while the hand moves.
 * - Letting go is fast: `releaseFrames` frames in a row that disagree drop it to "unknown" at once.
 * - No hand clears everything, so nothing moves without a hand.
 * Options match data/study.json "filter"; `thresholds` matches its "thresholds".
 */
export class GestureFilter {
  constructor({ window = 7, minVotes = 5, releaseFrames = 2, thresholds = THRESHOLDS } = {}) {
    this.window = window;
    this.minVotes = minVotes;
    this.releaseFrames = releaseFrames;
    this.thresholds = { ...THRESHOLDS, ...thresholds };
    this.reset();
  }

  /**
   * @param {{x:number,y:number,z:number}[]|null} landmarks one hand, or null when no hand is seen
   * @param {number} aspect video width / height
   * @returns {string} stable gesture id
   */
  update(landmarks, aspect = 4 / 3) {
    if (!landmarks) {
      this.reset();
      return this.stable;
    }
    let shape = classifyHand(landmarks, aspect, this.thresholds).gesture;
    this.raw = shape;
    if (shape === GESTURES.PINCH) this.pinchLatched = true;
    else if (shape === GESTURES.PALM || shape === GESTURES.FIST) this.pinchLatched = false;
    else if (this.pinchLatched) shape = GESTURES.PINCH;

    this.history.push(shape);
    if (this.history.length > this.window) this.history.shift();

    const recent = this.history.slice(-this.releaseFrames);
    if (this.stable !== GESTURES.UNKNOWN && recent.length === this.releaseFrames
        && recent.every((s) => s !== this.stable)) {
      // Release, and keep only the frames that disagreed, so the old gesture cannot win
      // the vote again and the new one still needs `minVotes`.
      this.stable = GESTURES.UNKNOWN;
      this.history = recent;
      return this.stable;
    }
    // Most common shape; ties go to the one seen first, like Python's Counter.most_common.
    const counts = new Map();
    for (const s of this.history) counts.set(s, (counts.get(s) || 0) + 1);
    let winner = null, votes = 0;
    for (const [s, c] of counts) if (c > votes) { winner = s; votes = c; }
    if (votes >= this.minVotes) this.stable = winner;
    return this.stable;
  }

  reset() {
    this.history = [];
    this.stable = GESTURES.UNKNOWN;
    this.pinchLatched = false;
    this.raw = GESTURES.UNKNOWN; // last per-frame shape before filtering, for display
  }
}
