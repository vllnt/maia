import type {
  AgentRecord,
  LocalNodeRequestPayload,
  Session,
  SessionResult,
  SessionRole,
  SessionWaitParameters,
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
import { createsWritingSession } from "../../session-guard/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import {
  carriedBy,
  FORK_HANDOFF_TURN_LIMIT,
  forkHandoff,
} from "../handoff/index.js";
import {
  hostAuthorityDeniedToSessions,
  type HostAuthoritySetting,
  hostAuthorityWiderForChildren,
  isHostAuthoritySession,
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
  requireOperatorForHostSession,
  requirePermissionForExecutor,
} from "../host-authority/index.js";
import {
  previewConflict,
  previewDeadline,
  previewProofBinding,
  requireConfirmation,
  requireMintedPreview,
} from "../preview-proof/index.js";
import {
  claimsManagerSlot,
  type CreateSessionWorktree,
  sessionCreateResultFromCommand,
  type SessionDelegation,
  sessionStartResultFromCommand,
  type SessionToolSelection,
  successorToolSelection,
} from "../storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionPinRequestDigest,
  sessionRenameRequestDigest,
  sessionSettingsSetRequestDigest,
  sessionStartRequestDigest,
  sessionUnarchiveRequestDigest,
} from "../storage/record/index.js";
import type { SessionWorktreeService } from "../worktree/index.js";

import {
  scheduleNewSessionActivation,
  scheduleResumedSession,
  type SessionActivationServices,
} from "./activation.js";
import { archiveSession, codingSessionsUnavailable } from "./archive.js";
import {
  requireDelegationAdmission,
  spawnCreateRequest,
  spawnDelegation,
  spawnDigest,
} from "./delegate.js";
import { forkDigest, type ForkRerun, rerunLabel } from "./fork.js";
import {
  showSessionHolding,
  showSessionWithWorktree,
  withSessionHeldTasks,
} from "./held.js";
import {
  listSessionsWithAttention,
  observeSessions,
  personListReads,
} from "./observe.js";
import { type PlacementServices, showPlacement } from "./placement.js";
import {
  type SessionSettingsServices,
  setSessionSettingsRequest,
} from "./settings/index.js";
import { executeSetupRequest } from "./setup/index.js";
import {
  isSameBinding,
  switchDigest,
  switchedExecutor,
  type SwitchTarget,
} from "./switch.js";
import { waitSession } from "./wait.js";

type SessionRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.archive"
      | "session.create"
      | "session.defaults.show"
      | "session.diff"
      | "session.events.list"
      | "session.fork.confirm"
      | "session.fork.preview"
      | "session.git.status"
      | "session.list"
      | "session.observe"
      | "session.pin"
      | "session.placement.show"
      | "session.rename"
      | "session.resume"
      | "session.search"
      | "session.settings.set"
      | "session.setup.confirm"
      | "session.setup.preview"
      | "session.show"
      | "session.spawn.confirm"
      | "session.spawn.preview"
      | "session.start"
      | "session.stop"
      | "session.switch.confirm"
      | "session.switch.preview"
      | "session.unarchive"
      | "session.usage-limit.set"
      | "session.wait";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type SessionRequestServices = SessionSettingsServices & {
  /** The host-Session adoption check every activation runs; absent refuses host Sessions. */
  readonly adoptionGuard?: SessionActivationServices["adoptionGuard"];
  readonly database: NodeDatabaseResource;
  readonly definitions?: AgentDefinitionResolver["Service"];
  readonly executors?: ExecutorRegistry;
  readonly headroom?: Effect.Effect<void, NodeRuntimeError>;
  /** The Node's kill switch for host-authority Sessions; absent means disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
  /** The host check a create passes, as an answer a placement read carries. */
  readonly hostPlacement?: PlacementServices["hostPlacement"];
  readonly inferResumeParent?: boolean;
  readonly inspector: RepositoryInspector["Service"];
  readonly pi?: PiManagedRuntimeService;
  readonly providerPools?: ProviderPoolService;
  readonly queueWake?: SessionActivationServices["queueWake"];
  /** The authenticated operator's lookup for an opted-in Session read. */
  readonly readWorktreePath?: SessionWorktreeService["path"];
  readonly runtime: {
    readonly maiaVersion: string;
    readonly runtimeDirectory: string;
    readonly stateDirectory?: string;
  };
  /** The synced Skills a Session launching now gets; absent without a skills sync. */
  readonly syncedSkills?: SessionActivationServices["syncedSkills"];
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

/** Who creates: the operator, or a Session's own credential creating a child. A spawn names its parent through `delegation`, which may live on another Node. */
export type SessionCreator = {
  readonly actorId: string;
  readonly delegation?: SessionDelegation;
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
 * checkout, whether it names the orchestrator role or takes it by default.
 * The create transaction repeats the check, so a racing create finds the
 * slot taken there.
 */
const requireFreeManagerSlot = (
  services: SessionRequestServices,
  input: Pick<
    Parameters<NodeDatabaseResource["createSession"]>[0],
    "actorId" | "delegation" | "parameters" | "parentSessionId"
  >,
) =>
  input.parameters.worktree === undefined || !claimsManagerSlot(input)
    ? Effect.void
    : services.database.checkManagerAdmission({
        ...(input.parameters.labels === undefined
          ? {}
          : { labels: input.parameters.labels }),
        role: "orchestrator",
        workspaceId: input.parameters.workspaceId,
      });

/** Discard an unowned checkout after refusal. */
const discardRefusedWorktree =
  (
    services: SessionRequestServices,
    worktree: CreateSessionWorktree | undefined,
  ) =>
  <TResult>(
    create: Effect.Effect<TResult, NodeRuntimeError>,
  ): Effect.Effect<TResult, NodeRuntimeError> =>
    create.pipe(
      Effect.tapError((error) =>
        (error.code === MANAGER_EXISTS_ERROR_CODE ||
          error.code === "configuration_invalid" ||
          error.code === "storage_conflict") &&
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

/** Creates the Session in its provisioned checkout. */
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
    .pipe(discardRefusedWorktree(services, worktree));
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
 * lock, a racing duplicate takes the receipt, then the caps and guards decide
 * in the order the create transaction checks them. A worker, the narrowest
 * role, stands in for a child that names none: the transaction picks its role.
 */
const createChild = Effect.fn("Session.createChild")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  child: ChildCreation,
) {
  const receipted = yield* receiptedCreation(services, request, child);
  if (receipted !== undefined) return receipted;
  yield* services.database.checkSessionChildCaps(child.parentSessionId);
  yield* services.database.checkChildAdmission({
    parentSessionId: child.parentSessionId,
    role: request.parameters.role ?? "worker",
    workspaceId: request.parameters.workspaceId,
    writes: createsWritingSession(request.parameters),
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

/** A create's digest names the parent it stamps or delegates under, so a retry under another parent is a conflict. */
const creationDigest = (
  parameters: CreateParameters,
  creator: SessionCreator,
): string =>
  sessionCreateRequestDigest(
    parameters,
    creator.parentSessionId ?? creator.delegation?.parentSessionId,
  );

export const createSessionRequest = Effect.fn("Session.create")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  creator: SessionCreator = OPERATOR_CREATOR,
) {
  if (
    creator.parentSessionId !== undefined &&
    (request.parameters.hostAuthority === true ||
      request.parameters.permission !== undefined)
  )
    return yield* Effect.fail(hostAuthorityWiderForChildren());
  if (request.parameters.hostAuthority === true) {
    if (creator.actorId !== LOCAL_USER_ACTOR_ID)
      return yield* Effect.fail(hostAuthorityDeniedToSessions());
    yield* requireHostAuthorityEnabled(services.hostAuthority);
  }
  const requestDigest = creationDigest(request.parameters, creator);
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

/** The executor Session a fork or switch starts from, and the registry that holds its fork paths. */
const forkSource = (
  executors: ExecutorRegistry | undefined,
  source: Session,
  switching: boolean,
) => {
  const { containment, executor, id, worktree } = source;
  if (executor === undefined || executors === undefined)
    return forkRefused("This node forks a Session that has an executor.");
  if (containment !== undefined)
    return forkRefused(
      "A host-authority Session cannot be forked or switched.",
    );
  // A switch starts a new Session, and the worktree stays with this one; its
  // model and effort still change in place, from its next turn (MODEL-3).
  if (switching && worktree !== undefined)
    return forkRefused(
      `A coding Session cannot be switched: change its model or effort from its next turn with 'maia session set ${id} --model <id> --effort <level> --expected-revision <revision>', or fork it to continue its work in a new worktree.`,
    );
  return Effect.succeed({ executor, executors });
};

/**
 * A fork or switch needs an executor Session that runs without host authority
 * and a successor executor with a fork path; a missing path names both. A
 * switch also needs a Session without a worktree, which stays with its Session.
 * A switch lays its target over the Session's own binding and refuses one that
 * changes nothing.
 */
export const forkBinding = Effect.fn("Session.forkBinding")(function* (
  executors: ExecutorRegistry | undefined,
  source: Session,
  target?: SwitchTarget,
) {
  const from = yield* forkSource(executors, source, target !== undefined);
  const successor =
    target === undefined
      ? from.executor
      : switchedExecutor(from.executor, target);
  if (target !== undefined && isSameBinding(from.executor, successor))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The Session already runs on that executor, connection and model.",
      ),
    );
  return {
    executor: successor,
    path: yield* from.executors.path(successor.kind, "fork"),
  };
});

/**
 * Refuses a successor this Node would not create or start now, with the
 * error that step would give: an account of another executor, one without a
 * free slot, or no room under the Node's limit. A create alone would succeed
 * and leave a Session that never takes its handoff, so a fork or switch
 * checks at its preview and again before it creates.
 */
const requireSuccessorStart = Effect.fn("Session.requireSuccessorStart")(
  function* (services: SessionRequestServices, binding: ForkBinding) {
    const now = yield* Clock.currentTimeMillis;
    yield* services.database.requireSuccessorStart({
      executor: binding.executor,
      recordedAt: new Date(now).toISOString(),
    });
  },
);

/** Where a fork stops: a completed turn and, for a coding Session, the commit its worktree branches from; or a settled turn it reruns. */
type ForkPoint = {
  readonly checkpoint?: string;
  readonly rerun?: ForkRerun;
  readonly turnId: string;
};

/**
 * A successor's role and parent wakes, the source's: a worker's successor
 * names the worker role; an orchestrator's takes the role by the Node's
 * default (D-480), so it claims no manager slot.
 */
const successorRole = (source: Session, role: SessionRole) => ({
  ...(role === "worker" ? { role } : {}),
  wakeOnChildSettle: source.wakeOnChildSettle === true,
});

/** What a fork or switch creates its successor from, beyond the source Session. */
type ForkCreation = {
  readonly binding: ForkBinding;
  readonly commandId: string;
  readonly fork?: ForkPoint & { readonly workspaceId: string };
  readonly role: SessionRole;
  readonly selection: SessionToolSelection;
};

/** A fork or switch carries the source's role, parent wakes and tool set to its successor. */
const forkCreateRequest = (source: Session, input: ForkCreation) => {
  const { binding, commandId, fork, role, selection } = input;
  const { kind, ...settings } = binding.executor;
  const { path } = binding;
  return {
    method: "session.create" as const,
    parameters: {
      ...settings,
      commandId,
      executor: kind,
      expectedRevision: "0" as const,
      labels: {
        ["fork-of"]: source.id,
        ["fork-path"]: path,
        ...(fork?.rerun === undefined
          ? {}
          : { ["fork-rerun"]: rerunLabel(fork.rerun) }),
        ...(fork === undefined ? {} : { ["fork-turn"]: fork.turnId }),
      },
      ...successorRole(source, role),
      ...successorToolSelection(selection, kind),
      workspaceId: fork?.workspaceId ?? source.workspaceId,
      ...(fork?.checkpoint === undefined
        ? {}
        : { worktree: { baseRef: fork.checkpoint } }),
    },
  };
};

/** What an earlier attempt of this fork or switch receipted, when one did. */
const priorCreation = (
  services: SessionRequestServices,
  create: ReturnType<typeof forkCreateRequest>,
) =>
  receiptedCreation(services, create, {
    creator: OPERATOR_CREATOR,
    requestDigest: sessionCreateRequestDigest(create.parameters),
  });

/** A fork or switch its command already created replays; a new one needs room to start. */
const requireRoomUnlessCreated = Effect.fn("Session.requireRoomUnlessCreated")(
  function* (
    services: SessionRequestServices,
    create: ReturnType<typeof forkCreateRequest>,
    binding: ForkBinding,
  ) {
    if ((yield* priorCreation(services, create)) === undefined)
      yield* requireSuccessorStart(services, binding);
  },
);

/**
 * The Session a create made. A fork that reruns a turn also returns
 * `handoff`, the text of its first turn: the turns the rerun turn carried
 * from its own source, the source's completed turns before that turn, then
 * its prompt. Any other fork or switch starts idle: the Node
 * puts the source's turns before the first message it receives.
 */
const successorOf = Effect.fn("Session.successor")(function* (
  services: SessionRequestServices,
  source: Session,
  input: {
    readonly binding: ForkBinding;
    readonly created: Effect.Success<ReturnType<typeof createSessionRequest>>;
    readonly rerun?: Effect.Success<ReturnType<typeof rerunOf>>["rerun"];
  },
) {
  const { binding, created, rerun } = input;
  const successor = {
    ...created,
    path: binding.path,
    sourceSessionId: source.id,
  };
  if (rerun === undefined) return successor;
  const turns = yield* services.database.listCompletedTurns({
    asOf: created.session.createdAt,
    end: { beforeTurnId: rerun.beforeTurnId },
    limit: FORK_HANDOFF_TURN_LIMIT + 1,
    sessionId: source.id,
  });
  return {
    ...successor,
    handoff: forkHandoff(source.id, [...rerun.carried, ...turns], rerun.text),
  };
});

/** The completed turn a fork stops at: the one named, else the newest. */
const forkTurn = Effect.fn("Session.forkTurn")(function* (
  services: SessionRequestServices,
  sessionId: string,
  turnId: string | undefined,
) {
  const turn = yield* services.database.readForkTurn({
    sessionId,
    ...(turnId === undefined ? {} : { turnId }),
  });
  return (
    turn ??
    (yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        turnId === undefined
          ? "The Session has no completed turn to fork at."
          : "The Session has no completed turn with that ID.",
      ),
    ))
  );
});

/** The settled turn a fork reruns; its worktree holds no state from before it, so a coding Session reruns none. */
const rerunTurn = Effect.fn("Session.rerunTurn")(function* (
  services: SessionRequestServices,
  source: Session,
  turnId: string,
) {
  const turn = yield* services.database.readRerunTurn({
    sessionId: source.id,
    turnId,
  });
  if (turn === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "The Session has no settled turn with that ID.",
      ),
    );
  if (source.worktree !== undefined)
    return yield* forkRefused(
      "A coding Session cannot rerun a turn: its worktree keeps no state from before it. Fork it at its newest turn instead.",
    );
  if (turn.sentFiles)
    return yield* forkRefused(
      "This turn sent files, and a rerun carries its text alone. Fork at the turn before it and send the files again.",
    );
  return turn;
});

/**
 * The turn a fork reruns and its prompt, again or edited; none for a fork
 * that starts idle. A turn that took the source's own handoff reruns its
 * message, and the successor keeps the turns that handoff carried.
 */
const rerunOf = Effect.fn("Session.rerunOf")(function* (
  services: SessionRequestServices,
  source: Session,
  { rerun, turnId }: Pick<ForkConfirmation, "rerun" | "turnId">,
) {
  if (rerun === undefined) return {};
  const turn = yield* rerunTurn(services, source, turnId);
  const carried = carriedBy(turn);
  return {
    rerun: {
      beforeTurnId: turnId,
      carried: carried === undefined ? [] : [carried],
      text: rerun.text ?? carried?.message ?? turn.inputText,
    },
  };
});

/**
 * Where a fork stops: its turn and, for a coding Session, the checkpoint. A
 * worktree holds no state per turn, so a coding Session forks at its newest
 * turn alone and reruns none.
 */
const forkPoint = Effect.fn("Session.forkPoint")(function* (
  services: SessionRequestServices,
  source: Session,
  { rerun, turnId }: { readonly rerun?: ForkRerun; readonly turnId?: string },
): Effect.fn.Return<ForkPoint, NodeRuntimeError> {
  if (rerun !== undefined && turnId !== undefined)
    return { rerun, turnId: (yield* rerunTurn(services, source, turnId)).id };
  const turn = yield* forkTurn(services, source.id, turnId);
  if (source.worktree === undefined) return { turnId: turn.id };
  if (!turn.newest)
    return yield* forkRefused(
      "A coding Session forks at its newest turn: its worktree keeps no earlier checkpoint.",
    );
  const worktrees = yield* requireWorktrees(services);
  return {
    checkpoint: yield* worktrees.checkpoint(source.id),
    turnId: turn.id,
  };
});

/** The Workspace a fork's Session lives in: the source's own or, for a coding Session, the repository its worktree branched from. */
const forkWorkspaceId = Effect.fn("Session.forkWorkspaceId")(function* (
  services: SessionRequestServices,
  source: Session,
) {
  if (source.worktree === undefined) return source.workspaceId;
  const record = yield* services.database.sessionWorktrees.read(source.id);
  if (record === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The coding Session has no worktree record.",
      ),
    );
  return record.sourceWorkspaceId;
});

/** The create a switch sends: the source's work on the successor's binding, in the source's role. */
const switchCreation = Effect.fn("Session.switchCreation")(function* (
  services: SessionRequestServices,
  source: Session,
  input: { readonly binding: ForkBinding; readonly commandId: string },
) {
  return forkCreateRequest(source, {
    ...input,
    role: (yield* services.database.readSessionLineage(source.id)).role,
    selection:
      (yield* services.database.readSessionToolSelection(source.id)) ?? {},
  });
});

/** What a fork or switch preview proves: its input digest, sealed with its deadline, and the path the successor takes. */
const sealedPreview = Effect.fn("Session.sealedPreview")(function* (
  services: SessionRequestServices,
  input: { readonly inputDigest: string; readonly path: ForkBinding["path"] },
) {
  const validUntil = yield* previewDeadline;
  return {
    ...input,
    proof: services.database.previewProofs.seal(
      previewProofBinding(input.inputDigest, validUntil),
    ),
    validUntil,
  };
});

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
  const create = yield* switchCreation(services, source, {
    binding,
    commandId,
  });
  yield* requireRoomUnlessCreated(services, create, binding);
  const bound = {
    commandId,
    expectedRevision: source.revision,
    sessionId,
    target,
  };
  return {
    ...bound,
    ...(yield* sealedPreview(services, {
      inputDigest: switchDigest(LOCAL_USER_ACTOR_ID, bound),
      path: binding.path,
    })),
    method: "session.switch.preview" as const,
  };
});

/** A new switch confirmation is one this Node minted, for a successor it has room to start. */
const requireSwitchConfirmation = (
  services: SessionRequestServices,
  source: Session,
  {
    binding,
    parameters,
  }: {
    readonly binding: ForkBinding;
    readonly parameters: Extract<
      SessionRequest,
      { readonly method: "session.switch.confirm" }
    >["parameters"];
  },
) =>
  requireConfirmation(services, source, {
    digest: switchDigest(LOCAL_USER_ACTOR_ID, parameters),
    operation: "switch",
    parameters,
  }).pipe(Effect.andThen(requireSuccessorStart(services, binding)));

/**
 * A switch moves a Session's work to a successor Session on the target, since a
 * Session's executor binding never changes. It creates under the create
 * receipt, so a retry replays it even after the preview expires. The
 * successor starts idle and takes the source's turns with its first message.
 * The source keeps its binding and history.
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
  const create = yield* switchCreation(services, source, {
    binding,
    commandId: parameters.commandId,
  });
  const prior = yield* priorCreation(services, create);
  if (prior === undefined)
    yield* requireSwitchConfirmation(services, source, { binding, parameters });
  const created = prior ?? (yield* createSessionRequest(services, create));
  return {
    ...(yield* successorOf(services, source, { binding, created })),
    method: "session.switch.confirm" as const,
  };
});

/** What a fork will do, refused here when its turn, checkpoint or executor path is missing; nothing persists until the confirmation. */
const forkPreviewRequest = Effect.fn("Session.forkPreview")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.fork.preview" }>,
) {
  const { commandId, sessionId } = request.parameters;
  const { session: source } = yield* services.database.showSession(sessionId);
  const binding = yield* forkBinding(services.executors, source);
  const point = yield* forkPoint(services, source, request.parameters);
  const create = yield* forkCreation(services, source, {
    binding,
    parameters: { ...point, commandId },
  });
  yield* requireRoomUnlessCreated(services, create, binding);
  const bound = {
    ...point,
    commandId,
    expectedRevision: source.revision,
    sessionId,
  };
  return {
    ...bound,
    ...(yield* sealedPreview(services, {
      inputDigest: forkDigest(LOCAL_USER_ACTOR_ID, bound),
      path: binding.path,
    })),
    method: "session.fork.preview" as const,
  };
});

type ForkConfirmation = Extract<
  SessionRequest,
  { readonly method: "session.fork.confirm" }
>["parameters"];

/** A new fork confirmation is one this Node minted, for the checkpoint the Session's worktree still holds and a successor it has room to start. */
const requireForkConfirmation = Effect.fn("Session.requireForkConfirmation")(
  function* (
    services: SessionRequestServices,
    source: Session,
    {
      binding,
      parameters,
    }: { readonly binding: ForkBinding; readonly parameters: ForkConfirmation },
  ) {
    yield* requireConfirmation(services, source, {
      digest: forkDigest(LOCAL_USER_ACTOR_ID, parameters),
      operation: "fork",
      parameters,
    });
    const point = yield* forkPoint(services, source, parameters);
    if (point.checkpoint !== parameters.checkpoint)
      return yield* previewConflict(
        "The Session's worktree changed since the fork preview.",
        true,
      );
    yield* requireSuccessorStart(services, binding);
  },
);

/** The create a confirmed fork sends: the fork turn, the checkpoint and the Workspace to branch from. */
const forkCreation = Effect.fn("Session.forkCreation")(function* (
  services: SessionRequestServices,
  source: Session,
  input: {
    readonly binding: ForkBinding;
    readonly parameters: Pick<
      ForkConfirmation,
      "checkpoint" | "commandId" | "rerun" | "turnId"
    >;
  },
) {
  const { binding, parameters } = input;
  return forkCreateRequest(source, {
    binding,
    commandId: parameters.commandId,
    fork: {
      ...(parameters.checkpoint === undefined
        ? {}
        : { checkpoint: parameters.checkpoint }),
      ...(parameters.rerun === undefined ? {} : { rerun: parameters.rerun }),
      turnId: parameters.turnId,
      workspaceId: yield* forkWorkspaceId(services, source),
    },
    role: (yield* services.database.readSessionLineage(source.id)).role,
    selection:
      (yield* services.database.readSessionToolSelection(source.id)) ?? {},
  });
});

/**
 * A fork creates a Session under a create receipt, so a retry replays it even
 * after the preview expires. It starts idle and takes the source's turns up
 * to the fork turn with its first message; a rerun returns the handoff for its
 * first turn instead: the turns before it and its prompt, again or edited. A coding Session's successor gets its own
 * worktree, added in the repository, so the source's worktree stays unchanged.
 */
const forkConfirmRequest = Effect.fn("Session.forkConfirm")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.fork.confirm" }>,
) {
  const { parameters } = request;
  const { session: source } = yield* services.database.showSession(
    parameters.sessionId,
  );
  const binding = yield* forkBinding(services.executors, source);
  const create = yield* forkCreation(services, source, { binding, parameters });
  const prior = yield* priorCreation(services, create);
  if (prior === undefined)
    yield* requireForkConfirmation(services, source, { binding, parameters });
  const created = prior ?? (yield* createSessionRequest(services, create));
  const successor = yield* successorOf(services, source, {
    binding,
    created,
    ...(yield* rerunOf(services, source, parameters)),
  });
  return { ...successor, method: "session.fork.confirm" as const };
});

/** What a spawn will do, refused here when the child's grant exceeds its parent's or this Node cannot admit it; nothing persists until the confirmation. */
const spawnPreviewRequest = Effect.fn("Session.spawnPreview")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.spawn.preview" }
  >,
) {
  yield* requireDelegationAdmission(services, request.parameters);
  const validUntil = yield* previewDeadline;
  const bound = { ...request.parameters, expectedRevision: "0" as const };
  const inputDigest = spawnDigest(LOCAL_USER_ACTOR_ID, bound);
  return {
    ...bound,
    inputDigest,
    method: "session.spawn.preview" as const,
    proof: services.database.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

type SpawnConfirmation = Extract<
  SessionRequest,
  { readonly method: "session.spawn.confirm" }
>["parameters"];

/** The create a spawn sends and who it names as the creator: the operator, delegating under the parent. */
const spawnCreation = (parameters: SpawnConfirmation) => {
  const create = spawnCreateRequest(parameters);
  const creator: SessionCreator = {
    actorId: LOCAL_USER_ACTOR_ID,
    delegation: spawnDelegation(parameters),
  };
  return {
    command: {
      creator,
      requestDigest: creationDigest(create.parameters, creator),
    },
    create,
    creator,
  };
};

/** A new spawn is a preview this Node minted, and this Node admits it again: it checks the grant ceiling here instead of trusting the preview. */
const requireNewSpawn = Effect.fn("Session.requireNewSpawn")(function* (
  services: SessionRequestServices,
  parameters: SpawnConfirmation,
) {
  yield* requireMintedPreview(services, {
    digest: spawnDigest(LOCAL_USER_ACTOR_ID, parameters),
    operation: "spawn",
    parameters,
  });
  yield* requireDelegationAdmission(services, parameters);
});

/**
 * A spawn creates an executor Session under a create receipt, so a retry
 * replays it even after the preview expires. The child links to its parent in
 * the create transaction.
 */
const spawnConfirmRequest = Effect.fn("Session.spawnConfirm")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.spawn.confirm" }
  >,
) {
  const { parameters } = request;
  const { command, create, creator } = spawnCreation(parameters);
  const prior = yield* receiptedCreation(services, create, command);
  if (prior === undefined) yield* requireNewSpawn(services, parameters);
  const created =
    prior ?? (yield* createSessionRequest(services, create, creator));
  return {
    delivery: created.delivery,
    method: "session.spawn.confirm" as const,
    parentSessionId: parameters.parent.sessionId,
    receipt: created.receipt,
    session: created.session,
  };
});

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
    if (session.executor === undefined) {
      yield* requireCurrentSessionIdentity(database, sessionId);
    }
    return session.executor;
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
  ...(services.queueWake === undefined
    ? {}
    : { queueWake: services.queueWake }),
  runtime: services.runtime,
  ...(services.syncedSkills === undefined
    ? {}
    : { syncedSkills: services.syncedSkills }),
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

/** Drain the old runtime at the expected Session revision. */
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

type ResumeCommand = {
  readonly actorId: string;
  readonly requestDigest: string;
  readonly usageLimitTurnId?: string;
};

const drainFreshResume = Effect.fn("Session.drainFreshResume")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.resume" }>,
  command: ResumeCommand,
) {
  const prior = yield* services.database.findCommand({
    ...command,
    commandId: request.parameters.commandId,
    method: request.method,
  });
  const fresh = prior === undefined;
  if (fresh) {
    yield* services.headroom ?? Effect.void;
    yield* drainStaleRuntime(
      services,
      request.parameters.sessionId,
      request.parameters.expectedRevision,
    );
  }
  return fresh;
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
  yield* requireHostAuthorityAllowed(
    services,
    request.parameters.sessionId,
    identity.actorId,
  );
  const requestDigest = sessionLifecycleRequestDigest(
    "session.resume",
    request.parameters,
  );
  const command = { ...identity, requestDigest };
  const fresh = yield* drainFreshResume(services, request, command);
  const result = yield* commitResume(services, request, { ...command, fresh });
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
  database: NodeDatabaseResource,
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

/** A wait polls the stored Session; its answer reads the held tasks once, at the end. */
const waitSessionHolding = (
  database: NodeDatabaseResource,
  parameters: SessionWaitParameters,
) =>
  Effect.flatMap(waitSession(database, parameters), (result) =>
    withSessionHeldTasks(database.board.heldTasks, result),
  );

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
