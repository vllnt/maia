import type { Session } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type { NodeDatabaseOperations } from "../../../../storage/database/operations/index.js";
import { requireLaunchAllowed } from "../../../host-authority/index.js";
import {
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "../../../storage/record/index.js";
import {
  scheduleNewSessionActivation,
  scheduleResumedSession,
} from "../../activation/index.js";
import { decodePersistedSessionStart } from "../../persisted-result/index.js";
import {
  noResumeDrain,
  openResumeRecovery,
} from "../../resume-recovery/index.js";
import { drainRuntimeUnder } from "../../switch/fence/index.js";
import { selectPiProvider } from "../../switch/index.js";

import {
  activationServices,
  LOCAL_USER_ACTOR_ID,
  runtimeFor,
  type SessionRequest,
  type SessionRequestServices,
} from "./contract.js";

const requireCurrentSessionIdentity = Effect.fn(
  "Session.requireCurrentIdentity",
)(function* (
  database: Pick<NodeDatabaseOperations, "readSessionIdentity">,
  sessionId: string,
) {
  const identity = yield* database.readSessionIdentity(sessionId);
  if (identity.runtime === EXECUTOR_IDS.pi && identity.profile === "pi-rpc")
    return;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "Legacy Session runtimes cannot be started by this node.",
    ),
  );
});

/** Returns the vendor executor binding, or undefined for an unbound Pi Session. */
const requireStartableRuntime = Effect.fn("Session.requireStartableRuntime")(
  function* (database: NodeDatabaseOperations, sessionId: string) {
    const { session } = yield* database.showSession(sessionId);
    if (session.agentDefinitionRef !== undefined) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Bound Agent definition runtime policy is not implemented.",
        ),
      );
    }
    if (session.executor === undefined) {
      yield* requireCurrentSessionIdentity(database, sessionId);
    }
    return session.executor;
  },
);

/** Journals the active-Session cap refusal for hooks; a repeat within a minute adds nothing. */
export const journalCapacityRefusal =
  (
    database: Pick<NodeDatabaseOperations, "recordAdmissionRefused">,
    sessionId: string,
  ) =>
  <TValue>(start: Effect.Effect<TValue, NodeRuntimeError>) =>
    start.pipe(
      Effect.tapError((error) =>
        error.code === "saturated"
          ? database
              .recordAdmissionRefused({
                reasonClass: "saturated",
                scope: "session.capacity",
                sessionId,
              })
              .pipe(Effect.ignore)
          : Effect.void,
      ),
    );

const commitSessionStart = Effect.fn("Session.commitStart")(function* (
  services: Pick<
    SessionRequestServices,
    "database" | "headroom" | "providerPools"
  >,
  request: Extract<SessionRequest, { readonly method: "session.start" }>,
  command: { readonly actorId: string; readonly requestDigest: string },
) {
  yield* services.headroom ?? Effect.void;
  const executor = yield* requireStartableRuntime(
    services.database,
    request.parameters.sessionId,
  );
  const provider =
    executor === undefined
      ? yield* selectPiProvider(services.providerPools)
      : undefined;
  return yield* services.database
    .startSession({
      ...(provider === undefined ? {} : { provider }),
      ...command,
      parameters: request.parameters,
    })
    .pipe(
      journalCapacityRefusal(services.database, request.parameters.sessionId),
    );
});

const persistOrReplaySessionStart = Effect.fn("Session.persistOrReplayStart")(
  function* (
    services: Pick<
      SessionRequestServices,
      "database" | "headroom" | "providerPools"
    >,
    request: Extract<SessionRequest, { readonly method: "session.start" }>,
    actorId: string,
  ) {
    const requestDigest = sessionStartRequestDigest(request.parameters);
    const existing = yield* services.database.findCommand({
      actorId,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest,
    });
    if (existing !== undefined) {
      return yield* decodePersistedSessionStart(
        request.parameters.commandId,
        existing,
      );
    }
    return yield* commitSessionStart(services, request, {
      actorId,
      requestDigest,
    });
  },
);

/**
 * Ends the live runtime of a Session whose durable stop already committed, as
 * an emergency hold does; answers whether the runtime ended in time. The
 * runtime selects its activation, then this confirms the Session is still
 * stopped. A Session a person resumed since keeps the runtime of its newer
 * activation.
 */
export const endStoppedSessionRuntime = Effect.fn("Session.endStoppedRuntime")(
  function* (
    services: Pick<
      SessionRequestServices,
      "database" | "executors" | typeof EXECUTOR_IDS.pi
    >,
    sessionId: string,
  ) {
    const { session } = yield* services.database.showSession(sessionId);
    yield* services.database.launches.cancel(
      sessionId,
      services.database
        .showSession(sessionId)
        .pipe(Effect.map((shown) => shown.session.state === "stopped")),
    );
    const stop = runtimeFor(services, session)?.stopSession;
    if (stop === undefined) return true;
    const stillStopped = services.database
      .showSession(sessionId)
      .pipe(Effect.map((shown) => shown.session.state === "stopped"));
    return yield* stop(session.id, stillStopped);
  },
);

/**
 * Stops a Session: the durable stop commits before the live runtime ends,
 * so a crash between the two still leaves the Session stopped. A runtime
 * callback landing in that window finds a stopped activation and settled
 * turns, which `failSessionActivation` and the turn CAS writers ignore. A
 * retried stop replays its receipt and ends the runtime while the Session is
 * still stopped, so it never kills a Session resumed since.
 */
export const stopSessionRequest = Effect.fn("Session.stop")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.stop" }>,
  actorId: string = LOCAL_USER_ACTOR_ID,
) {
  const result = yield* services.database.stopSession({
    actorId,
    parameters: request.parameters,
    requestDigest: sessionLifecycleRequestDigest(
      "session.stop",
      request.parameters,
    ),
  });
  yield* endStoppedSessionRuntime(services, result.session.id);
  return result;
});

const RESUMABLE_SESSION_STATES = new Set<Session["state"]>([
  "failed",
  "recovering",
  "stopped",
]);

/**
 * Prepares the old runtime's drain at the expected Session revision, without
 * running it, and opens the recovery that guards it and the commit after it.
 */
const prepareStaleDrain = Effect.fn("Session.prepareStaleDrain")(function* (
  services: SessionRequestServices,
  sessionId: string,
  expectedRevision: string,
) {
  const { session } = yield* services.database.showSession(sessionId);
  const isTarget = (shown: Session) =>
    RESUMABLE_SESSION_STATES.has(shown.state) &&
    shown.revision === expectedRevision;
  if (!isTarget(session)) return noResumeDrain(services.database);
  const recovery = yield* openResumeRecovery(
    services.database,
    sessionId,
    scheduleResumedSession(activationServices(services), sessionId),
  );
  const stillResumable = services.database
    .showSession(sessionId)
    .pipe(Effect.map((shown) => isTarget(shown.session)));
  const drain = drainRuntimeUnder(
    recovery,
    (wanted) =>
      runtimeFor(services, session)?.stopSession?.(session.id, wanted) ??
      Effect.succeed(true),
    { noun: "resume", sessionId: session.id, stillWanted: stillResumable },
  ).pipe(Effect.asVoid);
  return { drain, recovery };
});

type ResumeCommand = {
  readonly actorId: string;
  readonly requestDigest: string;
  readonly usageLimitTurnId?: string;
};

const prepareFreshResume = Effect.fn("Session.prepareFreshResume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  command: ResumeCommand,
) {
  const prior = yield* services.database.findCommand({
    ...command,
    commandId: request.parameters.commandId,
    method: request.method,
  });
  if (prior !== undefined)
    return { ...noResumeDrain(services.database), fresh: false };
  yield* services.headroom ?? Effect.void;
  const prepared = yield* prepareStaleDrain(
    services,
    request.parameters.sessionId,
    request.parameters.expectedRevision,
  );
  return { ...prepared, fresh: true };
});

const initialResumeProvider = Effect.fn("Session.initialResumeProvider")(
  function* (services: SessionRequestServices, sessionId: string) {
    if (
      (yield* services.database.readSessionWorkingDirectory(sessionId)) !==
      undefined
    )
      return;
    if (
      (yield* requireStartableRuntime(services.database, sessionId)) !==
      undefined
    )
      return;
    return yield* selectPiProvider(services.providerPools);
  },
);

const commitResume = Effect.fn("Session.commitResume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  { fresh, ...command }: ResumeCommand & { readonly fresh: boolean },
) {
  const provider = fresh
    ? yield* initialResumeProvider(services, request.parameters.sessionId)
    : undefined;
  return yield* services.database
    .resumeSession({
      ...command,
      ...(provider === undefined ? {} : { provider }),
      ...(services.inferResumeParent ? { inferParent: true } : {}),
      parameters: request.parameters,
      resumableExecutors:
        services.executors?.registrations
          .filter(({ capabilities }) => capabilities.resume)
          .map(({ id }) => id) ?? [],
    })
    .pipe(
      journalCapacityRefusal(services.database, request.parameters.sessionId),
    );
});

export const resumeSessionRequest = Effect.fn("Session.resume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  actor: Omit<ResumeCommand, "requestDigest"> | string = LOCAL_USER_ACTOR_ID,
) {
  const identity = typeof actor === "string" ? { actorId: actor } : actor;
  yield* requireLaunchAllowed(
    services,
    request.parameters.sessionId,
    identity.actorId,
  );
  const requestDigest = sessionLifecycleRequestDigest(
    "session.resume",
    request.parameters,
  );
  const command = { ...identity, requestDigest };
  const prepared = yield* prepareFreshResume(services, request, command);
  const result = yield* prepared.drain.pipe(
    Effect.andThen(
      commitResume(services, request, { ...command, fresh: prepared.fresh }),
    ),
    prepared.recovery.restoreOnError,
  );
  if (result.delivery === "new")
    yield* scheduleResumedSession(
      activationServices(services),
      result.session.id,
    );
  return result;
});

export const startSessionRequest = Effect.fn("Session.start")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.start" }>,
  actorId: string = LOCAL_USER_ACTOR_ID,
) {
  yield* requireLaunchAllowed(services, request.parameters.sessionId, actorId);
  const result = yield* persistOrReplaySessionStart(services, request, actorId);
  return yield* scheduleNewSessionActivation(
    activationServices(services),
    request.parameters.sessionId,
  ).pipe(Effect.as(result));
});
