import test from 'node:test';
import assert from 'node:assert/strict';
import { takePicture } from '../src/node/screenshot.ts';

const refused = () => new Error('page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot');

/** A page that throws the given errors first and then gives its picture. */
const page = (errors: Error[]) => {
  const state = { asked: 0 };
  const shot = async () => {
    const e = errors[state.asked++];
    if (e) throw e;
    return Buffer.from('picture');
  };
  return { state, shot };
};

test('a picture that Chromium refuses is taken again', async () => {
  const { state, shot } = page([refused(), refused()]);
  assert.equal(String(await takePicture(shot)), 'picture');
  assert.equal(state.asked, 3);
});

test('a picture that is always refused ends with the error', async () => {
  const { state, shot } = page(Array.from({ length: 9 }, refused));
  await assert.rejects(takePicture(shot, 3), /Unable to capture screenshot/);
  assert.equal(state.asked, 3);
});

test('any other error is passed on at once', async () => {
  const { state, shot } = page([new Error('Target page, context or browser has been closed')]);
  await assert.rejects(takePicture(shot), /has been closed/);
  assert.equal(state.asked, 1);
});
