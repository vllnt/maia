import {
  type Connection,
  type ConnectionLoginStartResult,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Effect, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ConnectionRequest,
  type ConnectionResult,
  refuse,
} from "../records/index.js";
import type { ConnectionUsageService } from "../usage/index.js";

type LoginRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.login.start" }
>;
type LoginCompleteRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.login.complete" }
>;

/** What the sign-in steps read of the Node's services; the application's `Services` satisfies it. */
type LoginServices = {
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: {
    readonly readConnection: (
      connectionId: string,
    ) => Effect.Effect<Connection, NodeRuntimeError>;
    readonly recordConnectionLogin: (
      actorId: string,
      request: LoginCompleteRequest | LoginRequest,
      login?: ConnectionLoginStartResult["login"],
    ) => Effect.Effect<ConnectionResult, NodeRuntimeError>;
    readonly replayConnectionLogin: (
      actorId: string,
      request: LoginCompleteRequest | LoginRequest,
    ) => Effect.Effect<ConnectionResult | undefined, NodeRuntimeError>;
  };
};

const requireRevision = (
  connection: Connection,
  expectedRevision: string,
): Effect.Effect<void, NodeRuntimeError> =>
  connection.revision === expectedRevision
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The connection changed since the expected revision.",
          true,
        ),
      );

/** Codex signs in through a browser or a device code; Claude Code with the code its page shows. */
const requireLoginFlow = (
  connection: Connection,
  flow: LoginRequest["parameters"]["flow"],
): Effect.Effect<void, NodeRuntimeError> => {
  if (connection.executor === EXECUTOR_IDS.claudeCode && flow !== "pasted-code")
    return refuse(
      "A Claude Code account signs in with the pasted-code flow: its sign-in page shows a code to paste back.",
    );
  if (connection.executor === EXECUTOR_IDS.codex && flow === "pasted-code")
    return refuse(
      "A Codex account signs in with the browser or device-code flow, not pasted-code.",
    );
  return Effect.void;
};

const requireSignableAccount = (
  connection: Connection,
): Effect.Effect<void, NodeRuntimeError> => {
  if (connection.executor === "gateway")
    return refuse(
      "A gateway connection signs in with its API key: run 'maia login gateway' for a new one.",
    );
  if (connection.state !== "enabled")
    return refuse("Enable the connection before signing in.");
  if (connection.configRoot.kind !== "maia-managed")
    return refuse(
      "A system-default account signs in with the vendor CLI itself; Maia signs in Maia-managed roots only.",
    );
  return Effect.void;
};

/** Checked before the vendor starts anything, so a refused request leaves no login running. */
const requireLoginTarget = (
  connection: Connection,
  request: LoginRequest,
): Effect.Effect<void, NodeRuntimeError> =>
  requireRevision(connection, request.parameters.expectedRevision).pipe(
    Effect.andThen(requireSignableAccount(connection)),
    Effect.andThen(requireLoginFlow(connection, request.parameters.flow)),
  );

const loginUsage = (services: LoginServices, verb: "finish" | "start") =>
  services.connectionUsage === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `This Node cannot ${verb} vendor sign-ins.`,
        ),
      )
    : Effect.succeed(services.connectionUsage);

/**
 * Holds the account's sign-in lock when this Node signs accounts in at all.
 * The account must exist first, so an unknown ID never gets a lock of its own.
 */
const withLoginLock = <TValue, TError, TContext>(
  services: LoginServices,
  connectionId: string,
  effect: Effect.Effect<TValue, TError, TContext>,
) => {
  const usage = services.connectionUsage;
  return usage === undefined
    ? effect
    : services.database
        .readConnection(connectionId)
        .pipe(Effect.andThen(usage.withLoginLock(connectionId, effect)));
};

const startLocked = (
  services: LoginServices,
  actorId: string,
  request: LoginRequest,
) =>
  Effect.gen(function* () {
    const replay = yield* services.database.replayConnectionLogin(
      actorId,
      request,
    );
    if (replay !== undefined) return replay;
    const connection = yield* services.database.readConnection(
      request.parameters.connectionId,
    );
    yield* requireLoginTarget(connection, request);
    const usage = yield* loginUsage(services, "start");
    const login = yield* usage.startLogin(connection, request.parameters.flow);
    // A start the journal refuses or a caller cuts short leaves no sign-in running.
    return yield* services.database
      .recordConnectionLogin(actorId, request, login)
      .pipe(Effect.onError(() => usage.endLogin(connection, login.loginId)));
  });

/** One sign-in step per account at a time, from the replay check to the journal write. */
export const startLogin = Effect.fn("Connection.startLogin")(function* (
  services: LoginServices,
  actorId: string,
  request: LoginRequest,
) {
  return yield* withLoginLock(
    services,
    request.parameters.connectionId,
    startLocked(services, actorId, request),
  );
});

/** The CLI already wrote the credential; the account's record moved on meanwhile. */
const signedInMeanwhile = (error: NodeRuntimeError) =>
  error.code === "storage_conflict"
    ? makeNodeRuntimeError(
        "storage_conflict",
        "Claude Code signed in, but the account changed while it waited: reload the account; it needs no new sign-in.",
      )
    : error;

/**
 * Hands the code to the sign-in `connection.login.start` left waiting and
 * records it once the CLI reports the account signed in. The code goes no
 * further than the CLI's standard input: not the journal, its digest, a
 * result or an error.
 */
const completeLocked = (
  services: LoginServices,
  actorId: string,
  request: LoginCompleteRequest,
) =>
  Effect.gen(function* () {
    const replay = yield* services.database.replayConnectionLogin(
      actorId,
      request,
    );
    if (replay !== undefined) return replay;
    const { authorizationCode, connectionId, expectedRevision, loginId } =
      request.parameters;
    const connection = yield* services.database.readConnection(connectionId);
    yield* requireRevision(connection, expectedRevision);
    if (connection.executor !== EXECUTOR_IDS.claudeCode)
      return yield* refuse("Only a Claude Code sign-in finishes with a code.");
    const usage = yield* loginUsage(services, "finish");
    // From the hand-over to the journal write nothing cuts in: the CLI's
    // deadlines bound the wait, and a retry replays the kept result.
    return yield* Effect.uninterruptible(
      usage
        .completeLogin(connection, loginId, Redacted.make(authorizationCode))
        .pipe(
          Effect.andThen(
            services.database
              .recordConnectionLogin(actorId, request)
              .pipe(Effect.mapError(signedInMeanwhile)),
          ),
        ),
    );
  });

export const completeLogin = Effect.fn("Connection.completeLogin")(function* (
  services: LoginServices,
  actorId: string,
  request: LoginCompleteRequest,
) {
  return yield* withLoginLock(
    services,
    request.parameters.connectionId,
    completeLocked(services, actorId, request),
  );
});
