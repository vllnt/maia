export type BuiltSessionPipeCapture = {
  readonly byteLength: number;
  readonly text: string;
};

export type BoundedCapture = {
  readonly bytes: Uint8Array;
  stored: number;
};

export const createBoundedCapture = (maxBytes: number): BoundedCapture => ({
  bytes: new Uint8Array(maxBytes),
  stored: 0,
});

const isUtf8Continuation = (value: number | undefined): boolean =>
  value !== undefined && (value & 192) === 128;

const utf8ThreeByteLength = (
  lead: number,
  second: number | undefined,
  third: number | undefined,
): number => {
  if (lead === 224) {
    return second !== undefined &&
      second >= 160 &&
      second <= 191 &&
      isUtf8Continuation(third)
      ? 3
      : 0;
  }
  if (lead === 237) {
    return second !== undefined &&
      second >= 128 &&
      second <= 159 &&
      isUtf8Continuation(third)
      ? 3
      : 0;
  }
  if ((lead >= 225 && lead <= 236) || lead === 238 || lead === 239) {
    return isUtf8Continuation(second) && isUtf8Continuation(third) ? 3 : 0;
  }
  return 0;
};

const utf8SupplementaryLength = (
  lead: number,
  second: number | undefined,
  rest: readonly [number | undefined, number | undefined],
): number => {
  const [third, fourth] = rest;
  if (lead === 240) {
    return second !== undefined &&
      second >= 144 &&
      second <= 191 &&
      isUtf8Continuation(third) &&
      isUtf8Continuation(fourth)
      ? 4
      : 0;
  }
  if (lead >= 241 && lead <= 243) {
    return isUtf8Continuation(second) &&
      isUtf8Continuation(third) &&
      isUtf8Continuation(fourth)
      ? 4
      : 0;
  }
  if (lead !== 244 || second === undefined || second > 143) return 0;
  return second >= 128 &&
    isUtf8Continuation(third) &&
    isUtf8Continuation(fourth)
    ? 4
    : 0;
};

const utf8FourByteLength = (
  bytes: Uint8Array,
  index: number,
  lead: number,
): number =>
  utf8SupplementaryLength(lead, bytes.at(index + 1), [
    bytes.at(index + 2),
    bytes.at(index + 3),
  ]);

const utf8SequenceLengthAt = (bytes: Uint8Array, index: number): number => {
  const lead = bytes.at(index);
  if (lead === undefined) return 0;
  if (lead < 128) return 1;
  const second = bytes.at(index + 1);
  if (lead >= 194 && lead <= 223) return isUtf8Continuation(second) ? 2 : 0;
  const three = utf8ThreeByteLength(lead, second, bytes.at(index + 2));
  return three > 0 ? three : utf8FourByteLength(bytes, index, lead);
};

const UTF8_SCAN_BLOCK = 256;

const scanUtf8ValidPrefixBlock = (
  bytes: Uint8Array,
  index: number,
  remaining: number,
): number => {
  if (remaining === 0) return index;
  const length = utf8SequenceLengthAt(bytes, index);
  if (length === 0 || index + length > bytes.byteLength) return index;
  return scanUtf8ValidPrefixBlock(bytes, index + length, remaining - 1);
};

const scanUtf8ValidPrefix = (bytes: Uint8Array, index: number): number => {
  const next = scanUtf8ValidPrefixBlock(bytes, index, UTF8_SCAN_BLOCK);
  if (next === index || next >= bytes.byteLength) return next;
  return scanUtf8ValidPrefix(bytes, next);
};

export const utf8ValidPrefixLength = (bytes: Uint8Array): number =>
  scanUtf8ValidPrefix(bytes, 0);

const truncateUtf8Text = (text: string, maxBytes: number): string => {
  const encoded = new TextEncoder().encode(text);
  if (encoded.byteLength <= maxBytes) return text;
  const prefix = utf8ValidPrefixLength(encoded.subarray(0, maxBytes));
  return new TextDecoder("utf-8").decode(encoded.subarray(0, prefix));
};

const ENCODE_WINDOW_UNITS = 64;

const scalarWindowEnd = (text: string, start: number): number => {
  const proposed = Math.min(text.length, start + ENCODE_WINDOW_UNITS);
  if (proposed <= start) return start;
  const last = text.codePointAt(proposed - 1) ?? 0;
  if (last > 65_535 && proposed < text.length) {
    return proposed + 1;
  }
  if (last >= 56_320 && last <= 57_343 && proposed - 1 > start) {
    return proposed - 1;
  }
  return proposed;
};

const encodeNextWindow = (input: {
  readonly capture: BoundedCapture;
  readonly encoder: { readonly encode: (text?: string) => Uint8Array };
  readonly index: number;
  readonly text: string;
}): void => {
  const { capture, encoder, index, text } = input;
  if (index >= text.length || capture.stored >= capture.bytes.byteLength)
    return;
  const end = scalarWindowEnd(text, index);
  if (end <= index) return;
  appendBounded(capture, encoder.encode(text.slice(index, end)));
  encodeNextWindow({ capture, encoder, index: end, text });
};

export const encodeUtf8IntoBounded = (
  text: string,
  capture: BoundedCapture,
): void => {
  encodeNextWindow({ capture, encoder: new TextEncoder(), index: 0, text });
};

export const decodeBoundedUtf8 = (
  bytes: Uint8Array,
  maxBytes: number,
): BuiltSessionPipeCapture => {
  const prefix = utf8ValidPrefixLength(bytes);
  const text = truncateUtf8Text(
    new TextDecoder("utf-8").decode(bytes.subarray(0, prefix)),
    maxBytes,
  );
  return {
    byteLength: bytes.byteLength,
    text,
  };
};

export const appendBounded = (
  capture: BoundedCapture,
  chunk: Uint8Array,
): void => {
  const take = Math.min(
    chunk.byteLength,
    capture.bytes.byteLength - capture.stored,
  );
  if (take <= 0) return;
  capture.bytes.set(chunk.subarray(0, take), capture.stored);
  capture.stored += take;
};

export const snapshotCapture = (
  capture: BoundedCapture,
): BuiltSessionPipeCapture =>
  decodeBoundedUtf8(
    capture.bytes.subarray(0, capture.stored),
    capture.bytes.byteLength,
  );
