import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The oldest app-server release whose thread/turn protocol Maia qualified. */
export const MINIMUM_CODEX_SESSION_VERSION = [0, 153, 0] as const;

const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

const initializeSchema = Schema.Struct({ userAgent: Schema.String });
const accountSchema = Schema.Struct({
  account: Schema.NullOr(Schema.Unknown),
  requiresOpenaiAuth: Schema.Boolean,
});
const threadSchema = Schema.Struct({
  thread: Schema.Struct({ id: Schema.String }),
});
const turnSchema = Schema.Struct({
  turn: Schema.Struct({
    id: Schema.String,
    status: Schema.Literals([
      "completed",
      "failed",
      "inProgress",
      "interrupted",
    ]),
  }),
});
const itemSchema = Schema.Struct({
  item: Schema.Struct({
    text: Schema.optional(Schema.String),
    type: Schema.String,
  }),
});
const errorSchema = Schema.Struct({
  error: Schema.Struct({ codexErrorInfo: Schema.optional(Schema.Unknown) }),
});
const windowSchema = Schema.NullOr(
  Schema.Struct({
    resetsAt: Schema.NullOr(Schema.Number),
    usedPercent: Schema.Number,
  }),
);
const limitsSchema = Schema.Struct({
  rateLimits: Schema.Struct({
    primary: Schema.optional(windowSchema),
    secondary: Schema.optional(windowSchema),
  }),
});

const invalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("frame_invalid", message);

const versionAtLeast = (version: string): boolean => {
  const parts = version.split(".").map(Number);
  const [major = 0, minor = 0, patch = 0] = parts;
  const [minimumMajor, minimumMinor, minimumPatch] =
    MINIMUM_CODEX_SESSION_VERSION;
  if (major !== minimumMajor) return major > minimumMajor;
  if (minor !== minimumMinor) return minor > minimumMinor;
  return patch >= minimumPatch;
};

export const requireSupportedCodexVersion = (
  result: unknown,
): Effect.Effect<string, NodeRuntimeError> => {
  const userAgent = decodeWith(initializeSchema)(result)?.userAgent;
  const version = /^maia_node\/(\d+\.\d+\.\d+)/u.exec(userAgent ?? "")?.[1];
  if (version === undefined)
    return Effect.fail(invalid("Codex did not report its version."));
  return versionAtLeast(version)
    ? Effect.succeed(version)
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `Codex ${version} is older than the qualified app-server protocol.`,
        ),
      );
};

export const requireCodexAccount = (
  result: unknown,
): Effect.Effect<void, NodeRuntimeError> => {
  const account = decodeWith(accountSchema)(result);
  if (account === undefined)
    return Effect.fail(invalid("Codex returned an invalid account."));
  return account.account === null && account.requiresOpenaiAuth
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "This Codex connection is not signed in. Run 'maia connection login'.",
        ),
      )
    : Effect.void;
};

export const codexThreadId = (
  result: unknown,
): Effect.Effect<string, NodeRuntimeError> => {
  const thread = decodeWith(threadSchema)(result);
  return thread === undefined
    ? Effect.fail(invalid("Codex did not return a thread."))
    : Effect.succeed(thread.thread.id);
};

export const startedCodexTurn = (result: unknown) =>
  decodeWith(turnSchema)(result)?.turn;
export const completedCodexTurn = startedCodexTurn;
export const completedCodexItem = (parameters: unknown) =>
  decodeWith(itemSchema)(parameters)?.item;
export const isCodexUsageLimit = (parameters: unknown): boolean =>
  decodeWith(errorSchema)(parameters)?.error.codexErrorInfo ===
  "usageLimitExceeded";

/** The latest reset among exhausted windows, from `account/rateLimits/read`. */
export const codexLimitResetAt = (result: unknown): string | undefined => {
  const limits = decodeWith(limitsSchema)(result)?.rateLimits;
  const resets = [limits?.primary, limits?.secondary].flatMap((window) =>
    window !== undefined &&
    window !== null &&
    window.usedPercent >= 100 &&
    window.resetsAt !== null
      ? [window.resetsAt]
      : [],
  );
  if (resets.length === 0) return undefined;
  return new Date(Math.max(...resets) * 1000).toISOString();
};
