// Study task goals, checked from the 3D view so a task ends only when it is really done.
// Port of handson/goals.py. Pure math (no DOM, no THREE) so node tests can check it, and
// tests/goals.test.mjs compares every result with the Python goals (data/goal_cases.json).
//
// molecule: an entry of data/molecules.json {symbols, positions, bonds, rings}, centred on the origin.
// view: {position, focalPoint, viewAngleDeg} (vertical field of view in degrees).

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.sqrt(dot(a, a));
const DEG = Math.PI / 180;

/** Unit vector from the focal point to the camera. */
export function towardViewer(view) {
  const d = sub(view.position, view.focalPoint);
  const n = norm(d);
  return [d[0] / n, d[1] / n, d[2] / n];
}

/** Height of the visible area at the depth of `point`. */
export function viewHeightAt(view, point) {
  const depth = Math.abs(dot(sub(view.position, point), towardViewer(view)));
  return 2 * depth * Math.tan((view.viewAngleDeg * DEG) / 2);
}

/** Angle between two vectors in degrees (clamped like np.clip, so rounding never gives NaN). */
export function angleDeg(a, b) {
  const cos = dot(a, b) / (norm(a) * norm(b));
  return Math.acos(Math.min(1, Math.max(-1, cos))) / DEG;
}

function mean(points) {
  const m = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) m[k] += p[k] / points.length;
  return m;
}

/** Positions of the first ring with `size` atoms (Python's _ring). */
export function ringPoints(molecule, size) {
  const ring = molecule.rings.find((r) => r.length === size);
  if (!ring) throw new Error(`no ${size}-membered ring in this molecule`);
  return ring.map((i) => molecule.positions[i]);
}

/**
 * Eigen-decomposition of a symmetric 3x3 matrix by cyclic Jacobi rotations.
 * Returns {values, vectors} with vectors[k] the unit eigenvector for values[k].
 */
export function symmetricEigen3(matrix) {
  const a = matrix.map((row) => row.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; // columns become the eigenvectors
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
    if (off < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      // Rotation angle that zeroes a[p][q] (Numerical Recipes form, stable for small angles).
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) { // A <- A J
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) { // A <- J^T A
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) { // V <- V J
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return {
    values: [a[0][0], a[1][1], a[2][2]],
    vectors: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]]),
  };
}

/**
 * Normal of the best-fit plane through `points`. Python takes the last right-singular vector of
 * (points - mean); that is the covariance eigenvector with the smallest eigenvalue. Sign is arbitrary.
 */
export function planeNormal(points) {
  const m = mean(points);
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of points) {
    const d = sub(p, m);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += d[i] * d[j];
  }
  const { values, vectors } = symmetricEigen3(cov);
  let k = 0;
  for (let i = 1; i < 3; i++) if (values[i] < values[k]) k = i;
  return vectors[k];
}

/** An atom of `element` (with exactly `hydrogens` H neighbours, if given) points at the viewer. */
export class FaceAtom {
  constructor(element, hydrogens = null, maxAngleDeg = 20) {
    Object.assign(this, { element, hydrogens, maxAngleDeg });
  }

  candidates(molecule) {
    const { symbols, bonds } = molecule;
    const hCount = new Array(symbols.length).fill(0);
    for (const [a, b] of bonds) {
      if (symbols[b] === "H") hCount[a] += 1;
      if (symbols[a] === "H") hCount[b] += 1;
    }
    const out = [];
    symbols.forEach((s, i) => {
      if (s === this.element && (this.hydrogens === null || hCount[i] === this.hydrogens)) out.push(i);
    });
    return out;
  }

  met(molecule, view) {
    const toward = towardViewer(view);
    return this.candidates(molecule).some((i) => angleDeg(molecule.positions[i], toward) <= this.maxAngleDeg);
  }
}

/** The ring's plane points at the viewer, so the ring looks like a flat line. */
export class RingEdgeOn {
  constructor(size = 6, maxTiltDeg = 15) {
    Object.assign(this, { size, maxTiltDeg });
  }

  met(molecule, view) {
    const normal = planeNormal(ringPoints(molecule, this.size));
    return Math.abs(dot(normal, towardViewer(view))) <= Math.sin(this.maxTiltDeg * DEG);
  }
}

/** The ring is zoomed in to at least `minFraction` of the view height. */
export class RingFillsView {
  constructor(size = 6, minFraction = 0.5) {
    Object.assign(this, { size, minFraction });
  }

  met(molecule, view) {
    const ring = ringPoints(molecule, this.size);
    let diameter = 0;
    for (const a of ring) for (const b of ring) diameter = Math.max(diameter, norm(sub(a, b)));
    return diameter / viewHeightAt(view, mean(ring)) >= this.minFraction;
  }
}

/** Zoomed out until the whole molecule is at most `maxFraction` of the view height. */
export class MoleculeSmall {
  constructor(maxFraction = 0.25) {
    this.maxFraction = maxFraction;
  }

  met(molecule, view) {
    const diameter = 2 * Math.max(...molecule.positions.map(norm));
    return diameter / viewHeightAt(view, [0, 0, 0]) <= this.maxFraction;
  }
}

/** Build a goal from its study.json form, e.g. {type: "FaceAtom", element: "O", hydrogens: null, maxAngleDeg: 20}. */
export function makeGoal(json) {
  switch (json.type) {
    case "FaceAtom":
      return new FaceAtom(json.element, json.hydrogens ?? null, json.maxAngleDeg ?? 20);
    case "RingEdgeOn":
      return new RingEdgeOn(json.size ?? 6, json.maxTiltDeg ?? 15);
    case "RingFillsView":
      return new RingFillsView(json.size ?? 6, json.minFraction ?? 0.5);
    case "MoleculeSmall":
      return new MoleculeSmall(json.maxFraction ?? 0.25);
    default:
      throw new Error(`Unknown goal type '${json.type}'`);
  }
}
