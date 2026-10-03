import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  connectionAbsolutePathEffectSchema,
  connectionEffectSchema,
  connectionExecutorEffectSchema,
  connectionNameEffectSchema,
  connectionSessionLimitEffectSchema,
  connectionStateEffectSchema,
} from "./request-effect-schema.js";

/** A vendor `--version` token such as `2.1.287`; never free text. */
const versionEffectSchema = Schema.String.check(
  Schema.isPattern(/^\d[0-9A-Za-z.+-]{0,63}$/u),
);
/** The vendor status command's own sign-in method, such as `claude.ai` or `chatgpt`. */
const accountKindEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
);
/** A host and optional port: no scheme, path, query or credentials. */
const endpointHostEffectSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9.[\]:-]{1,260}$/u),
);
const proofEffectSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
const digestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);

/**
 * How the installed CLI reaches a model: its own vendor sign-in, a custom
 * endpoint its config names with a credential helper or key variable, no
 * sign-in, or not known (missing binary, status timeout, unreadable output).
 */
const authEffectSchema = Schema.Literals([
  "custom-endpoint",
  "none",
  "unknown",
  "vendor-login",
]);
const endpointEffectSchema = Schema.Struct({
  /** `helper`: a command the CLI runs for its key; `env-key`: a variable it reads. */
  credential: Schema.Literals(["env-key", "helper"]),
  /** Suggested command; never a credential or helper command. */
  hint: Schema.optional(
    Schema.String.check(
      Schema.isBetweenLength(1, 2300),
      Schema.isPattern(/^[\u0020-\u007E]+$/u),
    ),
  ),
  host: endpointHostEffectSchema,
});
const binaryEffectSchema = Schema.Union([
  Schema.Struct({ found: Schema.Literal(false) }),
  Schema.Struct({
    found: Schema.Literal(true),
    /** Whether the Node's own PATH finds this binary first; approval needs it. */
    onNodePath: Schema.Boolean,
    path: connectionAbsolutePathEffectSchema,
    version: Schema.optional(versionEffectSchema),
  }),
]);
const systemConnectionEffectSchema = Schema.Struct({
  connectionId: id,
  name: connectionNameEffectSchema,
  state: connectionStateEffectSchema,
});

/** What the Node found for one installed vendor CLI; booleans and kinds, no account identity. */
export const detectedExecutorEffectSchema = Schema.Struct({
  accountKind: Schema.optional(accountKindEffectSchema),
  auth: authEffectSchema,
  binary: binaryEffectSchema,
  /** The Node's system-default Connection for this executor, when one exists. */
  connection: Schema.optional(systemConnectionEffectSchema),
  endpoint: Schema.optional(endpointEffectSchema),
  executableApproved: Schema.Boolean,
  executor: connectionExecutorEffectSchema,
  /**
   * For Codex, from `codex debug prompt-input` in a temporary home: `ok` when
   * Maia's worker keys drop the Skills list and multi-agent text, `failed`
   * when they no longer do or Codex rejects them, `inconclusive` when the
   * control render lacks them.
   */
  workerPrompt: Schema.optional(
    Schema.Literals(["failed", "inconclusive", "ok"]),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.auth === "custom-endpoint") === (value.endpoint !== undefined),
    { expected: "an endpoint exactly for a custom-endpoint CLI" },
  ),
  Schema.makeFilter(
    (value) =>
      value.workerPrompt === undefined ||
      (value.executor === "codex-cli" && value.binary.found),
    { expected: "a worker prompt check for an installed Codex CLI" },
  ),
);

const executorPair = <TItem extends Schema.Top>(item: TItem) =>
  Schema.Tuple([item, item]);
const orderedExecutors = (value: {
  readonly executors?: readonly { readonly executor: string }[];
  readonly items?: readonly { readonly executor: string }[];
}): boolean => {
  const listed = value.executors ?? value.items ?? [];
  return (
    listed[0]?.executor === "claude-code" && listed[1]?.executor === "codex-cli"
  );
};

export const connectionDetectParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);
export const connectionDetectResultEffectSchema = Schema.Struct({
  executors: executorPair(detectedExecutorEffectSchema),
  method: Schema.Literal("connection.detect"),
}).check(Schema.makeFilter(orderedExecutors));

/** Why setup leaves an executor alone. */
const skipReasonEffectSchema = Schema.Literals([
  "approval-unavailable",
  "auth-unknown",
  "env-key-endpoint",
  "missing",
  "name-taken",
  "not-on-node-path",
  "settings-endpoint",
  "signed-out",
]);
const plannedConnectionEffectSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    maxConcurrentSessions: connectionSessionLimitEffectSchema,
    name: connectionNameEffectSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("existing"),
    connectionId: id,
    /** The existing Connection's Session slots; setup leaves them as they are. */
    maxConcurrentSessions: connectionSessionLimitEffectSchema,
    name: connectionNameEffectSchema,
  }),
]);
const plannedExecutableEffectSchema = Schema.Struct({
  action: Schema.Literals(["approve", "existing"]),
  path: connectionAbsolutePathEffectSchema,
  version: Schema.optional(versionEffectSchema),
});
/** One executor in a setup plan: what confirming creates, what exists, or why setup leaves it. */
const setupItemEffectSchema = Schema.Struct({
  auth: authEffectSchema,
  connection: Schema.optional(plannedConnectionEffectSchema),
  endpoint: Schema.optional(endpointEffectSchema),
  executable: Schema.optional(plannedExecutableEffectSchema),
  executor: connectionExecutorEffectSchema,
  reason: Schema.optional(skipReasonEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.reason === undefined) ===
      (value.connection !== undefined && value.executable !== undefined),
    { expected: "a planned item or a skip reason" },
  ),
);

const setupInput = {
  commandId: id,
  /** Slots for a Connection this setup creates; Node defaults to 2. */
  maxConcurrentSessions: Schema.optional(connectionSessionLimitEffectSchema),
};
export const connectionSystemPreviewParametersEffectSchema =
  Schema.Struct(setupInput);
export const connectionSystemConfirmParametersEffectSchema = Schema.Struct({
  ...setupInput,
  inputDigest: digestEffectSchema,
  proof: proofEffectSchema,
});
export const connectionSystemPreviewResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  expiresAt: recordedAtEffectSchema,
  inputDigest: digestEffectSchema,
  issuedAt: recordedAtEffectSchema,
  items: executorPair(setupItemEffectSchema),
  /** The slot cap the caller requested, which its confirmation repeats. */
  maxConcurrentSessions: Schema.optional(connectionSessionLimitEffectSchema),
  method: Schema.Literal("connection.system.preview"),
  proof: proofEffectSchema,
}).check(
  Schema.makeFilter(orderedExecutors),
  Schema.makeFilter(
    (value) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt),
  ),
);

/** One executor setup used: its Connection and the receipts of what this command did. */
const confirmedItemEffectSchema = Schema.Struct({
  /** Receipt of the executable approval this command applied; absent when one existed. */
  approvalReceipt: Schema.optional(commandReceiptEffectSchema),
  connection: connectionEffectSchema,
  /** Receipt of the Connection this command created; absent when one existed. */
  connectionReceipt: Schema.optional(commandReceiptEffectSchema),
  executor: connectionExecutorEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.connection.executor === value.executor &&
      value.connection.configRoot.kind === "system-default" &&
      (value.connectionReceipt === undefined ||
        (value.connectionReceipt.target.type === "connection" &&
          value.connectionReceipt.target.id === value.connection.connectionId)),
  ),
);
export const connectionSystemConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  inputDigest: digestEffectSchema,
  items: Schema.Array(confirmedItemEffectSchema).check(Schema.isMaxLength(2)),
  method: Schema.Literal("connection.system.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.executor)).size ===
      value.items.length,
  ),
);

export const connectionSystemRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("connection.detect"),
    parameters: connectionDetectParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.system.preview"),
    parameters: connectionSystemPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.system.confirm"),
    parameters: connectionSystemConfirmParametersEffectSchema,
  }),
]);
export const connectionSystemResultEffectSchema = Schema.Union([
  connectionDetectResultEffectSchema,
  connectionSystemPreviewResultEffectSchema,
  connectionSystemConfirmResultEffectSchema,
]);
