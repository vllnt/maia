import {
  EXECUTOR_IDS,
  type Session,
  type SessionResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  type ExecutorRegistry,
  isDeclaredCommandLine,
} from "../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type HostAuthoritySetting,
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
  requirePermissionForExecutor,
} from "../../host-authority/index.js";

import {
  inPlaceSwitchedTarget,
  isSameBinding,
  type SwitchConfirmation,
  type SwitchedExecutor,
  type SwitchTarget,
} from "./target.js";

type Fx<T> = Effect.Effect<T, NodeRuntimeError>;
export type SwitchConfirmResult = Extract<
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
export type InPlaceCommitInput = InPlacePlanInput & {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly requestDigest: string;
};
type FenceTarget = {
  readonly sessionId: string;
  readonly stopRevision: string;
};
export type SwitchDatabase = {
  readonly inPlaceSwitch: {
    readonly commit: (input: InPlaceCommitInput) => Fx<SwitchConfirmResult>;
    readonly fence: (input: InPlacePlanInput) => Fx<{
      readonly hadActivation: boolean;
      readonly stopRevision: string;
    }>;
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
    readonly cancel: (sessionId: string, stillWanted: Fx<boolean>) => Fx<void>;
  };
  readonly readConnection: (
    connectionId: string,
  ) => Fx<{ readonly executor?: string }>;
  readonly readSessionStopRevision: (
    sessionId: string,
  ) => Fx<string | undefined>;
  readonly showSession: (
    sessionId: string,
  ) => Fx<{ readonly session: Session }>;
};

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

export { resolveInPlacePlan };
