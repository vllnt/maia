import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * What an executor can do. Each name states the behavior the adapter
 * implements, so a caller reads a declaration instead of guessing from the id.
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
} as const;

export type ExecutorCapabilities = Readonly<
  Record<keyof typeof UNDECLARED, boolean>
>;

/** All twelve capabilities, false unless the registration names them, so no adapter claims one by omission. */
export const declareCapabilities = (
  declared: Partial<ExecutorCapabilities>,
): ExecutorCapabilities => ({ ...UNDECLARED, ...declared });

/** The vendor CLIs Maia launches; any other id has no vendor host prerequisites and no vendor login. */
export type VendorExecutorKind = "claude-code" | "codex-cli";

export const isVendorExecutor = (id: string): id is VendorExecutorKind =>
  id === "claude-code" || id === "codex-cli";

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

export type ExecutorRegistry<TRuntime> = {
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

/** Registers each executor once; an id registered twice is a configuration fault. */
export const makeExecutorRegistry = <TRuntime>(
  registrations: readonly ExecutorRegistration<TRuntime>[],
): Effect.Effect<ExecutorRegistry<TRuntime>, NodeRuntimeError> => {
  const duplicate = registrations.find(
    ({ id }, index) =>
      registrations.findIndex((other) => other.id === id) !== index,
  );
  if (duplicate !== undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        `The ${duplicate.id} executor is registered twice.`,
      ),
    );
  const runtime = (id: string) => {
    const registration = registrations.find((other) => other.id === id);
    if (registration === undefined) return refuse(id, "is not registered");
    return registration.runtime === undefined
      ? refuse(id, "has no runtime")
      : Effect.succeed(registration.runtime);
  };
  return Effect.succeed({ registrations, runtime });
};
