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
  liveTerminalSessionEffectSchema,
} from "./live/effect-schema.js";
import { MAX_TERMINAL_CHUNK_BYTES } from "./policy.js";
import {
  TERMINAL_CHUNK_SCHEMA_VERSION,
  TERMINAL_EVENT_SCHEMA_VERSION,
  TERMINAL_SCHEMA_VERSION,
} from "./version.js";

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
