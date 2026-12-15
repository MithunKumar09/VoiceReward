// Pure recorder state machine (plan section 9). Every event carries the capture generation that produced it.
// Events from an older generation are ignored, so late permission results, timers and recorder callbacks
// cannot change the current capture.

export type RecorderFailure =
  | 'unsupported'
  | 'busy'
  | 'permission_denied'
  | 'device_unavailable'
  | 'too_short'
  | 'too_large'
  | 'interrupted'
  | 'finalize_timeout'
  | 'recorder_error';

export interface FinishedRecording {
  blob: Blob;
  mimeType: string;
  /** Monotonic length from the MediaRecorder start event to the stop request. */
  recordedMs: number;
}

export type RecorderState =
  | { phase: 'idle'; generation: number }
  | { phase: 'permission'; generation: number }
  | { phase: 'recording'; generation: number; startedAt: number | null }
  | { phase: 'finalizing'; generation: number; recordedMs: number }
  | { phase: 'finished'; generation: number; recording: FinishedRecording }
  | { phase: 'failed'; generation: number; reason: RecorderFailure };

export type RecorderEvent =
  | { type: 'request'; generation: number }
  | { type: 'acquired'; generation: number }
  | { type: 'started'; generation: number; at: number }
  | { type: 'stopping'; generation: number; recordedMs: number }
  | { type: 'finished'; generation: number; recording: FinishedRecording }
  | { type: 'failed'; generation: number; reason: RecorderFailure }
  | { type: 'reset'; generation: number };

export const initialRecorderState: RecorderState = { phase: 'idle', generation: 0 };

export function isCapturing(state: RecorderState): boolean {
  return state.phase === 'permission' || state.phase === 'recording' || state.phase === 'finalizing';
}

export function recorderReducer(state: RecorderState, event: RecorderEvent): RecorderState {
  switch (event.type) {
    case 'request':
      // A new generation may start only from a settled state.
      return !isCapturing(state) && event.generation > state.generation
        ? { phase: 'permission', generation: event.generation }
        : state;
    case 'reset':
      return event.generation >= state.generation ? { phase: 'idle', generation: event.generation } : state;
  }
  if (event.generation !== state.generation) return state;
  switch (event.type) {
    case 'acquired':
      return state.phase === 'permission' ? { phase: 'recording', generation: state.generation, startedAt: null } : state;
    case 'started':
      return state.phase === 'recording' && state.startedAt === null ? { ...state, startedAt: event.at } : state;
    case 'stopping':
      return state.phase === 'recording' && state.startedAt !== null
        ? { phase: 'finalizing', generation: state.generation, recordedMs: event.recordedMs }
        : state;
    case 'finished':
      return state.phase === 'finalizing'
        ? { phase: 'finished', generation: state.generation, recording: event.recording }
        : state;
    case 'failed':
      return isCapturing(state) ? { phase: 'failed', generation: state.generation, reason: event.reason } : state;
  }
}
