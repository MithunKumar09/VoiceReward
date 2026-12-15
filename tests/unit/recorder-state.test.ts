import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialRecorderState, recorderReducer, type RecorderEvent, type RecorderState } from '../../src/features/recorder/recorder-state.ts';

const recording = { blob: new Blob([new Uint8Array(10)], { type: 'audio/webm' }), mimeType: 'audio/webm', recordedMs: 12_000 };

function run(events: RecorderEvent[], from: RecorderState = initialRecorderState): RecorderState {
  return events.reduce(recorderReducer, from);
}

test('happy path: permission, start event anchor, stop, finished', () => {
  const state = run([
    { type: 'request', generation: 1 },
    { type: 'acquired', generation: 1 },
    { type: 'started', generation: 1, at: 500 },
    { type: 'stopping', generation: 1, recordedMs: 12_000 },
    { type: 'finished', generation: 1, recording }
  ]);
  assert.deepEqual(state, { phase: 'finished', generation: 1, recording });
});

test('cannot stop before the MediaRecorder start event', () => {
  const state = run([{ type: 'request', generation: 1 }, { type: 'acquired', generation: 1 }, { type: 'stopping', generation: 1, recordedMs: 0 }]);
  assert.deepEqual(state, { phase: 'recording', generation: 1, startedAt: null });
});

test('a second start while capturing is ignored', () => {
  const capturing = run([{ type: 'request', generation: 1 }]);
  assert.equal(recorderReducer(capturing, { type: 'request', generation: 2 }), capturing);
});

test('events from a cancelled generation cannot revive or alter state', () => {
  const cancelled = run([{ type: 'request', generation: 1 }, { type: 'reset', generation: 2 }]);
  assert.deepEqual(cancelled, { phase: 'idle', generation: 2 });
  for (const late of [
    { type: 'acquired', generation: 1 },
    { type: 'started', generation: 1, at: 1 },
    { type: 'finished', generation: 1, recording },
    { type: 'failed', generation: 1, reason: 'permission_denied' }
  ] satisfies RecorderEvent[]) {
    assert.equal(recorderReducer(cancelled, late), cancelled);
  }
  const fresh = run([{ type: 'request', generation: 3 }, { type: 'acquired', generation: 1 }], cancelled);
  assert.deepEqual(fresh, { phase: 'permission', generation: 3 });
});

test('failures apply only while capturing, and the first failure wins', () => {
  const failed = run([{ type: 'request', generation: 1 }, { type: 'failed', generation: 1, reason: 'too_large' }]);
  assert.deepEqual(failed, { phase: 'failed', generation: 1, reason: 'too_large' });
  assert.equal(recorderReducer(failed, { type: 'failed', generation: 1, reason: 'interrupted' }), failed);
  const finished = run([
    { type: 'request', generation: 1 }, { type: 'acquired', generation: 1 }, { type: 'started', generation: 1, at: 0 },
    { type: 'stopping', generation: 1, recordedMs: 11_000 }, { type: 'finished', generation: 1, recording }
  ]);
  assert.equal(recorderReducer(finished, { type: 'failed', generation: 1, reason: 'finalize_timeout' }), finished);
});

test('a stale reset cannot cancel a newer capture', () => {
  const capturing = run([{ type: 'request', generation: 5 }]);
  assert.equal(recorderReducer(capturing, { type: 'reset', generation: 4 }), capturing);
});
