import {
  type ExecutorCapability,
  parseSessionCommandLine,
  type SessionCommand,
  sessionPermissionModes,
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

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
 * - `attachments`: takes the files of a turn as native input.
 * - `planMode`: offers a plan mode on every Session.
 * - `contextHandoff`: starts from the context of another Session.
 * - `fork`: branches a Session's thread natively.
 * - `resume`: continues its recorded thread after a restart.
 * - `policyEnforcement`: enforces Maia's containment and permission policy.
 */
const UNDECLARED = {
  approvals: false,
  attachments: false,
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

/** All thirteen capabilities, false unless the registration names them, so no adapter claims one by omission. */
export const declareCapabilities = (
  declared: Partial<ExecutorCapabilities>,
): ExecutorCapabilities => ({ ...UNDECLARED, ...declared });

/** The vendor CLIs Maia launches; any other id has no vendor host prerequisites and no vendor login. */
export type VendorExecutorKind = VendorExecutorId;

const VENDORS: readonly string[] = VENDOR_EXECUTOR_IDS;

export const isVendorExecutor = (id: string): id is VendorExecutorKind =>
  VENDORS.includes(id);

/**
 * The native slash commands an executor takes on its one transport (D-235),
 * by class, from the oldest harness version Maia verified them on: `from`.
 * The Node runs no command the table does not hold as runnable.
 */
export type ExecutorCommands = {
  readonly commands: readonly SessionCommand[];
  readonly from: string;
  readonly transport: string;
};

/**
 * One registered executor id. `runtime` is the adapter the Node opens Sessions
 * on; a registration without one declares capabilities, and `runtime(id)`
 * refuses it.
 * The adapter type stays open so the registry depends on no harness code.
 */
export type ExecutorRegistration<TRuntime> = {
  readonly capabilities: ExecutorCapabilities;
  /**
   * The launch puts the Project instructions in the executor's system or
   * developer prompt, so a new conversation already has them. Unless true,
   * the first turn carries them.
   */
  readonly carriesProjectInstructions?: boolean;
  /** Absent when the executor declares no native command. */
  readonly commands?: ExecutorCommands;
  readonly id: string;
  /** Clears cached availability state on an explicit status read (S5). */
  readonly refreshAvailability?: () => Effect.Effect<void>;
  readonly runtime?: TRuntime;
  /**
   * Why the executor cannot run a Session on this Node now, such as a missing
   * binary or one no person approved; undefined while it can. Absent when
   * nothing on the host decides it.
   */
  readonly unavailable?: () => Effect.Effect<string | undefined>;
};

/**
 * The refusal of an approval fenced as cleanup_unknown: Maia could not prove
 * that a process it started under the approval ended, after a crash or a
 * restore from another Node's snapshot. It leads with the step that approves
 * the executor on this host again, then names the leftover process to end
 * when remove fences again.
 *
 * @param fenced - the approval's owner in words, its integration ID and the
 *   processes a person ends when remove settles cleanup_unknown again.
 * @returns the error a launch fails with.
 * @example fencedApproval({ approval: "Codex's approval", integration: "codex", leftover: "Codex or maia-process-host" })
 */
export const fencedApproval = (fenced: {
  readonly approval: string;
  readonly integration: string;
  readonly leftover: string;
}): NodeRuntimeError =>
  makeNodeRuntimeError(
    "command_not_implemented",
    `${fenced.approval} on this node is fenced: Maia could not prove that a process it started under that approval has ended, after a crash or a restore from another Node's snapshot. To approve it on this host again, run 'maia integration remove ${fenced.integration}', then 'maia integration plan ${fenced.integration}' and 'apply'. If remove settles cleanup_unknown again, end any leftover ${fenced.leftover} process, restart the Node and run remove once more.`,
  );

/**
 * A registration's `unavailable` from what the executor needs before it runs
 * a Session, such as an approved binary: the check's failure message, and
 * undefined while it passes.
 */
export const unavailableUnless =
  (check: () => Effect.Effect<unknown, NodeRuntimeError>) =>
  (): Effect.Effect<string | undefined> =>
    check().pipe(
      Effect.flip,
      Effect.map(({ message }) => message),
      Effect.option,
      Effect.map(Option.getOrUndefined),
    );

const VERSION_CORE = /^(\d+)\.(\d+)\.(\d+)/u;

const coreOf = (version: string): readonly number[] | undefined =>
  VERSION_CORE.exec(version)?.slice(1).map(Number);

/** The native commands an executor declares; none for an id without a table or a registration. */
export const declaredCommands = (
  registry: {
    readonly registrations: readonly ExecutorRegistration<unknown>[];
  },
  id: string,
): ExecutorCommands | undefined =>
  registry.registrations.find((registration) => registration.id === id)
    ?.commands;

/**
 * Whether `text` names a command the executor declares, in any class: a
 * turn holds one through its confirmation alone (D-327).
 */
export const isDeclaredCommandLine = (
  registry:
    | undefined
    | { readonly registrations: readonly ExecutorRegistration<unknown>[] },
  id: string | undefined,
  text: string,
): boolean => {
  const line = parseSessionCommandLine(text);
  return (
    line !== undefined &&
    registry !== undefined &&
    id !== undefined &&
    declaredCommands(registry, id)?.commands.some(
      ({ name }) => name === line.name,
    ) === true
  );
};

/**
 * Why a command the executor declares `refused` never runs: what it changes,
 * which Maia owns. People read it, so it names no operation; the listed
 * command carries the operation to use for a client to offer.
 */
export const refusedCommandMessage = ({
  name,
  reason,
}: Extract<SessionCommand, { class: "refused" }>): string =>
  `/${name} is refused: it changes ${reason === "mcp-servers" ? "MCP servers" : reason.replace("-", " ")}, which Maia owns.`;

/**
 * The commands a declaration holds for a Session at `version`: every one
 * from `from` on, by the version's major, minor and patch; none for an older
 * version, one Maia cannot read, or a Session that reported none.
 */
export const commandsAt = (
  declared: ExecutorCommands | undefined,
  version: string | undefined,
): readonly SessionCommand[] => {
  const have = version === undefined ? undefined : coreOf(version);
  const need = declared === undefined ? undefined : coreOf(declared.from);
  if (declared === undefined || have === undefined || need === undefined)
    return [];
  const differing = have.findIndex((part, index) => part !== need[index]);
  return differing < 0 || (have[differing] ?? 0) > (need[differing] ?? 0)
    ? declared.commands
    : [];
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

/**
 * The capabilities an adapter may run natively instead of their fallback: a
 * steer-declaring adapter takes new input into the running turn. A native
 * fork has no adapter yet, so its declaration still fails.
 */
const NATIVE = { fork: undefined, steer: "native" } as const satisfies Record<
  FallbackCapability,
  "native" | undefined
>;

/** The path an executor takes for `capability`: native where declared and run, else the fallback. */
export type CapabilityPath<TCapability extends FallbackCapability> =
  | (typeof FALLBACKS)[TCapability]["path"]
  | NonNullable<(typeof NATIVE)[TCapability]>;

export type ExecutorRegistry<TRuntime> = {
  /**
   * The path an executor takes for `capability`, or a failure that names
   * both: `native` where the adapter declares and runs it, else the fallback.
   */
  readonly path: <TCapability extends FallbackCapability>(
    id: string,
    capability: TCapability,
  ) => Effect.Effect<CapabilityPath<TCapability>, NodeRuntimeError>;
  readonly registrations: readonly ExecutorRegistration<TRuntime>[];
  /** Succeeds when the executor declares `capability`; otherwise fails naming both. */
  readonly require: (
    id: string,
    capability: ExecutorCapability,
  ) => Effect.Effect<void, NodeRuntimeError>;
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
): Effect.Effect<CapabilityPath<TCapability>, NodeRuntimeError> => {
  const registration = registrations.find((other) => other.id === id);
  if (registration === undefined) return refuse(id, "is not registered");
  const { capabilities } = registration;
  if (capabilities[capability]) {
    const native = NATIVE[capability];
    return native === undefined
      ? refuse(id, `declares ${capability} natively, which no adapter runs`)
      : Effect.succeed(native);
  }
  const fallback = FALLBACKS[capability];
  const lacking = fallback.needs.find((need) => !capabilities[need]);
  return lacking === undefined
    ? Effect.succeed(fallback.path)
    : refuse(
        id,
        `cannot ${capability}: it declares no ${capability} and no ${lacking} for the ${fallback.path} fallback`,
      );
};

const requireCapability = (
  registrations: readonly ExecutorRegistration<unknown>[],
  id: string,
  capability: ExecutorCapability,
) => {
  const registration = registrations.find((other) => other.id === id);
  if (registration === undefined) return refuse(id, "is not registered");
  return registration.capabilities[capability]
    ? Effect.void
    : refuse(id, `declares no ${capability}`);
};

/** What makes a set of registrations a configuration fault, or undefined when it holds none. */
const configurationFaultIn = (
  registrations: readonly ExecutorRegistration<unknown>[],
): string | undefined => {
  const unenforced = registrations.find(offersUnenforcedModes);
  if (unenforced !== undefined)
    return `The ${unenforced.id} executor offers permission modes without enforcing policy.`;
  const unrun = registrations.find(
    ({ capabilities, runtime }) => capabilities.steer && runtime === undefined,
  );
  if (unrun !== undefined)
    return `The ${unrun.id} executor declares steer without a runtime that runs it.`;
  const duplicate = registrations.find(
    ({ id }, index) =>
      registrations.findIndex((other) => other.id === id) !== index,
  );
  return duplicate === undefined
    ? undefined
    : `The ${duplicate.id} executor is registered twice.`;
};

/** Registers each executor once; an id registered twice is a configuration fault. */
export const makeExecutorRegistry = <TRuntime>(
  registrations: readonly ExecutorRegistration<TRuntime>[],
): Effect.Effect<ExecutorRegistry<TRuntime>, NodeRuntimeError> => {
  const fault = configurationFaultIn(registrations);
  if (fault !== undefined) return configurationFault(fault);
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
    require: (id, capability) =>
      requireCapability(registrations, id, capability),
    runtime,
  });
};
