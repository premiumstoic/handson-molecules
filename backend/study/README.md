# HandsOn Molecules — browser study client

The browser version of the HandsOn Molecules study: the same molecules, gestures, tasks, intro
pages and study backend as the Python desktop app (`handson/`), runnable from a URL on any laptop
with a webcam, no install. Results go to the same backend tagged `client: "web"`, and the admin page
keeps them apart from the desktop results (Desktop / Web / All filter).

Originally written by **Mo and Zach** as a standalone hand gesture detector (MediaPipe hand
tracking, the fist / pinch / palm classifier in `gestures.js`, Ali's status card, a Three.js
molecule viewer); their commits are in this folder's git history. It was merged into this repo and
extended into the full study client.

## Running a session

Open **https://handson-study.vercel.app/study/** on the study laptop. No key and no setup:

1. The page gets the next participant ID by itself (P01, P02, ...; odd IDs gesture first, even IDs
   mouse first) and goes straight to the intro of the first condition. The ID and condition are in
   the yellow line of the side panel.
2. Intro pages: Back / Next or ← / →. Gesture pages say "✓ That's it!" once the camera sees the
   gesture.
3. Keys: **T** start the next task, **Space** skip it, **F** mark a false trigger. A task ends by
   itself when its goal is held for 1 s, or after 90 s.
4. Results page after the last task:
   - **Continue with the … condition** — the other condition for the same participant;
   - **Next person** — a new ID for the next participant, starting with their first condition.

Reloading the page continues the current participant with the condition still to do. If the study
server can't be reached, the page uses a local ID (`web-L1`, `web-L2`, ...) and keeps the results
until the server is back. The browser study closes automatically at a set time; after that the page
says "The browser study is closed." and only **Explore freely** works.

**Explore freely** (side panel, on the intro and results pages): camera, gestures, mouse and a
molecule menu; nothing is recorded or uploaded. **Back to the study** returns to the participant.

Gesture condition: the mouse does nothing on the 3D view. Mouse condition: the camera is never
started; drag rotates, the wheel zooms. Arrow keys, + / - and R work everywhere (for testing).

The camera needs `https://` or `localhost`. An upload key in the link (`#key=...`) is still
accepted and sent, but not needed. Locally: `cd backend && node dev-server.js`, then
`http://localhost:8787/study/` (in-memory backend; admin page at `http://localhost:8787` with key
`dev-admin`).

## Results upload

After every task and at the end, the whole session record is sent to `POST /api/sessions` (same
shape as the desktop app's, plus `client: "web"`, a short `browser` name, `camera`, `screen`).
Records wait in `localStorage` until the backend answers, and are retried every 30 s and on the
next page load, so a dropped network loses nothing. Once the study is closed (403) they stay in
`localStorage` and are not retried until the page is opened again.

## Files

```
index.html, style.css   page layout: 3D view / intro / results / start (ID, closed), side panel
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
