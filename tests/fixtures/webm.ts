// Synthetic WebM/Opus builder for validator tests. Mirrors the Chromium MediaRecorder live layout observed
// in Phase 0: EBML header, unknown-size Segment, Info, Tracks, unknown-size Clusters of SimpleBlocks and no
// Cues. Packets are valid Opus silence frames. This is synthetic media, not a device recording.

/** 20 ms CELT fullband silence frame: TOC config 31, mono, code 0. */
export const OPUS_20MS = Uint8Array.of(0xf8, 0xff, 0xfe);
/** 60 ms packet as Chromium emits it: code 3, three 20 ms CBR frames. */
export const OPUS_60MS = Uint8Array.of(0xfb, 0x03, 0xff, 0xfe, 0xff, 0xfe, 0xff, 0xfe);

export interface WebmOptions {
  /** Packet payload. Defaults to OPUS_60MS. */
  packet?: Uint8Array;
  packetMs?: number;
  count: number;
  /** Extra milliseconds inserted before the packet at the given index. Negative values overlap. */
  shifts?: ReadonlyMap<number, number>;
  docType?: string;
  codecId?: string;
  trackCount?: number;
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((sum, part) => sum + part.byteLength, 0)));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function size(length: number): Uint8Array {
  for (let bytes = 1; bytes <= 8; bytes++) {
    if (length < 2 ** (7 * bytes) - 1) {
      const out = new Uint8Array(bytes);
      let value = length;
      for (let i = bytes - 1; i >= 0; i--) {
        out[i] = value & 0xff;
        value = Math.floor(value / 256);
      }
      out[0] = (out[0] ?? 0) | (1 << (8 - bytes));
      return out;
    }
  }
  throw new RangeError('element too large');
}

const UNKNOWN_SIZE = Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);

function element(id: readonly number[], ...payload: readonly Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([Uint8Array.from(id), size(body.byteLength), body]);
}
function unknownSize(id: readonly number[], ...payload: readonly Uint8Array[]): Uint8Array {
  return concat([Uint8Array.from(id), UNKNOWN_SIZE, ...payload]);
}
function uint(id: readonly number[], value: number): Uint8Array {
  const bytes: number[] = [];
  let rest = value;
  do {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  } while (rest > 0);
  return element(id, Uint8Array.from(bytes));
}
function text(id: readonly number[], value: string): Uint8Array {
  return element(id, new TextEncoder().encode(value));
}
function float(id: readonly number[], value: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, value);
  return element(id, out);
}

function opusHead(): Uint8Array {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode('OpusHead'));
  const view = new DataView(head.buffer);
  head[8] = 1; // version
  head[9] = 1; // channels
  view.setUint16(10, 312, true); // pre-skip
  view.setUint32(12, 48_000, true); // input sample rate
  return head;
}

function trackEntry(number: number, codecId: string): Uint8Array {
  return element([0xae],
    uint([0xd7], number),
    uint([0x73, 0xc5], number),
    uint([0x83], 2),
    text([0x86], codecId),
    element([0x63, 0xa2], opusHead()),
    element([0xe1], float([0xb5], 48_000), uint([0x9f], 1)));
}

export function buildWebm(options: WebmOptions): Uint8Array<ArrayBuffer> {
  const packet = options.packet ?? OPUS_60MS;
  const packetMs = options.packetMs ?? 60;
  const tracks = Array.from({ length: options.trackCount ?? 1 }, (_, i) => trackEntry(i + 1, options.codecId ?? 'A_OPUS'));

  const clusters: Uint8Array[] = [];
  let blocks: Uint8Array[] = [];
  let clusterStart = 0;
  let timestamp = 0;
  const flush = () => {
    if (blocks.length) clusters.push(unknownSize([0x1f, 0x43, 0xb6, 0x75], uint([0xe7], clusterStart), ...blocks));
    blocks = [];
  };
  for (let i = 0; i < options.count; i++) {
    timestamp += options.shifts?.get(i) ?? 0;
    if (blocks.length === 0) clusterStart = timestamp;
    else if (timestamp - clusterStart >= 5_000) {
      flush();
      clusterStart = timestamp;
    }
    const header = new Uint8Array(4);
    header[0] = 0x81; // track 1
    new DataView(header.buffer).setInt16(1, timestamp - clusterStart);
    header[3] = 0x80; // keyframe
    blocks.push(element([0xa3], header, packet));
    timestamp += packetMs;
  }
  flush();

  return concat([
    element([0x1a, 0x45, 0xdf, 0xa3],
      uint([0x42, 0x86], 1), uint([0x42, 0xf7], 1), uint([0x42, 0xf2], 4), uint([0x42, 0xf3], 8),
      text([0x42, 0x82], options.docType ?? 'webm'), uint([0x42, 0x87], 4), uint([0x42, 0x85], 2)),
    unknownSize([0x18, 0x53, 0x80, 0x67],
      element([0x15, 0x49, 0xa9, 0x66], uint([0x2a, 0xd7, 0xb1], 1_000_000), text([0x4d, 0x80], 'test'), text([0x57, 0x41], 'test')),
      element([0x16, 0x54, 0xae, 0x6b], ...tracks),
      ...clusters)
  ]);
}

/** Copies a view into a standalone buffer, as the route's body reader produces. */
export function standalone(view: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(view.byteLength));
  out.set(view);
  return out;
}
