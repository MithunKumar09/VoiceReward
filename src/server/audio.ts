import 'server-only';
import { BufferSource, EncodedPacketSink, Input, WEBM } from 'mediabunny';
import { RECORDING_LIMITS } from '../lib/contracts.ts';

export type InspectionFailure =
  | 'size'
  | 'container'
  | 'tracks'
  | 'codec'
  | 'packet'
  | 'order'
  | 'empty'
  | 'tail'
  | 'drift'
  | 'budget'
  | 'duration'
  | 'parse_error';

export type InspectionResult = { ok: true; durationMs: number } | { ok: false; reason: InspectionFailure };

const MAX_PACKETS = 16_384;
const MAX_PACKET_SAMPLES = 5_760; // 120 ms at Opus's 48 kHz reference rate
const DEADLINE_MS = 2_000;
const MAX_TIMELINE_DISCREPANCY_S = 0.5;
const MAX_INITIAL_OFFSET_S = -0.12; // small legitimate negative codec delay
const OVERLAP_TOLERANCE_S = 0.005; // millisecond WebM timestamps round packet boundaries

// RFC 6716 section 3.1: frame size in 48 kHz samples for each TOC configuration number.
const FRAME_SAMPLES = [
  480, 960, 1920, 2880, 480, 960, 1920, 2880, 480, 960, 1920, 2880, // SILK NB/MB/WB: 10/20/40/60 ms
  480, 960, 480, 960, // Hybrid SWB/FB: 10/20 ms
  120, 240, 480, 960, 120, 240, 480, 960, 120, 240, 480, 960, 120, 240, 480, 960 // CELT: 2.5/5/10/20 ms
] as const;

/**
 * Intrinsic Opus packet duration in 48 kHz samples, read from the TOC byte (RFC 6716 sections 3.1-3.2).
 * Returns null for malformed packets or packets longer than 120 ms.
 */
export function opusPacketSamples(packet: Uint8Array): number | null {
  const toc = packet[0];
  if (toc === undefined) return null;
  const code = toc & 0b11;
  let frames: number;
  if (code === 0) frames = 1;
  else if (code < 3) frames = 2;
  else {
    const countByte = packet[1];
    if (countByte === undefined) return null;
    frames = countByte & 0b11_1111;
  }
  const samples = (FRAME_SAMPLES[toc >> 3] ?? 0) * frames;
  return samples > 0 && samples <= MAX_PACKET_SAMPLES ? samples : null;
}

/**
 * Validates an untrusted recording entirely in memory: WebM container, exactly one Opus audio track,
 * ordered packets with plausible intrinsic durations, no unconsumed trailing bytes, and a packet timeline
 * of 9,500-30,500 ms. Container duration metadata is ignored.
 *
 * `bytes` must be a standalone buffer (offset 0, exact length): the trailing-byte check relies on the pinned
 * parser returning packet views into the supplied buffer, as verified for Chromium MediaRecorder output.
 */
export async function inspectRecording(bytes: Uint8Array<ArrayBuffer>): Promise<InspectionResult> {
  if (bytes.byteLength === 0 || bytes.byteLength > RECORDING_LIMITS.maxBytes) return { ok: false, reason: 'size' };
  if (bytes.byteOffset !== 0 || bytes.buffer.byteLength !== bytes.byteLength) {
    throw new TypeError('inspectRecording requires a standalone buffer');
  }
  const startedAt = performance.now();
  const input = new Input({ formats: [WEBM], source: new BufferSource(bytes) });
  try {
    if ((await input.getFormat()) !== WEBM) return { ok: false, reason: 'container' };
    const tracks = await input.getTracks();
    const track = tracks[0];
    if (tracks.length !== 1 || track === undefined || !track.isAudioTrack()) return { ok: false, reason: 'tracks' };
    if ((await track.getCodec()) !== 'opus') return { ok: false, reason: 'codec' };

    let first: number | undefined;
    let end = 0;
    let previous = 0;
    let accumulated = 0;
    let count = 0;
    let last: Uint8Array | undefined;
    for await (const packet of new EncodedPacketSink(track).packets()) {
      if (++count > MAX_PACKETS || performance.now() - startedAt > DEADLINE_MS) return { ok: false, reason: 'budget' };
      const { timestamp, data } = packet;
      const samples = data.byteLength > 0 ? opusPacketSamples(data) : null;
      if (samples === null || !Number.isFinite(timestamp) || timestamp < MAX_INITIAL_OFFSET_S) {
        return { ok: false, reason: 'packet' };
      }
      if (first !== undefined) {
        const gap = timestamp - end;
        if (timestamp < previous || gap < -OVERLAP_TOLERANCE_S || gap > MAX_TIMELINE_DISCREPANCY_S) {
          return { ok: false, reason: 'order' };
        }
      }
      first ??= timestamp;
      const seconds = samples / 48_000;
      end = timestamp + seconds;
      previous = timestamp;
      accumulated += seconds;
      last = data;
    }
    if (first === undefined || last === undefined) return { ok: false, reason: 'empty' };
    // A cut final block leaves bytes the parser silently skips. Require the last packet to end the buffer.
    if (last.buffer !== bytes.buffer || last.byteOffset + last.byteLength !== bytes.byteLength) {
      return { ok: false, reason: 'tail' };
    }
    const timeline = end - first;
    if (Math.abs(timeline - accumulated) > MAX_TIMELINE_DISCREPANCY_S) return { ok: false, reason: 'drift' };
    const durationMs = Math.round(timeline * 1000);
    if (durationMs < RECORDING_LIMITS.minDurationMs || durationMs > RECORDING_LIMITS.maxDurationMs) {
      return { ok: false, reason: 'duration' };
    }
    return { ok: true, durationMs };
  } catch (error) {
    // Malformed untrusted input. Reject without exposing parser details.
    const unrecognized = error instanceof Error && /unsupported or unrecognizable format/i.test(error.message);
    return { ok: false, reason: unrecognized ? 'container' : 'parse_error' };
  } finally {
    input.dispose();
  }
}
