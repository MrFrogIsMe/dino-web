import test from 'node:test';
import assert from 'node:assert/strict';
import { REQUEST_OPTIONS, buildPing, countInFlight, parseEcho, splitLines, summarize } from '../echo-core.mjs';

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
    sent: 5, received: 4, lost: 1, min: 10, median: 25, p90: 40, max: 40,
  });
});

test('summarize does not reorder the input array', () => {
  const rtts = [3, 1, 2];
  assert.equal(summarize(rtts, 3).median, 2);
  assert.deepEqual(rtts, [3, 1, 2]);
});

test('summarize with nothing received has no statistics', () => {
  assert.deepEqual(summarize([], 5), {
    sent: 5, received: 0, lost: 5, min: null, median: null, p90: null, max: null,
  });
});

test('port request explicitly allows the Bluetooth Serial Port Profile', () => {
  assert.deepEqual(REQUEST_OPTIONS.allowedBluetoothServiceClassIds, [
    '00001101-0000-1000-8000-00805f9b34fb',
  ]);
});

test('summarize p90 uses the nearest rank', () => {
  const rtts = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(summarize(rtts, 20).p90, 18);
});

test('parseEcho returns the sequence number of an intact echo', () => {
  assert.equal(parseEcho(buildPing(42, 343), 343), 42);
});

test('parseEcho rejects damaged, resized or foreign lines', () => {
  const good = buildPing(42, 343);
  assert.equal(parseEcho(`${good.slice(0, 100)}X${good.slice(101)}`, 343), null);
  assert.equal(parseEcho(buildPing(42, 16), 343), null);
  assert.equal(parseEcho('hello\n', 343), null);
  assert.equal(parseEcho('#x:abc\n', 343), null);
});

test('countInFlight counts unanswered frames that are not yet given up on', () => {
  // sent at 0, 500, 900 ms; at 1200 ms with a 1000 ms timeout the first is given up
  assert.equal(countInFlight([0, 500, 900], 1200, 1000), 2);
  assert.equal(countInFlight([], 1200, 1000), 0);
});
