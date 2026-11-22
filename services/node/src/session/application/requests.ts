import type {
  AgentRecord,
  LocalNodeRequestPayload,
  Session,
  SessionResult,
} from "@maiaos/protocol";
import { EXECUTOR_IDS, MANAGER_EXISTS_ERROR_CODE } from "@maiaos/protocol";
import { Clock, Effect, Option } from "effect";

import { AgentDefinitionResolver } from "../../agent/index.js";
import type {
  ExecutorKind,
  ExecutorRegistry,
} from "../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import { isVendorExecutor } from "../../harness/registry/index.js";
import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { ProviderPoolService } from "../../provider/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import {
  hostAuthorityDeniedToSessions,
  type HostAuthoritySetting,
  isHostAuthoritySession,
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
  requireOperatorForHostSession,
  requirePermissionForExecutor,
} from "../host-authority/index.js";
import {
  type CreateSessionWorktree,
  sessionCreateResultFromCommand,
  sessionSpawnResultFromCommand,
  sessionStartResultFromCommand,
} from "../storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionRenameRequestDigest,
  sessionSpawnRequestDigest,
  sessionStartRequestDigest,
} from "../storage/record/index.js";
import type { SessionWorktreeService } from "../worktree/index.js";

import {
  scheduleNewSessionActivation,
  scheduleResumedSession,
  type SessionActivationServices,
} from "./activation.js";
import { archiveSession, codingSessionsUnavailable } from "./archive.js";
import { FORK_HANDOFF_TURN_LIMIT, forkHandoff } from "./fork.js";
import { listSessionsWithAttention, observeSessions } from "./observe.js";
import {
  isSameBinding,
  SWITCH_PREVIEW_TTL_MS,
  switchDigest,
  switchedExecutor,
  switchProofBinding,
  type SwitchTarget,
} from "./switch.js";
import { waitSession } from "./wait.js";

type SessionRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.archive"
      | "session.create"
      | "session.diff"
      | "session.events.list"
      | "session.fork"
      | "session.list"
      | "session.observe"
      | "session.rename"
      | "session.resume"
      | "session.show"
      | "session.spawn"
      | "session.start"
      | "session.stop"
      | "session.switch.confirm"
      | "session.switch.preview"
      | "session.wait";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type SessionRequestServices = {
  /** The host-Session adoption check every activation runs; absent refuses host Sessions. */
  readonly adoptionGuard?: SessionActivationServices["adoptionGuard"];
  readonly database: NodeDatabaseResource;
  readonly definitions?: AgentDefinitionResolver["Service"];
  readonly executors?: ExecutorRegistry;
  readonly headroom?: Effect.Effect<void, NodeRuntimeError>;
  /** The Node's kill switch for host-authority Sessions; absent means disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
  readonly inspector: RepositoryInspector["Service"];
  readonly pi?: PiManagedRuntimeService;
  readonly providerPools?: ProviderPoolService;
  readonly runtime: {
    readonly maiaVersion: string;
    readonly runtimeDirectory: string;
    readonly stateDirectory?: string;
  };
  /** Coding Sessions; a Node without it refuses them. */
  readonly worktrees?: SessionWorktreeService;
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

/** Who creates: the operator, or a Session's own credential creating a child. */
export type SessionCreator = {
  readonly actorId: string;
  readonly parentSessionId?: string;
};

const OPERATOR_CREATOR: SessionCreator = { actorId: LOCAL_USER_ACTOR_ID };

const requireWorktrees = (
  services: Pick<SessionRequestServices, "worktrees">,
): Effect.Effect<SessionWorktreeService, NodeRuntimeError> =>
  services.worktrees === undefined
    ? Effect.fail(codingSessionsUnavailable())
    : Effect.succeed(services.worktrees);

/** A coding Session first gets its own worktree Workspace from the Node, receipted to its creator. */
const codingWorktree = (
  services: SessionRequestServices,
  parameters: Extract<
    SessionRequest,
    { readonly method: "session.create" }
  >["parameters"] & { readonly worktree: { readonly baseRef: string } },
  actorId: string,
) =>
  requireWorktrees(services).pipe(
    Effect.flatMap((worktrees) => worktrees.create(parameters, actorId)),
  );

type CreateParameters = Extract<
  SessionRequest,
  { readonly method: "session.create" }
>["parameters"];

/** The Agent a request names, read once so the executor check and the write see one revision. */
const namedAgent = (
  services: SessionRequestServices,
  agentId: string | undefined,
): Effect.Effect<Option.Option<AgentRecord>> =>
  agentId === undefined
    ? Effect.succeed(Option.none<AgentRecord>())
    : services.database
        .executeAgentsRequest(LOCAL_USER_ACTOR_ID, {
          method: "agents.show",
          parameters: { agentId },
        })
        .pipe(
          Effect.map((result) =>
            result.method === "agents.show"
              ? Option.some(result.agent)
              : Option.none<AgentRecord>(),
          ),
          // Creation itself reports a missing Agent.
          Effect.catch(() => Effect.succeed(Option.none<AgentRecord>())),
        );

/** The vendor an Agent's harness names; Maia's own runtimes launch no executor. */
const agentExecutorKind = (
  agent: Option.Option<AgentRecord>,
): Option.Option<ExecutorKind> =>
  Option.flatMap(agent, ({ spec }) =>
    isVendorExecutor(spec.harness)
      ? Option.some<ExecutorKind>(spec.harness)
      : Option.none<ExecutorKind>(),
  );

/** The vendor a new executor Session runs on; a gateway runs Codex. */
const requestedExecutorKind = (
  services: SessionRequestServices,
  input: {
    readonly agent: Option.Option<AgentRecord>;
    readonly parameters: CreateParameters;
  },
): Effect.Effect<Option.Option<ExecutorKind>> => {
  const { agent, parameters } = input;
  if (parameters.agentId !== undefined)
    return Effect.succeed(agentExecutorKind(agent));
  if (parameters.executor !== undefined)
    return Effect.succeed(Option.some(parameters.executor));
  if (parameters.connectionId === undefined)
    return Effect.succeed(Option.none());
  return services.database.readConnection(parameters.connectionId).pipe(
    Effect.map(({ executor }) =>
      Option.some<ExecutorKind>(
        executor === EXECUTOR_IDS.claudeCode
          ? EXECUTOR_IDS.claudeCode
          : EXECUTOR_IDS.codex,
      ),
    ),
    // Creation itself reports a missing Connection.
    Effect.catch(() => Effect.succeed(Option.none<ExecutorKind>())),
  );
};

const requiredAccess = (parameters: CreateParameters) => {
  if (parameters.hostAuthority === true) return "host";
  return parameters.worktree === undefined ? "read" : "write";
};

/**
 * Creation refuses an executor this Node cannot launch, with the step that
 * fixes it, instead of a Session that fails at start.
 */
const requireUsableExecutor = Effect.fn("Session.requireUsableExecutor")(
  function* (
    services: SessionRequestServices,
    input: {
      readonly agent: Option.Option<AgentRecord>;
      readonly parameters: CreateParameters;
    },
  ) {
    const { executors } = services;
    const kind = yield* requestedExecutorKind(services, input);
    if (Option.isNone(kind)) return;
    if (input.parameters.hostAuthority === true)
      yield* requireHostAuthorityExecutor(kind.value);
    yield* requirePermissionForExecutor(
      kind.value,
      input.parameters.permission,
    );
    if (executors === undefined) return;
    const runtime = yield* executors.runtime(kind.value);
    yield* runtime.requireUsable?.(requiredAccess(input.parameters)) ??
      Effect.void;
  },
);

/**
 * Refuses a manager create that finds its slot taken before it provisions a
 * checkout. The create transaction repeats the check, so a racing create
 * finds the slot taken there.
 */
const requireFreeManagerSlot = (
  services: SessionRequestServices,
  input: Pick<
    Parameters<NodeDatabaseResource["createSession"]>[0],
    "parameters" | "parentSessionId"
  >,
) =>
  input.parameters.worktree === undefined ||
  input.parameters.role !== "orchestrator" ||
  input.parentSessionId !== undefined
    ? Effect.void
    : services.database.checkManagerAdmission({
        ...(input.parameters.labels === undefined
          ? {}
          : { labels: input.parameters.labels }),
        role: "orchestrator",
        workspaceId: input.parameters.workspaceId,
      });

/**
 * When the create transaction loses the manager slot to a racing create, the
 * checkout this attempt provisioned has no Session to own or prune it, so the
 * worktree owner removes it.
 */
const discardWorktreeOfLostManagerSlot =
  (
    services: SessionRequestServices,
    worktree: CreateSessionWorktree | undefined,
  ) =>
  <TResult>(
    create: Effect.Effect<TResult, NodeRuntimeError>,
  ): Effect.Effect<TResult, NodeRuntimeError> =>
    create.pipe(
      Effect.tapError((error) =>
        error.code === MANAGER_EXISTS_ERROR_CODE &&
        worktree !== undefined &&
        services.worktrees !== undefined
          ? services.worktrees.discard(worktree.workspaceId)
          : Effect.void,
      ),
    );

type CreationReceipt = Exclude<
  Effect.Success<ReturnType<typeof receiptedCreation>>,
  undefined
>;

type Replay = Effect.Effect<Option.Option<CreationReceipt>, NodeRuntimeError>;

/**
 * A taken slot refuses a manager create unless this same command already
 * created the Session: two identical creates can both miss the first receipt
 * lookup, and the loser replays the winner's receipt.
 */
const replayOrRefuse = (replay: Replay) => (error: NodeRuntimeError) =>
  error.code === MANAGER_EXISTS_ERROR_CODE
    ? Effect.flatMap(replay, (receipted) =>
        Option.isNone(receipted)
          ? Effect.fail(error)
          : Effect.succeed(receipted),
      )
    : Effect.fail(error);

type CreateInput = Omit<
  Parameters<NodeDatabaseResource["createSession"]>[0],
  "worktree"
>;

/** The coding worktree the create asks for, provisioned now; none for a Session without one. */
const requestedWorktree = (
  services: SessionRequestServices,
  input: CreateInput,
): Effect.Effect<Option.Option<CreateSessionWorktree>, NodeRuntimeError> => {
  const { worktree: requested } = input.parameters;
  return requested === undefined
    ? Effect.succeed(Option.none())
    : codingWorktree(
        services,
        { ...input.parameters, worktree: requested },
        input.actorId,
      ).pipe(Effect.map(Option.some));
};

/** Provisions the checkout, then creates the Session; a lost manager slot discards the checkout. */
const createProvisioned = Effect.fn("Session.createProvisioned")(function* (
  services: SessionRequestServices,
  input: CreateInput,
) {
  const worktree = Option.getOrUndefined(
    yield* requestedWorktree(services, input),
  );
  return yield* services.database
    .createSession({
      ...input,
      ...(worktree === undefined ? {} : { worktree }),
    })
    .pipe(discardWorktreeOfLostManagerSlot(services, worktree));
});

/** The Session, created after the coding worktree its caller asks for. */
const createWithWorktree = Effect.fn("Session.createWithWorktree")(function* (
  services: SessionRequestServices,
  input: CreateInput,
  replay: Replay,
) {
  const slot = yield* requireFreeManagerSlot(services, input).pipe(
    Effect.as(Option.none<CreationReceipt>()),
    Effect.catch(replayOrRefuse(replay)),
  );
  return Option.isSome(slot)
    ? slot.value
    : yield* createProvisioned(services, input);
});

type CreationCommand = {
  readonly creator: SessionCreator;
  readonly requestDigest: string;
};

/** What an earlier attempt of this create command receipted, when one did. */
const receiptedCreation = Effect.fn("Session.receiptedCreation")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  command: CreationCommand,
) {
  const { commandId } = request.parameters;
  const existing = yield* services.database.findCommand({
    actorId: command.creator.actorId,
    commandId,
    method: request.method,
    requestDigest: command.requestDigest,
  });
  return existing === undefined
    ? undefined
    : yield* decodePersistedSessionCreation(commandId, existing);
});

type ChildCreation = CreationCommand & {
  readonly create: ReturnType<typeof createWithWorktree>;
  readonly parentSessionId: string;
};

/**
 * A child's worktree is work its guards may still refuse. Under its parent's
 * lock, a racing duplicate takes the receipt, then the guards decide.
 */
const createChild = Effect.fn("Session.createChild")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  child: ChildCreation,
) {
  const receipted = yield* receiptedCreation(services, request, child);
  if (receipted !== undefined) return receipted;
  yield* services.database.checkChildAdmission({
    parentSessionId: child.parentSessionId,
    role: request.parameters.role ?? "worker",
    workspaceId: request.parameters.workspaceId,
  });
  return yield* child.create;
});

/** What the create needs beyond the caller's parameters: who creates it and which digest it answers. */
const createInputOf = (
  command: CreationCommand,
  checked: Omit<CreateInput, "requestDigest" | keyof SessionCreator>,
): CreateInput => ({
  ...checked,
  ...command.creator,
  requestDigest: command.requestDigest,
});

/** What the create checks before it provisions anything: the Agent, its executor and the definition. */
const checkedCreation = Effect.fn("Session.checkedCreation")(function* (
  services: SessionRequestServices,
  parameters: CreateParameters,
) {
  const agent = yield* namedAgent(services, parameters.agentId);
  yield* requireUsableExecutor(services, { agent, parameters });
  const definitionSnapshot = yield* resolveDefinitionSnapshot(
    services,
    parameters.definitionRef,
  );
  return {
    ...(Option.isNone(agent)
      ? {}
      : { checkedAgentRevision: agent.value.revision }),
    ...(definitionSnapshot === undefined ? {} : { definitionSnapshot }),
    parameters,
  };
});

const persistSessionCreation = Effect.fn("Session.persistCreation")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  command: CreationCommand,
) {
  yield* services.headroom ?? Effect.void;
  const { parameters } = request;
  const create = createWithWorktree(
    services,
    createInputOf(command, yield* checkedCreation(services, parameters)),
    receiptedCreation(services, request, command).pipe(
      Effect.map(Option.fromNullishOr),
    ),
  );
  const { parentSessionId } = command.creator;
  if (parentSessionId === undefined || parameters.worktree === undefined)
    return yield* create;
  return yield* services.database.serializeChildCreation(
    parentSessionId,
    createChild(services, request, { ...command, create, parentSessionId }),
  );
});

export const createSessionRequest = Effect.fn("Session.create")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  creator: SessionCreator = OPERATOR_CREATOR,
) {
  if (request.parameters.hostAuthority === true) {
    if (
      creator.actorId !== LOCAL_USER_ACTOR_ID ||
      creator.parentSessionId !== undefined
    )
      return yield* Effect.fail(hostAuthorityDeniedToSessions());
    yield* requireHostAuthorityEnabled(services.hostAuthority);
  }
  const requestDigest = sessionCreateRequestDigest(
    request.parameters,
    creator.parentSessionId,
  );
  const receipted = yield* receiptedCreation(services, request, {
    creator,
    requestDigest,
  });
  if (receipted !== undefined) return receipted;
  return yield* persistSessionCreation(services, request, {
    creator,
    requestDigest,
  });
});

type ForkBinding = Effect.Success<ReturnType<typeof forkBinding>>;

const forkRefused = (message: string) =>
  Effect.fail(makeNodeRuntimeError("command_not_implemented", message));

/**
 * A fork or switch needs a non-coding Session (S7 branches a worktree) and a
 * successor executor with a fork path; a missing path names both. A switch
 * lays its target over the Session's own binding and refuses one that changes
 * nothing.
 */
export const forkBinding = Effect.fn("Session.forkBinding")(function* (
  executors: ExecutorRegistry | undefined,
  source: Session,
  target?: SwitchTarget,
) {
  const { containment, executor, worktree } = source;
  if (executor === undefined || executors === undefined)
    return yield* forkRefused(
      "This node forks a Session that has an executor.",
    );
  if (worktree !== undefined || containment !== undefined)
    return yield* forkRefused(
      "A coding Session cannot be forked yet: its worktree needs a branch, which waits for S7.",
    );
  const successor =
    target === undefined ? executor : switchedExecutor(executor, target);
  if (target !== undefined && isSameBinding(executor, successor))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The Session already runs on that executor, connection and model.",
      ),
    );
  return {
    executor: successor,
    path: yield* executors.path(successor.kind, "fork"),
  };
});

/** The create request a fork sends: the successor's account and executor settings, labelled with its origin. */
const forkCreateRequest = (
  commandId: string,
  source: Session,
  { executor: { kind, ...settings }, path }: ForkBinding,
) => ({
  method: "session.create" as const,
  parameters: {
    ...settings,
    commandId,
    executor: kind,
    expectedRevision: "0" as const,
    labels: { ["fork-of"]: source.id, ["fork-path"]: path },
    workspaceId: source.workspaceId,
  },
});

/** The Session a create made, with `handoff`, the text of its first turn: the source's completed turns up to its creation. */
const successorOf = Effect.fn("Session.successor")(function* (
  services: SessionRequestServices,
  source: Session,
  input: {
    readonly binding: ForkBinding;
    readonly created: Effect.Success<ReturnType<typeof createSessionRequest>>;
  },
) {
  const { binding, created } = input;
  const turns = yield* services.database.listCompletedTurns({
    asOf: created.session.createdAt,
    limit: FORK_HANDOFF_TURN_LIMIT + 1,
    sessionId: source.id,
  });
  return {
    ...created,
    handoff: forkHandoff(source.id, turns),
    path: binding.path,
    sourceSessionId: source.id,
  };
});

/** A fork creates a Session under a create receipt, so a retry replays it, and returns the handoff for its first turn. */
const forkSessionRequest = Effect.fn("Session.fork")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.fork" }>,
) {
  const { commandId, sessionId } = request.parameters;
  const { session: source } = yield* services.database.showSession(sessionId);
  const binding = yield* forkBinding(services.executors, source);
  const created = yield* createSessionRequest(
    services,
    forkCreateRequest(commandId, source, binding),
  );
  return {
    ...(yield* successorOf(services, source, { binding, created })),
    method: "session.fork" as const,
  };
});

/** The instant a preview minted now stops being confirmable. */
const switchDeadline = Effect.map(Clock.currentTimeMillis, (now) =>
  new Date(now + SWITCH_PREVIEW_TTL_MS).toISOString(),
);

/** What a switch will do, refused here when the target's executor lacks a capability; nothing persists until the confirmation. */
const switchPreviewRequest = Effect.fn("Session.switchPreview")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.switch.preview" }
  >,
) {
  const { commandId, sessionId, target } = request.parameters;
  const { session: source } = yield* services.database.showSession(sessionId);
  const binding = yield* forkBinding(services.executors, source, target);
  const validUntil = yield* switchDeadline;
  const bound = {
    commandId,
    expectedRevision: source.revision,
    sessionId,
    target,
  };
  const inputDigest = switchDigest(LOCAL_USER_ACTOR_ID, bound);
  return {
    ...bound,
    inputDigest,
    method: "session.switch.preview" as const,
    path: binding.path,
    proof: services.database.previewProofs.seal(
      switchProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

const switchConflict = (message: string, retryable: boolean) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", message, retryable));

/** A new confirmation carries what this Node's preview minted for this actor, within its expiry, for the Session revision it saw. */
const requireSwitchConfirmation = Effect.fn(
  "Session.requireSwitchConfirmation",
)(function* (
  services: SessionRequestServices,
  source: Session,
  parameters: Extract<
    SessionRequest,
    { readonly method: "session.switch.confirm" }
  >["parameters"],
) {
  const inputDigest = switchDigest(LOCAL_USER_ACTOR_ID, parameters);
  const minted =
    parameters.inputDigest === inputDigest &&
    services.database.previewProofs.matches(
      switchProofBinding(inputDigest, parameters.validUntil),
      parameters.proof,
    );
  if (
    !minted ||
    (yield* Clock.currentTimeMillis) >= Date.parse(parameters.validUntil)
  )
    return yield* switchConflict(
      "The switch confirmation no longer matches its preview or has expired.",
      false,
    );
  if (source.revision !== parameters.expectedRevision)
    return yield* switchConflict(
      "The Session changed since the switch preview.",
      true,
    );
});

/**
 * A switch moves a Session's work to a successor Session on the target, since a
 * Session's executor binding never changes. It creates under the create
 * receipt, so a retry replays it even after the preview expires, and returns
 * the handoff for the successor's first turn. The source keeps its binding and history.
 */
const switchConfirmRequest = Effect.fn("Session.switchConfirm")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.switch.confirm" }
  >,
) {
  const { parameters } = request;
  const { session: source } = yield* services.database.showSession(
    parameters.sessionId,
  );
  const binding = yield* forkBinding(
    services.executors,
    source,
    parameters.target,
  );
  const create = forkCreateRequest(parameters.commandId, source, binding);
  const prior = yield* receiptedCreation(services, create, {
    creator: OPERATOR_CREATOR,
    requestDigest: sessionCreateRequestDigest(create.parameters),
  });
  if (prior === undefined)
    yield* requireSwitchConfirmation(services, source, parameters);
  const created = prior ?? (yield* createSessionRequest(services, create));
  return {
    ...(yield* successorOf(services, source, { binding, created })),
    method: "session.switch.confirm" as const,
  };
});

const switchSessionRequest = (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    {
      readonly method: "session.switch.confirm" | "session.switch.preview";
    }
  >,
) =>
  request.method === "session.switch.preview"
    ? switchPreviewRequest(services, request)
    : switchConfirmRequest(services, request);

const requireAvailableProvider = Effect.fn("Session.requireAvailableProvider")(
  function* <T extends { readonly availableCredentialCount: number }>(
    provider: T,
  ) {
    if (provider.availableCredentialCount < 1) {
      return yield* Effect.fail(
        new NodeRuntimeError({
          code: "saturated",
          message:
            "The default Maia provider pool has no available credential.",
          retryable: false,
          saturation: "account",
        }),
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

/** Journals the active-Session cap refusal for hooks; a repeat within a minute adds nothing. */
export const journalCapacityRefusal =
  (
    database: Pick<NodeDatabaseResource, "recordAdmissionRefused">,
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
 * Start and resume of a host-authority Session answer to the operator alone and
 * refuse while the Node's owner has the mode off; the persisted mode decides.
 */
const requireHostAuthorityAllowed = Effect.fn("Session.requireHostAuthority")(
  function* (
    services: SessionRequestServices,
    sessionId: string,
    actorId: string,
  ) {
    yield* requireOperatorForHostSession(services.database, sessionId, actorId);
    if (yield* isHostAuthoritySession(services.database, sessionId))
      yield* requireHostAuthorityEnabled(services.hostAuthority);
  },
);

const activationServices = (services: SessionRequestServices) => ({
  ...(services.adoptionGuard === undefined
    ? {}
    : { adoptionGuard: services.adoptionGuard }),
  database: services.database,
  ...(services.executors === undefined
    ? {}
    : { executors: services.executors }),
  ...(services.hostAuthority === undefined
    ? {}
    : { hostAuthority: services.hostAuthority }),
  inspector: services.inspector,
  ...(services.pi === undefined ? {} : { pi: services.pi }),
  runtime: services.runtime,
  ...(services.worktrees === undefined
    ? {}
    : { worktrees: services.worktrees }),
});

/** The runtime service hosting a Session, when this node runs one for it. */
const runtimeFor = (
  services: Pick<SessionRequestServices, "executors" | typeof EXECUTOR_IDS.pi>,
  session: {
    readonly executor?: { readonly kind: string };
  },
) =>
  session.executor === undefined
    ? services.pi
    : services.executors?.registrations.find(
        ({ id }) => id === session.executor?.kind,
      )?.runtime;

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
 * A stopped or failed Session owns no live runtime, so any fiber still
 * tearing down is stale: interrupting joins that teardown before resume
 * commits, and the resumed activation never races its predecessor. A
 * recovering Session may have a try opening, which this cancels so the
 * resume starts a fresh set of tries. The runtime selects its activation,
 * then this confirms the Session is still resumable at the revision the
 * request expects, so a duplicate or stale resume keeps the runtime of the
 * request that won.
 */
const drainStaleRuntime = Effect.fn("Session.drainStaleRuntime")(function* (
  services: SessionRequestServices,
  sessionId: string,
  expectedRevision: string,
) {
  const { session } = yield* services.database.showSession(sessionId);
  const isTarget = (shown: Session) =>
    RESUMABLE_SESSION_STATES.has(shown.state) &&
    shown.revision === expectedRevision;
  if (!isTarget(session)) return;
  const stillResumable = services.database
    .showSession(sessionId)
    .pipe(Effect.map((shown) => isTarget(shown.session)));
  yield* services.database.launches.cancel(sessionId, stillResumable);
  const stop = runtimeFor(services, session)?.stopSession;
  const ended =
    stop === undefined ? true : yield* stop(session.id, stillResumable);
  if (!ended)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "saturated",
        "The Session's previous runtime is still stopping; retry the resume.",
        true,
      ),
    );
});

/** Who resumes, and the digest of the request the receipt answers. */
type ResumeCommand = {
  readonly actorId: string;
  readonly requestDigest: string;
};

/**
 * A resume that no receipt answers yet waits for the host's headroom. Answers
 * whether the request is new; a replay changes nothing, so it ends no runtime.
 */
const admitFreshResume = Effect.fn("Session.admitResume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  { actorId, requestDigest }: ResumeCommand,
) {
  const existing = yield* services.database.findCommand({
    actorId,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest,
  });
  if (existing === undefined) yield* services.headroom ?? Effect.void;
  return existing === undefined;
});

/** A new resume drains the stale runtime of its target; a replay changes nothing. */
const drainForResume = Effect.fn("Session.drainForResume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  command: ResumeCommand,
) {
  if (yield* admitFreshResume(services, request, command))
    yield* drainStaleRuntime(
      services,
      request.parameters.sessionId,
      request.parameters.expectedRevision,
    );
});

const commitResume = (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  { actorId, requestDigest }: ResumeCommand,
) =>
  services.database
    .resumeSession({
      actorId,
      parameters: request.parameters,
      requestDigest,
    })
    .pipe(
      journalCapacityRefusal(services.database, request.parameters.sessionId),
    );

export const resumeSessionRequest = Effect.fn("Session.resume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  actorId: string = LOCAL_USER_ACTOR_ID,
) {
  yield* requireHostAuthorityAllowed(
    services,
    request.parameters.sessionId,
    actorId,
  );
  const requestDigest = sessionLifecycleRequestDigest(
    "session.resume",
    request.parameters,
  );
  const command = { actorId, requestDigest };
  yield* drainForResume(services, request, command);
  const result = yield* commitResume(services, request, command);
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
  yield* requireHostAuthorityAllowed(
    services,
    request.parameters.sessionId,
    actorId,
  );
  const result = yield* persistOrReplaySessionStart(services, request, actorId);
  return yield* scheduleNewSessionActivation(
    activationServices(services),
    request.parameters.sessionId,
  ).pipe(Effect.as(result));
});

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
      | "session.diff"
      | "session.events.list"
      | "session.list"
      | "session.observe"
      | "session.show";
  }
>;

const isSessionReadRequest = (
  request: SessionRequest,
): request is SessionReadRequest =>
  request.method === "session.diff" ||
  request.method === "session.events.list" ||
  request.method === "session.list" ||
  request.method === "session.observe" ||
  request.method === "session.show";

const executeSessionRead = (
  services: SessionRequestServices,
  request: SessionReadRequest,
): Effect.Effect<SessionResult, NodeRuntimeError> => {
  switch (request.method) {
    case "session.diff":
      return requireWorktrees(services).pipe(
        Effect.flatMap((worktrees) => worktrees.diff(request.parameters)),
      );
    case "session.events.list":
      return services.database.listSessionEvents(request.parameters);
    case "session.list":
      return listSessionsWithAttention(
        {
          ...services,
          attention: services.database.runLedger.attention,
          listSessions: services.database.listSessions,
        },
        request.parameters,
      );
    case "session.observe":
      return observeSessions(
        { ...services, attention: services.database.runLedger.attention },
        request.parameters,
      );
    case "session.show":
      return services.database.showSession(request.parameters.sessionId);
  }
};

const renameSessionRequest = (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.rename" }>,
) =>
  services.database.renameSession({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: sessionRenameRequestDigest(request.parameters),
  });

export const executeSessionRequest = Effect.fn("Session.executeRequest")(
  function* (
    services: SessionRequestServices,
    request: SessionRequest,
  ): Effect.fn.Return<SessionResult, NodeRuntimeError> {
    if (request.method === "session.wait")
      return yield* waitSession(services.database, request.parameters);
    if (isSessionReadRequest(request))
      return yield* executeSessionRead(services, request);
    switch (request.method) {
      case "session.archive":
        return yield* archiveSessionRequest(services, request);
      case "session.create":
        return yield* createSessionRequest(services, request);
      case "session.fork":
        return yield* forkSessionRequest(services, request);
      case "session.rename":
        return yield* renameSessionRequest(services, request);
      case "session.resume":
        return yield* resumeSessionRequest(services, request);
      case "session.spawn":
        return yield* spawnSessionRequest(services, request);
      case "session.start":
        return yield* startSessionRequest(services, request);
      case "session.stop":
        return yield* stopSessionRequest(services, request);
      case "session.switch.confirm":
      case "session.switch.preview":
        return yield* switchSessionRequest(services, request);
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
      return services.database.showSession(request.parameters.sessionId);
    case "session.start":
      return startSessionRequest(services, request, actorId);
    case "session.stop":
      return stopSessionRequest(services, request, actorId);
  }
};
