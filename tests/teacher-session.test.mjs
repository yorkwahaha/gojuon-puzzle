import assert from 'node:assert/strict';
import test from 'node:test';
import {createRoom, endRoom, readTeacherSession} from '../src/room.js';

test('opening another classroom preserves the previous teacher link, including a legacy session', async t => {
  const legacy = {code: 'ABCD', teacherToken: 'T'.repeat(24)};
  const data = new Map([['gojuon_classroom_teacher', JSON.stringify(legacy)]]);
  globalThis.sessionStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  globalThis.window = {setTimeout, clearTimeout};
  t.after(() => { delete globalThis.sessionStorage; delete globalThis.window; });
  const next = {code: 'BCDE', teacherToken: 'U'.repeat(24), inviteToken: 'I'.repeat(24), lesson: {sizeId: '6x3'}};
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.endsWith('/end') ? {ended: true} : next));
  await createRoom(next.lesson);
  assert.deepEqual(readTeacherSession('ABCD'), legacy);
  assert.deepEqual(readTeacherSession(), next);
  assert.equal(readTeacherSession('CDEF'), null);
  await endRoom(legacy);
  assert.equal(readTeacherSession('ABCD'), null);
  assert.deepEqual(readTeacherSession('BCDE'), next);
  await endRoom(next);
  assert.equal(readTeacherSession(), null);
});
