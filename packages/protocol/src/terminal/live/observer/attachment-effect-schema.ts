import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  boundedInt,
  encodedJsonBytes,
  liveTerminalExecutionCapabilityEffectSchema,
} from "../session/effect-schema.js";
import {
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_OBSERVER_CHECK_EVENTS,
  MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES,
  MAX_TERMINAL_OBSERVER_LEASE_MS,
  MAX_TERMINAL_OBSERVER_WAIT_MS,
  MIN_TERMINAL_OBSERVER_LEASE_MS,
} from "../session/index.js";

import {
  liveTerminalObserverEventEffectSchema,
  liveTerminalObserverSnapshotEffectSchema,
} from "./event-effect-schema.js";

export const liveTerminalObserverAttachParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(aggregateRevisionEffectSchema),
  attachId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  requestedLeaseDurationMs: boundedInt(
    MIN_TERMINAL_OBSERVER_LEASE_MS,
    MAX_TERMINAL_OBSERVER_LEASE_MS,
  ),
  terminalId: protocolIdentifierEffectSchema,
});

export const liveTerminalObserverCheckParametersEffectSchema = Schema.Struct({
  afterCursor: aggregateRevisionEffectSchema,
  limit: boundedInt(1, MAX_TERMINAL_OBSERVER_CHECK_EVENTS),
  observerId: protocolIdentifierEffectSchema,
  terminalId: protocolIdentifierEffectSchema,
  waitMilliseconds: boundedInt(0, MAX_TERMINAL_OBSERVER_WAIT_MS),
});

export const liveTerminalObserverDetachParametersEffectSchema = Schema.Struct({
  observerId: protocolIdentifierEffectSchema,
  terminalId: protocolIdentifierEffectSchema,
});

export const liveTerminalObserverResyncParametersEffectSchema = Schema.Struct({
  terminalId: protocolIdentifierEffectSchema,
});

export const liveTerminalObserverAttachResultEffectSchema = Schema.Struct({
  attachId: protocolIdentifierEffectSchema,
  capability: liveTerminalExecutionCapabilityEffectSchema,
  delivery: Schema.Literals(["duplicate", "new"]),
  expiresAt: recordedAtEffectSchema,
  method: Schema.Literal("terminal.observer.attach"),
  observerId: protocolIdentifierEffectSchema,
  renewal: Schema.Literal("successful-check-renews"),
  snapshot: liveTerminalObserverSnapshotEffectSchema,
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
}).check(
  Schema.makeFilter(
    (value) =>
      value.attachId === value.observerId &&
      value.terminalGeneration === value.snapshot.terminal.generation,
    {
      expected:
        "an idempotent observer attachment matching its terminal generation",
    },
  ),
);

export const liveTerminalObserverCheckResultEffectSchema = Schema.Struct({
  capability: liveTerminalExecutionCapabilityEffectSchema,
  events: Schema.Array(liveTerminalObserverEventEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_OBSERVER_CHECK_EVENTS),
  ),
  headCursor: aggregateRevisionEffectSchema,
  leaseExpiresAt: recordedAtEffectSchema,
  method: Schema.Literal("terminal.observer.check"),
  observerId: protocolIdentifierEffectSchema,
  renewal: Schema.Literal("successful-check-renewed"),
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
  timedOut: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (value) =>
      value.events.every(
        (event) =>
          event.terminalId === value.terminalId &&
          event.capability.revocationPolicyRevision ===
            value.capability.revocationPolicyRevision,
      ) &&
      !(value.timedOut && value.events.length > 0) &&
      encodedJsonBytes(value) <= MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES,
    { expected: "a terminal observer check within its response byte cap" },
  ),
);

export const liveTerminalObserverDetachResultEffectSchema = Schema.Struct({
  capability: liveTerminalExecutionCapabilityEffectSchema,
  detached: Schema.Literal(true),
  method: Schema.Literal("terminal.observer.detach"),
  observerId: protocolIdentifierEffectSchema,
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
});

export const liveTerminalObserverResyncResultEffectSchema = Schema.Struct({
  method: Schema.Literal("terminal.observer.resync"),
  snapshot: liveTerminalObserverSnapshotEffectSchema,
});
