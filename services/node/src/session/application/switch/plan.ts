import { EXECUTOR_IDS, type Session } from "@maiaos/protocol";
import { Effect } from "effect";

import { isDeclaredCommandLine } from "../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
  requirePermissionForExecutor,
} from "../../host-authority/index.js";

import {
  inPlaceSwitchedTarget,
  isSameBinding,
  type SwitchedExecutor,
  type SwitchTarget,
} from "./binding.js";
import type { InPlaceSwitchServices, SwitchProviderPools } from "./contract.js";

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
