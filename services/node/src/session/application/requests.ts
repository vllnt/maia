import type { LocalNodeRequestPayload, SessionResult } from "@maiaos/protocol";
import { Effect } from "effect";

import type { CodexRuntimeService } from "../../harness/codex/service.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/service.js";
import type { RepositoryInspector } from "../../project-workspace/repository/inspector.js";
import type { ProviderPoolService } from "../../provider/service.js";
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
  readonly providerPools?: ProviderPoolService;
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

const requireAvailableProvider = Effect.fn("Session.requireAvailableProvider")(
  function* <T extends { readonly availableCredentialCount: number }>(
    provider: T,
  ) {
    if (provider.availableCredentialCount < 1) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          "The default Maia provider pool has no available credential.",
        ),
      );
    }
    return provider;
  },
);

const selectPiProvider = Effect.fn("Session.selectPiProvider")(function* (
  providerPools: ProviderPoolService | undefined,
) {
  if (providerPools === undefined) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The managed Pi provider selection is unavailable.",
      ),
    );
  }
  const listed = yield* providerPools.list;
  const defaults = listed.pools.filter((pool) => pool.default);
  if (defaults.length !== 1 || defaults[0] === undefined) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "Exactly one default Maia provider pool is required.",
      ),
    );
  }
  const selected = yield* requireAvailableProvider(defaults[0]);
  return {
    model: selected.model,
    poolId: selected.poolId,
    providerId: selected.providerId,
  };
});

const decodePersistedSessionStart = Effect.fn("Session.decodePersistedStart")(
  (
    commandId: string,
    persisted: Parameters<typeof sessionStartResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted session start result is invalid.",
        ),
      try: () => sessionStartResultFromCommand(commandId, persisted),
    }),
);

const persistOrReplaySessionStart = Effect.fn("Session.persistOrReplayStart")(
  function* (
    services: Pick<SessionRequestServices, "database" | "providerPools">,
    request: Extract<SessionRequest, { readonly method: "session.start" }>,
  ) {
    const { database, providerPools } = services;
    const requestDigest = sessionStartRequestDigest(request.parameters);
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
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
    const shown = yield* database.showSession(request.parameters.sessionId);
    const provider =
      shown.session.runtime === "pi"
        ? yield* selectPiProvider(providerPools)
        : undefined;
    return yield* database.startSession({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      ...(provider === undefined ? {} : { provider }),
      requestDigest,
    });
  },
);

const startSessionRequest = Effect.fn("Session.start")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.start" }>,
) {
  const result = yield* persistOrReplaySessionStart(services, request);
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
