// Upload queue (upload.js) with a fake localStorage and a fake fetch.
import test from "node:test";
import assert from "node:assert/strict";
import { Outbox, RETRY_EVERY_MS, describeBrowser, isoWithOffset, sessionId } from "../upload.js";

class FakeStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

/** fetch that answers with the next status in `statuses` (a thrown Error for "offline"). */
function fakeFetch(statuses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = statuses.length > 1 ? statuses.shift() : statuses[0];
    if (next instanceof Error) throw next;
    return { ok: next >= 200 && next < 300, status: next };
  };
  fn.calls = calls;
  return fn;
}

const record = (tasks, extra = {}) => ({
  participant: "P01", condition: "gesture", session_id: "0123456789abcdef", client: "web", tasks, ...extra,
});

test("a sent record is removed and carries the key", async () => {
  const storage = new FakeStorage();
  const fetch = fakeFetch([200]);
  const box = new Outbox({ storage, fetch, getKey: () => "dev-upload" });
  assert.equal(await box.submit(record([])), 1);
  assert.equal(box.pending().length, 0);
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, "/api/sessions");
  assert.equal(fetch.calls[0].init.method, "POST");
  assert.equal(fetch.calls[0].init.headers.Authorization, "Bearer dev-upload");
  assert.equal(fetch.calls[0].body.client, "web");
});

test("the same session is replaced, other sessions are kept apart", async () => {
  const storage = new FakeStorage();
  const box = new Outbox({ storage, fetch: fakeFetch([new Error("offline")]), getKey: () => "k" });
  await box.submit(record([]));
  await box.submit(record([{ task: 1 }]));
  assert.equal(box.pending().length, 1);
  assert.deepEqual(JSON.parse(storage.getItem(box.pending()[0])).tasks, [{ task: 1 }]);
  await box.submit(record([], { condition: "mouse" }));
  await box.submit(record([], { session_id: "fedcba9876543210" }));
  assert.equal(box.pending().length, 3);
});

test("a failed send keeps the record, and a retry sends it", async () => {
  const storage = new FakeStorage();
  const fetch = fakeFetch([new Error("offline"), 500, 200]);
  const box = new Outbox({ storage, fetch, getKey: () => "k" });
  assert.equal(await box.submit(record([])), 0);
  assert.match(box.lastError, /Offline/);
  assert.equal(box.pending().length, 1);
  assert.equal(await box.sendPending(), 0);               // server error: still kept
  assert.match(box.lastError, /500/);
  assert.equal(box.pending().length, 1);
  assert.equal(await box.sendPending(), 1);
  assert.equal(box.pending().length, 0);
  assert.equal(box.lastError, "");
});

test("a wrong key in the link (401) keeps everything", async () => {
  const storage = new FakeStorage();
  const box = new Outbox({ storage, fetch: fakeFetch([401]), getKey: () => "wrong" });
  await box.submit(record([]));
  await box.submit(record([], { condition: "mouse" }));
  assert.equal(box.pending().length, 2);
  assert.match(box.lastError, /401/);
});

test("without a key it is sent with no Authorization header", async () => {
  const storage = new FakeStorage();
  const fetch = fakeFetch([200]);
  const box = new Outbox({ storage, fetch, getKey: () => "" });
  assert.equal(await box.submit(record([])), 1);
  assert.equal(fetch.calls.length, 1);
  assert.equal("Authorization" in fetch.calls[0].init.headers, false);
  assert.equal(fetch.calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(box.pending().length, 0);
  // getKey may be left out altogether
  const fetch2 = fakeFetch([200]);
  assert.equal(await new Outbox({ storage, fetch: fetch2 }).submit(record([])), 1);
  assert.equal("Authorization" in fetch2.calls[0].init.headers, false);
});

test("study closed (403): the record is kept and not retried on this page load", async () => {
  const storage = new FakeStorage();
  const fetch = fakeFetch([403, 200]);
  const box = new Outbox({ storage, fetch });
  assert.equal(await box.submit(record([])), 0);
  assert.equal(box.closed, true);
  assert.match(box.lastError, /closed/);
  assert.equal(box.pending().length, 1);
  assert.equal(await box.sendPending(), 0);                 // the 30 s retry does nothing
  await box.submit(record([], { condition: "mouse" }));     // new results are kept too
  assert.equal(fetch.calls.length, 1);
  assert.equal(box.pending().length, 2);

  const next = new Outbox({ storage, fetch: fakeFetch([200]) }); // the next page load sends them
  assert.equal(await next.start({ setInterval: () => 1, clearInterval() {} }), 2);
  assert.equal(next.pending().length, 0);
});

test("records left from an earlier page load are sent on start, then retried on a timer", async () => {
  const storage = new FakeStorage();
  new Outbox({ storage, fetch: fakeFetch([new Error("offline")]), getKey: () => "k" }).submit(record([]));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(storage.length, 1);

  const fetch = fakeFetch([503, 200]);
  const box = new Outbox({ storage, fetch, getKey: () => "k" });
  const timers = {
    callbacks: [],
    setInterval(fn, ms) { this.callbacks.push([fn, ms]); return 7; },
    clearInterval(id) { this.cleared = id; },
  };
  assert.equal(await box.start(timers), 0);               // page load: tried, still failing
  assert.equal(timers.callbacks.length, 1);
  assert.equal(timers.callbacks[0][1], RETRY_EVERY_MS);
  await timers.callbacks[0][0]();                          // the 30 s retry
  assert.equal(storage.length, 0);
  box.stop(timers);
  assert.equal(timers.cleared, 7);
});

test("a newer version submitted while sending is sent too", async () => {
  const storage = new FakeStorage();
  const bodies = [];
  let box;
  const fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body).tasks.length);
    if (bodies.length === 1) box.submit(record([{ task: 1 }])); // finished a task during the upload
    return { ok: true, status: 200 };
  };
  box = new Outbox({ storage, fetch, getKey: () => "k" });
  await box.submit(record([]));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(bodies, [0, 1]);
  assert.equal(box.pending().length, 0);
});

test("unrelated localStorage entries are left alone", async () => {
  const storage = new FakeStorage();
  storage.setItem("handson.participants", "{}");
  const box = new Outbox({ storage, fetch: fakeFetch([200]), getKey: () => "k" });
  await box.submit(record([]));
  assert.equal(storage.getItem("handson.participants"), "{}");
  assert.equal(storage.length, 1);
});

test("helpers: session id, local time with offset, short browser name", () => {
  assert.match(sessionId(), /^[0-9a-f]{16}$/);
  assert.match(isoWithOffset(new Date()), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  assert.equal(describeBrowser({
    brands: [{ brand: "Not_A Brand", version: "8" }, { brand: "Chromium", version: "131" },
             { brand: "Google Chrome", version: "131" }],
    platform: "macOS",
  }), "Chrome 131 / macOS");
  assert.equal(describeBrowser(undefined,
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"),
  "Safari 18 / macOS");
  assert.equal(describeBrowser(null,
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"), "Firefox 133 / Windows");
  assert.ok(describeBrowser({ brands: [{ brand: "x".repeat(80), version: "1" }], platform: "y" }).length <= 60);
});
