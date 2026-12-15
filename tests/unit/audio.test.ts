import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectRecording, opusPacketSamples } from '../../src/server/audio.ts';
import { OPUS_20MS, buildWebm, standalone } from '../fixtures/webm.ts';

test('Opus TOC durations follow RFC 6716', () => {
  assert.equal(opusPacketSamples(OPUS_20MS), 960);
  assert.equal(opusPacketSamples(Uint8Array.of(0xfb, 0x03)), 2880, 'code 3, three 20 ms frames');
  assert.equal(opusPacketSamples(Uint8Array.of(0xf9)), 1920, 'code 1, two frames');
  assert.equal(opusPacketSamples(Uint8Array.of(0xfa)), 1920, 'code 2, two frames');
  assert.equal(opusPacketSamples(Uint8Array.of(0x18)), 2880, 'SILK NB 60 ms');
  assert.equal(opusPacketSamples(Uint8Array.of(0x83, 48)), 5760, '48 x 2.5 ms = 120 ms');
  assert.equal(opusPacketSamples(Uint8Array.of(0xfb, 0x07)), null, '7 x 20 ms exceeds 120 ms');
  assert.equal(opusPacketSamples(Uint8Array.of(0xfb, 0x00)), null, 'code 3 with zero frames');
  assert.equal(opusPacketSamples(Uint8Array.of(0xfb)), null, 'code 3 without frame count');
  assert.equal(opusPacketSamples(new Uint8Array(0)), null, 'empty packet');
});

async function inspect(bytes: Uint8Array) {
  return inspectRecording(standalone(bytes));
}

test('accepts Chromium-shaped recordings and measures the packet timeline', async () => {
  assert.deepEqual(await inspect(buildWebm({ count: 167 })), { ok: true, durationMs: 10_020 });
  assert.deepEqual(await inspect(buildWebm({ count: 500 })), { ok: true, durationMs: 30_000 });
  assert.deepEqual(await inspect(buildWebm({ count: 334 })), { ok: true, durationMs: 20_040 });
});

test('enforces the 9,500-30,500 ms boundary exactly', async () => {
  const twenty = { packet: OPUS_20MS, packetMs: 20 };
  assert.deepEqual(await inspect(buildWebm({ ...twenty, count: 475 })), { ok: true, durationMs: 9_500 });
  assert.deepEqual(await inspect(buildWebm({ ...twenty, count: 474 })), { ok: false, reason: 'duration' });
  assert.deepEqual(await inspect(buildWebm({ ...twenty, count: 1_525 })), { ok: true, durationMs: 30_500 });
  assert.deepEqual(await inspect(buildWebm({ ...twenty, count: 1_526 })), { ok: false, reason: 'duration' });
  assert.deepEqual(await inspect(buildWebm({ count: 84 })), { ok: false, reason: 'duration' }, 'five-second recording');
});

test('tolerates the observed cold-start capture stall but not implausible gaps', async () => {
  // Phase 0 runs 7-9: a single 120-130 ms gap after 60 ms packets. The Phase 0 rule rejected these.
  assert.deepEqual(await inspect(buildWebm({ count: 167, shifts: new Map([[18, 130]]) })), { ok: true, durationMs: 10_150 });
  assert.deepEqual(await inspect(buildWebm({ count: 167, shifts: new Map([[18, 600]]) })), { ok: false, reason: 'order' });
  assert.deepEqual(await inspect(buildWebm({ count: 200, shifts: new Map([[20, 300], [120, 300]]) })), { ok: false, reason: 'drift' });
  assert.deepEqual(await inspect(buildWebm({ count: 200, shifts: new Map([[50, -30]]) })), { ok: false, reason: 'order' }, 'overlap');
});

test('rejects truncated, padded and malformed containers', async () => {
  const valid = buildWebm({ count: 200 });
  assert.deepEqual(await inspect(valid.subarray(0, -1)), { ok: false, reason: 'tail' }, 'one byte cut');
  assert.deepEqual(await inspect(valid.subarray(0, -100)), { ok: false, reason: 'tail' }, '100 bytes cut');
  assert.equal((await inspect(Uint8Array.from([...valid, 1, 2, 3, 4, 5]))).ok, false, 'trailing junk');
  assert.deepEqual(await inspect(buildWebm({ count: 200, docType: 'matroska' })), { ok: false, reason: 'container' });
  assert.deepEqual(await inspect(valid.subarray(0, 25)), { ok: false, reason: 'container' }, 'short header');
  assert.deepEqual(await inspect(new Uint8Array(500_000).fill(17)), { ok: false, reason: 'container' }, 'junk');
  assert.deepEqual(await inspect(buildWebm({ count: 200, trackCount: 2 })), { ok: false, reason: 'tracks' });
  assert.equal((await inspect(buildWebm({ count: 200, codecId: 'A_VORBIS' }))).ok, false, 'wrong codec');
  assert.deepEqual(await inspect(buildWebm({ count: 200, packet: Uint8Array.of(0xfb, 0x00, 0xff) })), { ok: false, reason: 'packet' });
});

test('enforces byte bounds before parsing and requires a standalone buffer', async () => {
  assert.deepEqual(await inspectRecording(new Uint8Array(new ArrayBuffer(0))), { ok: false, reason: 'size' });
  assert.deepEqual(await inspectRecording(new Uint8Array(new ArrayBuffer(524_289))), { ok: false, reason: 'size' });
  const shared = new Uint8Array(new ArrayBuffer(4_096), 16, 1_024);
  await assert.rejects(inspectRecording(shared), TypeError);
});

test('stays within the cooperative time budget on a malformed set', async () => {
  const valid = buildWebm({ count: 500 });
  const cases = [valid.subarray(0, -1), valid.subarray(0, 40), new Uint8Array(524_288).fill(255), buildWebm({ count: 500, docType: 'matroska' })];
  const started = performance.now();
  for (let round = 0; round < 10; round++) {
    for (const bytes of cases) assert.equal((await inspect(bytes)).ok, false);
  }
  const perCase = (performance.now() - started) / (cases.length * 10);
  assert.ok(perCase < 200, `mean inspection ${perCase.toFixed(1)} ms`);
});
