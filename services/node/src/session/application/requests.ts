import type { LocalNodeRequestPayload, SessionResult } from "@maiaos/protocol";
import { Effect } from "effect";

import { AgentDefinitionResolver } from "../../agent/definition-resolver.js";
import type { ExecutorRuntimes } from "../../harness/conversation/index.js";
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
  sessionSpawnRequestDigest,
  sessionStartRequestDigest,
} from "../storage/request-digest.js";
import { sessionSpawnResultFromCommand } from "../storage/spawn.js";

import { scheduleNewSessionActivation } from "./activation.js";
import { observeSessions } from "./observe.js";

type SessionRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.create"
      | "session.events.list"
      | "session.list"
      | "session.observe"
      | "session.show"
      | "session.spawn"
      | "session.start";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type SessionRequestServices = {
  readonly database: NodeDatabaseResource;
  readonly definitions?: AgentDefinitionResolver["Service"];
  readonly executors?: ExecutorRuntimes;
  readonly inspector: RepositoryInspector["Service"];
  readonly pi?: PiManagedRuntimeService;
  readonly providerPools?: ProviderPoolService;
  readonly runtime: {
    readonly maiaVersion: string;
    readonly runtimeDirectory: string;
    readonly stateDirectory?: string;
  };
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

const resolveDefinitionSnapshot = (
  services: SessionRequestServices,
  reference: Extract<
    SessionRequest,
    { readonly method: "session.create" }
  >["parameters"]["definitionRef"],
) => {
  if (reference === undefined) return Effect.void;
  if (services.definitions !== undefined) {
    return services.definitions.resolve(reference);
  }
  return Effect.flatMap(AgentDefinitionResolver, (resolver) =>
    resolver.resolve(reference),
  ).pipe(Effect.provide(AgentDefinitionResolver.layer([])));
};

const decodePersistedSessionSpawn = Effect.fn("Session.decodePersistedSpawn")(
  (
    commandId: string,
    persisted: Parameters<typeof sessionSpawnResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted session spawn result is invalid.",
        ),
      try: () => sessionSpawnResultFromCommand(commandId, persisted),
    }),
);

const spawnSessionRequest = Effect.fn("Session.spawn")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.spawn" }>,
) {
  const { database } = services;
  const requestDigest = sessionSpawnRequestDigest(request.parameters);
  const existing = yield* database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest,
  });
  if (existing !== undefined) {
    return yield* decodePersistedSessionSpawn(
      request.parameters.commandId,
      existing,
    );
  }
  const definitionSnapshot = yield* resolveDefinitionSnapshot(
    services,
    request.parameters.definitionRef,
  );
  return yield* database.spawnSession({
    ...(definitionSnapshot === undefined ? {} : { definitionSnapshot }),
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    piDetected: false,
    requestDigest,
  });
});

const createSessionRequest = Effect.fn("Session.create")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
) {
  const { database } = services;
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
  const definitionSnapshot = yield* resolveDefinitionSnapshot(
    services,
    request.parameters.definitionRef,
  );
  return yield* database.createSession({
    ...(definitionSnapshot === undefined ? {} : { definitionSnapshot }),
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

const requireCurrentSessionIdentity = Effect.fn(
  "Session.requireCurrentIdentity",
)(function* (database: SessionRequestServices["database"], sessionId: string) {
  const identity = yield* database.readSessionIdentity(sessionId);
  if (identity.runtime === "pi" && identity.profile === "pi-rpc") return;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "Legacy Session runtimes cannot be started by this node.",
    ),
  );
});

/** Returns the vendor executor binding, or undefined for an unbound Pi Session. */
const requireStartableRuntime = Effect.fn("Session.requireStartableRuntime")(
  function* (database: NodeDatabaseResource, sessionId: string) {
    const { session } = yield* database.showSession(sessionId);
    if (session.agentDefinitionRef !== undefined) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Bound Agent definition runtime policy is not implemented.",
        ),
      );
    }
    if (session.executor !== undefined) return session.executor;
    yield* requireCurrentSessionIdentity(database, sessionId);
  },
);

const commitSessionStart = Effect.fn("Session.commitStart")(function* (
  services: Pick<SessionRequestServices, "database" | "providerPools">,
  request: Extract<SessionRequest, { readonly method: "session.start" }>,
  requestDigest: string,
) {
  const executor = yield* requireStartableRuntime(
    services.database,
    request.parameters.sessionId,
  );
  const provider =
    executor === undefined
      ? yield* selectPiProvider(services.providerPools)
      : undefined;
  return yield* services.database.startSession({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    ...(provider === undefined ? {} : { provider }),
    requestDigest,
  });
});

const persistOrReplaySessionStart = Effect.fn("Session.persistOrReplayStart")(
  function* (
    services: Pick<SessionRequestServices, "database" | "providerPools">,
    request: Extract<SessionRequest, { readonly method: "session.start" }>,
  ) {
    const requestDigest = sessionStartRequestDigest(request.parameters);
    const existing = yield* services.database.findCommand({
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
    return yield* commitSessionStart(services, request, requestDigest);
  },
);

const startSessionRequest = Effect.fn("Session.start")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.start" }>,
) {
  const result = yield* persistOrReplaySessionStart(services, request);
  return yield* scheduleNewSessionActivation(
    {
      database: services.database,
      ...(services.executors === undefined
        ? {}
        : { executors: services.executors }),
      inspector: services.inspector,
      ...(services.pi === undefined ? {} : { pi: services.pi }),
      runtime: services.runtime,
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
        return yield* createSessionRequest(services, request);
      case "session.events.list":
        return yield* services.database.listSessionEvents(request.parameters);
      case "session.list":
        return yield* services.database.listSessions(request.parameters);
      case "session.observe":
        return yield* observeSessions(services, request.parameters);
      case "session.show":
        return yield* services.database.showSession(
          request.parameters.sessionId,
        );
      case "session.spawn":
        return yield* spawnSessionRequest(services, request);
      case "session.start":
        return yield* startSessionRequest(services, request);
    }
  },
);
