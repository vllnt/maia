import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../errors/index.js";
import type {
  ManagedProcessExit,
  ProcessCleanupOutcome,
} from "../../contract/index.js";
import {
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";

export type PreparedMessage = Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.prepared }
>["body"];

export type NativeProcessHostInboundMessage = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.cleanup
      | typeof processHostMessageType.exit
      | typeof processHostMessageType.failed
      | typeof processHostMessageType.prepared
      | typeof processHostMessageType.snapshot
      | typeof processHostMessageType.started
      | typeof processHostMessageType.stderrData
      | typeof processHostMessageType.stdoutData;
  }
>;

const inboundMessageTypes = new Set<ProcessHostMessage["type"]>([
  processHostMessageType.cleanup,
  processHostMessageType.exit,
  processHostMessageType.failed,
  processHostMessageType.prepared,
  processHostMessageType.snapshot,
  processHostMessageType.started,
  processHostMessageType.stderrData,
  processHostMessageType.stdoutData,
]);

export const isNativeProcessHostInboundMessage = (
  message: ProcessHostMessage,
): message is NativeProcessHostInboundMessage =>
  inboundMessageTypes.has(message.type);

export type StateDeferreds = {
  readonly cleanup: Deferred.Deferred<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly exit: Deferred.Deferred<ManagedProcessExit, NodeRuntimeError>;
  readonly outputStopped: Deferred.Deferred<true>;
  readonly prepared: Deferred.Deferred<PreparedMessage, NodeRuntimeError>;
  readonly started: Deferred.Deferred<true, NodeRuntimeError>;
};

type HostFailure = Extract<
  NativeProcessHostInboundMessage,
  { readonly type: typeof processHostMessageType.failed }
>["body"];

const sharedReadDenial = "read_denial_shared_ancestor";

/**
 * The helper refused a launch because a read denial lies below a shared
 * sticky folder; `folder` names that folder, or is empty when the helper
 * could not.
 */
export class SharedReadDenialError extends NodeRuntimeError {
  readonly #folder: string;

  constructor(folder: string) {
    super({
      code: "transport_failed",
      message: [
        "Maia's protected data is under a shared sticky directory. Set XDG_RUNTIME_DIR, runtime.root, or MAIA_HOME to a private location outside it and restart the Node.",
        ...(folder === "" ? [] : ["Check the Node log for the folder."]),
      ].join(" "),
      retryable: false,
    });
    this.#folder = folder;
  }

  get folder(): string {
    return this.#folder;
  }
}

const sharedReadDenialOf = ({ code, diagnostic, phase }: HostFailure) =>
  code === "path_invalid" &&
  phase === "prepare" &&
  (diagnostic === sharedReadDenial ||
    diagnostic.startsWith(`${sharedReadDenial}:/`))
    ? new SharedReadDenialError(diagnostic.slice(sharedReadDenial.length + 1))
    : undefined;

/**
 * What a person can do when the helper refuses a launch for want of a
 * delegated cgroup: the fix `maia status` names for the same blocker.
 */
const cgroupDelegationFix =
  "Run the Node in a cgroup delegated to its user: a systemd user unit with Delegate=yes and DelegateSubgroup=node, or systemd-run --user -p Delegate=yes -p DelegateSubgroup=node. Without a user manager, run loginctl enable-linger for the user first.";

const nextStepOf = ({ diagnostic }: HostFailure): string =>
  diagnostic === "cgroup_delegation_unavailable"
    ? `. ${cgroupDelegationFix}`
    : "";

export const hostFailure = (failure: HostFailure): NodeRuntimeError =>
  sharedReadDenialOf(failure) ??
  makeNodeRuntimeError(
    failure.code === "outcome_unknown" ? "outcome_unknown" : "transport_failed",
    `The Maia native process host reported ${failure.phase}/${failure.code}: ${failure.diagnostic}${nextStepOf(failure)}`,
  );

export const reportedHostExit = (
  failure: HostFailure,
  error: NodeRuntimeError,
): ManagedProcessExit => ({
  hostFailure: {
    code: failure.code,
    diagnostic:
      error instanceof SharedReadDenialError
        ? error.message
        : failure.diagnostic,
    phase: failure.phase,
  },
  reason: "host_failed",
  state: "failed",
});

export const cleanupOutcome = (
  proof: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.cleanup }
  >["body"],
): ProcessCleanupOutcome =>
  proof === "cleanup_unknown"
    ? { reason: "cleanup_unknown", state: "unknown" }
    : { proof, state: "clean" };

const noSignal: null = JSON.parse("null");

export const managedExit = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.exit }
  >["body"],
): ManagedProcessExit => ({
  code: body.code,
  signal: body.signal === "none" ? noSignal : body.signal,
  state: "exited",
});

export const makeDeferreds = () =>
  Effect.all({
    cleanup: Deferred.make<ProcessCleanupOutcome, NodeRuntimeError>(),
    exit: Deferred.make<ManagedProcessExit, NodeRuntimeError>(),
    outputStopped: Deferred.make<true>(),
    prepared: Deferred.make<PreparedMessage, NodeRuntimeError>(),
    started: Deferred.make<true, NodeRuntimeError>(),
  });
