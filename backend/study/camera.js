// Camera math for the 3D view, written to behave like the VTK camera that PyVista uses in the
// Python app (handson/controller.py), so the same hand movement gives the same view and the task
// goals (checked from position / focal point / view angle) agree between the two apps.
// Plain arrays only and no three.js, so it runs in node tests.
//
// A camera here is {position:[x,y,z], focalPoint:[x,y,z], viewUp:[x,y,z]}; functions return new objects.

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => scale(a, 1 / (norm(a) || 1));

const DEG = Math.PI / 180;

/** Rotate vector v by angleDeg about axis (right-handed, like vtkTransform.RotateWXYZ). */
export function rotateAbout(v, axis, angleDeg) {
  const k = normalize(axis);
  const c = Math.cos(angleDeg * DEG), s = Math.sin(angleDeg * DEG);
  // Rodrigues' formula.
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}

/** Camera "right" vector as VTK's view transform has it (row 0): cross(viewUp, viewPlaneNormal). */
function sideways(position, focalPoint, viewUp) {
  return normalize(cross(viewUp, normalize(sub(position, focalPoint))));
}

/** vtkCamera::Azimuth: orbit the position about the view-up through the focal point. */
export function azimuth(cam, angleDeg) {
  const offset = rotateAbout(sub(cam.position, cam.focalPoint), cam.viewUp, angleDeg);
  return { ...cam, position: add(cam.focalPoint, offset) };
}

/**
 * vtkCamera::Elevation: orbit about the camera's -right axis. VTK computes the new view transform
 * with the view-up rotated too, but then puts the old view-up back; `transformUp` keeps the rotated
 * one, because OrthogonalizeViewUp reads it back from that view transform.
 */
export function elevation(cam, angleDeg) {
  const axis = scale(sideways(cam.position, cam.focalPoint, cam.viewUp), -1);
  const offset = rotateAbout(sub(cam.position, cam.focalPoint), axis, angleDeg);
  return {
    ...cam,
    position: add(cam.focalPoint, offset),
    transformUp: rotateAbout(cam.viewUp, axis, angleDeg),
  };
}

/** vtkCamera::OrthogonalizeViewUp: view-up becomes row 1 of the view transform (perpendicular to the view). */
export function orthogonalizeViewUp(cam) {
  const up = cam.transformUp ?? cam.viewUp;
  const normal = normalize(sub(cam.position, cam.focalPoint));
  const side = normalize(cross(up, normal));
  const { transformUp, ...rest } = cam;
  return { ...rest, viewUp: cross(normal, side) };
}

/** What handson/controller.py rotate() does: Azimuth, Elevation, OrthogonalizeViewUp. */
export function rotateCamera(cam, azimuthDeg, elevationDeg) {
  return orthogonalizeViewUp(elevation(azimuth(cam, azimuthDeg), elevationDeg));
}

/** vtkCamera::Dolly: factor > 1 moves toward the focal point (distance / factor), < 1 away. */
export function dolly(cam, factor) {
  if (!(factor > 0)) return cam; // VTK ignores non-positive factors
  const offset = scale(sub(cam.position, cam.focalPoint), 1 / factor);
  return { ...cam, position: add(cam.focalPoint, offset) };
}

export function distance(cam) {
  return norm(sub(cam.position, cam.focalPoint));
}

/**
 * Camera distance that fits a sphere of `radius`, as vtkRenderer::ResetCamera computes it:
 * radius / sin(angle / 2), where in a portrait view (aspect < 1) the angle is narrowed to the
 * horizontal field of view so the molecule still fits sideways.
 */
export function homeDistance(radius, viewAngleDeg, aspect = 1) {
  let angle = viewAngleDeg * DEG;
  if (aspect < 1) angle = 2 * Math.atan(Math.tan(angle / 2) * aspect);
  return radius / Math.sin(angle / 2);
}

/**
 * Bounding box of the drawn atoms (spheres included), as VTK sees the actors.
 * Returns its centre (ResetCamera's focal point) and half its diagonal (the radius it fits).
 */
export function atomBounds(positions, radii) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  positions.forEach((p, i) => {
    const r = radii[i] ?? 0;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k] - r);
      hi[k] = Math.max(hi[k], p[k] + r);
    }
  });
  if (!positions.length) return { center: [0, 0, 0], radius: 1 };
  return { center: scale(add(lo, hi), 0.5), radius: 0.5 * norm(sub(hi, lo)) || 1 };
}

/**
 * PyVista's start view after reset_camera(): looking from direction (1, 1, 1) at the box centre,
 * view-up +z (left as given, not orthogonalized, like PyVista's default camera_position).
 */
export function homeCamera(center, radius, viewAngleDeg, aspect = 1) {
  const d = homeDistance(radius, viewAngleDeg, aspect);
  return {
    position: add(center, scale(normalize([1, 1, 1]), d)),
    focalPoint: [...center],
    viewUp: [0, 0, 1],
  };
}
