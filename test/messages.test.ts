import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownRateText } from '../web/src/messages.ts';

test('an implausible peak frame rate is shown as an average, not as the absurd number', () => {
  // A concatenated or edited container can produce a maxFps in the thousands.
  const text = ownRateText({ fps: 30, maxFps: 12288 });
  assert.match(text, /average/);
  assert.match(text, /frame rate/);
  assert.doesNotMatch(text, /12288/);
  assert.doesNotMatch(text, /\d{4,}/);
});

test('a plausible peak frame rate is shown as is, with the words frame rate', () => {
  const text = ownRateText({ fps: 30, maxFps: 60 });
  assert.match(text, /up to 60/);
  assert.match(text, /frame rate/);
});

test('a constant frame rate is shown as is, with the words frame rate', () => {
  const text = ownRateText({ fps: 24, maxFps: 24 });
  assert.match(text, /24\.00/);
  assert.match(text, /frame rate/);
});

test('the boundary between plausible and implausible is at 8 times the typical rate', () => {
  assert.match(ownRateText({ fps: 30, maxFps: 240 }), /up to 240/);
  assert.match(ownRateText({ fps: 30, maxFps: 241 }), /average/);
});
