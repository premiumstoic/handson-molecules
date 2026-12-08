import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from '../lib/store.js';
import { allResults, assignParticipant, cleanSession, conditionOrder, getParticipant, saveSession } from '../lib/study.js';
import { makeHandler as participants } from '../api/participants.js';
import { makeHandler as sessions } from '../api/sessions.js';

test('odd IDs start with gestures, even IDs with the mouse', () => {
  assert.deepEqual(conditionOrder(1), ['gesture', 'mouse']);
  assert.deepEqual(conditionOrder(2), ['mouse', 'gesture']);
});

test('IDs count up and never repeat, even when asked at the same time', async () => {
  const store = memoryStore();
  const first = await assignParticipant(store, 'laptop-a');
  assert.equal(first.id, 'P01');
  assert.deepEqual(first.order, ['gesture', 'mouse']);
  const many = await Promise.all([1, 2, 3, 4].map(() => assignParticipant(store)));
  assert.deepEqual(many.map(p => p.id).sort(), ['P02', 'P03', 'P04', 'P05']);
  assert.deepEqual((await getParticipant(store, 'P02')).order, ['mouse', 'gesture']);
  assert.equal(await getParticipant(store, '../secret'), null);
});

test('sessions keep only known fields and are overwritten as tasks finish', async () => {
  const store = memoryStore();
  const base = { participant: 'P01', condition: 'gesture', session_id: 'abc12345', laptop: 'laptop-a',
                 hostname: 'Ahmets-MacBook', camera: { width: 1280, height: 720, fps: 30 } };
  await saveSession(store, { ...base, tasks: [{ task: 1, molecule: 'caffeine', outcome: 'done', seconds: 5.2 }] });
  await saveSession(store, { ...base, finished: true, tasks: [{ task: 1, molecule: 'caffeine', outcome: 'done', seconds: 5.2 },
                                                              { task: 2, molecule: 'caffeine', outcome: 'odd', seconds: 9 }] });
  const { sessions } = await allResults(store);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].finished, true);
  assert.equal(sessions[0].tasks[1].outcome, 'skipped');
  assert.equal('hostname' in sessions[0], false);
});

test('bad records are refused', () => {
  assert.throws(() => cleanSession({ participant: 'Ahmet', condition: 'gesture', session_id: 'abc12345' }));
  assert.throws(() => cleanSession({ participant: 'P01', condition: 'keyboard', session_id: 'abc12345' }));
  assert.doesNotThrow(() => cleanSession({ participant: 'laptop-a-L3', condition: 'mouse', session_id: 'abc12345' }));
});

test('sessions say which app sent them; old records count as desktop', () => {
  const base = { participant: 'P01', condition: 'gesture', session_id: 'abc12345' };
  assert.equal(cleanSession(base).client, 'desktop');
  assert.equal(cleanSession({ ...base, client: 'web' }).client, 'web');
  assert.equal(cleanSession({ ...base, client: 'desktop' }).client, 'desktop');
  assert.equal(cleanSession({ ...base, client: 'phone' }).client, 'desktop');
  assert.equal(cleanSession({ ...base, client: ['web'] }).client, 'desktop');
});

test('the browser name is kept as short text', () => {
  const base = { participant: 'P01', condition: 'mouse', session_id: 'abc12345', client: 'web' };
  assert.equal(cleanSession({ ...base, browser: 'Chrome 131 / macOS' }).browser, 'Chrome 131 / macOS');
  assert.equal(cleanSession({ ...base, browser: 'x'.repeat(300) }).browser.length, 120);
  assert.equal('browser' in cleanSession({ ...base, browser: { name: 'Chrome' } }), false);
});

test('the API needs the upload key', async () => {
  process.env.UPLOAD_KEY = 'secret';
  const store = memoryStore();
  const handler = participants(async () => store);
  const call = async auth => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
                  json(v) { this.body = v; } };
    await handler({ method: 'POST', headers: { authorization: auth }, body: '{}' }, res);
    return res;
  };
  assert.equal((await call('Bearer wrong')).code, 401);
  const ok = await call('Bearer secret');
  assert.equal(ok.code, 200);
  assert.equal(ok.body.id, 'P01');
});

test('the browser page can upload without a key only while the study window is open', async () => {
  process.env.UPLOAD_KEY = 'secret';
  const store = memoryStore();
  const call = async (handler, { auth, body = '{}', method = 'POST', now } = {}) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
                  json(v) { this.body = v; } };
    await handler({ method, headers: auth ? { authorization: auth } : {}, body, query: {} }, res);
    return res;
  };
  const people = participants(async () => store);
  const save = sessions(async () => store);

  process.env.WEB_OPEN_UNTIL = '';
  assert.equal((await call(people)).code, 403);                    // not set: closed
  process.env.WEB_OPEN_UNTIL = new Date(Date.now() - 1000).toISOString();
  assert.equal((await call(people)).code, 403);                    // the time has passed
  process.env.WEB_OPEN_UNTIL = new Date(Date.now() + 3600_000).toISOString();
  const web = await call(people);
  assert.equal(web.code, 200);
  assert.equal(web.body.client, 'web');
  assert.equal((await call(people, { auth: 'Bearer wrong' })).code, 401);   // a wrong key is still refused
  assert.equal((await call(people, { auth: 'Bearer secret' })).body.client, 'desktop');

  // A keyless record is always stored as web, even if it says desktop.
  const record = { participant: web.body.id, condition: 'gesture', session_id: 'abcd1234', client: 'desktop' };
  assert.equal((await call(save, { body: JSON.stringify(record) })).code, 200);
  const { sessions: stored } = await allResults(store);
  assert.equal(stored[0].client, 'web');
  process.env.WEB_OPEN_UNTIL = '';
});
