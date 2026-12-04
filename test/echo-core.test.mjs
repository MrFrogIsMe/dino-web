import test from 'node:test';
import assert from 'node:assert/strict';
import { REQUEST_OPTIONS, buildPing, splitLines, summarize } from '../echo-core.mjs';

test('buildPing makes a line of exactly the requested size', () => {
  for (const size of [8, 16, 343]) {
    const ping = buildPing(7, size);
    assert.equal(ping.length, size);
    assert.ok(ping.startsWith('#7:'));
    assert.ok(ping.endsWith('\n'));
    assert.equal(ping.indexOf('\n'), size - 1);
  }
});

test('buildPing gives different lines for different sequence numbers', () => {
  assert.notEqual(buildPing(1, 16), buildPing(2, 16));
});

test('buildPing rejects a size too small for the header', () => {
  assert.throws(() => buildPing(100, 4), RangeError);
});

test('splitLines keeps an incomplete tail for the next chunk', () => {
  const first = splitLines('', 'ab\ncd');
  assert.deepEqual(first, { lines: ['ab\n'], rest: 'cd' });
  const second = splitLines(first.rest, 'e\n\nf');
  assert.deepEqual(second, { lines: ['cde\n', '\n'], rest: 'f' });
});

test('summarize reports loss and round-trip statistics', () => {
  assert.deepEqual(summarize([30, 10, 20, 40], 5), {
    sent: 5, received: 4, lost: 1, min: 10, median: 25, max: 40,
  });
});

test('summarize does not reorder the input array', () => {
  const rtts = [3, 1, 2];
  assert.equal(summarize(rtts, 3).median, 2);
  assert.deepEqual(rtts, [3, 1, 2]);
});

test('summarize with nothing received has no statistics', () => {
  assert.deepEqual(summarize([], 5), {
    sent: 5, received: 0, lost: 5, min: null, median: null, max: null,
  });
});

test('port request explicitly allows the Bluetooth Serial Port Profile', () => {
  assert.deepEqual(REQUEST_OPTIONS.allowedBluetoothServiceClassIds, [
    '00001101-0000-1000-8000-00805f9b34fb',
  ]);
});
