import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  type Connection,
  type ConnectionLoginStartResult,
  type ConnectionUsage,
  connectionUsageSchema,
} from "@maiaos/protocol";
import { DateTime, Effect, Exit, Scope } from "effect";

import { CodexSessionChannel } from "../../harness/codex/session-channel.js";
import { codexSessionEnvironment } from "../../harness/codex/session-launch.js";
import { requireSupportedCodexVersion } from "../../harness/codex/session-protocol.js";
import { acquireCodexSessionProcess } from "../../harness/codex/transport/transport.js";
import { codexUsageFromResponses } from "../../harness/codex/usage.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/contract.js";

import { superviseCodexLogin } from "./codex-login.js";

export type ConnectionLogin = ConnectionLoginStartResult["login"];

export type ConnectionUsageService = {
  /** Reads the vendor now; a failed read becomes the snapshot's `unavailable`. */
  readonly refresh: (connection: Connection) => Effect.Effect<ConnectionUsage>;
  /** Starts the vendor sign-in and keeps it alive in the background until it ends. */
  readonly startLogin: (
    connection: Connection,
    flow: "browser" | "device-code",
  ) => Effect.Effect<ConnectionLogin, NodeRuntimeError>;
};

export type ConnectionUsageDependencies = {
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

const initializeCodex = (channel: CodexSessionChannel, maiaVersion: string) =>
  channel
    .request({
      method: "initialize",
      params: {
        clientInfo: {
          name: "maia_node",
          title: "Maia Node",
          version: maiaVersion,
        },
      },
    })
    .pipe(
      Effect.flatMap(requireSupportedCodexVersion),
      Effect.tap(() =>
        Effect.sync(() => {
          channel.notify("initialized", {});
        }),
      ),
    );

/** `codex app-server` on the account's own root under the `codex-probe` owner; no thread. */
const openCodexChannel = Effect.fn("ConnectionUsage.openCodex")(function* (
  dependencies: ConnectionUsageDependencies,
  connection: Connection,
) {
  const resolved = yield* dependencies.codex.resolveExecutable();
  const directory = yield* prepareDirectories(dependencies, connection);
  const owned = yield* acquireCodexSessionProcess(dependencies.codex.manager, {
    arguments_: [...resolved.prefixArguments, "app-server", "--stdio"],
    environment: codexSessionEnvironment({
      base: dependencies.codex.environment,
      connection,
      temporaryDirectory: directory,
    }),
    executable: resolved.executable,
    owner: {
      commandId: `connection.probe.${connection.connectionId}`,
      kind: "codex-probe",
    },
    workingDirectory: directory,
  });
  const channel = new CodexSessionChannel(owned.transport);
  yield* initializeCodex(channel, dependencies.codex.maiaVersion);
  return channel;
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
      connection.executor === "codex-cli"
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

export const makeConnectionUsageService = (
  dependencies: ConnectionUsageDependencies,
): ConnectionUsageService => ({
  refresh: (connection) => refresh(dependencies, connection),
  startLogin: (connection, flow) =>
    connection.executor === "codex-cli"
      ? startCodexLogin(dependencies, connection, flow)
      : Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            `A Claude Code account signs in with 'claude auth login' for its own root: run 'maia login claude --name ${connection.name}' at a terminal.`,
          ),
        ),
});
