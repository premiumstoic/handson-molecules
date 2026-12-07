import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js";
import { atomBounds, distance, dolly, homeCamera, rotateCamera } from "./camera.js";

// Ball-and-stick viewer for the molecules exported from the Python app (data/molecules.json).
// The camera is kept as plain arrays and moved with camera.js, which reproduces the VTK camera
// of the Python app, so cameraView() can be checked against the same task goals.

export { atomBounds, dolly, homeCamera, homeDistance, rotateCamera } from "./camera.js";

const SPHERE_SEGMENTS = 24;
const CYLINDER_SEGMENTS = 12;
const UP = new THREE.Vector3(0, 1, 0);

/**
 * @param {HTMLElement} container element the canvas fills (it follows the element's size)
 * @param {object} moleculesData parsed data/molecules.json
 * @param {{viewAngleDeg?:number, background?:string}} options view angle from data/study.json
 */
export function createMoleculeViewer(container, moleculesData, { viewAngleDeg = 30, background = "#101a24" } = {}) {
  const data = moleculesData;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);

  // fov is vertical in three.js, like VTK's view angle.
  const camera = new THREE.PerspectiveCamera(viewAngleDeg, 1, 0.01, 1000);
  scene.add(camera);
  scene.add(new THREE.AmbientLight(0xffffff, 0.9));
  const headlight = new THREE.DirectionalLight(0xffffff, 2.2);
  headlight.position.set(1, 1, 2); // child of the camera, so the lit side turns with the view
  camera.add(headlight);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  container.appendChild(renderer.domElement);

  const group = new THREE.Group();
  scene.add(group);

  let view = null;   // {position, focalPoint, viewUp} as plain arrays
  let home = null;
  let radius = 1;    // bounding radius of the current molecule, for zoom limits and clipping
  let current = null;
  let dirty = true;
  let frame = 0;

  // The old viewer read clientWidth once and drew nothing when the window was narrow at load.
  const resize = () => {
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    dirty = true;
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  function syncCamera() {
    camera.position.set(...view.position);
    camera.up.set(...view.viewUp);
    camera.lookAt(...view.focalPoint);
    // Clipping planes around the molecule, like VTK's ResetCameraClippingRange.
    const d = distance(view);
    camera.near = Math.max(0.01, d - 2 * radius);
    camera.far = d + 2 * radius;
    camera.updateProjectionMatrix();
  }

  function loop() {
    frame = requestAnimationFrame(loop);
    if (!dirty || !view) return;
    dirty = false;
    syncCamera();
    renderer.render(scene, camera);
  }
  loop();

  function clearGroup() {
    for (const child of [...group.children]) {
      group.remove(child);
      child.geometry?.dispose();
      child.material?.dispose();
    }
  }

  function atomRadius(symbol) {
    return data.atom_radius?.[symbol] ?? data.default_atom_radius;
  }

  function build(mol) {
    const sphere = new THREE.SphereGeometry(1, SPHERE_SEGMENTS, SPHERE_SEGMENTS);
    const materials = new Map();
    const material = (color) => {
      if (!materials.has(color)) materials.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.45 }));
      return materials.get(color);
    };
    mol.symbols.forEach((symbol, i) => {
      const mesh = new THREE.Mesh(sphere, material(data.element_colors[symbol] ?? data.fallback_color));
      mesh.position.set(...mol.positions[i]);
      mesh.scale.setScalar(atomRadius(symbol));
      group.add(mesh);
    });

    // One cylinder per bond whatever its order, as in the Python app.
    const cylinder = new THREE.CylinderGeometry(data.bond_radius, data.bond_radius, 1, CYLINDER_SEGMENTS);
    for (const [a, b] of mol.bonds) {
      const start = new THREE.Vector3(...mol.positions[a]);
      const end = new THREE.Vector3(...mol.positions[b]);
      const dir = end.clone().sub(start);
      const mesh = new THREE.Mesh(cylinder, material(data.bond_color));
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      mesh.scale.set(1, dir.length(), 1);
      mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
      group.add(mesh);
    }
  }

  function setView(next) {
    view = next;
    dirty = true;
  }

  return {
    /** Molecule names in the data file. */
    names() {
      return Object.keys(data.molecules);
    },

    get current() {
      return current;
    },

    /** Draw a molecule and make PyVista's start view (fitted, isometric) the home view. */
    load(name) {
      const mol = data.molecules[name];
      if (!mol) throw new Error(`Unknown molecule '${name}'`);
      clearGroup();
      build(mol);
      current = name;
      // Focal point is the box centre, as VTK's ResetCamera puts it (not exactly the origin).
      const bounds = atomBounds(mol.positions, mol.symbols.map(atomRadius));
      radius = bounds.radius;
      home = homeCamera(bounds.center, bounds.radius, viewAngleDeg, camera.aspect);
      setView(home);
    },

    /** Same as the Python app's ViewController.rotate (VTK Azimuth, Elevation, OrthogonalizeViewUp). */
    rotate(azimuthDeg, elevationDeg) {
      if (view) setView(rotateCamera(view, azimuthDeg, elevationDeg));
    },

    /** VTK Dolly: factor > 1 moves closer. Kept within a range so the molecule cannot be lost. */
    zoom(factor) {
      if (!view || !(factor > 0)) return;
      const d = distance(view);
      const target = Math.min(Math.max(d / factor, radius * 0.3), distance(home) * 20);
      setView(dolly(view, d / target));
    },

    reset() {
      if (home) setView(home);
    },

    /** Camera for the task goals (same fields as the Python CameraView). */
    cameraView() {
      if (!view) return null;
      return { position: [...view.position], focalPoint: [...view.focalPoint], viewAngleDeg };
    },

    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      clearGroup();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
