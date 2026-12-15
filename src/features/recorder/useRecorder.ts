'use client';

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { RECORDER_BITS_PER_SECOND, RECORDER_MIME_TYPE, RECORDING_LIMITS } from '../../lib/contracts.ts';
import {
  initialRecorderState,
  recorderReducer,
  type FinishedRecording,
  type RecorderFailure,
  type RecorderState
} from './recorder-state.ts';

const FINALIZE_WATCHDOG_MS = 3_000;
const TIMESLICE_MS = 1_000;

interface Capture {
  generation: number;
  stream: MediaStream | null;
  recorder: MediaRecorder | null;
  chunks: Blob[];
  bytes: number;
  startedAt: number | null;
  stopping: boolean;
  timers: number[];
  detach: (() => void)[];
  releaseLock: (() => void) | null;
}

function supportsCapture(): boolean {
  return typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined'
    && 'mediaDevices' in navigator && typeof navigator.mediaDevices.getUserMedia === 'function'
    && MediaRecorder.isTypeSupported(RECORDER_MIME_TYPE);
}

/** Holds an origin-scoped Web Lock while this tab records, so two tabs never capture at once. */
function acquireRecordingLock(): Promise<(() => void) | null> {
  if (!('locks' in navigator)) return Promise.resolve(() => undefined);
  return new Promise(resolve => {
    void navigator.locks.request('voicereward-recorder', { ifAvailable: true }, lock => {
      if (!lock) {
        resolve(null);
        return undefined;
      }
      return new Promise<void>(release => { resolve(() => { release(); }); });
    });
  });
}

function permissionFailure(error: unknown): RecorderFailure {
  const name = error instanceof DOMException ? error.name : '';
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'permission_denied' : 'device_unavailable';
}

export interface Recorder {
  state: RecorderState;
  start: () => void;
  stop: () => void;
  /** Cancels any capture or clears a finished or failed result. Idempotent. */
  reset: () => void;
}

/** `onFinished` runs from the recorder stop event, never during render. */
export function useRecorder(onFinished: (recording: FinishedRecording) => void): Recorder {
  const [state, dispatch] = useReducer(recorderReducer, initialRecorderState);
  const finishedRef = useRef(onFinished);
  useEffect(() => { finishedRef.current = onFinished; });
  const generationRef = useRef(0);
  const captureRef = useRef<Capture | null>(null);

  /** Releases every resource of a capture exactly once. Safe to call repeatedly and after unmount. */
  const release = useCallback((capture: Capture) => {
    if (captureRef.current === capture) captureRef.current = null;
    for (const timer of capture.timers) window.clearTimeout(timer);
    capture.timers = [];
    for (const detach of capture.detach) detach();
    capture.detach = [];
    const recorder = capture.recorder;
    capture.recorder = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Already stopping.
      }
    }
    for (const track of capture.stream?.getTracks() ?? []) track.stop();
    capture.stream = null;
    capture.chunks = [];
    capture.bytes = 0;
    capture.releaseLock?.();
    capture.releaseLock = null;
  }, []);

  const fail = useCallback((capture: Capture, reason: RecorderFailure) => {
    if (captureRef.current !== capture) return;
    release(capture);
    dispatch({ type: 'failed', generation: capture.generation, reason });
  }, [release]);

  const stopCapture = useCallback((capture: Capture) => {
    const recorder = capture.recorder;
    if (captureRef.current !== capture || capture.stopping || !recorder || capture.startedAt === null) return;
    const recordedMs = Math.round(performance.now() - capture.startedAt);
    if (recordedMs < RECORDING_LIMITS.minElapsedMs) {
      fail(capture, 'too_short');
      return;
    }
    capture.stopping = true;
    dispatch({ type: 'stopping', generation: capture.generation, recordedMs });
    capture.timers.push(window.setTimeout(() => { fail(capture, 'finalize_timeout'); }, FINALIZE_WATCHDOG_MS));
    const onStop = () => {
      if (captureRef.current !== capture) return;
      const blob = new Blob(capture.chunks, { type: recorder.mimeType || RECORDER_MIME_TYPE });
      capture.recorder = null; // already inactive
      if (blob.size === 0 || !blob.type.startsWith('audio/webm')) {
        fail(capture, 'recorder_error');
        return;
      }
      if (blob.size > RECORDING_LIMITS.maxBytes) {
        fail(capture, 'too_large');
        return;
      }
      release(capture);
      const recording: FinishedRecording = { blob, mimeType: blob.type, recordedMs };
      dispatch({ type: 'finished', generation: capture.generation, recording });
      finishedRef.current(recording);
    };
    recorder.addEventListener('stop', onStop, { once: true });
    capture.detach.push(() => { recorder.removeEventListener('stop', onStop); });
    try {
      recorder.stop();
    } catch {
      fail(capture, 'recorder_error');
    }
  }, [fail, release]);

  const start = useCallback(() => {
    if (captureRef.current) return; // one capture at a time, including double taps
    const generation = ++generationRef.current;
    const capture: Capture = {
      generation, stream: null, recorder: null, chunks: [], bytes: 0, startedAt: null, stopping: false,
      timers: [], detach: [], releaseLock: null
    };
    captureRef.current = capture;
    dispatch({ type: 'request', generation });
    if (!supportsCapture()) {
      fail(capture, 'unsupported');
      return;
    }

    void (async () => {
      const releaseLock = await acquireRecordingLock();
      if (captureRef.current !== capture) {
        releaseLock?.();
        return;
      }
      if (!releaseLock) {
        fail(capture, 'busy');
        return;
      }
      capture.releaseLock = releaseLock;

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        });
      } catch (error) {
        fail(capture, permissionFailure(error));
        return;
      }
      if (captureRef.current !== capture) {
        // Cancelled while the permission prompt was open.
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      capture.stream = stream;

      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { mimeType: RECORDER_MIME_TYPE, audioBitsPerSecond: RECORDER_BITS_PER_SECOND });
      } catch {
        fail(capture, 'unsupported');
        return;
      }
      capture.recorder = recorder;

      const listen = (target: EventTarget, type: string, handler: (event: Event) => void) => {
        target.addEventListener(type, handler);
        capture.detach.push(() => { target.removeEventListener(type, handler); });
      };
      const interrupt = () => { fail(capture, 'interrupted'); };

      listen(recorder, 'start', () => {
        if (captureRef.current !== capture) return;
        capture.startedAt = performance.now();
        dispatch({ type: 'started', generation, at: capture.startedAt });
        capture.timers.push(window.setTimeout(() => { stopCapture(capture); }, RECORDING_LIMITS.maxElapsedMs));
      });
      listen(recorder, 'dataavailable', event => {
        const data = (event as BlobEvent).data;
        if (captureRef.current !== capture || data.size === 0) return;
        if (capture.bytes + data.size > RECORDING_LIMITS.maxBytes) {
          fail(capture, 'too_large'); // never keep a truncated prefix
          return;
        }
        capture.bytes += data.size;
        capture.chunks.push(data);
      });
      listen(recorder, 'error', () => { fail(capture, 'recorder_error'); });
      listen(recorder, 'stop', () => {
        if (!capture.stopping) interrupt(); // stopped by the browser, not by us
      });
      for (const track of stream.getAudioTracks()) {
        listen(track, 'ended', interrupt);
        listen(track, 'mute', interrupt);
      }
      listen(document, 'visibilitychange', () => {
        if (document.visibilityState === 'hidden') interrupt();
      });
      listen(window, 'pagehide', interrupt);
      listen(window, 'beforeunload', event => { event.preventDefault(); });

      dispatch({ type: 'acquired', generation });
      try {
        recorder.start(TIMESLICE_MS);
      } catch {
        fail(capture, 'recorder_error');
      }
    })();
  }, [fail, stopCapture]);

  const stop = useCallback(() => {
    const capture = captureRef.current;
    if (capture) stopCapture(capture);
  }, [stopCapture]);

  const reset = useCallback(() => {
    const capture = captureRef.current;
    if (capture) release(capture);
    dispatch({ type: 'reset', generation: ++generationRef.current });
  }, [release]);

  useEffect(() => () => {
    const capture = captureRef.current;
    if (capture) release(capture);
  }, [release]);

  return { state, start, stop, reset };
}
