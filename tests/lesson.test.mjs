import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLesson, parseRoomFromUrl, studentLink } from '../src/room.js';

test('an invitation keeps the secret in the fragment and the assignment off the link', () => {
  const inviteToken = 'A'.repeat(24);
  const location = new URL('https://example.test/game/teacher.html?room=ABCD');
  globalThis.window = {location};
  try {
    const url = new URL(studentLink({code: 'ABCD', inviteToken}));
    assert.equal(url.pathname, '/game/');
    assert.equal(url.search, '?room=ABCD');
    assert.deepEqual(parseRoomFromUrl(url.search, url.hash), {room: 'ABCD', invite: inviteToken});
    assert.equal(parseRoomFromUrl(`?room=ABCD&invite=${inviteToken}`, '').invite, null);
  } finally {
    delete globalThis.window;
  }
});

test('legacy lesson queries still parse for connected classrooms', () => {
  assert.deepEqual(parseLesson('?chart=youon&mode=listen-kata&size=6x3&shape=rect&puzzle=世界.webp'), {
    chartId: 'youon',
    modeId: 'listen-kata',
    sizeId: '6x3',
    shape: 'rect',
    puzzleId: '世界.webp',
  });
});

test('a link without a puzzle is not a teacher assignment', () => {
  assert.equal(parseLesson('?room=ABCD&mode=kata-hira'), null);
});

test('unknown and inherited lesson fields fall back to the default round', () => {
  assert.deepEqual(parseLesson('?mode=__proto__&chart=nope&size=nope&shape=nope&puzzle=missing.webp'), {
    chartId: 'seion',
    modeId: 'kata-hira',
    sizeId: '8x4',
    shape: 'jigsaw',
    puzzleId: 'missing.webp',
  });
});
