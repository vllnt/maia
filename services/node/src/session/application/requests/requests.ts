import type { SessionResult, SessionWaitParameters } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { NodeDatabaseOperations } from "../../../storage/database/operations/index.js";
import {
  sessionPinRequestDigest,
  sessionRenameRequestDigest,
  sessionSettingsSetRequestDigest,
  sessionUnarchiveRequestDigest,
} from "../../storage/record/index.js";
import { waitSession } from "../delegation/index.js";
import {
  listSessionsWithAttention,
  observeSessions,
  personListReads,
  showSessionHolding,
  showSessionWithWorktree,
  withSessionHeldTasks,
} from "../observation/index.js";
import { setSessionSettingsRequest } from "../settings/index.js";
import { executeSetupRequest } from "../setup/index.js";

import { archiveSession } from "./archive.js";
import {
  createSessionRequest,
  endStoppedSessionRuntime,
  forkConfirmRequest,
  forkPreviewRequest,
  LOCAL_USER_ACTOR_ID,
  requireWorktrees,
  resumeSessionRequest,
  type SessionRequest,
  type SessionRequestServices,
  spawnConfirmRequest,
  spawnPreviewRequest,
  startSessionRequest,
  stopSessionRequest,
} from "./operations/index.js";
import { showPlacement } from "./placement.js";
import { switchConfirmRequest, switchPreviewRequest } from "./switch.js";

const setupSessionRequest = Effect.fn("Session.setupRequest")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    {
      readonly method: "session.setup.confirm" | "session.setup.preview";
    }
  >,
) {
  return yield* executeSetupRequest(
    {
      actorId: LOCAL_USER_ACTOR_ID,
      database: services.database,
      worktrees: yield* requireWorktrees(services),
    },
    request,
  );
});

type PreviewedRequest = Extract<
  SessionRequest,
  {
    readonly method:
      | "session.fork.confirm"
      | "session.fork.preview"
      | "session.setup.confirm"
      | "session.setup.preview"
      | "session.spawn.confirm"
      | "session.spawn.preview"
      | "session.switch.confirm"
      | "session.switch.preview";
  }
>;

const isPreviewedRequest = (
  request: SessionRequest,
): request is PreviewedRequest =>
  /^session\.(?:fork|setup|spawn|switch)\.(?:confirm|preview)$/u.test(
    request.method,
  );

/** A fork, a setup script, a spawn or a switch previews what it will do, then does it on a confirmation. */
const previewedSessionRequest = (
  services: SessionRequestServices,
  request: PreviewedRequest,
) => {
  switch (request.method) {
    case "session.fork.confirm":
      return forkConfirmRequest(services, request);
    case "session.fork.preview":
      return forkPreviewRequest(services, request);
    case "session.setup.confirm":
    case "session.setup.preview":
      return setupSessionRequest(services, request);
    case "session.spawn.confirm":
      return spawnConfirmRequest(services, request);
    case "session.spawn.preview":
      return spawnPreviewRequest(services, request);
    case "session.switch.confirm":
      return switchConfirmRequest(services, request);
    case "session.switch.preview":
      return switchPreviewRequest(services, request);
  }
};

const archiveSessionRequest = (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.archive" }>,
) =>
  archiveSession(
    {
      database: services.database,
      endRuntime: (sessionId) => endStoppedSessionRuntime(services, sessionId),
      ...(services.worktrees === undefined
        ? {}
        : { worktrees: services.worktrees }),
    },
    request.parameters,
  );

type SessionReadRequest = Extract<
  SessionRequest,
  {
    readonly method:
      | "session.defaults.show"
      | "session.diff"
      | "session.events.list"
      | "session.git.status"
      | "session.list"
      | "session.observe"
      | "session.placement.show"
      | "session.search"
      | "session.show"
      | "session.wait";
  }
>;

const isSessionReadRequest = (
  request: SessionRequest,
): request is SessionReadRequest =>
  request.method === "session.defaults.show" ||
  request.method === "session.diff" ||
  request.method === "session.events.list" ||
  request.method === "session.git.status" ||
  request.method === "session.list" ||
  request.method === "session.observe" ||
  request.method === "session.placement.show" ||
  request.method === "session.search" ||
  request.method === "session.show" ||
  request.method === "session.wait";

/** The services a Session read joins with the Node's attention ledger. */
const withAttention = (services: SessionRequestServices) => ({
  ...services,
  attention: services.database.runLedger.attention,
});

/** The operator's defaults: the one person whose creates this Node remembers today. */
const showDefaults = (
  database: NodeDatabaseOperations,
  parameters: Extract<
    SessionReadRequest,
    { readonly method: "session.defaults.show" }
  >["parameters"],
) => database.readSessionDefaults({ actorId: LOCAL_USER_ACTOR_ID, parameters });

/** What the Session's worktree holds: its diff, or its git status. */
const readWorktree = (
  services: SessionRequestServices,
  request: Extract<
    SessionReadRequest,
    { readonly method: "session.diff" | "session.git.status" }
  >,
): Effect.Effect<SessionResult, NodeRuntimeError> =>
  requireWorktrees(services).pipe(
    Effect.flatMap(
      (worktrees): Effect.Effect<SessionResult, NodeRuntimeError> =>
        request.method === "session.diff"
          ? worktrees.diff(request.parameters)
          : worktrees.gitStatus(request.parameters),
    ),
  );

/** A wait polls the stored Session; its answer reads the held tasks once, at the end. */
const waitSessionHolding = (
  database: NodeDatabaseOperations,
  parameters: SessionWaitParameters,
) =>
  Effect.flatMap(waitSession(database, parameters), (result) =>
    withSessionHeldTasks(database.board.heldTasks, result),
  );

const executeSessionRead = (
  services: SessionRequestServices,
  request: SessionReadRequest,
): Effect.Effect<SessionResult, NodeRuntimeError> => {
  switch (request.method) {
    case "session.defaults.show":
      return showDefaults(services.database, request.parameters);
    case "session.diff":
    case "session.git.status":
      return readWorktree(services, request);
    case "session.events.list":
      return services.database.listSessionEvents(request.parameters);
    case "session.list":
      return listSessionsWithAttention(
        { ...services, ...personListReads(services.database) },
        request.parameters,
      );
    case "session.observe":
      return observeSessions(withAttention(services), request.parameters);
    case "session.placement.show":
      return showPlacement(services, request.parameters);
    case "session.search":
      return services.database.searchSessions(request.parameters);
    case "session.show":
      return showSessionWithWorktree(services, request.parameters);
    case "session.wait":
      return waitSessionHolding(services.database, request.parameters);
  }
};

const pinSessionRequest = (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.pin" }>,
) =>
  services.database.pinSession({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: sessionPinRequestDigest(request.parameters),
  });

const unarchiveSessionRequest = (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.unarchive" }>,
) =>
  services.database.sessionWorktrees.unarchive({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: sessionUnarchiveRequestDigest(request.parameters),
  });

const renameSessionRequest = (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.rename" }>,
) =>
  services.database.renameSession({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: sessionRenameRequestDigest(request.parameters),
  });

/** An edit of the Session's own row: its pin, its title, its model and effort. */
const editSessionRequest = (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    {
      readonly method:
        | "session.pin"
        | "session.rename"
        | "session.settings.set"
        | "session.usage-limit.set";
    }
  >,
): Effect.Effect<SessionResult, NodeRuntimeError> => {
  switch (request.method) {
    case "session.pin":
      return pinSessionRequest(services, request);
    case "session.rename":
      return renameSessionRequest(services, request);
    case "session.settings.set":
      return setSessionSettingsRequest(services, request.parameters, {
        actorId: LOCAL_USER_ACTOR_ID,
        requestDigest: sessionSettingsSetRequestDigest(request.parameters),
      });
    case "session.usage-limit.set":
      return services.database.setSessionUsageLimit(request.parameters);
  }
};

export const executeSessionRequest = Effect.fn("Session.executeRequest")(
  function* (
    services: SessionRequestServices,
    request: SessionRequest,
  ): Effect.fn.Return<SessionResult, NodeRuntimeError> {
    if (isSessionReadRequest(request))
      return yield* executeSessionRead(services, request);
    if (isPreviewedRequest(request))
      return yield* previewedSessionRequest(services, request);
    switch (request.method) {
      case "session.archive":
        return yield* archiveSessionRequest(services, request);
      case "session.create":
        return yield* createSessionRequest(services, request);
      case "session.pin":
      case "session.rename":
      case "session.settings.set":
      case "session.usage-limit.set":
        return yield* editSessionRequest(services, request);
      case "session.unarchive":
        return yield* unarchiveSessionRequest(services, request);
      case "session.resume":
        return yield* resumeSessionRequest(services, request);
      case "session.start":
        return yield* startSessionRequest(services, request);
      case "session.stop":
        return yield* stopSessionRequest(services, request);
    }
  },
);

/** What a parent Session does to its own child (D-151); the receipt names the parent. */
export const executeChildSessionRequest = (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.show" | "session.start" | "session.stop" }
  >,
  actorId: string,
): Effect.Effect<SessionResult, NodeRuntimeError> => {
  switch (request.method) {
    case "session.show":
      return showSessionHolding(services.database, request.parameters);
    case "session.start":
      return startSessionRequest(services, request, actorId);
    case "session.stop":
      return stopSessionRequest(services, request, actorId);
  }
};

export {
  createSessionRequest,
  endStoppedSessionRuntime,
  forkBinding,
  journalCapacityRefusal,
  resumeSessionRequest,
  type SessionCreator,
  type SessionRequestServices,
  startSessionRequest,
  stopSessionRequest,
} from "./operations/index.js";
