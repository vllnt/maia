import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { EXECUTOR_IDS } from "../executor/index.js";

import {
  connectionAbsolutePathEffectSchema,
  connectionEffectSchema,
  connectionEndpointHostEffectSchema as endpointHostEffectSchema,
  connectionExecutorEffectSchema,
  connectionNameEffectSchema,
  connectionSessionLimitEffectSchema,
  connectionStateEffectSchema,
} from "./request-effect-schema.js";

/** A vendor `--version` token such as `2.1.287`; never free text. */
export const versionEffectSchema = Schema.String.check(
  Schema.isPattern(/^\d[0-9A-Za-z.+-]{0,63}$/u),
);
/** The vendor status command's own sign-in method, such as `claude.ai` or `chatgpt`. */
const accountKindEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
);
export const proofEffectSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
export const digestEffectSchema = Schema.String.check(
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

/**
 * What Node does about a newer build: tells a person (`notify`, the
 * default), installs a release at least 7 days old itself (`auto`), or
 * stays quiet (`off`).
 */
const upkeepPolicyEffectSchema = Schema.Literals(["auto", "notify", "off"]);
/** A version the public registry named, with where it came from and when Node asked. */
const availableVersionEffectSchema = Schema.Struct({
  checkedAt: recordedAtEffectSchema,
  source: Schema.Literal("npm-registry"),
  version: versionEffectSchema,
});
/**
 * The facts about keeping one CLI current, each apart and each allowed to be
 * unknown: the approved build (and whether it still starts), the build a
 * registry offers, and the person's policy. A proposal names the next step.
 */
const executorUpkeepEffectSchema = Schema.Struct({
  approved: Schema.optional(
    Schema.Struct({
      launchable: Schema.Literals(["unknown", "yes"]),
      version: Schema.optional(versionEffectSchema),
    }),
  ),
  available: Schema.optional(availableVersionEffectSchema),
  policy: upkeepPolicyEffectSchema,
  proposal: Schema.optional(
    Schema.Struct({
      /** A command for the person to run; Maia never runs it. */
      command: Schema.String.check(
        Schema.isBetweenLength(1, 200),
        Schema.isPattern(/^[ -~]+$/u),
      ),
      kind: Schema.Literals(["approve-installed", "update-available"]),
    }),
  ),
}).check(
  Schema.makeFilter(
    (value) => value.policy !== "off" || value.proposal === undefined,
    { expected: "no proposal while the policy is off" },
  ),
);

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
  upkeep: Schema.optional(executorUpkeepEffectSchema),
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
      (value.executor === EXECUTOR_IDS.codex && value.binary.found),
    { expected: "a worker prompt check for an installed Codex CLI" },
  ),
);

/**
 * An integration executor: one setup approves but never signs in or gives a
 * Connection. pi reaches a model through a gateway Connection of its own.
 */
const integrationExecutorEffectSchema = Schema.Literal(EXECUTOR_IDS.pi);
/** What the Node found for one integration executor: its binary and whether its approval holds. */
const detectedIntegrationEffectSchema = Schema.Struct({
  binary: binaryEffectSchema,
  executableApproved: Schema.Boolean,
  executor: integrationExecutorEffectSchema,
});

const executorPair = <TItem extends Schema.Top>(item: TItem) =>
  Schema.Tuple([item, item]);
const orderedExecutors = (value: {
  readonly executors?: readonly { readonly executor: string }[];
  readonly items?: readonly { readonly executor: string }[];
}): boolean => {
  const listed = value.executors ?? value.items ?? [];
  return (
    listed[0]?.executor === EXECUTOR_IDS.claudeCode &&
    listed[1]?.executor === EXECUTOR_IDS.codex
  );
};

export const connectionDetectParametersEffectSchema = Schema.Struct({
  /** Asks for `integrations`, the integration executors, as the flags below ask for theirs. */
  includeIntegrations: Schema.optional(Schema.Boolean),
  /**
   * Asks for the keeping-current facts. A client that predates them decodes
   * detection strictly and would refuse a response that carries them, so the
   * Node adds them when the request asks.
   */
  sessionCli: Schema.optional(Schema.Boolean),
  upkeep: Schema.optional(Schema.Boolean),
});
/**
 * The maia a Session runs, which a request asks for the same way as the
 * upkeep facts: the first one on the Node's PATH, `broken` when
 * `maia --version` fails and `mismatched` when the version it prints, if
 * any, differs from the Node's own.
 */
const sessionCliEffectSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("missing") }),
  Schema.Struct({
    path: connectionAbsolutePathEffectSchema,
    state: Schema.Literals(["broken", "ok"]),
  }),
  Schema.Struct({
    nodeVersion: versionEffectSchema,
    path: connectionAbsolutePathEffectSchema,
    state: Schema.Literal("mismatched"),
    version: Schema.optional(versionEffectSchema),
  }),
]);
export const connectionDetectResultEffectSchema = Schema.Struct({
  executors: executorPair(detectedExecutorEffectSchema),
  integrations: Schema.optional(
    Schema.Tuple([detectedIntegrationEffectSchema]),
  ),
  method: Schema.Literal("connection.detect"),
  sessionCli: Schema.optional(sessionCliEffectSchema),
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
/** One integration executor in a setup plan: the approval confirming applies or keeps, or why setup leaves it. */
const setupIntegrationEffectSchema = Schema.Struct({
  executable: Schema.optional(plannedExecutableEffectSchema),
  executor: integrationExecutorEffectSchema,
  reason: Schema.optional(
    Schema.Literals(["approval-unavailable", "missing", "not-on-node-path"]),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.reason === undefined) === (value.executable !== undefined),
    { expected: "a planned approval or a skip reason" },
  ),
);

const setupInput = {
  commandId: id,
  /** Plans the integration executors too; the confirmation repeats it. */
  includeIntegrations: Schema.optional(Schema.Boolean),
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
  /** The flag the request gave, which its confirmation repeats. */
  includeIntegrations: Schema.optional(Schema.Boolean),
  inputDigest: digestEffectSchema,
  integrations: Schema.optional(Schema.Tuple([setupIntegrationEffectSchema])),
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
  Schema.makeFilter(
    (value) =>
      (value.includeIntegrations === true) ===
      (value.integrations !== undefined),
    { expected: "integrations exactly when the request asked" },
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
  /** Each integration executor setup approved or kept, with the receipt of an approval this command applied. */
  integrations: Schema.optional(
    Schema.Array(
      Schema.Struct({
        approvalReceipt: Schema.optional(commandReceiptEffectSchema),
        executor: integrationExecutorEffectSchema,
      }),
    ).check(Schema.isMaxLength(1)),
  ),
  items: Schema.Array(confirmedItemEffectSchema).check(Schema.isMaxLength(2)),
  method: Schema.Literal("connection.system.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.executor)).size ===
      value.items.length,
  ),
);

const upkeepInput = {
  commandId: id,
  executor: connectionExecutorEffectSchema,
  policy: upkeepPolicyEffectSchema,
};
export const connectionUpkeepRefreshParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);
export const connectionUpkeepRefreshResultEffectSchema = Schema.Struct({
  /**
   * `refreshed` is false when the registry gave no answer this time; any
   * `available` is then the last answer, and a CLI never answered has none.
   */
  executors: executorPair(
    Schema.Struct({
      available: Schema.optional(availableVersionEffectSchema),
      executor: connectionExecutorEffectSchema,
      refreshed: Schema.Boolean,
    }),
  ),
  method: Schema.Literal("connection.upkeep.refresh"),
}).check(Schema.makeFilter(orderedExecutors));
export const connectionUpkeepPreviewParametersEffectSchema =
  Schema.Struct(upkeepInput);
export const connectionUpkeepConfirmParametersEffectSchema = Schema.Struct({
  ...upkeepInput,
  inputDigest: digestEffectSchema,
  proof: proofEffectSchema,
});
export const connectionUpkeepPreviewResultEffectSchema = Schema.Struct({
  actorId: id,
  /** The authorization revision the change applies to; a replaced one fails the confirmation. */
  authorizationRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  commandId: id,
  current: upkeepPolicyEffectSchema,
  executor: connectionExecutorEffectSchema,
  expiresAt: recordedAtEffectSchema,
  inputDigest: digestEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("connection.upkeep.preview"),
  policy: upkeepPolicyEffectSchema,
  /** The policy revision the change applies to; another change fails the confirmation. */
  policyRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  proof: proofEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt),
  ),
);
export const connectionUpkeepConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  executor: connectionExecutorEffectSchema,
  inputDigest: digestEffectSchema,
  method: Schema.Literal("connection.upkeep.confirm"),
  policy: upkeepPolicyEffectSchema,
  policyRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  receipt: commandReceiptEffectSchema,
});

export const connectionSystemRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("connection.detect"),
    parameters: connectionDetectParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.upkeep.refresh"),
    parameters: connectionUpkeepRefreshParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.upkeep.preview"),
    parameters: connectionUpkeepPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.upkeep.confirm"),
    parameters: connectionUpkeepConfirmParametersEffectSchema,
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
  connectionUpkeepRefreshResultEffectSchema,
  connectionUpkeepPreviewResultEffectSchema,
  connectionUpkeepConfirmResultEffectSchema,
  connectionSystemPreviewResultEffectSchema,
  connectionSystemConfirmResultEffectSchema,
]);
