import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  liveTerminalCreateParametersEffectSchema,
  liveTerminalCreateResultEffectSchema,
  liveTerminalObserverEventEffectSchema,
  liveTerminalOutputChunkEffectSchema,
  liveTerminalRequestPayloadEffectSchema,
  liveTerminalSessionEffectSchema,
  liveTerminalSuccessResultEffectSchema,
} from "./live-effect-schema.js";
import { MAX_TERMINAL_RESPONSE_BYTES } from "./live-policy.js";
import {
  MAX_TERMINAL_CHUNK_BYTES,
  MAX_TERMINAL_CHUNK_PAGE_SIZE,
  MAX_TERMINAL_EVENT_PAGE_SIZE,
  MAX_TERMINAL_PAGE_SIZE,
} from "./policy.js";
import {
  TERMINAL_CHUNK_SCHEMA_VERSION,
  TERMINAL_EVENT_SCHEMA_VERSION,
  TERMINAL_SCHEMA_VERSION,
} from "./version.js";

const pageSizeEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(MAX_TERMINAL_PAGE_SIZE),
);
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

const terminalResponseWithinByteLimit = Schema.makeFilter(
  (value: unknown) => encodedJsonBytes(value) <= MAX_TERMINAL_RESPONSE_BYTES,
  { expected: "a terminal result within its encoded response byte cap" },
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
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_TERMINAL_EVENT_PAGE_SIZE),
  ),
  terminalId: protocolIdentifierEffectSchema,
});

export const terminalReadParametersEffectSchema = Schema.Struct({
  afterChunkCursor: aggregateRevisionEffectSchema,
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_TERMINAL_CHUNK_PAGE_SIZE),
  ),
  terminalId: protocolIdentifierEffectSchema,
});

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

export const terminalListResultEffectSchema = Schema.Struct({
  items: Schema.Array(terminalEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_PAGE_SIZE),
  ),
  method: Schema.Literal("terminal.list"),
  nextCursor: Schema.optional(aggregateRevisionEffectSchema),
}).check(terminalResponseWithinByteLimit);

export const terminalShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("terminal.show"),
  terminal: terminalEffectSchema,
}).check(terminalResponseWithinByteLimit);

export const terminalEventsListResultEffectSchema = Schema.Struct({
  headTerminalCursor: aggregateRevisionEffectSchema,
  items: Schema.Array(terminalEventEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_EVENT_PAGE_SIZE),
  ),
  method: Schema.Literal("terminal.events.list"),
  nextTerminalCursor: Schema.optional(aggregateRevisionEffectSchema),
  /** Set when a prune removed events after the caller's cursor. Send `nextTerminalCursor` as `afterTerminalCursor`; with none, send the last item's cursor. On an empty page keep the cursor you sent, and send "0" if you have none. Never send this marker. */
  oldestRetainedCursor: Schema.optional(aggregateRevisionEffectSchema),
  terminalId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.items.every((item) => item.terminalId === value.terminalId) &&
      encodedJsonBytes(value) <= MAX_TERMINAL_RESPONSE_BYTES,
    {
      expected:
        "a terminal event page matching its terminal and response byte cap",
    },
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
  Schema.makeFilter(
    (value) =>
      value.items.every((item) => item.terminalId === value.terminalId) &&
      encodedJsonBytes(value) <= MAX_TERMINAL_RESPONSE_BYTES,
    {
      expected:
        "a terminal output page matching its terminal and response byte cap",
    },
  ),
);

export const terminalRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("terminal.create"),
    parameters: terminalCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.list"),
    parameters: terminalListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.show"),
    parameters: terminalShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.events.list"),
    parameters: terminalEventsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.read"),
    parameters: terminalReadParametersEffectSchema,
  }),
  liveTerminalRequestPayloadEffectSchema,
]);

export const terminalSuccessResultEffectSchema = Schema.Union([
  terminalCreateResultEffectSchema,
  terminalListResultEffectSchema,
  terminalShowResultEffectSchema,
  terminalEventsListResultEffectSchema,
  terminalReadResultEffectSchema,
  liveTerminalSuccessResultEffectSchema,
]).check(terminalResponseWithinByteLimit);
