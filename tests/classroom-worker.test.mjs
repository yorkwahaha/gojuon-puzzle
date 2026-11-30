import assert from 'node:assert/strict';
import test from 'node:test';
import worker, {ClassroomRoom} from '../classroom/worker.js';
import {createSession, joinStudent, MAX_SNAPSHOT_BYTES} from '../classroom/classroom-core.mjs';

function classroom({allow = true, initial} = {}) {
  const rooms = new Map();
  const env = {
    ROOM_LIMIT: {limit: async () => ({success: allow})},
    ROOMS: {
      idFromName: (code) => code,
      get(code) {
        if (!rooms.has(code)) {
          let session = structuredClone(initial);
          let tail = Promise.resolve();
          const storage = {
            get: async () => structuredClone(session),
            put: async (_key, value) => { session = structuredClone(value); },
            delete: async () => { session = undefined; },
            setAlarm: async () => {},
            transaction(callback) {
              const result = tail.then(() => callback(storage));
              tail = result.catch(() => {});
              return result;
            },
          };
          rooms.set(code, new ClassroomRoom({storage}));
        }
        return rooms.get(code);
      },
    },
  };
  return (path, {method = 'GET', token, data, body} = {}) => worker.fetch(new Request(
    `https://example.test${path}`,
    {
      method,
      headers: token ? {Authorization: `Bearer ${token}`} : {},
      body: data === undefined ? body : JSON.stringify(data),
      ...(body instanceof ReadableStream ? {duplex: 'half'} : {}),
    },
  ), env);
}

const lesson = {
  chartId: 'dakuon',
  modeId: 'listen-hira',
  sizeId: '8x4',
  shape: 'rect',
  puzzleId: '五条悟.webp',
};

test('classroom invite grants one seat and the server owns the assigned lesson', async () => {
  const request = classroom();
  const created = await request('/rooms', {method: 'POST', data: lesson});
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('Cache-Control'), 'no-store');
  const {code, teacherToken, inviteToken} = await created.json();
  assert.notEqual(inviteToken, teacherToken);

  const path = `/rooms/${code}`;
  assert.equal((await request(`${path}/join`, {method: 'POST'})).status, 403);
  const joins = await Promise.all(Array.from({length: 2}, () =>
    request(`${path}/join`, {method: 'POST', token: inviteToken})
  ));
  assert.deepEqual(joins.map((response) => response.status).sort(), [200, 409]);
  const {studentToken} = await joins.find((response) => response.ok).json();
  assert.equal((await request(path, {token: inviteToken})).status, 401);

  const written = await request(`${path}/snapshot`, {
    method: 'PUT',
    token: studentToken,
    data: {phase: 'play', config: {chartId: 'all', puzzleId: 'other.webp', seed: 42}},
  });
  assert.equal(written.status, 200);
  const fitted = {...lesson, sizeId: '6x3'};
  assert.deepEqual((await written.json()).lesson, fitted);
  const {snapshot} = await (await request(path, {token: teacherToken})).json();
  assert.deepEqual(snapshot.config, {...fitted, seed: 42});
});

test('snapshot validation rejects malformed fields without a server error', async () => {
  const request = classroom();
  const {code, inviteToken} = await (await request('/rooms', {method: 'POST', data: lesson})).json();
  const {studentToken} = await (await request(`/rooms/${code}/join`, {method: 'POST', token: inviteToken})).json();
  const response = await request(`/rooms/${code}/snapshot`, {
    method: 'PUT',
    token: studentToken,
    data: {phase: 'lobby', mistakes: {toString: null}},
  });
  assert.equal(response.status, 200);
});

test('resuming the same seat restores the board and fences delayed writes from the previous page', async () => {
  const request = classroom();
  const created = await request('/rooms', {method: 'POST', data: lesson});
  const {code, inviteToken, teacherToken} = await created.json();
  const path = `/rooms/${code}`;
  const {studentToken: token} = await (await request(path + '/join', {method: 'POST', token: inviteToken})).json();
  const resume = (writer, expectedWriter, credential = token, draft) => request(path + '/resume', {
    method: 'POST', token: credential, data: {writer, expectedWriter, draft},
  });
  const first = 'a'.repeat(24);
  const second = 'b'.repeat(24);
  assert.equal((await resume(first, null, inviteToken)).status, 401);
  const boot = await resume(first, null);
  assert.equal(boot.status, 200);
  assert.equal((await boot.json()).snapshot, null);
  const send = (data) => request(path + '/snapshot', {method: 'PUT', token, data});
  const play = {phase: 'play', config: {seed: 19}, placed: ['dakuon-ga'], mistakes: 2,
    missCounts: {'dakuon-ga': 2}, elapsedMs: 6000, revision: 3, writer: first};
  assert.equal((await send(play)).status, 200);
  const duplicate = await send({...play, placed: [], elapsedMs: 1});
  assert.equal(duplicate.status, 200, 'a lost acknowledgement can be retried without applying the body twice');
  assert.deepEqual(await (await request(path + '/resume', {token})).json(), {writer: first});
  const resumed = await (await resume(second, first)).json();
  assert.equal(resumed.snapshot.phase, 'play');
  assert.equal(resumed.snapshot.config.seed, 19);
  assert.deepEqual(resumed.snapshot.placed, play.placed);
  assert.deepEqual(resumed.snapshot.missCounts, play.missCounts);
  assert.equal(resumed.revision, 3);
  assert.equal((await resume(second, first)).status, 200);
  assert.equal((await resume(first, null)).status, 409, 'late bootstrap cannot reclaim the seat');
  assert.equal((await send({writer: second, heartbeat: true})).status, 200);
  assert.equal((await send({...play, revision: 10, phase: 'lobby'})).status, 409);
  assert.equal((await send({writer: first, heartbeat: true})).status, 409);
  const viewed = await (await request(path, {token: teacherToken})).json();
  assert.equal(viewed.snapshot.phase, 'play');
  assert.equal(viewed.snapshot.revision, 3);
  assert.ok(viewed.snapshot.elapsedMs >= 6000);
  const third = 'c'.repeat(24);
  const draft = {...play, writer: second, revision: 4, placed: ['dakuon-ga', 'dakuon-gi']};
  await resume(third, second, token, draft); // The response is lost before the new page starts.
  const next = await (await resume('d'.repeat(24), third)).json();
  assert.deepEqual(next.snapshot.placed, draft.placed);
  assert.equal(next.revision, 4);
  await request(path + '/end', {method: 'POST', token: teacherToken});
  assert.equal((await resume(second, first)).status, 409);
});

test('ending a room while a snapshot is being read rejects that snapshot', async () => {
  const request = classroom();
  const {code, teacherToken, inviteToken} = await (await request('/rooms', {method: 'POST', data: lesson})).json();
  const path = `/rooms/${code}`;
  const {studentToken} = await (await request(`${path}/join`, {method: 'POST', token: inviteToken})).json();
  let stream;
  const body = new ReadableStream({start(controller) { stream = controller; }});
  const pending = request(`${path}/snapshot`, {method: 'PUT', token: studentToken, body});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await request(`${path}/end`, {method: 'POST', token: teacherToken})).status, 200);
  stream.enqueue(new TextEncoder().encode('{"phase":"lobby"}'));
  stream.close();
  assert.equal((await pending).status, 409);
});

test('the edge rejects rate-limited requests before reaching room storage', async () => {
  const request = classroom({allow: false});
  assert.equal((await request('/rooms', {method: 'POST', data: lesson})).status, 429);
  assert.equal((await request('/rooms/ABCD/unknown')).status, 404);
});

test('the snapshot size limit counts UTF-8 bytes', async () => {
  const request = classroom();
  const {code, inviteToken} = await (await request('/rooms', {method: 'POST', data: lesson})).json();
  const {studentToken} = await (await request(`/rooms/${code}/join`, {method: 'POST', token: inviteToken})).json();
  const response = await request(`/rooms/${code}/snapshot`, {
    method: 'PUT',
    token: studentToken,
    data: {phase: 'lobby', padding: '界'.repeat(Math.ceil(MAX_SNAPSHOT_BYTES / 3))},
  });
  assert.equal(response.status, 413);
});

test('expired room identifiers can be reclaimed through random creation', async () => {
  const request = classroom({initial: createSession(0, {code: 'ABCD'})});
  assert.equal((await request('/rooms', {method: 'POST', data: lesson})).status, 201);
});

test('legacy classrooms still accept snapshots from a previously authenticated student', async () => {
  const now = Date.now();
  const initial = createSession(now, {code: 'ABCD'});
  const {studentToken} = joinStudent(initial, now);
  const request = classroom({initial});
  assert.equal((await request('/rooms/ABCD/join', {method: 'POST'})).status, 403);
  const response = await request('/rooms/ABCD/snapshot', {
    method: 'PUT',
    token: studentToken,
    data: {phase: 'lobby'},
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).lesson, null);
});
