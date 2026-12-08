# HandsOn Molecules — browser study client

The browser version of the HandsOn Molecules study: the same molecules, gestures, tasks, intro
pages and study backend as the Python desktop app (`handson/`), runnable from a URL on any laptop
with a webcam, no install. Results go to the same backend tagged `client: "web"`, and the admin page
keeps them apart from the desktop results (Desktop / Web / All filter).

Originally written by **Mo and Zach** as a standalone hand gesture detector (MediaPipe hand
tracking, the fist / pinch / palm classifier in `gestures.js`, Ali's status card, a Three.js
molecule viewer); their commits are in this folder's git history. It was merged into this repo and
extended into the full study client.

## Opening it

- Live: `https://handson-study.vercel.app/study/#key=<UPLOAD_KEY>`
- Locally: `cd backend && node dev-server.js`, then `http://localhost:8787/study/#key=dev-upload`
  (in-memory backend; admin page at `http://localhost:8787` with key `dev-admin`).

The camera needs `https://` or `localhost`. The key in the link is read once into this tab's
session storage and removed from the address bar. Without a key only **Explore freely** works.

## Experimenter flow

1. Start page: set the laptop label (remembered), then
   - **New participant** — gets the next ID (P01, P02, ...) and its condition order from the backend
     (odd IDs gesture first, even IDs mouse first);
   - **Continue participant** — type the ID; runs the condition not done yet on this browser,
     else the order from the backend, else odd/even from the number;
   - **Explore freely** — camera, gestures, mouse and a molecule menu; nothing is recorded.
2. Intro pages for the condition: Back / Next or ← / →. Gesture pages say "✓ That's it!" once the
   camera sees the gesture.
3. Keys: **T** start the next task, **Space** skip it, **F** mark a false trigger. A task ends by
   itself when its goal is held for 1 s, or after 90 s.
4. Results page after the last task, with which condition is still left for the participant.

Gesture condition: the mouse does nothing on the 3D view. Mouse condition: the camera is never
started; drag rotates, the wheel zooms. Arrow keys, + / - and R work everywhere (for testing).

## Results upload

After every task and at the end, the whole session record is sent to `POST /api/sessions` (same
shape as the desktop app's, plus `client: "web"`, a short `browser` name, `camera`, `screen`).
Records wait in `localStorage` until the backend answers, and are retried every 30 s and on the
next page load, so a dropped network loses nothing.

## Files

```
index.html, style.css   page layout: 3D view / intro / results / start, side panel
app.js                  study flow, camera + MediaPipe loop, mouse input, status card
upload.js               upload queue (Outbox) and record helpers
gestures.js             per-frame classifier + GestureFilter (port of handson/gestures.py)
controller.js           gesture -> rotate / zoom / reset commands (handson/controller.py)
molecule.js, camera.js  Three.js viewer with a VTK-like camera (same views as PyVista)
goals.js, session.js    task goals and study session (handson/goals.py, handson/study.py)
data/                   molecules, tasks, intro, status texts exported from Python
assets/                 status icons and intro pictures
tests/                  node tests (cd backend && npm test)
```

`data/` is generated: run `python scripts/export_web_data.py` after changing the Python molecules,
tasks or texts. Gesture thresholds live in `data/study.json`, taken from `handson/gestures.py`.
