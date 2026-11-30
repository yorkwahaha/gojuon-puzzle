import assert from 'node:assert/strict';
import test from 'node:test';
import * as room from '../src/room.js';

const invite = 'i'.repeat(24);
const seat = 's'.repeat(24);
const lesson = {chartId: 'seion', modeId: 'kata-hira', sizeId: '6x3', shape: 'rect', puzzleId: 'demo'};
const board = {phase: 'play', config: {...lesson, seed: 7}, placed: ['seion-a'], startedAt: Date.now(), elapsedMs: 120};

function browser(t, handle) {
  const cache = new Map();
  t.after(() => {
    delete globalThis.window;
    delete globalThis.sessionStorage;
  });
  globalThis.window = {setTimeout, clearTimeout};
  globalThis.sessionStorage = {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
    removeItem: key => cache.delete(key),
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/join')) return Response.json({studentToken: seat});
    const body = init.body ? JSON.parse(init.body) : null;
    return handle(path, body, init.method);
  });
}

test('a slow bootstrap completes while heartbeats and rapid placements coalesce', async t => {
  const gate = Promise.withResolvers();
  const firstWrite = Promise.withResolvers();
  const requests = [];
  const ready = [];
  browser(t, async (path, body) => {
    requests.push(body);
    if (path.endsWith('/resume')) {
      await gate.promise;
      return Response.json({lesson, revision: -1, snapshot: null});
    }
    if (requests.length === 2) await firstWrite.promise;
    return Response.json({revision: body.revision});
  });
  const sync = room.createStudentSync('ABCD', invite, v => ready.push(v), () => {});
  const boot = sync.tick();
  await sync.tick();
  await sync.tick();
  gate.resolve();
  await boot;
  assert.equal(ready.length, 1);
  assert.equal(requests.length, 1);
  const writing = sync.publish(board);
  sync.publish({...board, placed: ['seion-a','seion-i']});
  sync.publish({...board, placed: ['seion-a','seion-i','seion-u']});
  await sync.tick();
  firstWrite.resolve();
  await writing;
  assert.equal(requests.length, 3);
  assert.equal(requests[2].placed.length, 3);
  await sync.tick();
  assert.equal(requests.at(-1).heartbeat, true);
  assert.equal(requests.at(-1).placed, undefined);
});

test('offline draft resumes only for its previous writer; a replaced page stops sending', async t => {
  let writer = null;
  let offline = true;
  let writes = 0;
  let saved = null;
  browser(t, (path, body, method) => {
    if (path.endsWith('/resume')) {
      if (method === 'GET') return Response.json({writer});
      assert.equal(body.expectedWriter, writer);
      if (body.draft) {
        assert.equal(body.draft.writer, writer);
        saved = body.draft;
      }
      writer = body.writer;
      return Response.json({lesson, revision: saved?.revision ?? -1, snapshot: saved});
    }
    writes++;
    if (offline) throw new Error('offline');
    if (body.writer !== writer) return Response.json({error: 'superseded'}, {status: 409});
    if (!body.heartbeat) saved = body;
    return Response.json({revision: saved?.revision});
  });
  const status = [];
  const a = room.createStudentSync('ABCE', invite, () => {}, value => status.push(value));
  await a.tick();
  await a.publish(board);
  assert.ok(status.includes('offline'));
  offline = false;
  const ready = [];
  const b = room.createStudentSync('ABCE', invite, value => ready.push(value), () => {});
  await b.tick();
  assert.deepEqual(ready[0].snapshot.placed, board.placed);
  assert.equal(saved.config.seed, 7);
  await a.tick();
  const count = writes;
  await a.publish({...board, phase: 'lobby'});
  assert.equal(status.at(-1), 'superseded');
  assert.equal(writes, count);
  assert.equal(saved.phase, 'play');
});

test('the student sees offline until a retry actually receives an acknowledgement', async t => {
  const retry = Promise.withResolvers();
  t.after(() => retry.resolve());
  let attempts = 0;
  const status = [];
  browser(t, async (path, body) => {
    if (path.endsWith('/resume')) return Response.json({lesson, revision: -1, snapshot: null});
    if (++attempts === 1) throw new Error('offline');
    await retry.promise;
    return Response.json({revision: body.revision});
  });
  const sync = room.createStudentSync('ABCF', invite, () => {}, value => status.push(value));
  await sync.tick();
  await sync.publish(board);
  const pending = sync.tick();
  assert.equal(status.at(-1), 'offline');
  retry.resolve();
  await pending;
  assert.equal(status.at(-1), '');
});

test('the student publishes review progress and the teacher anchors the received elapsed time locally', async t => {
  const snapshot = room.playSnapshot({
    config: {...lesson, puzzle: {id: lesson.puzzleId}, seed: 7},
    placed: new Set(board.placed), mistakes: 2, missCounts: {'seion-a': 2},
    startedAt: Date.now() + 60_000, elapsedMs: 1234, review: {keys: ['seion-a'], matched: []},
  });
  browser(t, () => Response.json({snapshot, studentJoined: true, studentConnected: true, ended: true}));
  const received = Promise.withResolvers();
  const before = performance.now();
  const stop = room.subscribeRoom({code: 'ABCD', teacherToken: seat}, received.resolve);
  const view = await received.promise;
  stop();
  assert.deepEqual(view.placed, board.placed);
  assert.equal(view.phase, 'review');
  assert.equal(view.missCounts['seion-a'], 2);
  assert.equal(view.elapsedMs, 1234);
  assert.ok(view.receivedAt >= before && view.receivedAt <= performance.now());
});
