import {
  type ExecutorCapability,
  sessionPermissionModes,
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * What an executor can do. Each name states the behavior the adapter
 * implements, so a caller reads a declaration instead of guessing from the id.
 * The protocol's `EXECUTOR_CAPABILITIES` lists the same names, so a read and a
 * refusal name what the registry declares.
 *
 * - `turnStart`: accepts a prompt and settles its turn.
 * - `interrupt`: stops a running turn when asked.
 * - `steer`: takes new input into a running turn.
 * - `queue`: runs a turn sent during another turn after it.
 * - `streaming`: reports native items while a turn runs.
 * - `toolsAndMcp`: runs with Maia's worker tools and MCP server.
 * - `approvals`: raises a worker's requests to a person.
 * - `planMode`: offers a plan mode on every Session.
 * - `contextHandoff`: starts from the context of another Session.
 * - `fork`: branches a Session's thread natively.
 * - `resume`: continues its recorded thread after a restart.
 * - `policyEnforcement`: enforces Maia's containment and permission policy.
 */
const UNDECLARED = {
  approvals: false,
  contextHandoff: false,
  fork: false,
  interrupt: false,
  planMode: false,
  policyEnforcement: false,
  queue: false,
  resume: false,
  steer: false,
  streaming: false,
  toolsAndMcp: false,
  turnStart: false,
} as const satisfies Record<ExecutorCapability, false>;

export type ExecutorCapabilities = Readonly<
  Record<ExecutorCapability, boolean>
>;

/** All twelve capabilities, false unless the registration names them, so no adapter claims one by omission. */
export const declareCapabilities = (
  declared: Partial<ExecutorCapabilities>,
): ExecutorCapabilities => ({ ...UNDECLARED, ...declared });

/** The vendor CLIs Maia launches; any other id has no vendor host prerequisites and no vendor login. */
export type VendorExecutorKind = VendorExecutorId;

const VENDORS: readonly string[] = VENDOR_EXECUTOR_IDS;

export const isVendorExecutor = (id: string): id is VendorExecutorKind =>
  VENDORS.includes(id);

/**
 * One registered executor id. `runtime` is the adapter the Node opens Sessions
 * on; a harness that launches through another path (`session.spawn`) has none.
 * The adapter type stays open so the registry depends on no harness code.
 */
export type ExecutorRegistration<TRuntime> = {
  readonly capabilities: ExecutorCapabilities;
  readonly id: string;
  readonly runtime?: TRuntime;
};

/**
 * What stands in for a capability the adapter lacks, with the capabilities it
 * needs: `steer` interrupts the running turn and restarts with the input;
 * `fork` starts a new Session from a handoff of the source's turns.
 */
const FALLBACKS = {
  fork: { needs: ["turnStart"], path: "context-handoff" },
  steer: { needs: ["interrupt", "turnStart"], path: "interrupt-restart" },
} as const;

export type FallbackCapability = keyof typeof FALLBACKS;
export type FallbackPath = (typeof FALLBACKS)[FallbackCapability]["path"];

export type ExecutorRegistry<TRuntime> = {
  /**
   * The fallback path an executor takes for `capability`, or a failure that
   * names both. A native declaration fails until an adapter runs it.
   */
  readonly path: <TCapability extends FallbackCapability>(
    id: string,
    capability: TCapability,
  ) => Effect.Effect<(typeof FALLBACKS)[TCapability]["path"], NodeRuntimeError>;
  readonly registrations: readonly ExecutorRegistration<TRuntime>[];
  /** The adapter of an id; fails naming the id when no registration or adapter exists. */
  readonly runtime: (id: string) => Effect.Effect<TRuntime, NodeRuntimeError>;
};

const refuse = (id: string, reason: string) =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      `The ${id} executor ${reason} on this node.`,
    ),
  );

const configurationFault = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

/** The protocol defines permission modes for the id, so the adapter must enforce Maia's policy. */
const offersUnenforcedModes = ({
  capabilities,
  id,
}: ExecutorRegistration<unknown>): boolean =>
  sessionPermissionModes(id).length > 0 && !capabilities.policyEnforcement;

const fallbackPath = <TCapability extends FallbackCapability>(
  registrations: readonly ExecutorRegistration<unknown>[],
  id: string,
  capability: TCapability,
): Effect.Effect<(typeof FALLBACKS)[TCapability]["path"], NodeRuntimeError> => {
  const registration = registrations.find((other) => other.id === id);
  if (registration === undefined) return refuse(id, "is not registered");
  const { capabilities } = registration;
  if (capabilities[capability])
    return refuse(id, `declares ${capability} natively, which no adapter runs`);
  const fallback = FALLBACKS[capability];
  const lacking = fallback.needs.find((need) => !capabilities[need]);
  return lacking === undefined
    ? Effect.succeed(fallback.path)
    : refuse(
        id,
        `cannot ${capability}: it declares no ${capability} and no ${lacking} for the ${fallback.path} fallback`,
      );
};

/** Registers each executor once; an id registered twice is a configuration fault. */
export const makeExecutorRegistry = <TRuntime>(
  registrations: readonly ExecutorRegistration<TRuntime>[],
): Effect.Effect<ExecutorRegistry<TRuntime>, NodeRuntimeError> => {
  const unenforced = registrations.find(offersUnenforcedModes);
  if (unenforced !== undefined)
    return configurationFault(
      `The ${unenforced.id} executor offers permission modes without enforcing policy.`,
    );
  const duplicate = registrations.find(
    ({ id }, index) =>
      registrations.findIndex((other) => other.id === id) !== index,
  );
  if (duplicate !== undefined)
    return configurationFault(
      `The ${duplicate.id} executor is registered twice.`,
    );
  const runtime = (id: string) => {
    const registration = registrations.find((other) => other.id === id);
    if (registration === undefined) return refuse(id, "is not registered");
    return registration.runtime === undefined
      ? refuse(id, "has no runtime")
      : Effect.succeed(registration.runtime);
  };
  return Effect.succeed({
    path: (id, capability) => fallbackPath(registrations, id, capability),
    registrations,
    runtime,
  });
};
