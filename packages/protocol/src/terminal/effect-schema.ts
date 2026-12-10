import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  liveTerminalCreateParametersEffectSchema,
  liveTerminalCreateResultEffectSchema,
  liveTerminalObserverEventEffectSchema,
  liveTerminalOutputChunkEffectSchema,
  liveTerminalRequestPayloadEffectSchema,
  liveTerminalSessionEffectSchema,
  liveTerminalSuccessResultEffectSchema,
} from "./live-effect-schema.js";
import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_OBSERVER_WAIT_MS,
  MAX_TERMINAL_RESPONSE_BYTES,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_ROWS,
} from "./live-policy.js";
import {
  compileTerminalWaitRegex,
  MAX_TERMINAL_CHUNK_BYTES,
  MAX_TERMINAL_CHUNK_PAGE_SIZE,
  MAX_TERMINAL_EVENT_PAGE_SIZE,
  MAX_TERMINAL_PAGE_SIZE,
  MAX_TERMINAL_WAIT_EXCERPT_BYTES,
  MAX_TERMINAL_WAIT_PATTERN_LENGTH,
  MIN_TERMINAL_WAIT_QUIET_MS,
} from "./policy.js";
import {
  TERMINAL_CHUNK_SCHEMA_VERSION,
  TERMINAL_EVENT_SCHEMA_VERSION,
  TERMINAL_SCHEMA_VERSION,
} from "./version.js";

const intRange = (min: number, max: number) =>
  Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(min),
    Schema.isLessThanOrEqualTo(max),
  );
const pageSizeEffectSchema = intRange(1, MAX_TERMINAL_PAGE_SIZE);
const terminalUnavailabilityEffectSchema = Schema.Union([
  Schema.Struct({
    code: Schema.Literal("terminal_containment_unsupported"),
    platform: Schema.Literals(["darwin", "linux"]),
  }),
  Schema.Struct({
    code: Schema.Literal("platform_unsupported"),
    platform: Schema.Literals(["win32", "other"]),
  }),
]);

const decodedBase64ByteLength = (value: string): number => {
  let padding = 0;
  if (value.endsWith("==")) padding = 2;
  else if (value.endsWith("=")) padding = 1;
  return (value.length / 4) * 3 - padding;
};

const encodedJsonBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

const utf8Bytes = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

const isSafeTerminalWaitRegex = (source: string): boolean =>
  compileTerminalWaitRegex(source) !== undefined;

const withinCap = <T>(ok: (v: T) => boolean, expected: string) =>
  Schema.makeFilter(
    (v: T) => ok(v) && encodedJsonBytes(v) <= MAX_TERMINAL_RESPONSE_BYTES,
    { expected },
  );

const unavailableTerminalEffectSchema = Schema.Struct({
  chunkHead: aggregateRevisionEffectSchema,
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: aggregateRevisionEffectSchema,
  schemaVersion: Schema.Literal(TERMINAL_SCHEMA_VERSION),
  state: Schema.Literal("unavailable"),
  unavailability: terminalUnavailabilityEffectSchema,
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: aggregateRevisionEffectSchema,
});

export const terminalEffectSchema = Schema.Union([
  unavailableTerminalEffectSchema,
  liveTerminalSessionEffectSchema,
]);

const terminalCreateRejectedEventEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  eventType: Schema.Literal("terminal.create.rejected"),
  globalCursor: aggregateRevisionEffectSchema,
  payload: Schema.Union([
    Schema.Struct({
      code: Schema.Literal("terminal_containment_unsupported"),
      platform: Schema.Literals(["darwin", "linux"]),
      projectId: protocolIdentifierEffectSchema,
      workspaceId: protocolIdentifierEffectSchema,
      workspaceRevision: aggregateRevisionEffectSchema,
    }),
    Schema.Struct({
      code: Schema.Literal("platform_unsupported"),
      platform: Schema.Literals(["win32", "other"]),
      projectId: protocolIdentifierEffectSchema,
      workspaceId: protocolIdentifierEffectSchema,
      workspaceRevision: aggregateRevisionEffectSchema,
    }),
  ]),
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(TERMINAL_EVENT_SCHEMA_VERSION),
  terminalCursor: aggregateRevisionEffectSchema,
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalEventEffectSchema = Schema.Union([
  terminalCreateRejectedEventEffectSchema,
  liveTerminalObserverEventEffectSchema,
]);

const terminalChunkBytesEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      if (
        value.length === 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
          value,
        )
      ) {
        return false;
      }
      return decodedBase64ByteLength(value) <= MAX_TERMINAL_CHUNK_BYTES;
    },
    { expected: "base64 terminal bytes encoded from at most 32768 bytes" },
  ),
);

const legacyTerminalChunkEffectSchema = Schema.Struct({
  bytesBase64: terminalChunkBytesEffectSchema,
  cursor: aggregateRevisionEffectSchema,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(TERMINAL_CHUNK_SCHEMA_VERSION),
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalChunkEffectSchema = Schema.Union([
  legacyTerminalChunkEffectSchema,
  liveTerminalOutputChunkEffectSchema,
]);

const legacyTerminalCreateParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: Schema.Literal("0"),
  workspaceId: protocolIdentifierEffectSchema,
});

export const terminalCreateParametersEffectSchema = Schema.Union([
  legacyTerminalCreateParametersEffectSchema,
  liveTerminalCreateParametersEffectSchema,
]);

export const terminalListParametersEffectSchema = Schema.Struct({
  afterCursor: aggregateRevisionEffectSchema,
  limit: pageSizeEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

export const terminalShowParametersEffectSchema = Schema.Struct({
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalEventsListParametersEffectSchema = Schema.Struct({
  afterTerminalCursor: aggregateRevisionEffectSchema,
  limit: intRange(1, MAX_TERMINAL_EVENT_PAGE_SIZE),
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalReadParametersEffectSchema = Schema.Struct({
  afterChunkCursor: aggregateRevisionEffectSchema,
  limit: intRange(1, MAX_TERMINAL_CHUNK_PAGE_SIZE),
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalScreenParametersEffectSchema = Schema.Struct({
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalWaitParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(aggregateRevisionEffectSchema),
  pattern: Schema.optional(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_TERMINAL_WAIT_PATTERN_LENGTH),
    ),
  ),
  patternMode: Schema.optional(Schema.Literals(["literal", "regex"])),
  quietMs: Schema.optional(
    intRange(MIN_TERMINAL_WAIT_QUIET_MS, MAX_TERMINAL_OBSERVER_WAIT_MS),
  ),
  terminalId: protocolIdentifierEffectSchema,
  timeoutMs: Schema.optional(intRange(1, MAX_TERMINAL_OBSERVER_WAIT_MS)),
  until: Schema.Literals(["exit", "pattern", "quiet"]),
}).check(
  Schema.makeFilter(
    (v) =>
      v.until === "pattern"
        ? v.pattern !== undefined &&
          v.quietMs === undefined &&
          (v.patternMode !== "regex" || isSafeTerminalWaitRegex(v.pattern))
        : v.pattern === undefined &&
          v.patternMode === undefined &&
          (v.until === "quiet" || v.quietMs === undefined),
    { expected: "a valid terminal wait condition and bounded safe pattern" },
  ),
);

const unavailableTerminalCreateResultEffectSchema = Schema.Struct({
  accepted: Schema.Literal(false),
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("terminal.create"),
  receipt: commandReceiptEffectSchema,
  terminal: unavailableTerminalEffectSchema,
});

export const terminalCreateResultEffectSchema = Schema.Union([
  unavailableTerminalCreateResultEffectSchema,
  liveTerminalCreateResultEffectSchema,
]);

const liveBlockSchema = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  endCursor: Schema.optional(aggregateRevisionEffectSchema),
  endedAt: Schema.optional(recordedAtEffectSchema),
  exitCode: Schema.optional(intRange(0, 255)),
  id: protocolIdentifierEffectSchema,
  startCursor: aggregateRevisionEffectSchema,
  startedAt: recordedAtEffectSchema,
  type: Schema.Literal("block"),
}).check(
  Schema.makeFilter(
    (v) =>
      (v.cwd === undefined ||
        (v.cwd.startsWith("/") &&
          utf8Bytes(v.cwd) <= 512 &&
          !hasControlCharacter(v.cwd))) &&
      (v.endedAt === undefined) === (v.endCursor === undefined) &&
      (v.exitCode === undefined || v.endedAt !== undefined) &&
      (v.endCursor === undefined ||
        BigInt(v.endCursor) >= BigInt(v.startCursor)),
    { expected: "a bounded terminal block" },
  ),
);

const liveSummarySchema = Schema.Struct({
  block: Schema.optional(liveBlockSchema),
  generation: intRange(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
});
const rowMatches = (
  t: { readonly generation?: number; readonly id: string },
  s: { readonly generation: number; readonly terminalId: string },
) =>
  t.id === s.terminalId && "generation" in t && t.generation === s.generation;

export const terminalListResultEffectSchema = Schema.Struct({
  items: Schema.Array(terminalEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_PAGE_SIZE),
  ),
  live: Schema.optional(
    Schema.Array(liveSummarySchema).check(
      Schema.isMaxLength(MAX_TERMINAL_PAGE_SIZE),
    ),
  ),
  method: Schema.Literal("terminal.list"),
  nextCursor: Schema.optional(aggregateRevisionEffectSchema),
}).check(
  withinCap(
    (v) =>
      v.live === undefined ||
      (new Set(v.live.map((s) => s.terminalId)).size === v.live.length &&
        v.live.every((s) => v.items.some((t) => rowMatches(t, s)))),
    "a bounded terminal list result with matching live summaries",
  ),
);

export const terminalShowResultEffectSchema = Schema.Struct({
  live: Schema.optional(liveSummarySchema),
  method: Schema.Literal("terminal.show"),
  terminal: terminalEffectSchema,
}).check(
  withinCap(
    (v) => v.live === undefined || rowMatches(v.terminal, v.live),
    "a bounded terminal show result with matching live summary",
  ),
);

const terminalPageWithinBounds = (expected: string) =>
  withinCap(
    (v: {
      readonly items: readonly { readonly terminalId: string }[];
      readonly terminalId: string;
    }) => v.items.every((item) => item.terminalId === v.terminalId),
    expected,
  );

export const terminalEventsListResultEffectSchema = Schema.Struct({
  headTerminalCursor: aggregateRevisionEffectSchema,
  items: Schema.Array(terminalEventEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_EVENT_PAGE_SIZE),
  ),
  live: Schema.optional(
    Schema.Struct({
      events: Schema.Array(liveBlockSchema).check(Schema.isMaxLength(256)),
      generation: intRange(1, MAX_TERMINAL_GENERATION),
      truncated: Schema.optional(Schema.Boolean),
    }),
  ),
  method: Schema.Literal("terminal.events.list"),
  nextTerminalCursor: Schema.optional(aggregateRevisionEffectSchema),
  /** Set when a prune removed events after the caller's cursor. Send `nextTerminalCursor` as `afterTerminalCursor`; with none, send the last item's cursor. On an empty page keep the cursor you sent, and send "0" if you have none. Never send this marker. */
  oldestRetainedCursor: Schema.optional(aggregateRevisionEffectSchema),
  terminalId: protocolIdentifierEffectSchema,
}).check(
  terminalPageWithinBounds(
    "a terminal event page matching its terminal and response byte cap",
  ),
);

/**
 * Output after the requested cursor that the Node no longer holds: its
 * bounded buffer evicted it, or an earlier Node process took it along
 * (D-175). The page then starts at `oldestAvailableCursor`, or stays empty
 * with the head there when the Node holds no output.
 */
const terminalReadGapEffectSchema = Schema.Struct({
  oldestAvailableCursor: aggregateRevisionEffectSchema,
  reason: Schema.Literal("cursor_expired"),
  recovery: Schema.Literal("resync-required"),
});

export const terminalReadResultEffectSchema = Schema.Struct({
  gap: Schema.optional(terminalReadGapEffectSchema),
  headChunkCursor: aggregateRevisionEffectSchema,
  items: Schema.Array(terminalChunkEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_CHUNK_PAGE_SIZE),
  ),
  method: Schema.Literal("terminal.read"),
  nextChunkCursor: Schema.optional(aggregateRevisionEffectSchema),
  terminalId: protocolIdentifierEffectSchema,
}).check(
  terminalPageWithinBounds(
    "a terminal output page matching its terminal and response byte cap",
  ),
);

const MAX_TERMINAL_SCREEN_TITLE_BYTES = 512;

export const terminalScreenResultEffectSchema = Schema.Struct({
  altScreen: Schema.Boolean,
  cols: intRange(MIN_TERMINAL_COLUMNS, MAX_TERMINAL_COLUMNS),
  cursor: Schema.Struct({
    col: intRange(0, MAX_TERMINAL_COLUMNS - 1),
    row: intRange(0, MAX_TERMINAL_ROWS - 1),
    visible: Schema.Boolean,
  }),
  cursorSeq: aggregateRevisionEffectSchema,
  method: Schema.Literal("terminal.screen"),
  rows: Schema.Array(Schema.String).check(
    Schema.isMinLength(MIN_TERMINAL_ROWS),
    Schema.isMaxLength(MAX_TERMINAL_ROWS),
  ),
  rowsCount: intRange(MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS),
  terminalId: protocolIdentifierEffectSchema,
  title: Schema.String,
  truncated: Schema.Boolean,
}).check(
  withinCap(
    (v) =>
      v.rows.length === v.rowsCount &&
      v.cursor.row < v.rowsCount &&
      v.cursor.col < v.cols &&
      utf8Bytes(v.title) <= MAX_TERMINAL_SCREEN_TITLE_BYTES,
    "a bounded terminal screen snapshot matching its dimensions",
  ),
);

export const terminalWaitResultEffectSchema = Schema.Struct({
  cursor: aggregateRevisionEffectSchema,
  excerpt: Schema.String,
  exitCode: Schema.optional(intRange(0, 255)),
  gap: Schema.optional(terminalReadGapEffectSchema),
  method: Schema.Literal("terminal.wait"),
  reason: Schema.Literals(["exit", "pattern", "quiet", "timeout"]),
  signal: Schema.optional(
    Schema.Literals(["hangup", "interrupt", "kill", "terminate", "unknown"]),
  ),
  terminalId: protocolIdentifierEffectSchema,
}).check(
  withinCap(
    (v) =>
      utf8Bytes(v.excerpt) <= MAX_TERMINAL_WAIT_EXCERPT_BYTES &&
      (v.reason === "exit" ||
        (v.exitCode === undefined && v.signal === undefined)),
    "a bounded terminal wait result",
  ),
);

const request = <TMethod extends string, TParameters extends Schema.Top>(
  method: TMethod,
  parameters: TParameters,
) => Schema.Struct({ method: Schema.Literal(method), parameters });

export const terminalRequestPayloadEffectSchema = Schema.Union([
  request("terminal.create", terminalCreateParametersEffectSchema),
  request("terminal.list", terminalListParametersEffectSchema),
  request("terminal.show", terminalShowParametersEffectSchema),
  request("terminal.events.list", terminalEventsListParametersEffectSchema),
  request("terminal.read", terminalReadParametersEffectSchema),
  request("terminal.screen", terminalScreenParametersEffectSchema),
  request("terminal.wait", terminalWaitParametersEffectSchema),
  liveTerminalRequestPayloadEffectSchema,
]);

export const terminalSuccessResultEffectSchema = Schema.Union([
  terminalCreateResultEffectSchema,
  terminalListResultEffectSchema,
  terminalShowResultEffectSchema,
  terminalEventsListResultEffectSchema,
  terminalReadResultEffectSchema,
  terminalScreenResultEffectSchema,
  terminalWaitResultEffectSchema,
  liveTerminalSuccessResultEffectSchema,
]).check(
  withinCap(
    () => true,
    "a terminal result within its encoded response byte cap",
  ),
);
