export const decodeTerminalBase64 = (value: string): Uint8Array => {
  const decoded = globalThis.atob(value);
  return Uint8Array.from(decoded, (character) => character.codePointAt(0) ?? 0);
};

export const encodeTerminalBase64 = (bytes: Uint8Array): string =>
  globalThis.btoa(
    Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(""),
  );

export const terminalLineFeedCount = (chunks: readonly Uint8Array[]): number =>
  chunks.reduce(
    (total, chunk) =>
      total + chunk.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0),
    0,
  );
