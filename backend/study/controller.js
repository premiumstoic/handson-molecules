import { GESTURES, palmCenter } from "./gestures.js";

// Maps the filtered gesture and hand movement to camera commands, with the same rules as
// handson/controller.py ViewController.update. It returns commands instead of moving a camera,
// so the viewer (or a test) applies them.
//   fist  + move -> {type:"rotate", azimuthDeg, elevationDeg}
//   pinch + move -> {type:"zoom", factor}   (hand up zooms in)
//   palm held    -> holdProgress 0..1, then one {type:"reset"} per hold
// Options match data/study.json "controller".
export class GestureController {
  constructor({ rotateDegPerUnit = 300, zoomPerUnit = 3.0, moveDeadzone = 0.002, resetHoldS = 1.0 } = {}) {
    this.rotateDegPerUnit = rotateDegPerUnit; // hand across the whole image turns 300 degrees
    this.zoomPerUnit = zoomPerUnit;           // hand up half the image zooms by e^1.5
    this.moveDeadzone = moveDeadzone;         // smaller palm movement (image units) is jitter
    this.resetHoldS = resetHoldS;             // open palm held this long resets the view
    this.reset();
  }

  /**
   * Called every frame. Movement is measured from the previous applied position of the same
   * gesture, so starting a gesture never makes the molecule jump; any other shape, or no hand,
   * releases the clutch and nothing moves.
   * @param {string} gesture filtered gesture id
   * @param {{x:number,y:number}[]|null} landmarks the hand, or null when no hand is seen
   * @param {number} now time in seconds (e.g. performance.now() / 1000)
   * @returns {{action:string, command:object|null, holdProgress:number}}
   */
  update(gesture, landmarks, now) {
    const hand = landmarks && landmarks.length >= 21 ? landmarks : null;
    if (gesture !== this.gesture || !hand) {
      this.reset();
      this.gesture = hand ? gesture : GESTURES.UNKNOWN;
    }
    if (this.gesture === GESTURES.FIST) return this.#rotateWith(palmCenter(hand));
    if (this.gesture === GESTURES.PINCH) return this.#zoomWith(palmCenter(hand));
    if (this.gesture === GESTURES.PALM) return this.#resetAfterHold(now);
    return this.#result("idle");
  }

  /** Release the clutch: forget the reference position and any palm hold. */
  reset() {
    this.gesture = GESTURES.UNKNOWN;
    this.lastPosition = null;
    this.openSince = null;
    this.resetDone = false;
    this.holdProgress = 0;
  }

  #result(action, command = null) {
    return { action, command, holdProgress: this.holdProgress };
  }

  #rotateWith(position) {
    const move = this.#movement(position);
    // Hand right = turn right, hand up = turn up (image y grows downward), like the arrow keys.
    const command = move && {
      type: "rotate",
      azimuthDeg: move.dx * this.rotateDegPerUnit,
      elevationDeg: -move.dy * this.rotateDegPerUnit,
    };
    return this.#result("rotate", command);
  }

  #zoomWith(position) {
    // Like holding a slider: hand up zooms in, hand down zooms out.
    const move = this.#movement(position);
    return this.#result("zoom", move && { type: "zoom", factor: Math.exp(-move.dy * this.zoomPerUnit) });
  }

  /** Movement since the last applied one, or null for the first frame or jitter. */
  #movement(position) {
    if (!this.lastPosition) {
      this.lastPosition = position;
      return null;
    }
    const dx = position.x - this.lastPosition.x, dy = position.y - this.lastPosition.y;
    if (Math.hypot(dx, dy) < this.moveDeadzone) return null; // keep the old reference so slow drifts add up
    this.lastPosition = position;
    return { dx, dy };
  }

  #resetAfterHold(now) {
    if (this.resetDone) return this.#result("idle");
    if (this.openSince === null) this.openSince = now;
    this.holdProgress = Math.min((now - this.openSince) / this.resetHoldS, 1);
    if (this.holdProgress < 1) return this.#result("hold to reset");
    this.resetDone = true; // wait until the hand changes shape before resetting again
    this.holdProgress = 0;
    return this.#result("reset", { type: "reset" });
  }
}
