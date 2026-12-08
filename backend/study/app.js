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
const KEY_STORE = "handson.uploadKey";  // sessionStorage: optional key from the link, only for this tab
const PEOPLE_STORE = "handson.participants"; // {id: {order, done}}, like logs/participants.json
const CURRENT_STORE = "handson.currentParticipant"; // the person at this browser now
const LOCAL_COUNT_STORE = "handson.localCount";     // numbers the offline IDs web-L1, web-L2, ...
const LAPTOP = "web";                   // laptop label of every browser record
const CONDITIONS = ["gesture", "mouse"];

const $ = (id) => document.getElementById(id);
const el = {
  viewer: $("viewer"), intro: $("intro"), results: $("results"), start: $("start"),
  introTitle: $("introTitle"), introImage: $("introImage"), introText: $("introText"), introTry: $("introTry"),
  introNote: $("introNote"), introBack: $("introBack"), introNext: $("introNext"), introSteps: $("introSteps"),
  startMsg: $("startMsg"), startButtons: $("startButtons"), retryBtn: $("retryBtn"), exploreBtn: $("exploreBtn"),
  startError: $("startError"), outboxNote: $("outboxNote"), exploreLink: $("exploreLink"),
  video: $("video"), overlay: $("overlay"), previewMsg: $("previewMsg"), studyLine: $("studyLine"), taskBox: $("taskBox"),
  card: $("card"), cardTitle: $("cardTitle"), cardIcon: $("cardIcon"), cardLabel: $("cardLabel"), cardHint: $("cardHint"),
  cardProgress: $("cardProgress"), cardProgressFill: $("cardProgressFill"), minis: document.querySelectorAll(".mini"),
  moleculeSelect: $("moleculeSelect"), help: $("help"), fps: $("fps"), uploadState: $("uploadState"), homeBtn: $("homeBtn"),
};
const ctx = el.overlay.getContext("2d");

// ---------------------------------------------------------------- state

let molecules, study, viewer;
const state = {
  mode: "start",          // "start" (getting an ID / closed), "study" or "free"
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
  // No key is needed: the backend accepts browser results while the study is open. A key in the
  // link (#key=...) is still used if given; keep it for this tab only and take it out of the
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
/** A newly assigned ID starts with nothing done (an old local entry with the same ID is replaced). */
function remember(id, order) {
  const all = people();
  all[id] = { order, done: [] };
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

function currentId() {
  try { return localStorage.getItem(CURRENT_STORE) || ""; } catch { return ""; }
}
function setCurrent(id) {
  try {
    if (id) localStorage.setItem(CURRENT_STORE, id);
    else localStorage.removeItem(CURRENT_STORE);
  } catch { /* storage blocked */ }
}

/** Offline ID when the server can't be reached: web-L1, web-L2, ... with the odd/even order. */
function localParticipant() {
  let n = 1;
  try {
    n = (Number(localStorage.getItem(LOCAL_COUNT_STORE)) || 0) + 1;
    while (people()[`${LAPTOP}-L${n}`]) n += 1; // never reuse one already on this browser
    localStorage.setItem(LOCAL_COUNT_STORE, String(n));
  } catch { /* storage blocked: web-L1 */ }
  return { id: `${LAPTOP}-L${n}`, order: conditionOrder(n) };
}

const outbox = new Outbox({
  storage: localStorage,
  fetch: (...args) => fetch(...args),
  getKey: () => uploadKey,
  onChange: showUploadState,
});

function showUploadState() {
  const waiting = outbox.pending().length;
  const results = `${waiting} result${waiting > 1 ? "s" : ""}`;
  const text = !waiting ? ""
    : outbox.closed ? `${results} kept on this browser: the study server is not taking results now.`
      : `${results} waiting to upload${outbox.lastError ? ` (${outbox.lastError})` : ""}; retrying every 30 s.`;
  el.outboxNote.textContent = text;
  el.uploadState.textContent = state.mode === "study" ? (waiting ? `· ${waiting} upload${waiting > 1 ? "s" : ""} waiting` : "· results sent") : "";
  const status = el.results.querySelector(".upload");
  if (status) status.textContent = waiting ? text : "Results uploaded.";
}

// ---------------------------------------------------------------- backend calls

async function api(method, path, body) {
  let res;
  try {
    const headers = { "Content-Type": "application/json" };
    if (uploadKey) headers.Authorization = `Bearer ${uploadKey}`;
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const err = new Error("Can't reach the study server. Check the internet connection and try again.");
    err.offline = true;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    const message = uploadKey ? "The upload key in the link is wrong. Open the study link without it, or with the right #key=…."
      : "The study server asked for an upload key.";
    throw Object.assign(new Error(message), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `The study server answered ${res.status}.`), { status: res.status });
  return data;
}

// ---------------------------------------------------------------- pages

function showPage(name) {
  for (const page of ["viewer", "intro", "results", "start"]) el[page].hidden = page !== name;
  document.body.classList.toggle("on-start", name === "start");
  // Explore freely from the side panel, between tasks only (never in the middle of one).
  el.exploreLink.hidden = !(state.mode === "study" && (name === "intro" || name === "results"));
}
const currentPage = () => ["viewer", "intro", "results", "start"].find((p) => !el[p].hidden);

function setupStart() {
  el.retryBtn.addEventListener("click", () => autoStart());
  el.exploreBtn.addEventListener("click", startFree);
  el.exploreLink.addEventListener("click", startFree);
  el.homeBtn.addEventListener("click", () => autoStart());
}

/** The start page: a short message while an ID is fetched, or why the study can't run. */
function showStart(message, { error = "", retry = false, explore = false } = {}) {
  stopCamera();
  Object.assign(state, { mode: "start", session: null, goal: null, tracking: "off" });
  el.homeBtn.hidden = true;
  el.startMsg.textContent = message;
  el.startError.textContent = error;
  el.retryBtn.hidden = !retry;
  el.exploreBtn.hidden = !explore;
  el.startButtons.hidden = !retry && !explore;
  showUploadState();
  showPage("start");
}

let starting = null;
/** Page load (and back from exploring): continue the person at this browser, else the next person. */
function autoStart() {
  const id = currentId();
  const left = id ? remaining(id) : [];
  if (left.length) {
    startStudy(id, left[0]);
    return Promise.resolve();
  }
  return nextPerson();
}

/** A new participant ID from the backend (or an offline one) and its first condition. */
function nextPerson() {
  if (starting) return starting;
  setCurrent("");
  showStart("Getting your participant ID…");
  starting = (async () => {
    let record;
    try {
      record = await api("POST", "/api/participants", { laptop: LAPTOP, client: "web" });
    } catch (err) {
      if (err.status === 403) {
        showStart(err.message || "The browser study is closed.", { explore: true });
        return;
      }
      if (!err.offline && !(err.status >= 500)) {
        showStart("Could not get a participant ID.", { error: err.message, retry: true, explore: true });
        return;
      }
      // Server unreachable or failing: run with a local ID; results wait in the outbox.
      record = localParticipant();
    }
    remember(record.id, record.order);
    startStudy(record.id, record.order[0]);
  })().finally(() => { starting = null; });
  return starting;
}

// ---------------------------------------------------------------- study

function startStudy(participant, condition) {
  setCurrent(participant);
  el.startError.textContent = "";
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
    stopCamera(); // e.g. straight from the gesture condition's results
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
    laptop: LAPTOP,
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
    ? `<p class="next">Still to do for ${esc(participant)}: the ${esc(left[0])} condition.</p>`
    : `<p class="done">Both conditions are done for this participant.</p>`;
  const continueBtn = left.length
    ? `<button type="button" id="resultsContinue" class="primary">Continue with the ${esc(left[0])} condition</button> `
    : "";
  el.results.innerHTML = `<h1>All tasks done. Thank you!</h1>
    <p>${esc(participant)} · ${esc(condition)}</p>
    <table><tr><th>Task</th><th>Molecule</th><th>Result</th><th>Time</th><th>False triggers</th></tr>${rows}</table>
    <p>Completed ${done.length} of ${study.tasks.length} tasks · mean time for completed tasks: ${mean}</p>
    ${next}
    <p class="muted small upload"></p>
    <p class="results-buttons">${continueBtn}<button type="button" id="resultsNext"${left.length ? ' class="ghost"' : ' class="primary"'}>Next person</button></p>`;
  el.results.querySelector("#resultsContinue")?.addEventListener("click", () => startStudy(participant, left[0]));
  el.results.querySelector("#resultsNext").addEventListener("click", (e) => {
    e.currentTarget.disabled = true;
    nextPerson();
  });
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

/** Camera, gestures, mouse and a molecule menu; nothing is recorded or uploaded. */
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
  // A held T would auto-repeat and skip every task in a few milliseconds (T skips the running task).
  if (e.repeat && inStudy && (key === "t" || key === " " || key === "f")) return;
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

/** The camera runs when exploring and in the gesture condition, never on the start page or with the mouse. */
const cameraWanted = () => state.mode === "free" || (state.mode === "study" && state.condition === "gesture");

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
      if (!cameraWanted()) return; // left while loading
      el.previewMsg.textContent = "Requesting camera…";
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: "user" },
        audio: false,
      });
      if (!cameraWanted()) { stream.getTracks().forEach((t) => t.stop()); return; }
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
  if (!cameraWanted()) return;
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
  await autoStart();
}

boot().catch((err) => {
  console.error(err);
  el.startError.textContent = `The app could not start: ${err.message || err}`;
});
