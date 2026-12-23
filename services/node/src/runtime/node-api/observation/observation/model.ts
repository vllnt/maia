import { createHash, createHmac } from "node:crypto";

import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import type {
  NodeApiObservationCheckpoint,
  NodeApiObservationFrame,
  NodeApiObservationRecord,
  NodeApiObservationScope,
} from "@maiaos/protocol";
import { type Effect, type Ref, Schema } from "effect";

import type {
  EventJournalSnapshot,
  JournalReader,
} from "../../../../events/index.js";
import type { ObservationCommitSignal } from "../../../../storage/journal/index.js";
import type { NodeRuntimeError } from "../../../errors/index.js";
import type { NodeApiPanelSessions } from "../../panel/index.js";
import type { SessionAttachInput } from "../events-watch/index.js";

/** The operator's bearer, the principal an observation opens as unless its transport names another. */
const OPERATOR_PRINCIPAL_ID = "principal_local";

export const POLICY_REVISION = "0";

export const SUBSCRIBE_DEADLINE = "5 seconds";

export const RECOVERY_READ_DEADLINE = "1 second";

export const CURSOR_PREFIX = "scur_";

const cursorClaimsSchema = Schema.Struct({
  eventCursor: Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)),
  instanceId: Schema.String,
  policyRevision: Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)),
  principalId: Schema.String,
  scopeDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  version: Schema.Literal(1),
});

export type CursorClaims = typeof cursorClaimsSchema.Type;

export const decodeCursorClaims = Schema.decodeUnknownSync(cursorClaimsSchema);

export type NodeApiObservationInput = {
  /**
   * Takes the slots of an established stream once its subscription
   * authenticated, runs it and answers true; answers false when they are full.
   * Absent, the stream runs without slots.
   */
  readonly admit?: (stream: Effect.Effect<void>) => Effect.Effect<boolean>;
  /** The Session item streams `session.attach` reads; without them, attach fails. */
  readonly attach?: SessionAttachInput;
  readonly cursorSigningKey: Uint8Array;
  /** `journalReader` serves `events.watch`; without it, that stream fails. */
  readonly database: {
    readonly journalReader?: JournalReader;
    readonly listObservationRecords: (input: {
      readonly afterCursor: string;
      readonly limit: number;
    }) => Effect.Effect<readonly NodeApiObservationRecord[], NodeRuntimeError>;
    readonly observationCommits: ObservationCommitSignal;
    readonly readEventJournalSnapshot: (
      identities: readonly {
        readonly aggregateId: string;
        readonly aggregateType: string;
      }[],
    ) => Effect.Effect<EventJournalSnapshot, NodeRuntimeError>;
  };
  readonly instanceId: string;
  readonly localCredential: string;
  /**
   * The principal that opened the socket; a cursor names it and resumes for
   * it alone. Absent, the operator's bearer.
   */
  readonly principalId?: string;
  /**
   * Resolves a paired client's credential, presented as the subscription's
   * token, to its live role; a code, a revoked, expired or unknown secret
   * fails. Absent, a socket opens with its own credential alone.
   */
  readonly resolvePairedCredential?:
    NodeApiPanelSessions["resolve"] | undefined;
  /**
   * The pairing role of the principal that opened the socket, which decides
   * the streams it opens. Absent, the operator's bearer, which opens each.
   */
  readonly role?: "operator" | "reader";
};

export type ObservationSession = {
  readonly correlationId: string;
  readonly coverage: NodeApiObservationCheckpoint["coverage"];
  readonly input: NodeApiObservationInput;
  readonly maxBatchRecords: number;
  readonly scopeDigest: string;
  readonly scopes: readonly NodeApiObservationScope[];
  readonly socket: NodeWS.WebSocket;
  readonly streamId: string;
};

export const principalOf = (session: ObservationSession) =>
  session.input.principalId ?? OPERATOR_PRINCIPAL_ID;

export type ObservationPosition = {
  readonly eventCursor: string;
  readonly sequence: bigint;
};

export type ObservationProgress = Ref.Ref<ObservationPosition>;

export type CursorResetReason = Extract<
  NodeApiObservationFrame,
  { readonly kind: "reset" }
>["data"]["reason"];

// Identifiers may contain colons; delimited strings can alias distinct scopes.
const scopeKey = (scope: NodeApiObservationScope): string =>
  JSON.stringify(
    scope.kind === "node"
      ? ["node", scope.instanceId]
      : ["aggregate", scope.aggregateType, scope.aggregateId],
  );

export const digestScopes = (
  scopes: readonly NodeApiObservationScope[],
): string => {
  const canonical = [...scopes].map(scopeKey).sort().join("\n");
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
};

const signCursorClaims = (claims: CursorClaims, secret: Uint8Array): string => {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${CURSOR_PREFIX}${Buffer.from(`${payload}.${signature}`, "utf8").toString("base64url")}`;
};

export const checkpoint = (
  session: ObservationSession,
  eventCursor: string,
): NodeApiObservationCheckpoint => ({
  coverage: session.coverage,
  cursor: signCursorClaims(
    {
      eventCursor,
      instanceId: session.input.instanceId,
      policyRevision: POLICY_REVISION,
      principalId: principalOf(session),
      scopeDigest: session.scopeDigest,
      version: 1,
    },
    session.input.cursorSigningKey,
  ),
  eventCursor,
  instanceId: session.input.instanceId,
  policyRevision: POLICY_REVISION,
  principalId: principalOf(session),
  scopeDigest: session.scopeDigest,
});
