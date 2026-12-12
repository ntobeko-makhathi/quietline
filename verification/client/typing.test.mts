import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createTypingReporter} from '../../src/typing.ts';

test('typing is opt-in, throttled, and cleared when disabled', async () => {
  const updates: boolean[] = [];
  let time = 0;
  const typing = createTypingReporter(async value => { updates.push(value); }, () => time);
  typing.edited(true);
  assert.deepEqual(updates, []);
  typing.enable(true);
  typing.edited(true);
  typing.edited(true);
  assert.deepEqual(updates, [true]);
  time += 2500;
  typing.edited(true);
  typing.enable(false);
  typing.edited(true);
  assert.deepEqual(updates, [true, true, false]);
  typing.enable(true);
  typing.edited(true);
  time += 7000;
  typing.clear();
  assert.deepEqual(updates, [true, true, false, true]);
});
