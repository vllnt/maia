import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_ROWS,
} from "./terminal-client-port.ts";

export const terminalRendererPolicy = {
  maximumMountedTerminals: 1,
  maximumPendingOutputBytesPerTerminal: 512 * 1024,
  maximumPendingOutputItemsPerTerminal: 128,
  maximumRetainedInputBytesPerMountedTerminal: 2 * 1024 * 1024,
  maximumScrollbackLinesPerMountedTerminal: 5000,
  maximumSearchMatches: 1000,
  maximumSearchQueryBytes: 512,
  maximumTerminalTabs: 16,
  maximumTitleBytes: 512,
  maximumWriteChunkBytes: MAX_TERMINAL_INPUT_CHUNK_BYTES,
  resizeCoalesceWindowMs: 16,
  teardownDeadlineMs: 500,
} as const;

export type TerminalRendererRetentionDecision =
  "accept" | "recreate-from-bounded-snapshot" | "reject-invalid";

export function mountedTerminalRendererCount(input: {
  paneCount: number;
  terminalTabCount: number;
}) {
  if (
    !Number.isSafeInteger(input.paneCount) ||
    input.paneCount < 0 ||
    !Number.isSafeInteger(input.terminalTabCount) ||
    input.terminalTabCount < 0
  ) {
    return 0;
  }
  return Math.min(
    input.paneCount,
    input.terminalTabCount,
    terminalRendererPolicy.maximumMountedTerminals,
  );
}

export function inspectTerminalRendererRetention(input: {
  retainedInputBytes: number;
  retainedLines: number;
}): TerminalRendererRetentionDecision {
  if (
    !Number.isSafeInteger(input.retainedInputBytes) ||
    input.retainedInputBytes < 0 ||
    !Number.isSafeInteger(input.retainedLines) ||
    input.retainedLines < 0
  ) {
    return "reject-invalid";
  }
  return input.retainedInputBytes >
    terminalRendererPolicy.maximumRetainedInputBytesPerMountedTerminal ||
    input.retainedLines >
      terminalRendererPolicy.maximumScrollbackLinesPerMountedTerminal
    ? "recreate-from-bounded-snapshot"
    : "accept";
}

export function isTerminalRendererOutputBatchAllowed(input: {
  bytes: number;
  items: number;
}) {
  return (
    Number.isSafeInteger(input.bytes) &&
    input.bytes >= 0 &&
    input.bytes <=
      terminalRendererPolicy.maximumPendingOutputBytesPerTerminal &&
    Number.isSafeInteger(input.items) &&
    input.items >= 0 &&
    input.items <= terminalRendererPolicy.maximumPendingOutputItemsPerTerminal
  );
}

export function isTerminalRendererWriteChunkAllowed(bytes: Uint8Array) {
  return (
    bytes.byteLength > 0 &&
    bytes.byteLength <= terminalRendererPolicy.maximumWriteChunkBytes
  );
}

export function isTerminalViewportAllowed(viewport: {
  readonly columns: number;
  readonly rows: number;
}) {
  return (
    Number.isSafeInteger(viewport.columns) &&
    viewport.columns >= MIN_TERMINAL_COLUMNS &&
    viewport.columns <= MAX_TERMINAL_COLUMNS &&
    Number.isSafeInteger(viewport.rows) &&
    viewport.rows >= MIN_TERMINAL_ROWS &&
    viewport.rows <= MAX_TERMINAL_ROWS
  );
}

export function isTerminalTitleAllowed(title: string) {
  const bytes = new TextEncoder().encode(title).byteLength;
  return bytes > 0 && bytes <= terminalRendererPolicy.maximumTitleBytes;
}

export function isTerminalSearchQueryAllowed(query: string) {
  const bytes = new TextEncoder().encode(query).byteLength;
  return bytes > 0 && bytes <= terminalRendererPolicy.maximumSearchQueryBytes;
}
