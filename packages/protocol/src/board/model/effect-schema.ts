import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import type { RunLedgerTaskSummary } from "../../run-ledger/index.js";

export const BOARD_SCHEMA_VERSION = "maia.board/v1";

/** What a message may hold until a Node setting says otherwise. */
export const DEFAULT_BOARD_LIMITS = {
  labels: 64,
  links: 10,
  messageBytes: 16 * 1024,
} as const;
/** The ceilings: 4 times each default. A setting never passes one and no field holds more. */
export const MAX_BOARD_MESSAGE_BYTES = 64 * 1024;
export const MAX_BOARD_LINKS = 40;
export const MAX_BOARD_LABELS = 256;
export const MAX_BOARD_PATH_LENGTH = 128;
const MAX_LABEL_KEY_LENGTH = 64;
const MAX_LABEL_VALUE_LENGTH = 128;
const MAX_LINK_TARGET_LENGTH = 256;
const MAX_AGENT_NAME_LENGTH = 64;

const utf8 = new TextEncoder();

/** A topic such as `dev` or `security/triage`: 1 to 4 lowercase segments. */
export const boardPathEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_BOARD_PATH_LENGTH),
  Schema.isPattern(
    /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*){0,3}$/u,
  ),
);

const LANE_STATES = [
  "waiting",
  "ready",
  "claimed",
  "blocked",
  "completed",
  "failed",
  "cancelled",
] as const;

/**
 * The states a Session's tools filter on: every state but intake and
 * review, which a person's views read. The Node accepts every state.
 */
export const boardTaskLaneStateEffectSchema = Schema.Literals(LANE_STATES);

/**
 * What the Node keeps for a thread that is a task. `triage` is intake a
 * person accepts before any claim; `in_review` keeps its claim while a
 * person reviews its work.
 */
export const boardTaskStateEffectSchema = Schema.Literals([
  ...LANE_STATES,
  "triage",
  "in_review",
]);

/** How a Run ledger task's derived state reads on the board: a ledger `blocked` waits for dependencies, and a board `blocked` is a hold for a person. */
export const BOARD_TASK_STATE_OF_LEDGER_STATE = {
  active: "claimed",
  blocked: "waiting",
  ready: "ready",
  stopped: "failed",
  succeeded: "completed",
} as const satisfies Readonly<
  Record<RunLedgerTaskSummary["state"], typeof boardTaskStateEffectSchema.Type>
>;

const boardPrincipalEffectSchema = Schema.Struct({
  id,
  kind: Schema.Literals(["person", "bot"]),
});

/** The name an agent goes by on the board, such as `reviewer`. */
export const boardAgentNameEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_AGENT_NAME_LENGTH),
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/u),
);

/**
 * A principal, or an agent acting for one, shown as `<agent> via <principal>`.
 * `sessionId` names the Session the agent runs in; the Node sets it from the
 * Session's own credential, never a request; an agent named on a principal's request
 * (`--as`) has none. The agent name never adds access: the principal's own
 * grants decide.
 */
export const boardActorEffectSchema = Schema.Union([
  boardPrincipalEffectSchema,
  Schema.Struct({
    agent: boardAgentNameEffectSchema,
    kind: Schema.Literal("session"),
    sessionId: Schema.optional(id),
    via: boardPrincipalEffectSchema,
  }),
]);

/**
 * A code host account a synced change names. A task's activity shows it
 * and nothing else does: never a principal, never a claimant, never granted access.
 */
export const boardExternalActorEffectSchema = Schema.Struct({
  kind: Schema.Literal("external"),
  login: Schema.String.check(
    Schema.isBetweenLength(1, MAX_AGENT_NAME_LENGTH),
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]*$/u),
  ),
  provider: Schema.Literal("github"),
});

export const boardLabelEffectSchema = Schema.Struct({
  key: Schema.String.check(
    Schema.isBetweenLength(1, MAX_LABEL_KEY_LENGTH),
    Schema.isPattern(/^[a-z][a-z0-9_.-]*$/u),
  ),
  value: Schema.String.check(
    Schema.isMaxLength(MAX_LABEL_VALUE_LENGTH),
    Schema.isPattern(/^[^\p{Cc}]*$/u),
  ),
});

const boardLinkEffectSchema = Schema.Struct({
  kind: Schema.Literals(["pull_request", "commit", "session", "node"]),
  target: Schema.String.check(
    Schema.isBetweenLength(1, MAX_LINK_TARGET_LENGTH),
    Schema.isPattern(/^[^\s\p{Cc}]+$/u),
  ),
});

export const boardTextEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_BOARD_MESSAGE_BYTES),
  Schema.makeFilter(
    (value) =>
      utf8.encode(value).byteLength <= MAX_BOARD_MESSAGE_BYTES &&
      !value.includes("\0"),
    {
      expected: `message text of at most ${String(MAX_BOARD_MESSAGE_BYTES)} UTF-8 bytes without NUL`,
    },
  ),
);

/** One board per Workspace, on the Workspace's home Node. */
export const boardEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id,
  schemaVersion: Schema.Literal(BOARD_SCHEMA_VERSION),
  workspaceId: id,
});

/** A root message and its replies; a thread with a `state` is a task. */
export const boardThreadEffectSchema = Schema.Struct({
  boardId: id,
  createdAt: recordedAtEffectSchema,
  id,
  path: boardPathEffectSchema,
  schemaVersion: Schema.Literal(BOARD_SCHEMA_VERSION),
  state: Schema.optional(boardTaskStateEffectSchema),
});

/** A thread's root message shares its thread's `id`. */
export const boardMessageEffectSchema = Schema.Struct({
  /** Absent on a message the Node migrated from the Run ledger, which never recorded its author. */
  author: Schema.optional(boardActorEffectSchema),
  createdAt: recordedAtEffectSchema,
  id,
  labels: Schema.Array(boardLabelEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_LABELS),
  ),
  links: Schema.Array(boardLinkEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_LINKS),
  ),
  schemaVersion: Schema.Literal(BOARD_SCHEMA_VERSION),
  text: boardTextEffectSchema,
  threadId: id,
});

/** The three numeric settings: each from 1 to its ceiling. */
export const boardLimitsEffectSchema = Schema.Struct({
  labels: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_BOARD_LABELS, minimum: 1 }),
  ),
  links: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_BOARD_LINKS, minimum: 1 }),
  ),
  messageBytes: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_BOARD_MESSAGE_BYTES, minimum: 1 }),
  ),
});

type BoardLimits = typeof boardLimitsEffectSchema.Type;

/** The refusal for a message over a limit, naming the limit; undefined when it fits. */
export const boardMessageLimitRefusal = (
  message: {
    readonly labels: readonly unknown[];
    readonly links: readonly unknown[];
    readonly text: string;
  },
  limits: BoardLimits,
): string | undefined => {
  const measured = [
    ["messageBytes", utf8.encode(message.text).byteLength],
    ["links", message.links.length],
    ["labels", message.labels.length],
  ] as const;
  const over = measured.find(([name, size]) => size > limits[name]);
  return over === undefined
    ? undefined
    : `A board message passes its ${over[0]} limit of ${String(limits[over[0]])} (got ${String(over[1])}).`;
};
