import type {
  LocalNodeRequestOptions,
  LocalNodeStatusResult,
  ProtocolError,
} from "@maiaos/sdk";
import { protocolErrorSchema } from "@maiaos/sdk";
import type {
  DiscoveredNodeApiEffectConnection,
  LocalNodeEffectClient,
  NodeApiEffectDiscoveryOptions,
  NodeBridge,
  NodeDiscoveryFailure,
  SessionNodeApiEffectOptions,
} from "@maiaos/sdk/node/effect";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

export type CliMutationRecovery = {
  readonly commandId: string;
  readonly profile?: string;
};

export type CliNodeResult<TValue> =
  | {
      readonly error: ProtocolError;
      readonly ok: false;
      readonly recovery?: CliMutationRecovery;
    }
  | { readonly ok: true; readonly value: TValue };

/**
 * What a command needs of a Node: its client and status. A local Node also
 * has a descriptor; a remote Node reached over the SSH bridge has none.
 */
export type CliNodeConnection = Pick<
  DiscoveredNodeApiEffectConnection,
  "client" | "status"
> & {
  /** A Session's attach stream over the bridge, when the remote Node's bridge carries it. */
  readonly attachSession?: NodeBridge["attachSession"];
};

/** Opens the Node a command addresses; the SDK's Effect discovery by default. */
export type CliNodeConnector = (
  options: NodeApiEffectDiscoveryOptions,
) => Effect.Effect<CliNodeConnection, unknown, SecureRandom.SecureRandom>;

/** A CLI identifier from the SecureRandom service: `<prefix>_` and 32 hexadecimal digits. */
export const newCliIdentifier = (
  prefix: "command" | "request",
): Effect.Effect<string, never, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const crypto = yield* SecureRandom.SecureRandom;
    const uuid = yield* Effect.orDie(crypto.uuidV4());
    return `${prefix}_${uuid.replaceAll("-", "")}`;
  });

/** The caller's command ID, or a fresh one that a retry must reuse. */
export const commandIdentifier = (
  commandId: string | undefined,
): Effect.Effect<string, never, SecureRandom.SecureRandom> =>
  commandId === undefined
    ? newCliIdentifier("command")
    : Effect.succeed(commandId);

/**
 * Parsed input whose `commandId` key is present but empty gets a fresh
 * command ID in the same key position; other input passes unchanged.
 */
export const fillCommandIdentifier = (
  input: unknown,
): Effect.Effect<unknown, never, SecureRandom.SecureRandom> =>
  typeof input === "object" &&
  input !== null &&
  "commandId" in input &&
  input.commandId === undefined
    ? Effect.map(newCliIdentifier("command"), (commandId) => ({
        ...input,
        commandId,
      }))
    : Effect.succeed(input);

const testRuntimeRootMissing = () =>
  new Error(
    "In test mode, config.toml in MAIA_HOME must set runtime.root, so no test reaches a real Node.",
  );

/**
 * Discovery options of every command. The SDK's discovery reads
 * `runtime.root` of the profile's `config.toml` itself. In test mode the
 * file must set it, and the options carry the Node origin to prove the suite
 * over a private-network reach listener (D-230). A release build defines
 * `MAIA_RELEASE_BUILD`, which folds this branch away with the names it reads
 * (`scripts/lib/release-build.mjs`).
 */
const cliDiscoveryOptions = (
  profile?: string,
): Effect.Effect<NodeApiEffectDiscoveryOptions, unknown> =>
  typeof MAIA_RELEASE_BUILD === "undefined"
    ? Effect.gen(function* () {
        const testMode = yield* Config.option(Config.String("MAIA_TEST_MODE"));
        if (Option.getOrUndefined(testMode) !== "1") return {};
        const runtimeRoot = yield* Effect.promise(
          () => import("./runtime-root.js"),
        ).pipe(
          Effect.flatMap((module) => module.configuredRuntimeRoot(profile)),
        );
        if (runtimeRoot === undefined)
          return yield* Effect.fail(testRuntimeRootMissing());
        const origin = yield* Config.option(
          Config.String("MAIA_CLI_TEST_NODE_ORIGIN"),
        );
        return Option.isSome(origin) ? { origin: origin.value } : {};
      })
    : Effect.succeed({});

/** The SDK's discovery of this machine's Node. */
export const connectLocalNode: CliNodeConnector = (options) =>
  Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
    Effect.flatMap((sdk) => sdk.connectNodeApiEffect(options)),
  );

/**
 * A local failure that is already the protocol error the command reports; a
 * failed discovery keeps the SDK's reason beside it.
 */
export class CliLocalNodeError extends Data.TaggedError("CliLocalNodeError")<{
  readonly error: ProtocolError;
  /** The SDK found a folder no Node can ever create (`NodeDiscoveryFailure`). */
  readonly folderUnusable?: true;
  readonly reason?: NodeDiscoveryFailure["reason"];
}> {}

// The protocol's SESSION_CREDENTIAL_VARIABLE and SESSION_NODE_ORIGIN_VARIABLE.
const SESSION_CREDENTIAL_VARIABLE = "MAIA_SESSION_CREDENTIAL";
const SESSION_NODE_ORIGIN_VARIABLE = "MAIA_NODE_ORIGIN";
// The SDK enforces the same exact loopback origin; this check names the error.
const SESSION_NODE_ORIGIN = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u;

const sessionLaunchInvalid = () =>
  new CliLocalNodeError({
    error: {
      code: "configuration_invalid",
      message: `${SESSION_CREDENTIAL_VARIABLE} is set without a valid ${SESSION_NODE_ORIGIN_VARIABLE}.`,
      retryable: false,
    },
  });
const sessionRemoteDenied = () =>
  new CliLocalNodeError({
    error: {
      code: "role_denied",
      message: "A Session credential cannot address another Node with --node.",
      retryable: false,
    },
  });

/** Attached operations use this machine's invocation channel, never a remote Node's. */
const remoteDiscoveryDenied = () =>
  new CliLocalNodeError({
    error: {
      code: "invalid_argument",
      message: "Attached Session operations cannot run with --node.",
      retryable: false,
    },
  });

const sessionAttachmentDenied = () =>
  new CliLocalNodeError({
    error: {
      code: "role_denied",
      message: "A Session credential cannot run attached operations.",
      retryable: false,
    },
  });

/** Whether this process holds a Session credential; the Node alone decides what it may do. */
export const holdsSessionCredential: Effect.Effect<boolean> = Effect.map(
  Config.option(Config.String(SESSION_CREDENTIAL_VARIABLE)),
  Option.isSome,
).pipe(Effect.orElseSucceed(() => false));

/**
 * The credential and Node origin of an executor Session's launch
 * environment. With a credential, the CLI acts as that Session and no
 * other: a missing or invalid origin fails closed and never falls back to
 * the operator's profile.
 */
const environmentSessionLaunch: Effect.Effect<
  Option.Option<SessionNodeApiEffectOptions>,
  unknown
> = Effect.gen(function* () {
  const credential = yield* Config.option(
    Config.String(SESSION_CREDENTIAL_VARIABLE),
  );
  const origin = yield* Config.option(
    Config.String(SESSION_NODE_ORIGIN_VARIABLE),
  );
  if (Option.isNone(credential) && Option.isNone(origin)) return Option.none();
  if (
    Option.isNone(credential) ||
    Option.isNone(origin) ||
    !SESSION_NODE_ORIGIN.test(origin.value)
  )
    return yield* Effect.fail(sessionLaunchInvalid());
  return Option.some({ credential: credential.value, origin: origin.value });
});

/**
 * Where `maia mcp --worker` finds its Session: the credential file the Node
 * writes and rotates (D-478, G1) and the Node's exact loopback origin. The
 * arguments name a path, never the credential.
 */
export type SessionCredentialFile = {
  readonly origin: string;
  readonly path: string;
};

/** The file's credential, read again for each connection so a rotation takes effect at once. */
const fileSessionLaunch = (file: SessionCredentialFile) =>
  SESSION_NODE_ORIGIN.test(file.origin)
    ? Effect.all([
        Effect.promise(() => import("@maiaos/sdk/node/effect")),
        Effect.promise(
          () => import("@effect/platform-node-shared/NodeFileSystem"),
        ),
      ]).pipe(
        Effect.flatMap(([sdk, nodeFileSystem]) =>
          sdk
            .readSessionCredentialFileEffect(file.path)
            .pipe(Effect.provide(nodeFileSystem.layer)),
        ),
        Effect.map((credential) =>
          Option.some({ credential, origin: file.origin }),
        ),
      )
    : Effect.fail(sessionLaunchInvalid());

const sessionLaunchOf = (
  file: SessionCredentialFile | undefined,
): Effect.Effect<Option.Option<SessionNodeApiEffectOptions>, unknown> =>
  file === undefined ? environmentSessionLaunch : fileSessionLaunch(file);

const connectSession = (options: SessionNodeApiEffectOptions) =>
  Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
    Effect.flatMap((sdk) => sdk.connectSessionNodeApiEffect(options)),
  );

const LOCAL_DEADLINE_ERROR: ProtocolError = {
  code: "deadline_exceeded",
  message: "Local request expired before dispatch.",
  retryable: true,
};
const LOCAL_OUTCOME_UNKNOWN_ERROR: ProtocolError = {
  code: "outcome_unknown",
  message: "Local request outcome unknown.",
  retryable: false,
};
const LOCAL_SATURATED_ERROR: ProtocolError = {
  code: "saturated",
  message: "Local node saturated.",
  retryable: true,
};
/** The SDK refused the Node's answer: the same request gets the same answer, so a retry cannot help. */
const LOCAL_INVALID_RESPONSE_ERROR: ProtocolError = {
  code: "invalid_response",
  message: "The Node's answer did not match the request.",
  retryable: false,
};

const maiaClientErrorCode = (error: unknown): string | undefined => {
  if (
    !(error instanceof Error) ||
    error.name !== "MaiaClientError" ||
    !("code" in error) ||
    typeof error.code !== "string"
  )
    return undefined;
  return error.code;
};

const profileOption = (profile: string | undefined): string =>
  profile === undefined ? "" : ` --profile ${profile}`;

const startNode = (profile: string | undefined): string =>
  `maia-node${profileOption(profile)}`;

/** Starts the Node in the background and waits until it answers ready. */
const startInBackground = (profile: string | undefined): string =>
  `maia${profileOption(profile)} node start`;

/** What to fix when no Node can create its folder: the root the profile names. */
const unusableRoot = (profile: string | undefined): string =>
  `Set runtime.root in the profile's config.toml to a folder Maia can create, then check: maia${profileOption(profile)} doctor`;

/**
 * The one command a person types after a discovery failure, per SDK reason.
 * With nothing running, `maia node start` starts the Node in the background
 * and waits until it answers ready, so the person keeps the terminal. A Node writes its folder, credential and descriptor again on every start,
 * so a restart repairs an unsafe or invalid one, or names why it cannot.
 * A Node that refused the check is running, so the command restarts it.
 */
const nextCommand = (
  reason: NodeDiscoveryFailure["reason"],
  profile: string | undefined,
): string => {
  switch (reason) {
    case "credential_invalid":
    case "discovery_invalid":
    case "node_refused":
      return `Restart the Node: ${startNode(profile)}`;
    case "endpoint_invalid":
    case "profile_invalid":
      return `Check this machine: maia${profileOption(profile)} doctor`;
    case "transport_failed":
      return `Start the Node: ${startInBackground(profile)}`;
  }
};

/**
 * The error of a failed discovery: the SDK's sentence, which names no path
 * and no credential, and one command to type.
 */
export const discoveryUnavailable = (
  failure: NodeDiscoveryFailure,
  profile: string | undefined,
): ProtocolError => ({
  code: "node_unavailable",
  message: `The local Maia node is unavailable: ${failure.message} ${failure.folderUnusable === true ? unusableRoot(profile) : nextCommand(failure.reason, profile)}`,
  retryable: true,
});

/** `error`, or what to report in its place when the SDK names it a failed discovery. */
const explained = (error: unknown, profile: string | undefined) =>
  Effect.map(
    Effect.promise(() => import("@maiaos/sdk/node/effect")),
    (sdk) => {
      const failure = sdk.discoveryFailureOf(error);
      return failure === undefined
        ? error
        : new CliLocalNodeError({
            error: discoveryUnavailable(failure, profile),
            ...(failure.folderUnusable === true
              ? { folderUnusable: true }
              : {}),
            reason: failure.reason,
          });
    },
  );

/** A failed local discovery reports why and what to type; any other failure passes unchanged. */
const explainingDiscovery =
  (connector: CliNodeConnector): CliNodeConnector =>
  (options) =>
    Effect.catch(connector(options), (error) =>
      Effect.flatMap(explained(error, options.profile), Effect.fail),
    );

/** The `node_unavailable` error a failed local discovery carries, if `error` is one. */
export const discoveryError = (error: unknown): ProtocolError | undefined =>
  error instanceof CliLocalNodeError && error.error.code === "node_unavailable"
    ? error.error
    : undefined;

/** Whether a failed local discovery found a folder no Node can ever create. */
export const discoveryFolderUnusable = (error: unknown): boolean =>
  error instanceof CliLocalNodeError && error.folderUnusable === true;

/** The SDK's reason for a failed local discovery, if `error` is one. */
export const discoveryReason = (
  error: unknown,
): NodeDiscoveryFailure["reason"] | undefined =>
  error instanceof CliLocalNodeError ? error.reason : undefined;

const localOperationError = (code: string): ProtocolError | undefined => {
  if (code === "deadline_exceeded") return LOCAL_DEADLINE_ERROR;
  if (code === "invalid_response") return LOCAL_INVALID_RESPONSE_ERROR;
  if (code === "outcome_unknown") return LOCAL_OUTCOME_UNKNOWN_ERROR;
  if (code === "saturated") return LOCAL_SATURATED_ERROR;
  return undefined;
};

/**
 * What the CLI says for an answer the Node did not write. The SDK builds a
 * `protocol_incompatible` answer when the Node refuses a request this CLI's
 * contract validated: the two run different builds.
 */
const builtAnswerMessage = (code: string): string =>
  code === "protocol_incompatible"
    ? "This CLI and the Node run different builds of Maia, and the Node refused a request it does not know. Update one of them so both run the same release."
    : `The request ended with '${code}'; the Node sent no message of its own.`;

/** The answer inside a failed request, whoever built it. */
const answerOf = (error: unknown): ProtocolError | undefined => {
  const remoteError =
    error instanceof Error && "remoteError" in error
      ? error.remoteError
      : undefined;
  const parsed = protocolErrorSchema.safeParse(remoteError);
  return parsed.success ? parsed.data : undefined;
};

/**
 * The Node's own answer inside a failed request, when the Node gave one. The
 * SDK marks an answer it or its bridge built `synthetic`, and an error of an
 * older SDK copy carries no mark: as the SDK's classifier does, neither
 * counts as the Node's.
 */
export const nodeAnswerOf = (error: unknown): ProtocolError | undefined =>
  Predicate.hasProperty(error, "synthetic") && error.synthetic === false
    ? answerOf(error)
    : undefined;

/**
 * The error a failed connection or operation reports: the Node's own answer
 * when it gave one. An answer the SDK or its bridge built keeps its code and
 * retry advice, with the CLI's own text for its message.
 */
export const operationError = (error: unknown): ProtocolError => {
  if (error instanceof CliLocalNodeError) return error.error;
  const answer = answerOf(error);
  if (answer !== undefined)
    return nodeAnswerOf(error) === undefined
      ? { ...answer, message: builtAnswerMessage(answer.code) }
      : answer;
  const clientErrorCode = maiaClientErrorCode(error);
  if (clientErrorCode === "invalid_request" && error instanceof Error) {
    return {
      code: "invalid_argument",
      message: error.message,
      retryable: false,
    };
  }
  if (clientErrorCode !== undefined) {
    const local = localOperationError(clientErrorCode);
    if (local !== undefined) return local;
  }
  return {
    code: "node_unavailable",
    message:
      "The local Maia node is unavailable: start it with 'maia node start', then retry.",
    retryable: true,
  };
};

export const outcomeCanBeAmbiguous = (error: unknown): boolean =>
  maiaClientErrorCode(error) === "outcome_unknown";

const MAX_INPUT_ISSUE_LENGTH = 512;

/**
 * Names the fields that failed, never their values (the protocol schemas do
 * not report input), so a coordinator can fix its call without guessing.
 */
const inputIssue = (error: unknown): string => {
  const text =
    Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
      ? error.message.replaceAll(/\s*\n\s*/gu, " ").trim()
      : "";
  if (text === "") return "";
  return `: ${text.length > MAX_INPUT_ISSUE_LENGTH ? `${text.slice(0, MAX_INPUT_ISSUE_LENGTH)}…` : text}`;
};

export const invalidNodeInput = <TValue>(
  schemaError?: unknown,
): Effect.Effect<CliNodeResult<TValue>> =>
  Effect.succeed({
    error: {
      code: "invalid_argument",
      message: `The command input is invalid${inputIssue(schemaError)}.`,
      retryable: false,
    },
    ok: false,
  });

export type ParameterSchema<TParameters> = {
  readonly safeParse: (
    input: unknown,
  ) =>
    | { readonly data: TParameters; readonly success: true }
    | { readonly error?: unknown; readonly success: false };
};

/** A Node operation of a command: never fails; its result carries the Node's error. */
export type CliNodeEffect<TValue> = Effect.Effect<
  CliNodeResult<TValue>,
  never,
  SecureRandom.SecureRandom
>;

/**
 * The revision a change expects: the one the person named, or else the one
 * `read` shows now. A named revision reads nothing. The Node still compares
 * the revision when it applies the change, so a target changed after the read
 * stays untouched and the call fails.
 */
export const revisionOrCurrent = <TShown>(
  named: string | undefined,
  read: () => CliNodeEffect<TShown>,
  revisionOf: (shown: TShown) => CliNodeResult<string>,
): CliNodeEffect<string> =>
  named === undefined
    ? Effect.map(read(), (shown) =>
        shown.ok ? revisionOf(shown.value) : shown,
      )
    : Effect.succeed({ ok: true, value: named });

/**
 * A change at the revision the person named, or else at the one `read` shows
 * now. After a conflict on a revision the command read itself, it reads once
 * more: when the revision moved, the message gives both revisions and the
 * command to run again, which reads anew. A conflict that leaves the revision
 * unchanged, and every conflict on a named revision, keeps the Node's own
 * message. `retry` is the whole command to run again. A caller whose command
 * takes an option that `retry` would leave out gives none, and the message
 * then names no command.
 */
export const changeAtRevision = <TShown, TValue>(
  named: string | undefined,
  input: {
    readonly change: (revision: string) => CliNodeEffect<TValue>;
    readonly read: () => CliNodeEffect<TShown>;
    readonly retry?: string;
    readonly revisionOf: (shown: TShown) => CliNodeResult<string>;
  },
): CliNodeEffect<TValue> =>
  Effect.gen(function* () {
    const { change, read, retry, revisionOf } = input;
    const expected = yield* revisionOrCurrent(named, read, revisionOf);
    if (!expected.ok) return expected;
    const changed = yield* change(expected.value);
    if (named !== undefined || changed.ok) return changed;
    if (changed.error.code !== "storage_conflict") return changed;
    const now = yield* revisionOrCurrent(undefined, read, revisionOf);
    if (!now.ok || now.value === expected.value) return changed;
    const again = retry === undefined ? "the command" : `'maia ${retry}'`;
    const message = `The revision changed after this command read it (${expected.value}, now ${now.value}). Run ${again} again.`;
    return { ...changed, error: { ...changed.error, message } };
  });

export type CliNodeOperations = {
  /**
   * The same operations as an external coordinator (`maia mcp`): the Node
   * then admits the coordinator tool operations and no others.
   */
  readonly asCoordinator: () => CliNodeOperations;
  /**
   * Requires this launch's Session credential, even when both variables are
   * missing; with `file`, the credential that file holds at each connection.
   */
  readonly asSession: (file?: SessionCredentialFile) => CliNodeOperations;
  readonly readStatus: (
    includeHostHealth?: true,
  ) => Effect.Effect<LocalNodeStatusResult, unknown, SecureRandom.SecureRandom>;
  /** The connector reaches a remote Node, whose bridge carries a Session's stream. */
  readonly remote: boolean;
  /** Runs an operation on the connected Node, with the connection itself. */
  readonly runConnectionOperation: <TValue>(
    operation: (
      connection: CliNodeConnection,
    ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  ) => CliNodeEffect<TValue>;
  readonly runDiscoveryOperation: <TValue>(
    operation: (
      options: NodeApiEffectDiscoveryOptions,
    ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
    recovery?: CliMutationRecovery,
  ) => CliNodeEffect<TValue>;
  readonly runNodeClientOperation: <TValue>(
    operation: (
      client: LocalNodeEffectClient,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<TValue, unknown>,
    recovery?: CliMutationRecovery,
  ) => CliNodeEffect<TValue>;
  // eslint-disable-next-line max-params -- Input, validator, SDK operation, and optional recovery are the established boundary.
  readonly runValidatedNodeOperation: <TParameters, TValue>(
    input: unknown,
    schema: ParameterSchema<TParameters>,
    operation: (
      client: LocalNodeEffectClient,
      parameters: TParameters,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<TValue, unknown>,
    recovery?: CliMutationRecovery,
  ) => CliNodeEffect<TValue>;
};

export type CliNodeOperationsOptions = {
  readonly connector?: CliNodeConnector;
  readonly discoveryOptions?:
    | Effect.Effect<NodeApiEffectDiscoveryOptions, unknown>
    | NodeApiEffectDiscoveryOptions;
  /** The connector reaches a remote Node (`--node`), which a Session may not address. */
  readonly remote?: boolean;
  readonly requireSession?: boolean;
  /** The Session's credential file in place of its launch environment. */
  readonly sessionFile?: SessionCredentialFile;
};

/** How dependencies bound on first use reach a Node: a profile and, for tests, a connector. */
export type CliNodeBinding = {
  readonly connector?: CliNodeConnector;
  readonly profile?: string;
  readonly remote?: boolean;
};

type LazyNodeDependencyInput<TModule, TClient> = {
  readonly arguments_: readonly unknown[];
  readonly binding: CliNodeBinding;
  readonly loadClient: () => Promise<TModule>;
  readonly makeClient: (module: TModule, node: CliNodeOperations) => TClient;
  readonly name: keyof TClient;
};

const failedOperation = <TValue>(
  error: unknown,
  recovery?: CliMutationRecovery,
): CliNodeResult<TValue> => ({
  error: operationError(error),
  ok: false,
  ...(recovery !== undefined && outcomeCanBeAmbiguous(error)
    ? { recovery }
    : {}),
});

/** Any failure or defect becomes the result's error; interruption stays interruption. */
const completeOperation = <TValue>(
  program: Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  recovery?: CliMutationRecovery,
): CliNodeEffect<TValue> =>
  program.pipe(
    Effect.map((value): CliNodeResult<TValue> => ({ ok: true, value })),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed(
            failedOperation<TValue>(Cause.squash(cause), recovery),
          ),
    ),
  );

const discoveryOptionsOf = (
  source: CliNodeOperationsOptions["discoveryOptions"],
): Effect.Effect<NodeApiEffectDiscoveryOptions, unknown> => {
  if (source === undefined) return cliDiscoveryOptions();
  return Effect.isEffect(source) ? source : Effect.succeed(source);
};

/**
 * Admission refused the request for a moment: the Node's request slots, or
 * the client's own transport, were full. An account's full Session slots or
 * its vendor limit last until a Session ends or the limit resets, so the CLI
 * reports them at once instead of retrying.
 */
export const isBriefSaturation = (error: unknown): boolean => {
  const answer = nodeAnswerOf(error);
  if (answer !== undefined)
    return answer.code === "saturated" && answer.saturation === "admission";
  return maiaClientErrorCode(error) === "saturated";
};

/**
 * Admission refused the request before it ran, so a retry is safe: four more
 * attempts over about 1.5 s, jittered so parallel callers spread out. Each
 * attempt is a new request; its parameters, command ID included, stay the same.
 */
const SATURATION_RETRY = Schedule.exponential("100 millis").pipe(
  Schedule.jittered,
);
const SATURATION_RETRIES = 4;
/** The time a retry leaves its caller to answer after the next backoff. */
const DEADLINE_MARGIN_NANOS = 500_000_000n;

/**
 * Ends the retry once monotonic now, the next backoff and the margin would
 * reach `deadlineAt`; it then fails with its last refusal.
 */
const endingBefore = (deadlineAt: bigint): typeof SATURATION_RETRY =>
  Schedule.fromStep(
    Effect.map(
      Schedule.toStep(SATURATION_RETRY),
      (step) => (now: number, input: unknown) =>
        Effect.flatMap(step(now, input), ([output, backoff]) =>
          Effect.flatMap(Clock.monotonicTimeNanos, (current) =>
            current + Duration.toNanosUnsafe(backoff) + DEADLINE_MARGIN_NANOS >=
            deadlineAt
              ? Cause.done(output)
              : Effect.succeed([output, backoff] as [
                  Duration.Duration,
                  Duration.Duration,
                ]),
          ),
        ),
    ),
  );

/**
 * Retries `attempt` while admission refuses it. `deadlineAt` is the instant,
 * on `Clock.monotonicTimeNanos`, after which the caller stops waiting: with
 * it, the retry stops while the caller can still receive the refusal.
 */
export const retryBriefSaturation = <TValue, TError, TServices>(
  attempt: Effect.Effect<TValue, TError, TServices>,
  deadlineAt?: bigint,
): Effect.Effect<TValue, TError, TServices> =>
  Effect.retry(attempt, {
    schedule:
      deadlineAt === undefined ? SATURATION_RETRY : endingBefore(deadlineAt),
    times: SATURATION_RETRIES,
    while: isBriefSaturation,
  });

/** Runs an SDK operation on the connected client under a fresh request ID. */
const nodeClientOperation =
  (
    connect: Effect.Effect<
      CliNodeConnection,
      unknown,
      SecureRandom.SecureRandom
    >,
  ): CliNodeOperations["runNodeClientOperation"] =>
  (operation, recovery) =>
    completeOperation(
      Effect.gen(function* () {
        const connection = yield* connect;
        return yield* retryBriefSaturation(
          newCliIdentifier("request").pipe(
            Effect.flatMap((messageId) =>
              operation(connection.client, { messageId }),
            ),
          ),
        );
      }),
      recovery,
    );

/** Validates the input before any discovery, then runs the SDK operation. */
const validatedNodeOperation =
  (
    runNodeClientOperation: CliNodeOperations["runNodeClientOperation"],
  ): CliNodeOperations["runValidatedNodeOperation"] =>
  // eslint-disable-next-line max-params -- Input, validator, SDK operation, and optional recovery are the established boundary.
  (input, schema, operation, recovery) => {
    const parameters = schema.safeParse(input);
    if (!parameters.success) return invalidNodeInput(parameters.error);
    return runNodeClientOperation(
      (client, requestOptions) =>
        operation(client, parameters.data, requestOptions),
      recovery,
    );
  };

/** The Session's own program when its credential file or launch environment has a credential, else the operator's. */
const asSessionOr = <TValue>(
  operator: Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  session: (
    launch: SessionNodeApiEffectOptions,
  ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  options: Pick<CliNodeOperationsOptions, "requireSession" | "sessionFile">,
): Effect.Effect<TValue, unknown, SecureRandom.SecureRandom> => {
  const required = options.requireSession === true;
  return Effect.flatMap(
    sessionLaunchOf(options.sessionFile),
    Option.match({
      onNone: () => (required ? Effect.fail(sessionLaunchInvalid()) : operator),
      onSome: session,
    }),
  );
};

/** The same discovery, marked as an external coordinator's. */
const coordinatorOptions = (
  options: CliNodeOperationsOptions,
): CliNodeOperationsOptions => ({
  ...options,
  discoveryOptions: Effect.map(
    discoveryOptionsOf(options.discoveryOptions),
    (discovered) => ({ ...discovered, principal: "coordinator" as const }),
  ),
});

const boundSession = (options: CliNodeOperationsOptions) =>
  options.remote === true
    ? () => Effect.fail(sessionRemoteDenied())
    : connectSession;

/** Attached operations use this machine's channel: a remote Node or a Session credential refuses them. */
const discoveryOperation = <TValue>(
  options: CliNodeOperationsOptions,
  discoveryOptions: Effect.Effect<NodeApiEffectDiscoveryOptions, unknown>,
  operation: (
    discovered: NodeApiEffectDiscoveryOptions,
  ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
): Effect.Effect<TValue, unknown, SecureRandom.SecureRandom> =>
  options.remote === true
    ? Effect.fail(remoteDiscoveryDenied())
    : asSessionOr(
        Effect.flatMap(discoveryOptions, operation),
        () => Effect.fail(sessionAttachmentDenied()),
        { ...options, requireSession: false },
      );

/** The connector of one command: a local one explains a failed discovery. */
const connectorOf = (options: CliNodeOperationsOptions): CliNodeConnector => {
  const connector = options.connector ?? connectLocalNode;
  return options.remote === true ? connector : explainingDiscovery(connector);
};

/** A command that must act as a Session: from its credential file, or from its launch variables without one. */
const sessionOptions = (
  options: CliNodeOperationsOptions,
  file: SessionCredentialFile | undefined,
): CliNodeOperationsOptions => ({
  ...options,
  requireSession: true,
  ...(file === undefined ? {} : { sessionFile: file }),
});

const statusOf = (
  { client, status }: CliNodeConnection,
  includeHostHealth: true | undefined,
) =>
  includeHostHealth === true
    ? Effect.flatMap(newCliIdentifier("request"), (messageId) =>
        client.status({ hostHealth: "pressure", messageId }),
      ).pipe(Effect.orElseSucceed(() => status))
    : Effect.succeed(status);

/**
 * The Node operations of one command, sharing its discovery options and
 * connector. A Session's launch credential replaces both: the command then
 * acts as that Session, within its role.
 */
export const makeCliNodeOperations = (
  options: CliNodeOperationsOptions = {},
): CliNodeOperations => {
  const discoveryOptions = discoveryOptionsOf(options.discoveryOptions);
  const connect = asSessionOr(
    Effect.flatMap(discoveryOptions, connectorOf(options)),
    boundSession(options),
    options,
  );
  const runNodeClientOperation = nodeClientOperation(connect);
  return {
    asCoordinator: () => makeCliNodeOperations(coordinatorOptions(options)),
    asSession: (file) => makeCliNodeOperations(sessionOptions(options, file)),
    readStatus: (includeHostHealth) =>
      Effect.flatMap(connect, (entry) => statusOf(entry, includeHostHealth)),
    remote: options.remote === true,
    runConnectionOperation: (operation) =>
      completeOperation(Effect.flatMap(connect, operation)),
    runDiscoveryOperation: (operation, recovery) =>
      completeOperation(
        discoveryOperation(options, discoveryOptions, operation),
        recovery,
      ),
    runNodeClientOperation,
    runValidatedNodeOperation: validatedNodeOperation(runNodeClientOperation),
  };
};

/** Discovery options of a command: the CLI's environment and its `--profile`. */
export const discoveryOptionsFor = (
  profile: string | undefined,
): Effect.Effect<NodeApiEffectDiscoveryOptions, unknown> =>
  Effect.map(cliDiscoveryOptions(profile), (options) => ({
    ...options,
    ...(profile === undefined ? {} : { profile }),
  }));

/**
 * This machine's Node folders for a person, as text lines: none when the
 * profile or root is invalid. `MAIA_HOME` moves none of them; `runtime.root`
 * in `config.toml` keeps them all in one folder.
 */
export const localNodeFoldersText = (
  profile: string | undefined,
): Effect.Effect<string> =>
  discoveryOptionsFor(profile).pipe(
    Effect.flatMap((options) =>
      Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
        Effect.flatMap((sdk) => sdk.localNodeFolders(options)),
      ),
    ),
    Effect.map((folders) =>
      folders === undefined
        ? ""
        : `  runtime folder (this machine): ${folders.runtime}\n  state folder (this machine): ${folders.state}\n`,
    ),
    Effect.orElseSucceed(() => ""),
  );

/** Loads a command module on first use and runs one of its Node operations. */
export const runLazyNodeDependency = <TModule, TClient>(
  input: LazyNodeDependencyInput<TModule, TClient>,
): Effect.Effect<unknown, unknown, SecureRandom.SecureRandom> =>
  Effect.promise(input.loadClient).pipe(
    Effect.flatMap((clientModule) => {
      const { connector, profile, remote } = input.binding;
      const client = input.makeClient(
        clientModule,
        makeCliNodeOperations({
          ...(connector === undefined ? {} : { connector }),
          discoveryOptions: discoveryOptionsFor(profile),
          ...(remote === true ? { remote: true } : {}),
        }),
      );
      const operation = client[input.name] as (
        ...arguments_: readonly unknown[]
      ) => Effect.Effect<unknown, unknown, SecureRandom.SecureRandom>;
      return operation(...input.arguments_);
    }),
  );
