// Browser study client of HandsOn Molecules: the same molecules, gestures, tasks and intro as the
// Python app (handson/app.py), read from data/*.json, with results sent to the same backend
// tagged client "web". Original browser app by Mo and Zach (camera + MediaPipe + Three.js).

import { GESTURES, GestureFilter } from "./gestures.js";
import { GestureController } from "./controller.js";
import { createMoleculeViewer } from "./molecule.js";
import { makeGoal } from "./goals.js";
import { StudySession } from "./session.js";
import { Outbox, describeBrowser, isoWithOffset, sessionId } from "./upload.js";

const BUNDLE_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.1.0/vision_bundle.mjs";
const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.1.0/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const BUILD_DATE = "2026-12-07";        // bump when the client changes, so results can be told apart
const APP_VERSION = `web-${BUILD_DATE}`;
const LOST_AFTER_MS = 700;              // no hand this long after one was seen: "Tracking Lost"
const DRAG_DEG_PER_PX = 0.5;            // about VTK's trackball rotation speed
const WHEEL_ZOOM = 0.002;               // factor = exp(-deltaY * this)
const KEY_ROTATE_DEG = 10;              // keyboard shortcuts as in the Python app
const KEY_ZOOM = 1.15;
const KEY_STORE = "handson.uploadKey";  // sessionStorage: the key lives only as long as the tab
const LAPTOP_STORE = "handson.laptop";
const PEOPLE_STORE = "handson.participants"; // {id: {order, done}}, like logs/participants.json
const CONDITIONS = ["gesture", "mouse"];

const $ = (id) => document.getElementById(id);
const el = {
  viewer: $("viewer"), intro: $("intro"), results: $("results"), start: $("start"),
  introTitle: $("introTitle"), introImage: $("introImage"), introText: $("introText"), introTry: $("introTry"),
  introNote: $("introNote"), introBack: $("introBack"), introNext: $("introNext"), introSteps: $("introSteps"),
  laptop: $("laptop"), keyNote: $("keyNote"), newBtn: $("newBtn"), continueId: $("continueId"),
  continueBtn: $("continueBtn"), exploreBtn: $("exploreBtn"), startError: $("startError"), outboxNote: $("outboxNote"),
  video: $("video"), overlay: $("overlay"), previewMsg: $("previewMsg"), studyLine: $("studyLine"), taskBox: $("taskBox"),
  card: $("card"), cardTitle: $("cardTitle"), cardIcon: $("cardIcon"), cardLabel: $("cardLabel"), cardHint: $("cardHint"),
  cardProgress: $("cardProgress"), cardProgressFill: $("cardProgressFill"), minis: document.querySelectorAll(".mini"),
  moleculeSelect: $("moleculeSelect"), help: $("help"), fps: $("fps"), uploadState: $("uploadState"), homeBtn: $("homeBtn"),
};
const ctx = el.overlay.getContext("2d");

// ---------------------------------------------------------------- state

let molecules, study, viewer;
const state = {
  mode: "start",          // "start", "study" or "free"
  participant: "", condition: "", session: null, goal: null,
  sessionId: "", startedAt: null, finishedAt: null, lastUploaded: "",
  introIndex: 0, tried: new Set(),
  tracking: "off",        // "mouse", "off", "waiting", "detected" or "lost" (as handson/app.py)
  gesture: GESTURES.UNKNOWN, action: "idle", holdProgress: 0, cardKey: "",
};
const camera = {
  stream: null, landmarker: null, drawer: null, connections: null, starting: null,
  lastVideoTime: -1, lastHandAt: 0, frames: [], fps: 0,
};
let filter, controller;

// ---------------------------------------------------------------- upload key, local records

function readKey() {
  // The key comes in the link (#key=...) once; keep it for this tab only and take it out of the
  // address bar, so it is not left in history, bookmarks or screenshots.
  const match = location.hash.match(/(?:^#|&)key=([^&]*)/);
  if (match) {
    try { sessionStorage.setItem(KEY_STORE, decodeURIComponent(match[1])); } catch { /* private mode */ }
    history.replaceState(null, "", location.pathname + location.search);
  }
  try { return sessionStorage.getItem(KEY_STORE) || ""; } catch { return ""; }
}
let uploadKey = readKey();
// A new #key=... pasted into an open tab: start over with it (only from the start page, never mid-session).
window.addEventListener("hashchange", () => {
  if (/key=/.test(location.hash) && state.mode === "start") location.reload();
});

function people() {
  try { return JSON.parse(localStorage.getItem(PEOPLE_STORE)) || {}; } catch { return {}; }
}
function savePeople(all) {
  try { localStorage.setItem(PEOPLE_STORE, JSON.stringify(all)); } catch { /* storage full or blocked */ }
}
function remember(id, order) {
  const all = people();
  all[id] = { order, done: all[id]?.done ?? [] };
  savePeople(all);
}
function markDone(id, condition) {
  const all = people();
  const entry = all[id] ?? { order: [...CONDITIONS], done: [] };
  if (!entry.done.includes(condition)) entry.done.push(condition);
  all[id] = entry;
  savePeople(all);
}
function remaining(id) {
  const entry = people()[id];
  return entry ? entry.order.filter((c) => !entry.done.includes(c)) : [];
}
const conditionOrder = (n) => (n % 2 === 1 ? ["gesture", "mouse"] : ["mouse", "gesture"]);

function laptopLabel() {
  // Same clean-up as the Python app's ServerConfig: lowercase letters, digits and dashes.
  return el.laptop.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "web";
}

const outbox = new Outbox({
  storage: localStorage,
  fetch: (...args) => fetch(...args),
  getKey: () => uploadKey,
  onChange: showUploadState,
});

function showUploadState() {
  const waiting = outbox.pending().length;
  const text = waiting
    ? `${waiting} result${waiting > 1 ? "s" : ""} waiting to upload${outbox.lastError ? ` (${outbox.lastError})` : ""}; retrying every 30 s.`
    : "";
  el.outboxNote.textContent = text;
  el.uploadState.textContent = state.mode === "study" ? (waiting ? `· ${waiting} upload${waiting > 1 ? "s" : ""} waiting` : "· results sent") : "";
  const status = el.results.querySelector(".upload");
  if (status) status.textContent = waiting ? text : "Results uploaded.";
}

// ---------------------------------------------------------------- backend calls

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${uploadKey}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const err = new Error("Can't reach the study server. Check the internet connection and try again.");
    err.offline = true;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error("The upload key is wrong. Open the study link with the right #key=… again."), { status: 401 });
  if (!res.ok) throw Object.assign(new Error(data.error || `The study server answered ${res.status}.`), { status: res.status });
  return data;
}

// ---------------------------------------------------------------- pages

function showPage(name) {
  for (const page of ["viewer", "intro", "results", "start"]) el[page].hidden = page !== name;
  document.body.classList.toggle("on-start", name === "start");
}
const currentPage = () => ["viewer", "intro", "results", "start"].find((p) => !el[p].hidden);

function setupStart() {
  el.laptop.value = localStorage.getItem(LAPTOP_STORE) || "web";
  el.laptop.addEventListener("change", () => {
    el.laptop.value = laptopLabel();
    localStorage.setItem(LAPTOP_STORE, el.laptop.value);
  });
  const keyed = Boolean(uploadKey);
  el.newBtn.disabled = el.continueBtn.disabled = el.continueId.disabled = !keyed;
  el.keyNote.className = keyed ? "note" : "note warn";
  el.keyNote.textContent = keyed
    ? "Upload key loaded for this tab."
    : "No upload key: open the study link with #key=… to run the study. You can still explore freely.";
  el.newBtn.addEventListener("click", () => busy(el.newBtn, newParticipant));
  el.continueBtn.addEventListener("click", () => busy(el.continueBtn, continueParticipant));
  el.continueId.addEventListener("keydown", (e) => { if (e.key === "Enter") el.continueBtn.click(); });
  el.exploreBtn.addEventListener("click", startFree);
  el.homeBtn.addEventListener("click", backToStart);
  showPage("start");
}

async function busy(button, action) {
  el.startError.textContent = "";
  for (const b of [el.newBtn, el.continueBtn, el.exploreBtn]) b.disabled = true;
  try {
    await action();
  } catch (err) {
    el.startError.textContent = err.message || String(err);
  } finally {
    el.newBtn.disabled = el.continueBtn.disabled = !uploadKey;
    el.exploreBtn.disabled = false;
  }
}

async function newParticipant() {
  localStorage.setItem(LAPTOP_STORE, laptopLabel());
  const record = await api("POST", "/api/participants", { laptop: laptopLabel() });
  remember(record.id, record.order);
  startStudy(record.id, record.order[0]);
}

async function continueParticipant() {
  const raw = el.continueId.value.trim();
  const id = /^p\d+$/i.test(raw) ? raw.toUpperCase() : raw;
  if (!/^P\d{2,4}$/.test(id) && !/^[a-z0-9-]{1,24}-L\d{1,4}$/.test(id)) {
    throw new Error("Type a participant ID like P07.");
  }
  let order = people()[id]?.order;
  if (!order && /^P\d+$/.test(id)) {
    try {
      order = (await api("GET", `/api/participants?id=${encodeURIComponent(id)}`)).order;
    } catch (err) {
      if (err.status === 404) throw new Error(`There is no participant ${id} on the study server.`);
      if (!err.offline) throw err;
      order = null; // offline: fall back to the rule the server uses
    }
  }
  if (!order) {
    const n = Number(id.match(/(\d+)$/)?.[1]);
    order = Number.isFinite(n) ? conditionOrder(n) : [...CONDITIONS];
  }
  remember(id, order);
  const left = remaining(id);
  startStudy(id, left[0] ?? order[0]);
}

// ---------------------------------------------------------------- study

function startStudy(participant, condition) {
  Object.assign(state, {
    mode: "study", participant, condition,
    session: new StudySession(study.tasks, { goalHoldS: study.goal_hold_s, timeLimitS: study.time_limit_s }),
    goal: null, sessionId: sessionId(), startedAt: new Date(), finishedAt: null, lastUploaded: "",
    introIndex: 0, tried: new Set(),
  });
  el.studyLine.hidden = el.taskBox.hidden = false;
  el.moleculeSelect.hidden = true;
  el.homeBtn.hidden = true;
  showMolecule(study.tasks[0].molecule);
  if (condition === "mouse") {
    state.tracking = "mouse";
    el.previewMsg.hidden = false;
    el.previewMsg.textContent = "Mouse condition: camera off";
  } else {
    startCamera();
  }
  setMouseInput(condition === "mouse");
  showHelp();
  renderIntro();
  refreshStudy();
}

function startTask() {
  const task = state.session.startTask(performance.now() / 1000);
  if (task) {
    showMolecule(task.molecule); // also resets the view, so every task starts the same
    state.goal = makeGoal(task.goal);
  }
}

function checkTask(nowS) {
  const { session } = state;
  const view = viewer.cameraView();
  if (!view || !state.goal) return;
  const wasMet = session.goalMet;
  const outcome = session.update(state.goal.met(molecules.molecules[session.current.molecule], view), nowS);
  if (outcome || session.goalMet !== wasMet) refreshStudy();
}

/** Experimenter line, task box, page and upload, after anything changed (Python's _show_study). */
function refreshStudy() {
  const { session } = state;
  el.studyLine.textContent = session.statusText(state.participant, state.condition);
  el.taskBox.textContent = session.taskText();
  if (session.finished && !state.finishedAt) {
    state.finishedAt = new Date();
    markDone(state.participant, state.condition);
  }
  upload();
  if (session.task === 0) showPage("intro");
  else if (session.finished) showResults();
  else showPage("viewer");
}

function upload() {
  const record = buildRecord();
  // Sent again whenever the results change (a finished task, or F pressed just after one).
  const signature = JSON.stringify([record.tasks, record.finished]);
  if (signature === state.lastUploaded) return;
  state.lastUploaded = signature;
  outbox.submit(record);
}

function buildRecord() {
  const { session } = state;
  return {
    session_id: state.sessionId,
    started: isoWithOffset(state.startedAt),
    laptop: laptopLabel(),
    app_version: APP_VERSION,
    client: "web",
    browser: describeBrowser(navigator.userAgentData, navigator.userAgent),
    participant: state.participant,
    condition: state.condition,
    finished: session.finished,
    finished_at: state.finishedAt ? isoWithOffset(state.finishedAt) : "",
    camera: camera.stream && el.video.videoWidth
      ? { width: el.video.videoWidth, height: el.video.videoHeight, fps: Math.round(camera.fps * 10) / 10 }
      : null,
    screen: { width: screen.width, height: screen.height },
    tasks: session.results.map((r) => ({
      task: r.task,
      molecule: study.tasks[r.task - 1].molecule,
      outcome: r.outcome,
      seconds: Math.round(r.seconds * 1000) / 1000,
      false_triggers: r.falseTriggers,
    })),
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function showResults() {
  const { session, participant, condition } = state;
  const labels = { done: "Done", timeout: "Time is up", skipped: "Skipped" };
  const rows = session.results.map((r) => `<tr><td>${r.task}</td><td>${esc(capitalize(study.tasks[r.task - 1].molecule))}</td>`
    + `<td>${labels[r.outcome]}</td><td class="num">${r.seconds.toFixed(1)} s</td><td class="num">${r.falseTriggers}</td></tr>`).join("");
  const done = session.results.filter((r) => r.outcome === "done");
  const mean = done.length ? `${(done.reduce((s, r) => s + r.seconds, 0) / done.length).toFixed(1)} s` : "-";
  const left = remaining(participant);
  const next = left.length
    ? `<p class="next">Next for ${esc(participant)}: the ${esc(left[0])} condition. Go back to the start page and use Continue participant.</p>`
    : `<p class="done">Both conditions are done for this participant.</p>`;
  el.results.innerHTML = `<h1>All tasks done. Thank you!</h1>
    <p>${esc(participant)} · ${esc(condition)}</p>
    <table><tr><th>Task</th><th>Molecule</th><th>Result</th><th>Time</th><th>False triggers</th></tr>${rows}</table>
    <p>Completed ${done.length} of ${study.tasks.length} tasks · mean time for completed tasks: ${mean}</p>
    ${next}
    <p class="muted small upload"></p>
    <p><button type="button" id="resultsHome" class="ghost">Back to start</button></p>`;
  el.results.querySelector("#resultsHome").addEventListener("click", backToStart);
  showUploadState();
  showPage("results");
}

// ---------------------------------------------------------------- intro

function renderIntro() {
  const pages = study.intro[state.condition];
  const index = state.introIndex;
  const page = pages[index];
  el.introTitle.textContent = page.title;
  el.introImage.hidden = !page.image;
  if (page.image) el.introImage.src = `assets/${page.image}`;
  el.introText.replaceChildren(...page.text.split("\n\n").map((paragraph) => {
    const p = document.createElement("p");
    p.textContent = paragraph;
    return p;
  }));
  showTry();
  const last = index === pages.length - 1;
  el.introNote.hidden = !last;
  el.introBack.disabled = index === 0;
  el.introNext.hidden = last;
  el.introSteps.textContent = `Step ${index + 1} of ${pages.length}`;
}

function showTry() {
  const gesture = study.intro[state.condition][state.introIndex].tryGesture;
  el.introTry.hidden = !gesture;
  el.introTry.textContent = state.tried.has(gesture)
    ? "✓ That's it! Try it a few more times, then press Next."
    : "Try it now in front of the camera. The card on the right shows what it sees.";
}

function stepIntro(delta) {
  const count = study.intro[state.condition].length;
  const index = Math.max(0, Math.min(count - 1, state.introIndex + delta));
  if (index === state.introIndex) return;
  state.introIndex = index;
  renderIntro();
}

function introGestureSeen(gesture) {
  const wanted = study.intro[state.condition][state.introIndex].tryGesture;
  if (wanted && gesture === wanted && !state.tried.has(gesture)) {
    state.tried.add(gesture);
    showTry();
  }
}

// ---------------------------------------------------------------- free explore

function startFree() {
  el.startError.textContent = "";
  state.mode = "free";
  state.session = null;
  el.studyLine.hidden = el.taskBox.hidden = true;
  el.moleculeSelect.hidden = false;
  el.homeBtn.hidden = false;
  setMouseInput(true);
  showHelp();
  showPage("viewer");
  showMolecule(viewer.current || viewer.names()[0]);
  startCamera();
}

function backToStart() {
  stopCamera();
  state.mode = "start";
  state.session = null;
  state.goal = null;
  state.tracking = "off";
  el.homeBtn.hidden = true;
  el.continueId.value = "";
  showUploadState();
  showPage("start");
}

// ---------------------------------------------------------------- 3D view and input

function showMolecule(name) {
  viewer.load(name);
  el.moleculeSelect.value = name;
}

let mouseEnabled = false;
function setMouseInput(on) {
  // In the gesture condition the mouse must not move the molecule (handson/app.py disables the plotter).
  mouseEnabled = on;
  el.viewer.classList.toggle("mouse", on);
}

function setupViewerInput() {
  let drag = null;
  el.viewer.addEventListener("pointerdown", (e) => {
    if (!mouseEnabled || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    el.viewer.setPointerCapture(e.pointerId);
    el.viewer.classList.add("dragging");
  });
  el.viewer.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    // Dragging right turns the front of the molecule right, dragging down tips it down (VTK trackball).
    if (dx || dy) viewer.rotate(-dx * DRAG_DEG_PER_PX, dy * DRAG_DEG_PER_PX);
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    el.viewer.classList.remove("dragging");
  };
  el.viewer.addEventListener("pointerup", end);
  el.viewer.addEventListener("pointercancel", end);
  el.viewer.addEventListener("wheel", (e) => {
    if (!mouseEnabled) return;
    e.preventDefault();
    const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1; // lines/pages to pixels
    viewer.zoom(Math.exp(-e.deltaY * lines * WHEEL_ZOOM));
  }, { passive: false });
}

function onKey(e) {
  if (e.target.closest?.("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (state.mode === "start") return;
  const onIntro = currentPage() === "intro";
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const inStudy = state.mode === "study";
  const actions = {
    ArrowLeft: () => (onIntro ? stepIntro(-1) : viewer.rotate(-KEY_ROTATE_DEG, 0)),
    ArrowRight: () => (onIntro ? stepIntro(1) : viewer.rotate(KEY_ROTATE_DEG, 0)),
    ArrowUp: () => viewer.rotate(0, KEY_ROTATE_DEG),
    ArrowDown: () => viewer.rotate(0, -KEY_ROTATE_DEG),
    "+": () => viewer.zoom(KEY_ZOOM),
    "=": () => viewer.zoom(KEY_ZOOM),
    "-": () => viewer.zoom(1 / KEY_ZOOM),
    r: () => viewer.reset(),
  };
  if (state.mode === "free") {
    actions.n = () => stepMolecule(1);
    actions.p = () => stepMolecule(-1);
  }
  if (inStudy) {
    actions.t = startTask;
    actions[" "] = () => state.session.skipTask(performance.now() / 1000);
    actions.f = () => state.session.falseTrigger();
  }
  const action = actions[key];
  if (!action) return;
  e.preventDefault();
  action();
  if (inStudy) refreshStudy();
}

function stepMolecule(step) {
  const names = viewer.names();
  showMolecule(names[(names.indexOf(viewer.current) + step + names.length) % names.length]);
}

// ---------------------------------------------------------------- camera and gestures

async function loadModel(vision) {
  const { FilesetResolver, HandLandmarker } = vision;
  const files = await FilesetResolver.forVisionTasks(WASM_URL);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.6,
    minTrackingConfidence: 0.5,
  });
  try {
    return await HandLandmarker.createFromOptions(files, opts("GPU"));
  } catch {
    return await HandLandmarker.createFromOptions(files, opts("CPU"));
  }
}

function startCamera() {
  if (camera.stream || camera.starting) return camera.starting;
  state.tracking = "waiting";
  el.previewMsg.hidden = false;
  el.previewMsg.textContent = "Loading hand model…";
  camera.starting = (async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error("This page has no camera access here (it needs https or localhost)."), { name: "NoCamera" });
      }
      // Loaded only when needed, so the mouse condition works even if the CDN is unreachable.
      const vision = await import(BUNDLE_URL);
      camera.landmarker ??= await loadModel(vision);
      if (state.mode === "start") return; // left while loading
      el.previewMsg.textContent = "Requesting camera…";
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: "user" },
        audio: false,
      });
      if (state.mode === "start") { stream.getTracks().forEach((t) => t.stop()); return; }
      camera.stream = stream;
      el.video.srcObject = stream;
      await el.video.play();
      stream.getVideoTracks().forEach((t) => t.addEventListener("ended", () => cameraFailed("The camera stopped. Keyboard controls still work.")));
      camera.drawer = new vision.DrawingUtils(ctx);
      camera.connections = vision.HandLandmarker.HAND_CONNECTIONS;
      camera.lastVideoTime = -1;
      camera.frames = [];
      el.previewMsg.hidden = true;
      state.tracking = "waiting";
    } catch (err) {
      console.warn("Camera unavailable:", err); // expected when permission is denied; shown on the card
      cameraFailed(err?.name === "NotAllowedError"
        ? "Camera permission was denied. Allow camera access and reload. Keyboard controls still work."
        : err?.name === "NotFoundError" || err?.name === "OverconstrainedError"
          ? "No camera found. Keyboard controls still work."
          : err?.name === "NoCamera" ? err.message
            : `Camera unavailable: ${err?.message || err}`);
    } finally {
      camera.starting = null;
    }
  })();
  return camera.starting;
}

function cameraFailed(message) {
  stopCamera();
  if (state.mode === "start") return;
  state.tracking = "off";
  el.previewMsg.hidden = false;
  el.previewMsg.textContent = message;
}

function stopCamera() {
  camera.stream?.getTracks().forEach((t) => t.stop());
  camera.stream = null;
  el.video.srcObject = null;
  ctx.clearRect(0, 0, el.overlay.width, el.overlay.height);
  filter.reset();
  controller.reset();
  state.gesture = GESTURES.UNKNOWN;
  state.action = "idle";
  state.holdProgress = 0;
  el.fps.textContent = "";
}

/** One new camera frame: track, classify, move the molecule, update the card. */
function processVideo(nowMs) {
  const video = el.video;
  if (!camera.stream || !camera.landmarker || video.readyState < 2 || video.currentTime === camera.lastVideoTime) return;
  camera.lastVideoTime = video.currentTime;
  countFrame(nowMs);

  if (el.overlay.width !== video.videoWidth || el.overlay.height !== video.videoHeight) {
    el.overlay.width = video.videoWidth;
    el.overlay.height = video.videoHeight;
  }
  const result = camera.landmarker.detectForVideo(video, nowMs);
  ctx.clearRect(0, 0, el.overlay.width, el.overlay.height);
  const hand = result?.landmarks?.[0] ?? null;
  const aspect = video.videoWidth / video.videoHeight || 4 / 3;

  if (hand) {
    camera.lastHandAt = nowMs;
    state.tracking = "detected";
    camera.drawer.drawConnectors(hand, camera.connections, { color: "#66b0a2", lineWidth: 4 });
    camera.drawer.drawLandmarks(hand, { color: "#f0cdc6", lineWidth: 1, radius: 4 });
  } else {
    // No hand in this frame: nothing may keep moving, and after a while say tracking is lost.
    filter.reset();
    controller.reset();
    if (state.tracking === "detected" && nowMs - camera.lastHandAt > LOST_AFTER_MS) state.tracking = "lost";
  }

  const gesture = filter.update(hand, aspect);
  const { action, command, holdProgress } = controller.update(gesture, hand, nowMs / 1000);
  state.gesture = gesture;
  state.action = action;
  state.holdProgress = holdProgress;
  if (command?.type === "rotate") viewer.rotate(command.azimuthDeg, command.elevationDeg);
  else if (command?.type === "zoom") viewer.zoom(command.factor);
  else if (command?.type === "reset") viewer.reset();
  if (currentPage() === "intro") introGestureSeen(gesture);
}

function countFrame(nowMs) {
  camera.frames.push(nowMs);
  while (camera.frames.length && nowMs - camera.frames[0] > 1000) camera.frames.shift();
  if (camera.frames.length > 1) {
    camera.fps = (camera.frames.length - 1) / ((nowMs - camera.frames[0]) / 1000);
    el.fps.textContent = `Camera: ${Math.round(camera.fps)} fps`;
  }
}

// ---------------------------------------------------------------- status card

function cardKey() {
  const { tracking, gesture, action } = state;
  if (tracking !== "detected") return tracking; // mouse, off, waiting, lost
  if (gesture === GESTURES.PALM) return action === "reset" || action === "idle" ? "palm_reset" : "palm";
  if (gesture === GESTURES.FIST || gesture === GESTURES.PINCH) return gesture;
  return "unknown";
}

function showCard() {
  const key = cardKey();
  if (key !== state.cardKey) {
    state.cardKey = key;
    const view = study.status[key];
    const style = study.status_styles[view.style];
    el.card.style.background = style.background;
    el.card.style.borderColor = style.border;
    el.card.style.color = study.ink;
    el.cardProgressFill.style.background = style.border;
    el.cardTitle.textContent = view.title;
    el.cardTitle.hidden = !view.title;
    el.cardIcon.src = `assets/${view.icon}`;
    el.cardIcon.classList.toggle("faded", view.faded);
    el.cardLabel.textContent = view.label;
    el.cardHint.textContent = view.hint;
    const active = state.tracking === "detected" ? state.gesture : "";
    el.minis.forEach((m) => m.classList.toggle("on", m.dataset.g === active));
  }
  const progress = state.tracking === "detected" ? state.holdProgress : 0;
  el.cardProgress.classList.toggle("on", progress > 0);
  el.cardProgressFill.style.width = `${Math.round(progress * 100)}%`;
}

function showHelp() {
  const keys = state.mode === "study"
    ? "<br><br><b>Experimenter</b><br>T: start next task<br>Space: skip task<br>F: false trigger"
    : "<br><br><b>Keyboard</b><br>Arrow keys: rotate · + / -: zoom<br>R: reset · N / P: next / previous molecule";
  el.help.innerHTML = state.condition === "mouse" && state.mode === "study"
    ? `<b>Mouse</b><br>Drag: rotate<br>Scroll: zoom${keys}`
    : `<b>Gestures</b><br>Fist + move: rotate<br>Pinch + move up/down: zoom<br>Open palm (hold 1 s): reset${
      state.mode === "free" ? "<br>Mouse: drag to rotate, scroll to zoom" : ""}${keys}`;
}

// ---------------------------------------------------------------- main loop

let lastError = "";
function frame() {
  requestAnimationFrame(frame); // first, so one bad frame can never stop the loop
  try {
    const now = performance.now();
    if (state.mode !== "start") processVideo(now);
    if (state.mode === "study" && state.session?.running) checkTask(now / 1000);
    if (state.mode !== "start") showCard();
  } catch (err) {
    const text = String(err?.stack || err);
    if (text !== lastError) console.error(err); // log each distinct error once, not 60 times a second
    lastError = text;
  }
}

async function boot() {
  const [m, s] = await Promise.all(["data/molecules.json", "data/study.json"].map(async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`Could not load ${path} (${res.status})`);
    return res.json();
  }));
  molecules = m;
  study = s;
  filter = new GestureFilter({ ...study.filter, thresholds: study.thresholds });
  controller = new GestureController(study.controller);
  viewer = createMoleculeViewer(el.viewer, molecules, { viewAngleDeg: study.view_angle_deg, background: "#101a24" });
  for (const name of viewer.names()) el.moleculeSelect.add(new Option(capitalize(name), name));
  el.moleculeSelect.addEventListener("change", () => {
    showMolecule(el.moleculeSelect.value);
    el.moleculeSelect.blur(); // give the arrow keys back to the view
  });
  for (const m of el.minis) {
    m.style.background = study.status_styles.active.background;
    m.style.borderColor = study.status_styles.active.border;
  }
  showMolecule(study.tasks[0].molecule);
  el.introBack.addEventListener("click", () => stepIntro(-1));
  el.introNext.addEventListener("click", () => stepIntro(1));
  window.addEventListener("keydown", onKey);
  setupViewerInput();
  setupStart();
  outbox.start(); // anything left from an earlier visit goes now, then every 30 s
  showUploadState();
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  el.startError.textContent = `The app could not start: ${err.message || err}`;
});
