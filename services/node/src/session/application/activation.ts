import { Buffer } from "node:buffer";

import {
  EXECUTOR_IDS,
  type FailureDetail,
  HOLD_ADMISSION_ERROR_CODE,
  isVendorExecutorId,
  type Session,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { preflightAgentPermissions } from "../../agent/index.js";
import { goalDeliveryFor } from "../../goal/index.js";
import type {
  ActivationPreparation,
  ExecutorRegistry,
  ExecutorSessionActivationInput,
  QueueConversationWake,
} from "../../harness/conversation/index.js";
import type {
  ClaimedTurn,
  PiManagedRuntimeService,
  PiManagedSessionBinding,
  PiManagedTurnOperations,
} from "../../harness/pi-managed/index.js";
import { isDeclaredCommandLine } from "../../harness/registry/index.js";
import {
  dueTurnContext,
  type TurnContextBlock,
  type TurnContextSource,
} from "../../harness/turn-context/index.js";
import { operatorProfileDeliveryFor } from "../../operator-profile/index.js";
import {
  projectInstructionsDeliveryFor,
  projectInstructionsLaunchFor,
} from "../../project-instructions/index.js";
import { projectKnowledgeDeliveryFor } from "../../project-knowledge/index.js";
import { agentMemoryDeliveryFor } from "../../project-page/index.js";
import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  failureDetailOf,
  isTransientRuntimeFailure,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { resolveStartDirectory } from "../../runtime/start-directory/index.js";
import {
  NO_SESSION_SKILLS,
  type SessionSkill,
  type SessionSkills,
  sessionSkillsFact,
  sessionSkillsRoute,
  withheldSessionSkills,
} from "../../skills-sync/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import {
  FORK_HANDOFF_TURN_LIMIT,
  forkHandoff,
  SWITCH_PROMPT_CAP_BYTES,
  switchHandoff,
} from "../handoff/index.js";
import {
  type HostAuthoritySetting,
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
} from "../host-authority/index.js";
import { logAutoResumeOutcome } from "../resume/index.js";
import { RESUME_ATTEMPTS, sessionRuntimePolicy } from "../runtime/index.js";
import type { SessionRuntimeActivation } from "../storage/index.js";

import { planAutoResume, resumeSessionsCut } from "./resume.js";

export type SessionActivationRuntime = {
  readonly maiaVersion: string;
  readonly runtimeDirectory: string;
  readonly stateDirectory?: string;
};

/**
 * Prepares a coding Session's worktree before its runtime opens, with the
 * synced Skills it gives a Codex worktree, and answers the Skills it
 * injected: `synced` lists the synced Skills it wrote and those it skipped.
 */
export type SessionWorktreePreparation = {
  /** A coding Session's file checkpoints: one after each turn ends, and the permit a turn's claim takes. */
  readonly checkpoints?: {
    readonly exclusive: <TValue, TError, TContext>(
      sessionId: string,
      effect: Effect.Effect<TValue, TError, TContext>,
    ) => Effect.Effect<TValue, TError, TContext>;
    /** Checkpoints the files after a turn ended; it never fails. */
    readonly turn: (sessionId: string, turnId: string) => Effect.Effect<void>;
  };
  readonly prepare: (
    sessionId: string,
    syncedSkills?: readonly SessionSkill[],
  ) => Effect.Effect<
    Omit<ActivationPreparation, "syncedSkills"> & {
      readonly synced?: SessionSkills;
    },
    NodeRuntimeError
  >;
};

export type SessionActivationServices = {
  /**
   * Re-proves an adopted host Session's launch root and idle native session
   * before it launches again. Discovery owns the check; the Node wires it in.
   */
  readonly adoptionGuard?: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly database: NodeDatabaseResource;
  readonly executors?: ExecutorRegistry;
  /** The Node's kill switch for host-authority Sessions; absent means disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
  readonly inspector: RepositoryInspector["Service"];
  readonly pi?: PiManagedRuntimeService;
  /** How a Session's own background work queues its wake turn; absent means it takes none. */
  readonly queueWake?: (sessionId: string) => QueueConversationWake;
  readonly runtime: SessionActivationRuntime;
  /** Settles the journal turns of cut turns the start did not continue; absent without a stream hub. */
  readonly settleCutStreams?: Effect.Effect<void, NodeRuntimeError>;
  /** The synced Skills a Session launching now gets; absent without a skills sync. */
  readonly syncedSkills?: Effect.Effect<SessionSkills, NodeRuntimeError>;
  readonly worktrees?: SessionWorktreePreparation;
};

type PiActivationRequest = Parameters<
  PiManagedRuntimeService["activateSession"]
>[0]["request"];

const resumeRequest = Effect.fn("Session.resumeRequest")(function* (
  database: NodeDatabaseResource,
  activation: SessionRuntimeActivation,
  attempt: number,
) {
  if (
    activation.runtimeSessionId === undefined ||
    activation.runtimeThreadId === undefined
  ) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The recoverable session runtime identity is missing.",
      ),
    );
  }
  // A cut turn that continues as itself reached the conversation it reopens.
  const empty =
    activation.empty === true &&
    !(yield* database.holdsContinuedTurn(activation.sessionId));
  return {
    ...(attempt > 1 ? { attempt } : {}),
    ...(empty ? { empty: true as const } : {}),
    kind: "resume" as const,
    runtimeSessionId: activation.runtimeSessionId,
    runtimeThreadId: activation.runtimeThreadId,
  };
});

type RuntimeRecoveryFailure = {
  readonly failure?: FailureDetail;
  readonly reason: "activation_failed" | "runtime_exited";
};

/**
 * Binds a write to the activation attempt that makes it: a stop since the
 * attempt began leaves the write stale, and the store changes nothing.
 */
const stopRevisionOf = (activation: SessionRuntimeActivation) =>
  activation.stopRevision === undefined
    ? {}
    : { stopRevision: activation.stopRevision };

const failRuntimeRecovery = Effect.fn("Session.failRuntimeRecovery")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  { failure, reason }: RuntimeRecoveryFailure,
) {
  const applied = yield* services.database.failSessionActivation({
    ...(failure === undefined ? {} : { failure }),
    reason,
    sessionId: activation.sessionId,
    ...stopRevisionOf(activation),
  });
  if (!applied) return;
  if (reason === "activation_failed") {
    const handoff = yield* services.database.readSessionRestartHandoff({
      isDeclaredCommand: activationCommand(services, activation),
      sessionId: activation.sessionId,
    });
    if (handoff?.switched !== undefined) return;
  }
  yield* services.database.failPendingSessionTurns(activation.sessionId);
});

const makeActivationFailureCallback =
  (services: SessionActivationServices, activation: SessionRuntimeActivation) =>
  (reason: "activation_failed" | "runtime_exited", failure?: FailureDetail) =>
    failRuntimeRecovery(services, activation, {
      ...(failure === undefined ? {} : { failure }),
      reason,
    });

/**
 * A started Session whose runtime process ended is recovering, with its queue
 * kept. Its cut turn continues as itself under the automatic resume cap, as
 * after a Node stop; it answers the turns that continue.
 */
const makeActivationRecoveringCallback = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) =>
  Effect.gen(function* () {
    const { limit } = yield* planAutoResume();
    const recovery = yield* services.database.claimSessionRecoveryAfterExit({
      limit,
      sessionId: activation.sessionId,
    });
    yield* Effect.forEach(recovery.outcomes, logAutoResumeOutcome, {
      discard: true,
    });
    return recovery.continued;
  });

/**
 * After a wait, tries a recovering Session again, unless something moved it on:
 * a stop, a failure, or a resume by hand. It reads the Session afresh and runs
 * the same checks as any other recovery.
 */
const makeActivationUnavailableCallback =
  (services: SessionActivationServices, activation: SessionRuntimeActivation) =>
  (attempt: number): Effect.Effect<void, NodeRuntimeError> =>
    services.database
      .listSessionActivations(
        "recovering",
        sessionRuntimePolicy.maximumSupportedActiveSessions,
      )
      .pipe(
        Effect.flatMap((recovering) => {
          const current = recovering.find(
            (candidate) => candidate.sessionId === activation.sessionId,
          );
          return current === undefined
            ? Effect.void
            : scheduleRecoverableActivation(services, current, attempt);
        }),
      );

const makeActivationStartedCallback =
  (services: SessionActivationServices, activation: SessionRuntimeActivation) =>
  (binding: PiManagedSessionBinding) =>
    services.database
      .completeSessionActivation({
        ...binding,
        sessionId: activation.sessionId,
        ...stopRevisionOf(activation),
      })
      .pipe(Effect.asVoid);

/**
 * The tries ran out: the Session stays recovering, with the reason, the last
 * try's error code and the remedy on record.
 */
const makeActivationExhaustedCallback =
  (services: SessionActivationServices, activation: SessionRuntimeActivation) =>
  (cause: NodeRuntimeError) =>
    services.database.setRecoveryExhausted(activation, {
      code: "recovery_exhausted",
      message: `Resuming stopped after ${String(RESUME_ATTEMPTS)} tries; the last failed with ${cause.code}. Run: maia session resume ${activation.sessionId}`,
    });

/** The adapter proved its failed resume closed; restart this recovery cycle. */
const makeResumeUnavailableCallback = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
): Effect.Effect<void, NodeRuntimeError> =>
  services.database
    .queueSessionRestart(activation)
    .pipe(
      Effect.flatMap((queued) =>
        queued
          ? scheduleNewSessionActivation(services, activation.sessionId)
          : Effect.void,
      ),
    );

/** How a runtime reports the end of an activation back to its Session. */
const activationCallbacks = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) => ({
  onExhausted: makeActivationExhaustedCallback(services, activation),
  onFailed: makeActivationFailureCallback(services, activation),
  onRecovering: makeActivationRecoveringCallback(services, activation),
  onResumeUnavailable: makeResumeUnavailableCallback(services, activation),
  onStarted: makeActivationStartedCallback(services, activation),
  onUnavailable: makeActivationUnavailableCallback(services, activation),
});

const turnSettingsOf = ({
  executor,
  useDefaultEffort,
}: {
  readonly executor?: Session["executor"];
  readonly useDefaultEffort?: true;
}) =>
  executor === undefined
    ? undefined
    : {
        ...(executor.effort === undefined ? {} : { effort: executor.effort }),
        ...(executor.model === undefined ? {} : { model: executor.model }),
        ...(useDefaultEffort === true ? { useDefaultEffort } : {}),
      };

/**
 * A coding Session's turns under its checkpoints: each turn claim holds the
 * Session's permit, so none starts during a rewind, and each ending turn
 * checkpoints the files before it settles, so a rewind waits for the
 * checkpoint and a settled turn has one. A checkpoint never fails the turn.
 */
const checkpointingTurns = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  turns: PiManagedTurnOperations,
): PiManagedTurnOperations => {
  const checkpoints = services.worktrees?.checkpoints;
  if (checkpoints === undefined) return turns;
  const { sessionId } = activation;
  const checkpoint = (turnId: string) => checkpoints.turn(sessionId, turnId);
  return {
    ...turns,
    claimNext: (refuseWhen, adoptedTurnId) =>
      checkpoints.exclusive(
        sessionId,
        turns.claimNext(refuseWhen, adoptedTurnId),
      ),
    onCompleted: (input) =>
      checkpoint(input.turnId).pipe(
        Effect.andThen(() => turns.onCompleted(input)),
      ),
    onFailed: (input) =>
      checkpoint(input.turnId).pipe(
        Effect.andThen(() => turns.onFailed(input)),
      ),
    onInterrupted: (turnId) =>
      checkpoint(turnId).pipe(
        Effect.andThen(() => turns.onInterrupted(turnId)),
      ),
  };
};

const makeSettledTurnOperations = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
): PiManagedTurnOperations => ({
  beforeDispatch: () => revalidateActivationRepository(services, activation),
  claimNext: (refuseWhen, adoptedTurnId) =>
    services.database.claimNextQueuedTurn(
      activation.sessionId,
      refuseWhen,
      adoptedTurnId,
    ),
  onCompacted: (input) =>
    services.database.recordTurnCompaction(input).pipe(Effect.asVoid),
  onCompleted: (input) =>
    services.database.completeTurn(input).pipe(Effect.asVoid),
  onFailed: (input) => services.database.failTurn(input).pipe(Effect.asVoid),
  onInterrupted: (turnId) =>
    services.database.settleRuntimeTurnInterrupt(turnId).pipe(Effect.asVoid),
  onSignal: (input) =>
    services.database.setTurnSignal(input).pipe(Effect.asVoid),
  onStarted: (input) =>
    services.database.markTurnRunning(input).pipe(Effect.asVoid),
  readAttachments: (turnId) => services.database.readTurnAttachments(turnId),
  readSettings: services.database
    .readSessionRuntimeSettings(activation.sessionId)
    .pipe(Effect.map(turnSettingsOf)),
});

const makePiTurnOperations = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
): PiManagedTurnOperations =>
  checkpointingTurns(
    services,
    activation,
    makeSettledTurnOperations(services, activation),
  );

const activationCommand =
  (services: SessionActivationServices, activation: SessionRuntimeActivation) =>
  (text: string) =>
    isDeclaredCommandLine(services.executors, activation.executor?.kind, text);

const endTag = (e: { readonly executor: string; readonly model?: string }) =>
  e.model ? `${e.executor}/${e.model}` : e.executor;

type SwitchPair = {
  readonly from: { readonly executor: string; readonly model?: string };
  readonly to: { readonly executor: string; readonly model?: string };
};

const switchHeader = (
  s: Session,
  g: NonNullable<Parameters<typeof goalDeliveryFor>[0]>["goal"] | undefined,
  sw: SwitchPair,
) => {
  const done = g ? g.dod.filter((d) => d.done !== null).length : 0;
  return [
    `Context handoff for Session ${s.id} (switched ${endTag(sw.from)} -> ${endTag(sw.to)}).`,
    s.worktree &&
      `Worktree: ${s.worktree.branch} (base ${s.worktree.baseRef}).`,
    g &&
      `Goal: ${g.state}, DoD ${String(done)}/${String(g.dod.length)}${g.budget ? `, budget ${String(g.budget.used)}/${String(g.budget.limit)}` : ""}${g.pausedBy ? ", paused" : ""}.`,
    s.tools?.length && `Tools: ${s.tools.join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n");
};

const reservedSwitchContextBytes = Effect.fn("Session.reservedSwitchBytes")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
    goalBlock: string | undefined,
  ) {
    if (activation.runtime !== EXECUTOR_IDS.pi)
      return goalBlock ? Buffer.byteLength(goalBlock, "utf8") + 2 : 0;
    const due = yield* dueTurnContext(
      new Map(),
      makeTurnContext(services, activation.sessionId),
    );
    return due.reduce(
      (total, { block }) => total + Buffer.byteLength(block, "utf8") + 2,
      0,
    );
  },
);

const buildSwitchHandoff = Effect.fn("Session.buildSwitchHandoff")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  input: {
    readonly history: Parameters<typeof switchHandoff>[1];
    readonly message: string;
    readonly switched: SwitchPair;
  },
) {
  const [{ session }, goalRecord] = yield* Effect.all([
    services.database.showSession(activation.sessionId),
    services.database.readSessionGoal(activation.sessionId),
  ]);
  const reserved = yield* reservedSwitchContextBytes(
    services,
    activation,
    goalDeliveryFor(goalRecord)?.block,
  );
  return switchHandoff(activation.sessionId, input.history, {
    header: switchHeader(session, goalRecord?.goal, input.switched),
    maxBytes: Math.max(0, SWITCH_PROMPT_CAP_BYTES - reserved),
    message: input.message,
  });
});

/** Until an ordinary turn starts, a fresh or switched runtime receives bounded history; storage keeps the user's text. */
const restartTurn = Effect.fn("Session.restartTurn")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  turn: ClaimedTurn | undefined,
) {
  if (turn === undefined) return turn;
  const isDeclaredCommand = activationCommand(services, activation);
  if (isDeclaredCommand(turn.input.text)) return turn;
  const handoff = yield* services.database.readSessionRestartHandoff({
    isDeclaredCommand,
    sessionId: activation.sessionId,
  });
  if (handoff === undefined) return turn;
  const history = yield* services.database.listCompletedTurns({
    asOf: handoff.asOf,
    beforeSessionRevision: handoff.beforeSessionRevision,
    end: { beforeTurnId: turn.id },
    limit: FORK_HANDOFF_TURN_LIMIT + 1,
    sessionId: activation.sessionId,
  });
  const text =
    handoff.switched === undefined
      ? forkHandoff(activation.sessionId, history, turn.input.text)
      : yield* buildSwitchHandoff(services, activation, {
          history,
          message: turn.input.text,
          switched: handoff.switched,
        });
  return { ...turn, input: { ...turn.input, text } };
});

const refuseStaleTools = (
  services: SessionActivationServices,
  {
    revision,
    sessionId,
  }: { readonly revision: string; readonly sessionId: string },
  refuseWhen: Effect.Effect<boolean, NodeRuntimeError> = Effect.succeed(false),
) =>
  refuseWhen.pipe(
    Effect.flatMap((refused) =>
      refused
        ? Effect.succeed(true)
        : services.database
            .readSessionToolSelectionRevision(sessionId)
            .pipe(Effect.map((current) => current !== revision)),
    ),
  );

const makeActivationTurnOperations = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  toolRevision?: string,
): PiManagedTurnOperations => {
  const turns = makePiTurnOperations(services, activation);
  return {
    ...turns,
    claimNext: (refuseWhen, adoptedTurnId) =>
      turns
        .claimNext(
          toolRevision === undefined || adoptedTurnId !== undefined
            ? refuseWhen
            : refuseStaleTools(
                services,
                { revision: toolRevision, sessionId: activation.sessionId },
                refuseWhen,
              ),
          adoptedTurnId,
        )
        .pipe(
          Effect.flatMap((turn) =>
            adoptedTurnId === undefined
              ? restartTurn(services, activation, turn)
              : Effect.succeed(turn),
          ),
        ),
  } satisfies PiManagedTurnOperations;
};

/** Refresh an owned vendor conversation between turns, after its old scope closes. */
const toolRefreshOf = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  toolSelectionRevision: string,
): Pick<
  ExecutorSessionActivationInput,
  "onToolsRefreshed" | "refreshTools"
> => ({
  onToolsRefreshed: Effect.gen(function* () {
    const current = yield* services.database.readSessionActivation(
      activation.sessionId,
    );
    if (
      current?.status === "recovering" &&
      current.stopRevision === activation.stopRevision
    )
      yield* scheduleRecoverableActivation(services, current, 1);
  }),
  refreshTools: (refuseWhen) =>
    services.database
      .claimSessionToolRefresh(activation.sessionId, {
        ...stopRevisionOf(activation),
        refuseWhen,
        toolSelectionRevision,
      })
      .pipe(Effect.map((claimed) => claimed !== undefined)),
});

const revalidateActivationRepository = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) =>
  services.inspector.revalidate({
    gitCommonDirectory: activation.repositoryIdentity.gitCommonDirectory,
    gitCommonDirectoryIdentity: {
      device: activation.repositoryIdentity.gitCommonDevice,
      inode: activation.repositoryIdentity.gitCommonInode,
    },
    rootIdentity: {
      device: activation.repositoryIdentity.rootDevice,
      inode: activation.repositoryIdentity.rootInode,
    },
    rootPath: activation.workingDirectory,
  });

const failActivationAndRethrow = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  error: NodeRuntimeError,
) =>
  services.database
    .failSessionActivation({
      failure: failureDetailOf(error),
      reason: "activation_failed",
      sessionId: activation.sessionId,
      ...stopRevisionOf(activation),
    })
    .pipe(Effect.andThen(Effect.fail(error)));

const requirePiActivation = Effect.fn("Session.requirePiActivation")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) {
  if (services.pi === undefined) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Managed Pi sessions are not enabled by this node.",
      ),
    );
  }
  if (activation.provider === undefined) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The managed Pi provider selection is missing.",
      ),
    );
  }
  return { pi: services.pi, provider: activation.provider };
});

const requireUnboundSession = Effect.fn("Session.requireUnboundSession")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
  ) {
    // Recovery and direct scheduling must not inherit the unbound Pi toolset.
    const permissions = yield* preflightAgentPermissions(
      services.database,
      activation,
    );
    if (permissions !== undefined) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `Bound Agent definition activation denied: ${permissions.reason}.`,
        ),
      );
    }
  },
);

/**
 * The launch survives while the Session still starts or recovers and no stop
 * moved the stop revision its attempt read. A stop or archive that commits
 * first ends the launch, so the runtime never opens for a Session whose slot an
 * archive may have freed, and a stop followed by a resume ends the older
 * launch even though the Session starts again.
 */
const launchStillWanted = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
): Effect.Effect<boolean, NodeRuntimeError> =>
  Effect.all([
    services.database.showSession(activation.sessionId),
    services.database.readSessionStopRevision(activation.sessionId),
  ]).pipe(
    Effect.map(
      ([{ session }, stopRevision]) =>
        (session.state === "starting" || session.state === "recovering") &&
        stopRevision === activation.stopRevision,
    ),
  );

/**
 * Runs a Session's launch as one the lifecycle can cancel: a stop or archive
 * waits for it, and a launch that began after one committed asks the Session
 * first and ends without a failure.
 */
const cancellableLaunch = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  launch: Effect.Effect<unknown, NodeRuntimeError>,
) =>
  services.database.launches.run(
    activation.sessionId,
    launchStillWanted(services, activation).pipe(
      Effect.flatMap((wanted) => (wanted ? launch : Effect.void)),
    ),
  );

const piActivationTurns = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  useSeed: boolean,
) =>
  useSeed
    ? makePiTurnOperations(services, activation)
    : makeActivationTurnOperations(services, activation);

const piPendingSwitch = (
  services: SessionActivationServices,
  sessionId: string,
) =>
  services.database
    .readSessionRestartHandoff({ isDeclaredCommand: () => false, sessionId })
    .pipe(Effect.map((handoff) => handoff?.switched !== undefined));

const activatePiSession = Effect.fn("Session.activatePiSession")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  request: PiActivationRequest,
) {
  yield* requireUnboundSession(services, activation);
  const { pi, provider } = yield* requirePiActivation(services, activation);
  const sid = activation.sessionId;
  const pending = yield* piPendingSwitch(services, sid);
  const useSeed = !pending && pi.restoresHistory === true;
  const root =
    services.runtime.stateDirectory ?? services.runtime.runtimeDirectory;
  return yield* pi.activateSession({
    activationAttemptId: `${activation.status}:${activation.updatedAt}`,
    commandId: activation.commandId,
    nodePrivateRoot: root,
    ...activationCallbacks(services, activation),
    provider,
    request,
    sessionId: sid,
    ...(pending ? { skipHistorySeed: true } : {}),
    stillWanted: launchStillWanted(services, activation),
    turnContext: makeTurnContext(services, sid, {
      resumed: request.kind === "resume" && request.empty !== true,
    }),
    turns: piActivationTurns(services, activation, useSeed),
    workingDirectory: activation.workingDirectory,
    workspaceId: activation.workspaceId,
  });
});

const executorUnavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "The Session executor runtime is not enabled by this node.",
  );

/** A reading orchestrator has no worktree to prepare and gets the worker Skill alone. */
const workerSkillOnly: ActivationPreparation = {
  skills: [{ digest: MAIA_WORKER_SKILL.digest, name: MAIA_WORKER_SKILL.name }],
};

/**
 * A coding Session prepares its own worktree inside the activation fiber,
 * with the synced Skills of a Codex worktree; a Node without the worktree
 * service fails it closed rather than launching a writer on an unprepared
 * tree. A reading Session of either role gets the worker Skill alone
 * (D-480); a host-authority launch gets the worker Skill whatever its
 * preparation says.
 */
const basePreparation = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  syncedSkills: readonly SessionSkill[],
): ReturnType<SessionWorktreePreparation["prepare"]> => {
  if (activation.access === "read") return Effect.succeed(workerSkillOnly);
  return (
    services.worktrees?.prepare(activation.sessionId, syncedSkills) ??
    Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Coding Sessions are not enabled by this node.",
      ),
    )
  );
};

/** The synced sets as they stand; an unreadable sync gives none and logs why. */
const readSyncedSkills = (services: SessionActivationServices) =>
  (services.syncedSkills ?? Effect.succeed(NO_SESSION_SKILLS)).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `A Session launches without synced Skills: ${error.message}`,
      ).pipe(Effect.as(NO_SESSION_SKILLS)),
    ),
  );

const skillsRouteOf = (activation: SessionRuntimeActivation) =>
  sessionSkillsRoute({
    access: activation.access,
    ...(activation.executor === undefined
      ? {}
      : { executorKind: activation.executor.kind }),
    hostAuthority: activation.hostAuthority !== undefined,
  });

/** What the worktree wrote, after the skips the choice of sets made. */
const writtenSkills = (
  chosen: SessionSkills,
  written: SessionSkills | undefined,
): SessionSkills => ({
  delivered: written?.delivered ?? [],
  skipped: [...chosen.skipped, ...(written?.skipped ?? [])],
});

/** The synced Skills a launch gets, by where its runtime reads them. */
const launchSkills = (
  route: ReturnType<typeof skillsRouteOf>,
  chosen: SessionSkills,
  written: SessionSkills | undefined,
): SessionSkills => {
  if (route === "worktree") return writtenSkills(chosen, written);
  return route === "withheld" ? withheldSessionSkills(chosen) : chosen;
};

/**
 * Each launch reads every synced set, gives the Session its Skills where its
 * runtime reads them and records what it got and skipped (D-234).
 */
const prepareLaunch = Effect.fn("Session.prepareLaunch")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) {
  const route = skillsRouteOf(activation);
  const chosen =
    route === undefined ? NO_SESSION_SKILLS : yield* readSyncedSkills(services);
  const { synced, ...base } = yield* basePreparation(
    services,
    activation,
    route === "worktree" ? chosen.delivered : [],
  );
  const skills = launchSkills(route, chosen, synced);
  yield* services.database.recordSyncedSkills(
    activation.sessionId,
    sessionSkillsFact(skills),
  );
  return skills.delivered.length === 0
    ? base
    : { ...base, syncedSkills: skills.delivered };
});

/** The Session's role, and what its launch prepares before the runtime opens. */
const launchPreparation = Effect.fn("Session.launchPreparation")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) {
  const { role } = yield* services.database.readSessionLineage(
    activation.sessionId,
  );
  const { sessionId, stopRevision = "0", toolSelection } = activation;
  return {
    prepare: prepareLaunch(services, activation).pipe(
      Effect.tap(() =>
        toolSelection === undefined
          ? Effect.void
          : services.database.holdSessionWorkerToolSelection(sessionId, {
              selection: toolSelection,
              stopRevision,
            }),
      ),
    ),
    role,
  };
});

/**
 * True when `path` is the exact root of a checkout of the Session's own
 * repository: Git names the same common directory, by device and inode. A
 * folder Git cannot read as a repository root is not one; a full inspection
 * queue still fails, so the start can retry.
 */
const isRepositoryCheckout = (
  { inspector }: Pick<SessionActivationServices, "inspector">,
  activation: SessionRuntimeActivation,
  path: string,
) =>
  inspector
    .inspect({
      owner: {
        commandId: activation.commandId,
        kind: "git-inspection",
        workspaceId: activation.workspaceId,
      },
      rootPath: path,
    })
    .pipe(
      Effect.map(
        ({ gitCommonDirectoryIdentity }) =>
          gitCommonDirectoryIdentity.device ===
            activation.repositoryIdentity.gitCommonDevice &&
          gitCommonDirectoryIdentity.inode ===
            activation.repositoryIdentity.gitCommonInode,
      ),
      Effect.catchIf(
        (error) => !error.retryable,
        () => Effect.succeed(false),
      ),
    );

/**
 * The folder a Session asked to start in, checked inside its root; none for
 * the root. A host-authority Session has no Maia sandbox, so it may also
 * start in another checkout of its repository, such as a Git worktree kept
 * outside the root (SELF-FU4).
 */
export const launchStartDirectory = Effect.fn("Session.launchStartDirectory")(
  function* (
    services: Pick<SessionActivationServices, "inspector">,
    activation: SessionRuntimeActivation,
  ) {
    const requested = activation.startDirectory;
    if (requested === undefined) return;
    return yield* resolveStartDirectory(
      activation.workingDirectory,
      requested,
      activation.hostAuthority === undefined
        ? undefined
        : (path) => isRepositoryCheckout(services, activation, path),
    );
  },
);

const hostAuthorityField = (activation: SessionRuntimeActivation) =>
  activation.hostAuthority === undefined
    ? {}
    : { hostAuthority: activation.hostAuthority };

/** The Node's private state folder and the runtime directory its Sessions' temporary folders sit beside. */
const nodeDirectories = (services: SessionActivationServices) => ({
  nodePrivateRoot:
    services.runtime.stateDirectory ?? services.runtime.runtimeDirectory,
  runtimeDirectory: services.runtime.runtimeDirectory,
});

/** One turn-context source: the store's current record for the Session, and what of it the conversation is due. */
const turnContextSource = <TRecord>(
  name: string,
  read: Effect.Effect<TRecord | undefined, NodeRuntimeError>,
  deliveryFor: (
    record: TRecord | undefined,
    delivered?: string,
  ) => TurnContextBlock | undefined,
): TurnContextSource => ({
  name,
  read: (delivered) =>
    read.pipe(Effect.map((record) => deliveryFor(record, delivered))),
});

/**
 * The Session's Project instructions, first in every turn-context list. The
 * revision a launch carried counts as received; `launched` is that revision.
 */
const projectInstructionsSource = (
  services: SessionActivationServices,
  sessionId: string,
  launched?: string,
): TurnContextSource => ({
  ...turnContextSource(
    "project-instructions",
    services.database.readSessionProjectInstructions(sessionId),
    projectInstructionsDeliveryFor,
  ),
  ...(launched === undefined ? {} : { launched }),
});

/** The Session's Project knowledge, the source after the Project instructions. A launch carries none of it, so the first turn does. */
const projectKnowledgeSource = (
  services: SessionActivationServices,
  sessionId: string,
): TurnContextSource =>
  turnContextSource(
    "project-knowledge",
    services.database.readSessionProjectKnowledge(sessionId),
    projectKnowledgeDeliveryFor,
  );

type ProjectTurnOptions = {
  readonly boundAgent?: boolean;
  readonly launched?: string;
  readonly resumed?: boolean;
};

/** What every Session's turns lead with from its Project, in order: instructions, knowledge, bound Agent memory, then the Operator Profile. */
const makeProjectTurnContext = (
  services: SessionActivationServices,
  sessionId: string,
  options: ProjectTurnOptions = {},
): readonly TurnContextSource[] => [
  projectInstructionsSource(services, sessionId, options.launched),
  projectKnowledgeSource(services, sessionId),
  ...(options.boundAgent === true
    ? [
        turnContextSource(
          "agent-memory",
          services.database.readSessionAgentMemory(sessionId),
          (record, delivered) =>
            agentMemoryDeliveryFor(record, delivered, options.resumed),
        ),
      ]
    : []),
  turnContextSource(
    "operator-profile",
    services.database.readSessionOperatorProfile(sessionId),
    (page, delivered) =>
      operatorProfileDeliveryFor(page, delivered, options.resumed),
  ),
];

/** What each turn of a Pi or executor Session may lead with: its Project's sources, then goal. */
const makeTurnContext = (
  services: SessionActivationServices,
  sessionId: string,
  options: ProjectTurnOptions = {},
): readonly TurnContextSource[] => [
  ...makeProjectTurnContext(services, sessionId, options),
  turnContextSource(
    "goal",
    services.database.readSessionGoal(sessionId),
    goalDeliveryFor,
  ),
];

/**
 * Whether an executor launch counts its Project instructions as received: a
 * start whose registration declares the launch carries them does. A
 * resumed thread counts none: the engine keeps what an earlier launch gave
 * it, and the Node cannot tell whether the text it gives now replaced that,
 * so the first turn after a resume carries the block again.
 */
const receivedAtLaunch = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  request: PiActivationRequest,
) =>
  request.kind === "start" &&
  services.executors?.registrations.find(
    ({ id }) => id === activation.executor?.kind,
  )?.carriesProjectInstructions === true;

/**
 * What an executor launch carries of the Project instructions and what its
 * turns lead with, both from one read of them: the text the launch carries
 * counts as received, so the first turn does not repeat it. A turn that is a
 * command line its executor declares leads with nothing.
 */
const executorInstructionsInput = Effect.fn(
  "Session.executorInstructionsInput",
)(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  request: PiActivationRequest,
) {
  const { executor, sessionId } = activation;
  const boundAgent = executor?.instruction !== undefined;
  if (boundAgent)
    yield* services.database.ensureSessionAgentMemoryPage(sessionId);
  const launch = projectInstructionsLaunchFor(
    yield* services.database.readSessionProjectInstructions(sessionId),
  );
  const launched = receivedAtLaunch(services, activation, request)
    ? launch?.revision
    : undefined;
  return {
    ...(launch?.block === undefined
      ? {}
      : { projectInstructions: launch.block }),
    isCommandLine: (text: string) =>
      isDeclaredCommandLine(services.executors, executor?.kind, text),
    turnContext: makeTurnContext(services, sessionId, {
      boundAgent,
      ...(launched === undefined ? {} : { launched }),
      resumed: request.kind === "resume" && request.empty !== true,
    }),
  };
});

/** The Session's own wake sender, when the Node gives one, and how its background-job marks settle. */
const wakeFields = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) => ({
  keepBackgroundMarks: (jobIds: readonly string[]) =>
    services.database.keepBackgroundMarks(activation.sessionId, jobIds),
  ...(services.queueWake === undefined
    ? {}
    : { queueWake: services.queueWake(activation.sessionId) }),
});

const executorTurnOperations = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  executorKind: string,
) => {
  const revision = isVendorExecutorId(executorKind)
    ? activation.toolSelectionRevision
    : undefined;
  return {
    ...(revision === undefined
      ? {}
      : toolRefreshOf(services, activation, revision)),
    turns: makeActivationTurnOperations(services, activation, revision),
  };
};

const activateExecutorSession = Effect.fn("Session.activateExecutorSession")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
    request: PiActivationRequest,
  ) {
    const executor = activation.executor;
    if (executor === undefined || services.executors === undefined)
      return yield* Effect.fail(executorUnavailable());
    const runtime = yield* services.executors.runtime(executor.kind);
    const startDirectory = yield* launchStartDirectory(services, activation);
    return yield* runtime.activateSession({
      access: activation.access,
      activationAttemptId: `${activation.status}:${activation.updatedAt}`,
      commandId: activation.commandId,
      executor,
      ...hostAuthorityField(activation),
      ...nodeDirectories(services),
      ...activationCallbacks(services, activation),
      ...(yield* launchPreparation(services, activation)),
      ...(yield* executorInstructionsInput(services, activation, request)),
      ...wakeFields(services, activation),
      request,
      sessionId: activation.sessionId,
      ...(startDirectory === undefined ? {} : { startDirectory }),
      stillWanted: launchStillWanted(services, activation),
      ...executorTurnOperations(services, activation, executor.kind),
      workingDirectory: activation.workingDirectory,
      workspaceId: activation.workspaceId,
    });
  },
);

const notActivatable: FailureDetail = {
  code: "command_not_implemented",
  message: "This Session has no runtime this Node can launch.",
};

/** Pi Sessions and bound vendor executor Sessions are the activatable runtimes. */
const isActivatable = (activation: SessionRuntimeActivation): boolean =>
  activation.runtime === EXECUTOR_IDS.pi || activation.executor !== undefined;

const activateValidatedSession = Effect.fn("Session.activateValidatedSession")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
    attempt: number,
  ) {
    if (!isActivatable(activation)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Legacy Session runtimes cannot be activated by this node.",
        ),
      );
    }
    const request =
      activation.status === "launching"
        ? ({ kind: "start" } as const)
        : yield* resumeRequest(services.database, activation, attempt);
    return activation.runtime === EXECUTOR_IDS.pi
      ? yield* activatePiSession(services, activation, request)
      : yield* activateExecutorSession(services, activation, request);
  },
);

const scheduleValidatedActivation = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) =>
  activateValidatedSession(services, activation, 1).pipe(
    Effect.catch((error) =>
      failActivationAndRethrow(services, activation, error),
    ),
  );

const scheduleActivation = Effect.fn("Session.scheduleActivation")(
  (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
  ) =>
    isActivatable(activation)
      ? revalidateActivationRepository(services, activation).pipe(
          Effect.catch((error) =>
            failActivationAndRethrow(services, activation, error),
          ),
          Effect.andThen(scheduleValidatedActivation(services, activation)),
        )
      : failRuntimeRecovery(services, activation, {
          failure: notActivatable,
          reason: "activation_failed",
        }),
);

const failRepositoryRecovery = Effect.fn("Session.failRepositoryRecovery")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
    error: NodeRuntimeError,
  ) {
    const applied = yield* services.database.failSessionActivation({
      failure: failureDetailOf(error),
      reason: "activation_failed",
      sessionId: activation.sessionId,
      ...stopRevisionOf(activation),
    });
    if (applied)
      yield* services.database.failPendingSessionTurnsForRepositoryChange(
        activation.sessionId,
      );
  },
);

/**
 * A transient failure before the runtime launched leaves the Session
 * recovering with its work kept, and a Node start or `maia session resume` tries
 * again.
 */
const keepRecoveringAfterFailure = (
  activation: SessionRuntimeActivation,
  error: NodeRuntimeError,
) =>
  Effect.logWarning(
    "maia.node.session_activation_unavailable",
    new Map<string, unknown>([
      ["code", error.code],
      ["remedy", `maia session resume ${activation.sessionId}`],
      ["retry", "on the next Node start or an explicit resume"],
      ["sessionId", activation.sessionId],
    ]),
  );

const recoverExpectedActivationFailure = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  error: NodeRuntimeError,
) => {
  if (
    error.code === "repository_invalid" ||
    error.code === "repository_unavailable"
  ) {
    return failRepositoryRecovery(services, activation, error);
  }
  if (isTransientRuntimeFailure(error))
    return keepRecoveringAfterFailure(activation, error);
  return Effect.fail(error);
};

/**
 * The kill switch and the executor gate for a host-authority Session, checked
 * before any launch preparation (credentials, tools, gateway) on every path
 * that activates a Session: a start, a resume and startup recovery. A refusal
 * fails that one Session and returns, so it never aborts the others.
 */
const failRefusedHostAuthority = Effect.fn("Session.failRefusedHostAuthority")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
  ) {
    if (activation.hostAuthority === undefined) return false;
    const kind = activation.executor?.kind;
    return yield* requireHostAuthorityEnabled(services.hostAuthority).pipe(
      Effect.andThen(
        kind === undefined
          ? Effect.fail(executorUnavailable())
          : requireHostAuthorityExecutor(kind),
      ),
      Effect.matchEffect({
        onFailure: (error) =>
          failRuntimeRecovery(services, activation, {
            failure: failureDetailOf(error),
            reason: "activation_failed",
          }).pipe(Effect.as(true)),
        onSuccess: () => Effect.succeed(false),
      }),
    );
  },
);

const guardUnavailable = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "This Node cannot check a host-authority Session's native session, so it does not launch one.",
  );

/**
 * Every activation of a host Session passes the adoption check: a start, an
 * explicit resume after its headroom wait, and startup recovery, which no
 * person asks for. An adopted Session re-proves its launch root and idle native
 * session; any other host Session passes. A refusal, or a Node with no check
 * wired, fails that one Session, recoverable by a later resume, and launches
 * nothing.
 */
const failRefusedAdoption = Effect.fn("Session.failRefusedAdoption")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) {
  if (activation.hostAuthority === undefined) return false;
  const guard =
    services.adoptionGuard ?? (() => Effect.fail(guardUnavailable()));
  return yield* guard(activation.sessionId).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        failRuntimeRecovery(services, activation, {
          failure: failureDetailOf(error),
          reason: "activation_failed",
        }).pipe(Effect.as(true)),
      onSuccess: () => Effect.succeed(false),
    }),
  );
});

const heldFailure: FailureDetail = {
  code: HOLD_ADMISSION_ERROR_CODE,
  message:
    "The Session's Project or account is on hold; resume it after the hold is released.",
};

/** A Session whose native session another driver writes, or whose claim a detach released, launches nothing (COE-1a, D-426). */
const failRefusedClaim = Effect.fn("Session.failRefusedClaim")(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
) {
  const refusal = yield* services.database.findSessionClaimRefusal(
    activation.sessionId,
  );
  if (refusal === undefined) return false;
  yield* failRuntimeRecovery(services, activation, {
    failure: failureDetailOf(refusal),
    reason: "activation_failed",
  });
  return true;
});

/**
 * Blocked work never launches or resumes: the activation of a Session whose
 * claim on its native session forbids it, of one on a held Project or
 * account, or on an account no grant offers its Project any more, fails
 * closed. A person resumes it after restoring the hold or grant.
 * A revoked grant rejects queued turns; a hold fails them as a runtime failure.
 */
const failBlockedActivation = Effect.fn("Session.failBlockedActivation")(
  function* (
    services: SessionActivationServices,
    activation: SessionRuntimeActivation,
  ) {
    const { database } = services;
    const { sessionId } = activation;
    if (yield* failRefusedClaim(services, activation)) return true;
    if (yield* failRefusedHostAuthority(services, activation)) return true;
    if (yield* failRefusedAdoption(services, activation)) return true;
    if ((yield* database.findSessionHold(sessionId)) !== undefined) {
      yield* failRuntimeRecovery(services, activation, {
        failure: heldFailure,
        reason: "activation_failed",
      });
      return true;
    }
    const refusal = yield* database.findSessionGrantRefusal(sessionId);
    if (refusal === undefined) return false;
    yield* database.failSessionActivationRejectingTurns({
      failure: failureDetailOf(refusal),
      reason: "activation_failed",
      sessionId,
      ...stopRevisionOf(activation),
    });
    return true;
  },
);

/** One try: blocked work fails, anything else activates and recovers from an expected failure. */
const activateOrRecover = (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  attempt: number,
) => {
  const activate = isActivatable(activation)
    ? revalidateActivationRepository(services, activation).pipe(
        Effect.flatMap(() =>
          activateValidatedSession(services, activation, attempt),
        ),
      )
    : failRuntimeRecovery(services, activation, {
        failure: notActivatable,
        reason: "activation_failed",
      });
  return failBlockedActivation(services, activation).pipe(
    Effect.flatMap((blocked) =>
      blocked
        ? Effect.void
        : activate.pipe(
            Effect.catch((error) =>
              recoverExpectedActivationFailure(services, activation, error),
            ),
          ),
    ),
  );
};

const scheduleRecoverableActivation = Effect.fn(
  "Session.scheduleRecoverableActivation",
)(function* (
  services: SessionActivationServices,
  activation: SessionRuntimeActivation,
  attempt: number,
) {
  // A Node start or a resume begins the tries again: no reason stands now.
  if (attempt === 1) yield* services.database.setRecoveryExhausted(activation);
  yield* cancellableLaunch(
    services,
    activation,
    activateOrRecover(services, activation, attempt),
  );
});

/**
 * Schedules a resumed Session: on its recorded thread when storage reopened a
 * recovering activation, otherwise as a fresh launch.
 */
export const scheduleResumedSession = Effect.fn("Session.scheduleResumed")(
  function* (services: SessionActivationServices, sessionId: string) {
    const recovering = yield* services.database.listSessionActivations(
      "recovering",
      sessionRuntimePolicy.maximumSupportedActiveSessions,
    );
    const activation = recovering.find(
      (candidate) => candidate.sessionId === sessionId,
    );
    if (activation !== undefined)
      return yield* scheduleRecoverableActivation(services, activation, 1);
    yield* scheduleNewSessionActivation(services, sessionId);
  },
);

export const scheduleNewSessionActivation = Effect.fn(
  "Session.scheduleNewActivation",
)(function* (services: SessionActivationServices, sessionId: string) {
  const activation =
    yield* services.database.claimQueuedSessionActivation(sessionId);
  if (activation === undefined) return;
  yield* cancellableLaunch(
    services,
    activation,
    failBlockedActivation(services, activation).pipe(
      Effect.flatMap((blocked) =>
        blocked ? Effect.void : scheduleActivation(services, activation),
      ),
    ),
  );
});

const failUncertainLaunches = Effect.fn("Session.failUncertainLaunches")(
  function* (database: NodeDatabaseResource) {
    const launching = yield* database.listSessionActivations(
      "launching",
      sessionRuntimePolicy.maximumSupportedActiveSessions,
    );
    yield* Effect.forEach(
      launching,
      (activation) =>
        database.failSessionActivation({
          failure: {
            code: "outcome_unknown",
            message:
              "The Node stopped while this Session's runtime was launching.",
          },
          reason: "activation_outcome_unknown",
          sessionId: activation.sessionId,
        }),
      { discard: true },
    );
  },
);

const failUncertainTurns = Effect.fn("Session.failUncertainTurns")(function* (
  database: NodeDatabaseResource,
) {
  yield* database.reconcileInFlightTurns();
});

const claimReadyPiRecoveries = Effect.fn("Session.claimReadyPiRecoveries")(
  function* (
    services: SessionActivationServices,
    ready: readonly SessionRuntimeActivation[],
  ) {
    yield* Effect.forEach(
      ready.filter((activation) => !isActivatable(activation)),
      (activation) =>
        failRuntimeRecovery(services, activation, {
          failure: notActivatable,
          reason: "activation_failed",
        }),
      { discard: true },
    );
    return yield* Effect.all(
      ready
        .filter(isActivatable)
        .map((activation) =>
          services.database.claimReadySessionRecovery(activation.sessionId),
        ),
    );
  },
);

const scheduleRecoverableActivations = Effect.fn(
  "Session.scheduleRecoverableActivations",
)(function* (services: SessionActivationServices) {
  const alreadyRecovering = yield* services.database.listSessionActivations(
    "recovering",
    sessionRuntimePolicy.maximumSupportedActiveSessions,
  );
  const ready = yield* services.database.listSessionActivations(
    "ready",
    sessionRuntimePolicy.maximumSupportedActiveSessions,
  );
  const claimed = yield* claimReadyPiRecoveries(services, ready);
  yield* Effect.forEach(
    [
      ...alreadyRecovering,
      ...claimed.filter(
        (activation): activation is SessionRuntimeActivation =>
          activation !== undefined,
      ),
    ],
    (activation) => scheduleRecoverableActivation(services, activation, 1),
    { discard: true },
  );
});

const scheduleQueuedActivations = Effect.fn(
  "Session.scheduleQueuedActivations",
)(function* (services: SessionActivationServices) {
  const queued = yield* services.database.listSessionActivations(
    "queued",
    sessionRuntimePolicy.maximumSupportedActiveSessions,
  );
  yield* Effect.forEach(
    queued,
    (activation) =>
      isActivatable(activation)
        ? scheduleNewSessionActivation(services, activation.sessionId)
        : failRuntimeRecovery(services, activation, {
            failure: notActivatable,
            reason: "activation_failed",
          }),
    { discard: true },
  );
});

/**
 * Re-adopts renumbered volumes, settles cut launches, continues the cut
 * turns that may resume as the same turns, settles the rest as cut, settles
 * the open requests of the Sessions that go on, then starts the workers, so
 * a worker that asks again finds its open request.
 */
export const reconcileSessionActivations = Effect.fn(
  "Session.reconcileActivations",
)(function* (
  services: SessionActivationServices,
): Effect.fn.Return<void, NodeRuntimeError> {
  // A Session it resumes checks its repository, so a volume a reboot
  // renumbered is re-adopted first.
  yield* services.database.readoptRenumberedVolumes;
  const resume = yield* planAutoResume();
  yield* failUncertainLaunches(services.database);
  const kept = yield* resumeSessionsCut(services.database, resume);
  yield* failUncertainTurns(services.database);
  if (services.settleCutStreams !== undefined) yield* services.settleCutStreams;
  yield* services.database.approvals.reconcileAtStart(
    kept.continuing,
    kept.waiting,
  );
  yield* scheduleRecoverableActivations(services);
  yield* scheduleQueuedActivations(services);
});
