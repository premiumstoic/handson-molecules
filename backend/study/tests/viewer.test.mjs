// Camera math of the 3D view (camera.js). Reference numbers come from the Python app's VTK camera
// (pyvista 0.49 / vtk 9.7, ethanol, 800x600 plotter, ViewController.rotate / zoom).
import test from "node:test";
import assert from "node:assert/strict";
import {
  atomBounds, azimuth, distance, dolly, dot, elevation, homeCamera, homeDistance, norm, normalize,
  orthogonalizeViewUp, rotateCamera, sub,
} from "../camera.js";

const closeVec = (a, b, eps = 1e-9) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < eps, `[${a}] != [${b}]`));

const fp = [-0.04811125993728638, -0.15040701627731323, -0.03100132942199707];
const vtkHome = { position: [5.856896873292191, 5.7546011169521645, 5.874006803807481], focalPoint: fp, viewUp: [0, 0, 1] };

test("home distance fits the bounding sphere like vtkRenderer::ResetCamera", () => {
  const r = 2.647142727603207;
  assert.ok(Math.abs(homeDistance(r, 30) - 10.227774105860904) < 1e-9);
  assert.ok(Math.abs(homeDistance(r, 30) - r / Math.sin(Math.PI / 12)) < 1e-12);
  // Portrait views fit the horizontal angle (VTK, 400x800 window).
  assert.ok(Math.abs(homeDistance(r, 30, 0.5) - 19.935078599824173) < 1e-9);
  assert.equal(homeDistance(r, 30, 2), homeDistance(r, 30));
});

test("home camera looks from (1,1,1) at the box centre with view-up +z", () => {
  const cam = homeCamera(fp, 2.647142727603207, 30);
  closeVec(cam.position, vtkHome.position);
  closeVec(cam.focalPoint, fp);
  assert.deepEqual(cam.viewUp, [0, 0, 1]);
});

test("atomBounds: centre and half diagonal of the spheres' box", () => {
  const { center, radius } = atomBounds([[0, 0, 0], [2, 0, 0]], [0.5, 0.2]);
  closeVec(center, [0.85, 0, 0]);
  assert.ok(Math.abs(radius - 0.5 * Math.hypot(2.7, 1, 1)) < 1e-12);
});

test("azimuth 90 orbits about view-up and keeps the distance", () => {
  const cam = { position: [10, 0, 0], focalPoint: [0, 0, 0], viewUp: [0, 0, 1] };
  const turned = azimuth(cam, 90);
  closeVec(turned.position, [0, 10, 0]);
  assert.ok(Math.abs(distance(turned) - 10) < 1e-12);
  closeVec(turned.viewUp, [0, 0, 1]);
});

test("positive elevation moves the camera up and the view-up stays perpendicular", () => {
  const cam = { position: [10, 0, 0], focalPoint: [0, 0, 0], viewUp: [0, 0, 1] };
  const up = rotateCamera(cam, 0, 30);
  closeVec(up.position, [10 * Math.cos(Math.PI / 6), 0, 5]);
  assert.ok(Math.abs(dot(up.viewUp, normalize(sub(up.position, up.focalPoint)))) < 1e-12);
  assert.ok(Math.abs(norm(up.viewUp) - 1) < 1e-12);
  // Plain Elevation keeps VTK's old view-up until it is orthogonalized.
  assert.deepEqual(elevation(cam, 30).viewUp, [0, 0, 1]);
  closeVec(orthogonalizeViewUp(elevation(cam, 30)).viewUp, up.viewUp);
});

test("rotate matches the Python app's VTK camera step by step", () => {
  let cam = rotateCamera(vtkHome, 30, 20);
  closeVec(cam.position, [1.4602052276789048, 5.478706749400143, 8.374081819885008]);
  closeVec(cam.viewUp, [-0.21269491994982015, -0.7937882477645236, 0.5697903901773593]);
  cam = rotateCamera(cam, -50, 80);
  closeVec(cam.position, [-0.7079384883949652, -7.869566142433848, 6.646316513408233]);
  closeVec(cam.viewUp, [-0.8589882494673748, -0.29098487661158506, -0.421268309822037]);
  cam = dolly(cam, 2);
  closeVec(cam.position, [-0.3780248741661258, -4.009986579355581, 3.3076575919931184]);
  closeVec(rotateCamera(vtkHome, 90, 0).position, [-5.953119393166763, 5.754601116952165, 5.874006803807481]);
  closeVec(rotateCamera(vtkHome, 90, 0).viewUp, [0.40824829046386296, -0.4082482904638631, 0.816496580927726]);
});

test("dolly factor 2 halves the distance, 0.5 doubles it, non-positive is ignored", () => {
  const cam = { position: [0, 0, 8], focalPoint: [0, 0, 0], viewUp: [0, 1, 0] };
  assert.equal(distance(dolly(cam, 2)), 4);
  assert.equal(distance(dolly(cam, 0.5)), 16);
  assert.equal(dolly(cam, 0), cam);
});
