import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  type Connection,
  type ConnectionLoginStartParameters,
  type ConnectionLoginStartResult,
  type ConnectionModelsListResult,
  type ConnectionUsage,
  connectionUsageSchema,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { DateTime, Effect, Exit, type Redacted, Scope } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import {
  CODEX_MODEL_LIST_REQUEST,
  codexConfigBudget,
  codexModelsFromResponse,
  type CodexSessionChannel,
  codexUsageFromResponses,
  configuredCodexModel,
  openCodexReadChannel,
  readCodexModelDefault,
} from "../../harness/codex/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";

import {
  type ClaudeLoginDependencies,
  type ClaudeLoginService,
  makeClaudeLoginService,
} from "./claude-login.js";
import { superviseCodexLogin } from "./codex-login/index.js";

export type ConnectionLogin = ConnectionLoginStartResult["login"];

export type ConnectionUsageService = {
  /** Hands a waiting Claude Code sign-in its pasted code; fails when the CLI cannot finish it. */
  readonly completeLogin: (
    connection: Connection,
    loginId: string,
    authorizationCode: Redacted.Redacted,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Ends a Claude Code sign-in that still waits for its code. */
  readonly endLogin: (
    connection: Connection,
    loginId: string,
  ) => Effect.Effect<void>;
  /** Asks a Codex account's CLI which models it can pick now (`model/list`). */
  readonly listModels: (
    connection: Connection,
  ) => Effect.Effect<ConnectionModelsListResult, NodeRuntimeError>;
  /** Reads the vendor now; a failed read becomes the snapshot's `unavailable`. */
  readonly refresh: (connection: Connection) => Effect.Effect<ConnectionUsage>;
  /** Starts the vendor sign-in the flow names and keeps it alive in the background until it ends. */
  readonly startLogin: (
    connection: Connection,
    flow: ConnectionLoginStartParameters["flow"],
  ) => Effect.Effect<ConnectionLogin, NodeRuntimeError>;
  readonly verifyModelDefault?: (
    connection: Connection,
    model: string | undefined,
    cwd: string | undefined,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * Holds the account's sign-in lock for the whole effect: a start or a
   * completion runs inside it, from its replay check to its journal write.
   */
  readonly withLoginLock: <TValue, TError, TContext>(
    connectionId: string,
    effect: Effect.Effect<TValue, TError, TContext>,
  ) => Effect.Effect<TValue, TError, TContext>;
};

export type ConnectionUsageDependencies = {
  /** Claude Code's own sign-in runs the approved `claude` under the manager, with the Node's minimal environment. */
  readonly claude: Omit<ClaudeLoginDependencies, "minutes">;
  readonly codex: {
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly maiaVersion: string;
    readonly manager: ProcessResourceManagerService;
    readonly resolveExecutable: () => Effect.Effect<
      {
        readonly executable: string;
        readonly prefixArguments: readonly string[];
      },
      NodeRuntimeError
    >;
  };
  readonly nodePrivateRoot: string;
  readonly recordUsage: (
    connectionId: string,
    usage: ConnectionUsage,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Owns the background sign-in waits; closing it ends them. */
  readonly scope: Scope.Scope;
};

const PROBE_DEADLINE = "45 seconds";
const LOGIN_DEADLINE_MINUTES = 15;

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const unavailable = (
  checkedAt: string,
  reason: "probe_failed" | "signed_out" | "unsupported",
  message: string,
): ConnectionUsage =>
  connectionUsageSchema.parse({
    checkedAt,
    unavailable: { message, reason },
    windows: [],
  });

const privateDirectory = (path: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The account probe directory could not be prepared.",
      ),
    try: () => mkdir(path, { mode: 0o700, recursive: true }),
  });

const prepareDirectories = (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
) =>
  Effect.gen(function* () {
    const directory = join(
      dependencies.nodePrivateRoot,
      "harness",
      "connection",
      connection.connectionId,
      "tmp",
    );
    yield* privateDirectory(directory);
    if (connection.configRoot.kind === "maia-managed")
      yield* privateDirectory(connection.configRoot.path);
    return directory;
  });

/** `codex app-server` on the account's own root under the `codex-probe` owner; no thread. */
const openCodexChannel = Effect.fn("ConnectionUsage.openCodex")(function* (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
) {
  const executable = yield* dependencies.codex.resolveExecutable();
  return yield* openCodexReadChannel({
    commandId: `connection.probe.${connection.connectionId}`,
    configRoot: connection.configRoot,
    environment: dependencies.codex.environment,
    executable,
    maiaVersion: dependencies.codex.maiaVersion,
    manager: dependencies.codex.manager,
    temporaryDirectory: yield* prepareDirectories(dependencies, connection),
  });
});

export const readCodexUsage = (
  channel: CodexSessionChannel,
  checkedAt: string,
) =>
  Effect.gen(function* () {
    const account = yield* channel.request({
      method: "account/read",
      params: { refreshToken: false },
    });
    const rateLimits = yield* channel
      .request({ method: "account/rateLimits/read", params: {} })
      .pipe(Effect.orElseSucceed(() => ({})));
    return codexUsageFromResponses({ account, rateLimits }, checkedAt);
  });

const failedProbe = (checkedAt: string, error: NodeRuntimeError) =>
  error.code === "authentication_failed"
    ? unavailable(checkedAt, "signed_out", "This account is not signed in.")
    : unavailable(checkedAt, "probe_failed", "The usage probe failed.");

const probeCodex = (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
  checkedAt: string,
) =>
  Effect.scoped(
    openCodexChannel(dependencies, connection).pipe(
      Effect.flatMap((channel) => readCodexUsage(channel, checkedAt)),
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: PROBE_DEADLINE,
      orElse: () =>
        Effect.succeed(
          unavailable(
            checkedAt,
            "probe_failed",
            "The vendor did not answer in time.",
          ),
        ),
    }),
    Effect.catch((error) => Effect.succeed(failedProbe(checkedAt, error))),
  );

/** Codex's own list of the models this account can pick, read through a probe that starts no thread. */
const listCodexModels = (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
) =>
  Effect.scoped(
    openCodexChannel(dependencies, connection).pipe(
      Effect.flatMap((channel) => channel.request(CODEX_MODEL_LIST_REQUEST)),
    ),
  ).pipe(
    Effect.map((response) =>
      codexModelsFromResponse(connection.connectionId, response),
    ),
    Effect.timeoutOrElse({
      duration: PROBE_DEADLINE,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "transport_failed",
            "Codex did not list its models in time.",
            true,
          ),
        ),
    }),
  );

/**
 * Claude reports usage from inside the Sessions Maia launches; an idle account
 * keeps the last snapshot one of them recorded.
 */
const storedClaudeUsage = (connection: Connection, checkedAt: string) =>
  connection.usage ??
  unavailable(
    checkedAt,
    "unsupported",
    "Claude usage is read while a Session runs on this account.",
  );

const refresh = (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
): Effect.Effect<ConnectionUsage> =>
  nowIso.pipe(
    Effect.flatMap((checkedAt) =>
      connection.executor === EXECUTOR_IDS.codex
        ? probeCodex(dependencies, connection, checkedAt)
        : Effect.succeed(storedClaudeUsage(connection, checkedAt)),
    ),
  );

const loginExpiry = DateTime.now.pipe(
  Effect.map((now) =>
    DateTime.formatIso(DateTime.add(now, { minutes: LOGIN_DEADLINE_MINUTES })),
  ),
);

/** The sign-in process lives in its own scope, closed when the login settles. */
const startCodexLogin = Effect.fn("ConnectionUsage.startLogin")(function* (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
  flow: "browser" | "device-code",
) {
  const expiresAt = yield* loginExpiry;
  const loginScope = yield* Scope.fork(dependencies.scope);
  return yield* openCodexChannel(dependencies, connection).pipe(
    Effect.flatMap((channel) =>
      superviseCodexLogin({
        channel,
        connectionId: connection.connectionId,
        expiresAt,
        flow,
        minutes: LOGIN_DEADLINE_MINUTES,
        readUsage: readCodexUsage,
        recordUsage: dependencies.recordUsage,
        scope: loginScope,
      }),
    ),
    Scope.provide(loginScope),
    Effect.onError(() => Scope.close(loginScope, Exit.void)),
  );
});

const refuseLogin = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

/** A Maia-managed account's own root and private directory; the CLI writes nowhere else. */
const startClaudeLogin = (
  dependencies: ConnectionUsageDependencies,
  claude: ClaudeLoginService,
  connection: Connection,
) => {
  const { configRoot, connectionId } = connection;
  return configRoot.kind === "maia-managed"
    ? prepareDirectories(dependencies, connection).pipe(
        Effect.flatMap((temporaryDirectory) =>
          claude.start({
            connectionId,
            root: configRoot.path,
            temporaryDirectory,
          }),
        ),
      )
    : refuseLogin("Maia signs in Maia-managed roots alone.");
};

/** The account's executor picks the vendor first; a flow that vendor lacks fails before anything starts. */
const startLoginWith =
  (dependencies: ConnectionUsageDependencies, claude: ClaudeLoginService) =>
  (
    connection: Connection,
    flow: ConnectionLoginStartParameters["flow"],
  ): Effect.Effect<ConnectionLogin, NodeRuntimeError> => {
    if (connection.executor === EXECUTOR_IDS.claudeCode)
      return flow === "pasted-code"
        ? startClaudeLogin(dependencies, claude, connection)
        : refuseLogin(
            "A Claude Code account signs in with the pasted-code flow.",
          );
    if (connection.executor === EXECUTOR_IDS.codex && flow !== "pasted-code")
      return startCodexLogin(dependencies, connection, flow);
    return refuseLogin("This account does not sign in with that flow.");
  };

const listModels = (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
) =>
  connection.executor === EXECUTOR_IDS.codex
    ? listCodexModels(dependencies, connection)
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Only a Codex account lists its models through its CLI.",
        ),
      );

const codexDefaultModelOf = (
  channel: CodexSessionChannel,
  cwd: string | undefined,
) =>
  channel
    .request({
      budget: codexConfigBudget,
      method: "config/read",
      params: cwd === undefined ? {} : { cwd },
    })
    .pipe(Effect.map(configuredCodexModel));

const verifyModelDefault = (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
  { cwd, model }: { cwd?: string; model?: string },
) =>
  Effect.gen(function* () {
    if (connection.executor !== EXECUTOR_IDS.codex)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "This account does not report its model default effort. Select an explicit effort.",
        ),
      );
    const channel = yield* openCodexChannel(dependencies, connection);
    const effectiveModel = model ?? (yield* codexDefaultModelOf(channel, cwd));
    yield* readCodexModelDefault(channel, effectiveModel);
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: PROBE_DEADLINE,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "transport_failed",
            "The executor did not confirm the model's default effort in time.",
            true,
          ),
        ),
    }),
  );

/** The Node's operations check each flow against its account before they reach here. */
export const makeConnectionUsageService = Effect.fn("ConnectionUsage.make")(
  function* (
    dependencies: ConnectionUsageDependencies,
  ): Effect.fn.Return<
    ConnectionUsageService,
    never,
    SecureRandom.SecureRandom
  > {
    const claude = yield* makeClaudeLoginService({
      ...dependencies.claude,
      minutes: LOGIN_DEADLINE_MINUTES,
    }).pipe(Scope.provide(dependencies.scope));
    return {
      completeLogin: (connection, loginId, authorizationCode) =>
        claude.complete(connection.connectionId, loginId, authorizationCode),
      endLogin: (connection, loginId) =>
        claude.end(connection.connectionId, loginId),
      listModels: (connection) => listModels(dependencies, connection),
      refresh: (connection) => refresh(dependencies, connection),
      startLogin: startLoginWith(dependencies, claude),
      verifyModelDefault: (connection, model, cwd) =>
        verifyModelDefault(dependencies, connection, {
          ...(cwd === undefined ? {} : { cwd }),
          ...(model === undefined ? {} : { model }),
        }),
      withLoginLock: (connectionId, effect) =>
        claude.serialize(connectionId, effect),
    };
  },
);
