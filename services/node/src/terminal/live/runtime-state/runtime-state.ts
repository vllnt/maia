import { createHash } from "node:crypto";

import {
  type LiveTerminalCloseParameters,
  type LiveTerminalFailure,
  type LiveTerminalMutationOutcomeUnknown,
  type LiveTerminalResizeParameters,
  type LiveTerminalSignalParameters,
  type LiveTerminalWriteParameters,
  MAX_TERMINAL_FAILURE_MESSAGE_LENGTH,
} from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  type FiberSet,
  type Scope,
  type Semaphore,
} from "effect";

import type { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
  type NodeRuntimeError as NodeRuntimeFailure,
} from "../../../runtime/errors/index.js";
import type {
  ManagedInteractiveTerminalProcess,
  ProcessResourceManagerService,
} from "../../../runtime/process/resource/contract/index.js";
import { redactMemorySecrets } from "../../../session/handoff/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import type { KeptTerminalRecords } from "../../kept/index.js";
import type { TerminalScreenService } from "../../screen/index.js";
import type { LiveTerminalMutationRecord } from "../../storage/live/index.js";
import type { LiveTerminalOutputService } from "../output/index.js";

export type ActiveTerminal = {
  readonly generation: number;
  readonly mutationAdmission: Semaphore.Semaphore;
  readonly process: ManagedInteractiveTerminalProcess;
};

export type NativeParameters =
  | LiveTerminalCloseParameters
  | LiveTerminalResizeParameters
  | LiveTerminalSignalParameters
  | LiveTerminalWriteParameters;

export type LiveTerminalRuntimeState = {
  readonly active: Map<string, ActiveTerminal>;
  readonly database: NodeDatabaseResource;
  readonly fatal: Deferred.Deferred<never, NodeRuntimeFailure>;
  readonly fibers: FiberSet.FiberSet<unknown, never>;
  readonly inspector: RepositoryInspector["Service"];
  readonly launchAdmission: Semaphore.Semaphore;
  readonly manager: ProcessResourceManagerService;
  readonly output: LiveTerminalOutputService;
  /** Where a Terminal's adoption record lives; none, and no Terminal is adoptable. */
  readonly records?: KeptTerminalRecords;
  /** Holds the Terminal processes, so shutdown can keep a tree before it closes them. */
  readonly scope: Scope.Scope;
  readonly screen?: TerminalScreenService;
};

/** Cuts text to the protocol's length, never inside a surrogate pair, and marks the cut. */
const capFailureMessage = (text: string): string => {
  if (text.length <= MAX_TERMINAL_FAILURE_MESSAGE_LENGTH) return text;
  const cut = text.slice(0, MAX_TERMINAL_FAILURE_MESSAGE_LENGTH - 1);
  return `${cut.replace(/\p{Cs}$/u, "")}…`;
};

/**
 * A failure a Terminal keeps from the host's own words. Control characters
 * become spaces, the redaction replaces secret-shaped values, and the cap
 * keeps the protocol's length. Empty words keep no failure.
 */
export const terminalFailure = (
  step: LiveTerminalFailure["step"],
  words: string,
): LiveTerminalFailure | undefined => {
  const message = redactMemorySecrets(
    words.replaceAll(/\p{Cc}+/gu, " "),
  ).trim();
  return message === ""
    ? undefined
    : { message: capFailureMessage(message), step };
};

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export const asRuntimeFailure = (
  error: unknown,
  message: string,
): NodeRuntimeFailure =>
  error instanceof NodeRuntimeError
    ? error
    : makeNodeRuntimeError("internal_error", message);

export const signalLiveTerminalFatal = (
  state: LiveTerminalRuntimeState,
  error: unknown,
  message: string,
): Effect.Effect<void> =>
  Deferred.fail(state.fatal, asRuntimeFailure(error, message)).pipe(
    Effect.andThen(
      Effect.logError(
        "maia.node.live_terminal_fatal",
        new Map<string, unknown>([["message", message]]),
      ),
    ),
    Effect.asVoid,
  );

export const mutationIdentity = (mutation: LiveTerminalMutationRecord) => ({
  commandId: mutation.commandId,
  effectPhase: mutation.effectPhase,
  generation: mutation.generation,
  mutationSequence: mutation.mutationSequence,
  nativeOperationSequence: mutation.nativeOperationSequence,
  terminalId: mutation.terminalId,
});

type PersistedResultInput<TResult> = {
  readonly actorId?: "actor_local_user";
  readonly commandId: string;
  readonly method: string;
  readonly requestDigest: string;
  readonly schema: { readonly parse: (value: unknown) => TResult };
};

const duplicateResult = <TResult>(
  input: PersistedResultInput<TResult>,
  value: TResult,
): TResult => {
  if (
    typeof value !== "object" ||
    value === null ||
    !("outcome" in value) ||
    value.outcome !== "acknowledged" ||
    !("receipt" in value) ||
    typeof value.receipt !== "object" ||
    value.receipt === null
  ) {
    return value;
  }
  return input.schema.parse({
    ...value,
    ...(input.method === "terminal.create" ? { delivery: "duplicate" } : {}),
    receipt: { ...value.receipt, delivery: "duplicate" },
  });
};

const decodePersistedResult = <TResult>(
  input: PersistedResultInput<TResult>,
  resultJson: string,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted live Terminal result is invalid.",
      ),
    try: () =>
      duplicateResult(input, input.schema.parse(JSON.parse(resultJson))),
  });

export const persistedLiveTerminalResult = <TResult>(
  state: LiveTerminalRuntimeState,
  input: PersistedResultInput<TResult>,
): Effect.Effect<TResult | undefined, NodeRuntimeFailure> =>
  state.database
    .findCommand({
      actorId: input.actorId ?? "actor_local_user",
      commandId: input.commandId,
      method: input.method,
      requestDigest: input.requestDigest,
    })
    .pipe(
      Effect.flatMap((persisted) =>
        persisted === undefined
          ? Effect.sync((): undefined => undefined)
          : decodePersistedResult(input, persisted.resultJson),
      ),
    );

const unknownReason = (
  error: NodeRuntimeFailure,
):
  | "deadline_exceeded"
  | "host_failed"
  | "interrupted"
  | "native_acknowledgement_lost"
  | "transport_failed" => {
  if (error.code === "deadline_exceeded") return "deadline_exceeded";
  if (error.code === "storage_failed") return "native_acknowledgement_lost";
  if (error.code === "transport_failed") return "transport_failed";
  return "host_failed";
};

export const recordLiveTerminalInterrupted = (
  state: LiveTerminalRuntimeState,
  mutation: LiveTerminalMutationRecord,
  requestDigest: string,
): Effect.Effect<void, NodeRuntimeFailure> =>
  state.database
    .recordLiveTerminalNativeOutcomeUnknown({
      commandId: mutation.commandId,
      reason: "interrupted",
      requestDigest,
    })
    .pipe(
      Effect.tap(() => state.output.notifyExit(mutation.terminalId)),
      Effect.asVoid,
    );

type UnknownSettlement = {
  readonly cleanup: "known_identity_members_complete" | "unknown";
  readonly exit:
    | { readonly code: null | number; readonly signal: null | string }
    | { readonly failed: true };
};

export const recordLiveTerminalAcknowledgementLost = (input: {
  readonly mutation: LiveTerminalMutationRecord;
  readonly requestDigest: string;
  readonly settlement: UnknownSettlement;
  readonly state: LiveTerminalRuntimeState;
}): Effect.Effect<LiveTerminalMutationOutcomeUnknown, NodeRuntimeFailure> =>
  input.state.database
    .recordLiveTerminalNativeOutcomeUnknown({
      commandId: input.mutation.commandId,
      reason: "native_acknowledgement_lost",
      requestDigest: input.requestDigest,
      settlement: input.settlement,
    })
    .pipe(
      Effect.tap(() =>
        input.state.output.notifyExit(input.mutation.terminalId),
      ),
    );

/**
 * Records a native mutation whose outcome the Node cannot know, with the
 * error as the Terminal's failure: `launch` when the Terminal never ran,
 * `run` for a mutation of a running one.
 */
export const recordLiveTerminalUnknown = (input: {
  readonly error: NodeRuntimeFailure;
  readonly mutation: LiveTerminalMutationRecord;
  readonly requestDigest: string;
  readonly settlement?: UnknownSettlement;
  readonly state: LiveTerminalRuntimeState;
  readonly step: "launch" | "run";
}): Effect.Effect<LiveTerminalMutationOutcomeUnknown, NodeRuntimeFailure> => {
  const failure = terminalFailure(input.step, input.error.message);
  return input.state.database
    .recordLiveTerminalNativeOutcomeUnknown({
      commandId: input.mutation.commandId,
      ...(failure === undefined ? {} : { failure }),
      reason: unknownReason(input.error),
      requestDigest: input.requestDigest,
      ...(input.settlement === undefined
        ? {}
        : { settlement: input.settlement }),
    })
    .pipe(
      Effect.tap(() =>
        input.state.output.notifyExit(input.mutation.terminalId),
      ),
    );
};
