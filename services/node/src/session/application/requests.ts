import type { LocalNodeRequestPayload, SessionResult } from "@maiaos/protocol";
import { Effect } from "effect";

import type { CodexRuntimeService } from "../../harness/codex/service.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/service.js";
import type { RepositoryInspector } from "../../project-workspace/repository/inspector.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type { NodeDatabaseResource } from "../../storage/node-database.js";
import { sessionStartResultFromCommand } from "../storage/activation.js";
import { sessionCreateResultFromCommand } from "../storage/create.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../storage/request-digest.js";

import { scheduleNewSessionActivation } from "./activation.js";

type SessionRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.create"
      | "session.events.list"
      | "session.list"
      | "session.show"
      | "session.start";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type SessionRequestServices = {
  readonly codex: CodexRuntimeService;
  readonly database: NodeDatabaseResource;
  readonly inspector: RepositoryInspector["Service"];
  readonly pi?: PiManagedRuntimeService;
  readonly runtime: {
    readonly maiaVersion: string;
    readonly runtimeDirectory: string;
    readonly stateDirectory?: string;
  };
  readonly turnSourceCandidateTestAuthority?: unknown;
};

const decodePersistedSessionCreation = Effect.fn(
  "Session.decodePersistedCreation",
)(
  (
    commandId: string,
    persisted: Parameters<typeof sessionCreateResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted session creation result is invalid.",
        ),
      try: () => sessionCreateResultFromCommand(commandId, persisted),
    }),
);

const createSessionRequest = Effect.fn("Session.create")(function* (
  database: NodeDatabaseResource,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
) {
  const requestDigest = sessionCreateRequestDigest(request.parameters);
  const existing = yield* database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest,
  });
  if (existing !== undefined) {
    return yield* decodePersistedSessionCreation(
      request.parameters.commandId,
      existing,
    );
  }
  return yield* database.createSession({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest,
  });
});

const persistOrReplaySessionStart = Effect.fn("Session.persistOrReplayStart")(
  function* (
    database: NodeDatabaseResource,
    request: Extract<SessionRequest, { readonly method: "session.start" }>,
  ) {
    const requestDigest = sessionStartRequestDigest(request.parameters);
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest,
    });
    if (existing !== undefined) {
      const result = yield* Effect.try({
        catch: () =>
          makeNodeRuntimeError(
            "storage_corrupt",
            "The persisted session start result is invalid.",
          ),
        try: () =>
          sessionStartResultFromCommand(request.parameters.commandId, existing),
      });
      return result;
    }
    const result = yield* database.startSession({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      requestDigest,
    });
    return result;
  },
);

const startSessionRequest = Effect.fn("Session.start")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.start" }>,
) {
  const result = yield* persistOrReplaySessionStart(services.database, request);
  return yield* scheduleNewSessionActivation(
    {
      codex: services.codex,
      database: services.database,
      inspector: services.inspector,
      ...(services.pi === undefined ? {} : { pi: services.pi }),
      runtime: services.runtime,
      turnSourceCandidateTestAuthority:
        services.turnSourceCandidateTestAuthority,
    },
    request.parameters.sessionId,
  ).pipe(Effect.as(result));
});

export const executeSessionRequest = Effect.fn("Session.executeRequest")(
  function* (
    services: SessionRequestServices,
    request: SessionRequest,
  ): Effect.fn.Return<SessionResult, NodeRuntimeError> {
    switch (request.method) {
      case "session.create":
        return yield* createSessionRequest(services.database, request);
      case "session.events.list":
        return yield* services.database.listSessionEvents(request.parameters);
      case "session.list":
        return yield* services.database.listSessions(request.parameters);
      case "session.show":
        return yield* services.database.showSession(
          request.parameters.sessionId,
        );
      case "session.start":
        return yield* startSessionRequest(services, request);
    }
  },
);
