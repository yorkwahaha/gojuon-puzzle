import assert from 'node:assert/strict';
import test from 'node:test';
import { modeOf, speakSlotOnPlace } from '../src/modes.js';

test('a wrong romaji piece stays silent when the board already shows kana', () => {
  assert.equal(speakSlotOnPlace(false, modeOf('hira', 'roma')), false);
  assert.equal(speakSlotOnPlace(false, modeOf('kata', 'roma')), false);
});

test('hearing the slot is fine when it does not spell the piece', () => {
  assert.equal(speakSlotOnPlace(false, modeOf('roma', 'hira')), true);
  assert.equal(speakSlotOnPlace(false, modeOf('roma', 'kata')), true);
  assert.equal(speakSlotOnPlace(false, modeOf('hira', 'kata')), true);
  assert.equal(speakSlotOnPlace(false, modeOf('listen', 'roma')), true);
  assert.equal(speakSlotOnPlace(true, modeOf('hira', 'roma')), true);
});
