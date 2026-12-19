import {
  EXECUTOR_IDS,
  type LocalNodeRequestPayload,
  type Session,
  type SessionResult,
} from "@maiaos/protocol";
import { Effect, Exit } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  type ExecutorRegistry,
  isDeclaredCommandLine,
} from "../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type HostAuthoritySetting,
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
  requirePermissionForExecutor,
} from "../host-authority/index.js";

type Fx<T> = Effect.Effect<T, NodeRuntimeError>;
type SwitchConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.switch.confirm" }
>["parameters"];
type SwitchConfirmResult = Extract<
  SessionResult,
  { readonly method: "session.switch.confirm" }
>;
type SwitchExecutors = ExecutorRegistry<{
  readonly requireUsable?: (access: "host" | "read" | "write") => Fx<void>;
}>;
type PiPool = {
  readonly availableCredentialCount: number;
  readonly default: boolean;
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};
type SwitchProviderPools = {
  readonly list: Fx<{ readonly pools: readonly PiPool[] }>;
};
type InPlacePlanInput = {
  readonly expectedRevision?: string;
  readonly isSourceCommand?: (text: string) => boolean;
  readonly isTargetCommand?: (text: string) => boolean;
  readonly provider?: Pick<PiPool, "model" | "poolId" | "providerId">;
  readonly sessionId: string;
  readonly target: SwitchedExecutor;
  readonly targetSupportsAttachments: boolean;
};
type InPlaceCommitInput = InPlacePlanInput & {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly requestDigest: string;
};
type FenceTarget = {
  readonly commandId: string;
  readonly sessionId: string;
  readonly stopRevision: string;
};
type SwitchDatabase = {
  readonly inPlaceSwitch: {
    readonly commit: (
      input: InPlaceCommitInput & Pick<FenceTarget, "stopRevision">,
    ) => Fx<SwitchConfirmResult>;
    readonly fence: (
      input: InPlacePlanInput & Pick<FenceTarget, "commandId">,
    ) => Fx<{ readonly stopRevision: string }>;
    readonly holds: (target: FenceTarget) => Fx<boolean>;
    readonly markStopped: (target: FenceTarget) => Fx<void>;
    readonly preview: (
      input: InPlacePlanInput,
    ) => Fx<{ readonly goalCarried: boolean }>;
    readonly replay: (
      input: Pick<
        InPlaceCommitInput,
        "actorId" | "commandId" | "requestDigest" | "sessionId"
      >,
    ) => Fx<SwitchConfirmResult | undefined>;
  };
  readonly launches: {
    readonly cancel: (
      sessionId: string,
      stillWanted: Fx<boolean>,
    ) => Fx<number>;
  };
  readonly readConnection: (
    connectionId: string,
  ) => Fx<{ readonly executor?: string }>;
  readonly showSession: (
    sessionId: string,
  ) => Fx<{ readonly session: Session }>;
};

export type SwitchTarget = SwitchConfirmation["target"];

/** The binding a successor Session takes; a missing account is the Node's pick among the executor's accounts. */
export type SwitchedExecutor = Omit<
  NonNullable<Session["executor"]>,
  "connectionId"
> & { readonly connectionId?: string };

/**
 * The successor's binding: the target laid over the source's own. A new
 * executor drops the old account and model, which the old executor served. A
 * model stays with the account that served it, and an effort stays with the
 * executor whose levels it names.
 */
export const switchedExecutor = (
  source: NonNullable<Session["executor"]>,
  target: SwitchTarget,
): SwitchedExecutor => {
  const kind = target.executor ?? source.kind;
  const sameKind = kind === source.kind;
  const connectionId =
    target.connectionId ?? (sameKind ? source.connectionId : undefined);
  const model =
    target.model ??
    (connectionId === source.connectionId ? source.model : undefined);
  return {
    kind,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(sameKind && source.effort !== undefined
      ? { effort: source.effort }
      : {}),
    ...(model === undefined ? {} : { model }),
  };
};

/** Whether the successor would run where the source runs, on the same executor, account and model. */
export const isSameBinding = (
  source: NonNullable<Session["executor"]>,
  next: SwitchedExecutor,
): boolean =>
  next.kind === source.kind &&
  next.connectionId === source.connectionId &&
  next.model === source.model;

/** Target binding for an in-place switch, supporting Pi <-> vendor transitions. */
export const inPlaceSwitchedTarget = (
  source: Session,
  target: SwitchTarget,
  connectionExecutor?: string,
): SwitchedExecutor | undefined => {
  if (source.executor !== undefined && target.executor !== EXECUTOR_IDS.pi)
    return switchedExecutor(source.executor, target);
  const kind = target.executor ?? connectionExecutor;
  if (kind === undefined) return undefined;
  return {
    kind,
    ...(target.connectionId ? { connectionId: target.connectionId } : {}),
    ...(target.model ? { model: target.model } : {}),
  };
};

/** What a preview binds: the operation, the actor, the command, the Session at its revision, the target, and any opt-in mode. */
export const switchDigest = (
  actorId: string,
  input: Omit<SwitchConfirmation, "inputDigest" | "proof" | "validUntil">,
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: "session.switch.confirm",
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      sessionId: input.sessionId,
      target: input.target,
    }),
  );

const noCredentialError = () =>
  new NodeRuntimeError({
    code: "saturated",
    message: "The default Maia provider pool has no available credential.",
    retryable: false,
    saturation: "account",
  });

/** Picks the sole default managed Pi provider pool with an available credential. */
export const selectPiProvider = Effect.fn("Session.selectPiProvider")(
  function* (providerPools: SwitchProviderPools | undefined) {
    if (providerPools === undefined)
      return yield* failSwitch(
        "configuration_invalid",
        "The managed Pi provider selection is unavailable.",
      );
    const listed = yield* providerPools.list;
    const defaults = listed.pools.filter((pool) => pool.default);
    const pool = defaults.length === 1 ? defaults[0] : undefined;
    if (pool === undefined)
      return yield* failSwitch(
        "configuration_invalid",
        "Exactly one default Maia provider pool is required.",
      );
    if (pool.availableCredentialCount < 1)
      return yield* Effect.fail(noCredentialError());
    return {
      model: pool.model,
      poolId: pool.poolId,
      providerId: pool.providerId,
    };
  },
);

export type InPlaceSwitchServices = {
  readonly actorId: string;
  readonly database: SwitchDatabase;
  readonly executors?: SwitchExecutors;
  readonly hostAuthority?: HostAuthoritySetting;
  readonly pi?: unknown;
  readonly providerPools?: SwitchProviderPools;
  readonly requireConfirmation: (
    source: Session,
    input: { readonly digest: string; readonly parameters: SwitchConfirmation },
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly scheduleActivation: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly stopRuntime: (
    source: Session,
    stillWanted: Effect.Effect<boolean, NodeRuntimeError>,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
};

const sessionAccessOf = (source: Session) => {
  if (source.containment) return "host" as const;
  return source.worktree ? ("write" as const) : ("read" as const);
};

const failSwitch = (
  code: Parameters<typeof makeNodeRuntimeError>[0],
  message: string,
) => Effect.fail(makeNodeRuntimeError(code, message));

const requireChangedInPlaceTarget = Effect.fn("Session.requireInPlaceTarget")(
  function* (
    services: InPlaceSwitchServices,
    source: Session,
    target: SwitchTarget,
  ) {
    const inferred =
      !source.executor && !target.executor && target.connectionId
        ? (yield* services.database.readConnection(target.connectionId))
            .executor
        : undefined;
    const resolved = inPlaceSwitchedTarget(source, target, inferred);
    const same =
      resolved !== undefined &&
      (source.executor
        ? resolved.kind !== EXECUTOR_IDS.pi &&
          isSameBinding(source.executor, resolved)
        : resolved.kind === EXECUTOR_IDS.pi && !resolved.model);
    if (!resolved || same)
      return yield* failSwitch(
        resolved ? "storage_conflict" : "configuration_invalid",
        resolved
          ? "The Session already runs on that target."
          : "Switching Pi requires '--harness' or '--connection'.",
      );
    return resolved;
  },
);

const checkHostSwitch = (
  services: InPlaceSwitchServices,
  source: Session,
  kind: string,
) =>
  source.containment
    ? requireHostAuthorityEnabled(services.hostAuthority).pipe(
        Effect.andThen(requireHostAuthorityExecutor(kind)),
        Effect.andThen(requirePermissionForExecutor(kind, source.permission)),
      )
    : Effect.void;

const resolveVendorPlan = Effect.fn("Session.resolveVendorPlan")(function* (
  services: InPlaceSwitchServices,
  source: Session,
  resolved: SwitchedExecutor,
) {
  yield* checkHostSwitch(services, source, resolved.kind);
  const executors = services.executors;
  if (!executors)
    return yield* failSwitch(
      "command_not_implemented",
      "This node has no executor registry.",
    );
  const path = yield* executors.path(resolved.kind, "fork");
  const runtime = yield* executors.runtime(resolved.kind);
  yield* runtime.requireUsable?.(sessionAccessOf(source)) ?? Effect.void;
  const entry = executors.registrations.find(({ id }) => id === resolved.kind);
  return {
    isSourceCommand: (text: string) =>
      isDeclaredCommandLine(executors, source.executor?.kind, text),
    isTargetCommand: (text: string) =>
      isDeclaredCommandLine(executors, resolved.kind, text),
    path,
    target: resolved,
    targetSupportsAttachments: entry?.capabilities.attachments === true,
  };
});

const resolveInPlacePlan = Effect.fn("Session.resolveInPlacePlan")(function* (
  services: InPlaceSwitchServices,
  source: Session,
  target: SwitchTarget,
) {
  const resolved = yield* requireChangedInPlaceTarget(services, source, target);
  if (resolved.kind !== EXECUTOR_IDS.pi)
    return yield* resolveVendorPlan(services, source, resolved);
  if (!services.pi)
    return yield* failSwitch(
      "command_not_implemented",
      "Managed Pi sessions are not enabled.",
    );
  const selected = yield* selectPiProvider(services.providerPools);
  const provider = resolved.model
    ? { ...selected, model: resolved.model }
    : selected;
  return {
    isSourceCommand: (text: string) =>
      isDeclaredCommandLine(services.executors, source.executor?.kind, text),
    isTargetCommand: () => false,
    path: "context-handoff" as const,
    provider,
    target: resolved,
    targetSupportsAttachments: false,
  };
});

/**
 * Drains a runtime under `stillWanted` and fails retryably if teardown times
 * out; answers the count of launches in flight it ended.
 */
export const drainRuntimeUnder = Effect.fn("Session.drainRuntimeUnder")(
  function* (
    database: Pick<SwitchDatabase, "launches">,
    stopRuntime: (
      stillWanted: Effect.Effect<boolean, NodeRuntimeError>,
    ) => Effect.Effect<boolean, NodeRuntimeError>,
    options: {
      readonly noun: "resume" | "switch";
      readonly sessionId: string;
      readonly stillWanted: Effect.Effect<boolean, NodeRuntimeError>;
    },
  ) {
    const cancelled = yield* database.launches.cancel(
      options.sessionId,
      options.stillWanted,
    );
    if (!(yield* stopRuntime(options.stillWanted)))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          `The Session's previous runtime is still stopping; retry the ${options.noun}.`,
          true,
        ),
      );
    return cancelled;
  },
);

/** Previews an in-place switch without mutating storage. */
export const previewInPlaceSwitch = Effect.fn("Session.previewInPlaceSwitch")(
  function* (
    services: InPlaceSwitchServices,
    source: Session,
    target: SwitchTarget,
  ) {
    const plan = yield* resolveInPlacePlan(services, source, target);
    const { goalCarried } = yield* services.database.inPlaceSwitch.preview({
      expectedRevision: source.revision,
      ...plan,
      sessionId: source.id,
    });
    return { goalCarried, path: plan.path };
  },
);

/**
 * Fences the Session for this switch, drains its runtime while the switch
 * still holds the fence, and commits. Taking the fence and arming its abort
 * are one uninterruptible step, so any failure or interruption after the
 * fence aborts, and the abort stops the Session while this switch still
 * holds the fence, never after.
 */
/** Takes the Session's fence for this switch and names what the switch holds. */
const takeFence = (
  services: InPlaceSwitchServices,
  source: Session,
  input: InPlaceCommitInput,
) =>
  services.database.inPlaceSwitch.fence(input).pipe(
    Effect.map(({ stopRevision }) => ({
      commandId: input.commandId,
      sessionId: source.id,
      stopRevision,
    })),
  );

const commitFencedSwitch = Effect.fn("Session.commitFencedSwitch")(function* (
  services: InPlaceSwitchServices,
  source: Session,
  input: InPlaceCommitInput,
) {
  const { inPlaceSwitch } = services.database;
  return yield* Effect.acquireUseRelease(
    takeFence(services, source, input),
    (held) =>
      drainRuntimeUnder(
        services.database,
        (wanted) => services.stopRuntime(source, wanted),
        {
          noun: "switch",
          sessionId: source.id,
          stillWanted: inPlaceSwitch.holds(held),
        },
      ).pipe(
        Effect.andThen(
          inPlaceSwitch.commit({ ...input, stopRevision: held.stopRevision }),
        ),
      ),
    (held, exit) =>
      Exit.isFailure(exit)
        ? inPlaceSwitch.markStopped(held).pipe(Effect.ignore)
        : Effect.void,
  );
});

const launchCommittedSwitch = Effect.fn("Session.launchCommittedSwitch")(
  function* (services: InPlaceSwitchServices, out: SwitchConfirmResult) {
    if (out.delivery !== "new" || out.session.state !== "starting") return out;
    const failed = yield* services.scheduleActivation(out.session.id).pipe(
      Effect.as(false),
      Effect.catch(() => Effect.succeed(true)),
    );
    if (!failed) return out;
    const { session } = yield* services.database.showSession(out.session.id);
    return { ...out, session };
  },
);

/** In-place switch: replay first, verify proof, fence and drain, commit atomically, then launch. */
export const confirmInPlaceSwitch = Effect.fn("Session.confirmInPlaceSwitch")(
  function* (services: InPlaceSwitchServices, p: SwitchConfirmation) {
    const requestDigest = switchDigest(services.actorId, p);
    const base = {
      actorId: services.actorId,
      commandId: p.commandId,
      requestDigest,
      sessionId: p.sessionId,
    };
    const replayed = yield* services.database.inPlaceSwitch.replay(base);
    if (replayed) return replayed;
    const { session: source } = yield* services.database.showSession(
      p.sessionId,
    );
    yield* services.requireConfirmation(source, {
      digest: requestDigest,
      parameters: p,
    });
    const plan = yield* resolveInPlacePlan(services, source, p.target);
    const out = yield* commitFencedSwitch(services, source, {
      ...base,
      expectedRevision: p.expectedRevision,
      ...plan,
    });
    return yield* launchCommittedSwitch(services, out);
  },
);
