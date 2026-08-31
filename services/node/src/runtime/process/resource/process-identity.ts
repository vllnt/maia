import { open } from "node:fs/promises";

import { Deferred, Effect, type Fiber, Semaphore } from "effect";

import { makeNodeRuntimeError, type NodeRuntimeError } from "../../errors.js";

import type { ResourceUnavailableReason } from "./contract.js";
import {
  isSameLinuxProcessIdentity,
  type LinuxProcessIdentity,
  parseLinuxProcessIdentity,
} from "./linux-process-identity.js";
import { processResourcePolicy } from "./policy.js";
import { recordSamplerHandleCloseFailure } from "./telemetry.js";

export type LaunchLeaderIdentity =
  | {
      readonly platform: "linux";
      readonly state: "available";
      readonly value: LinuxProcessIdentity;
    }
  | {
      readonly platform: NodeJS.Platform;
      readonly reason: "platform_unsupported";
      readonly state: "unavailable";
    };

const failureReason = (error: unknown): ResourceUnavailableReason => {
  try {
    if (
      error === null ||
      (typeof error !== "object" && typeof error !== "function")
    ) {
      return "not_exposed";
    }
    const descriptor = Object.getOwnPropertyDescriptor(error, "code");
    const code = descriptor?.get === undefined ? descriptor?.value : undefined;
    if (typeof code !== "string" || code.length > 16) return "not_exposed";
    switch (code) {
      case "EACCES":
      case "EPERM":
        return "permission_denied";
      case "ENOENT":
      case "ESRCH":
        return "process_churn";
      default:
        return "not_exposed";
    }
  } catch {
    return "not_exposed";
  }
};

type ProcfsFileHandle = Awaited<ReturnType<typeof open>>;
type ProcfsFileOpener = (path: string) => Promise<ProcfsFileHandle>;

const openProcfsFile: ProcfsFileOpener = (path) => open(path, "r");

type LifecycleSettlement = "handle_close_failed" | "settled";

type ProcfsReadState = {
  cancelled: boolean;
  closeStarted: boolean;
  handle?: ProcfsFileHandle;
  started: boolean;
};

export type ProcfsIdentityReadOptions = {
  /** Private deterministic-test seam for observing detached caretaker completion. */
  readonly observeCaretaker?: (fiber: Fiber.Fiber<void>) => void;
  readonly openAdmission?: Semaphore.Semaphore;
  readonly recordHandleCloseFailure?: Effect.Effect<void>;
  readonly recordLateCloseFailure?: Effect.Effect<void>;
};

const procfsOpenAdmission = Semaphore.makeUnsafe(
  processResourcePolicy.maximumConcurrentProcfsIdentityOpens,
);

const completeLifecycleSettlement = (
  settlement: Deferred.Deferred<LifecycleSettlement>,
  outcome: LifecycleSettlement,
): void => {
  Deferred.doneUnsafe(settlement, Effect.succeed(outcome));
};

const retainLifecycleAdmissionUntilSettled = (
  admission: Semaphore.Semaphore,
  settlement: Deferred.Deferred<LifecycleSettlement>,
  recordHandleCloseFailure: Effect.Effect<void>,
) =>
  Deferred.await(settlement).pipe(
    Effect.flatMap((outcome) =>
      outcome === "handle_close_failed"
        ? recordHandleCloseFailure
        : Effect.void,
    ),
    Effect.ensuring(admission.release(1).pipe(Effect.asVoid)),
    Effect.forkDetach({ uninterruptible: true }),
  );

type ReadResume = (
  effect: Effect.Effect<string, ResourceUnavailableReason>,
) => void;

type CloseHandleInput = {
  readonly continuation?: Effect.Effect<string, ResourceUnavailableReason>;
  readonly handle: ProcfsFileHandle;
  readonly resume: ReadResume;
  readonly settlement: Deferred.Deferred<LifecycleSettlement>;
  readonly state: ProcfsReadState;
};

const completeHandleClose = (
  input: CloseHandleInput,
  outcome: LifecycleSettlement,
): void => {
  completeLifecycleSettlement(input.settlement, outcome);
  if (input.state.cancelled || input.continuation === undefined) return;
  input.resume(
    outcome === "handle_close_failed"
      ? Effect.fail("sampler_handle_close_failed")
      : input.continuation,
  );
};

const closeHandleOnce = ({
  continuation,
  handle,
  resume,
  settlement,
  state,
}: CloseHandleInput): void => {
  if (state.closeStarted) return;
  state.closeStarted = true;
  const input = { continuation, handle, resume, settlement, state };
  let closing: Promise<void>;
  try {
    closing = Promise.resolve(handle.close());
  } catch {
    completeHandleClose(input, "handle_close_failed");
    return;
  }
  void closing.then(
    () => {
      completeHandleClose(input, "settled");
    },
    () => {
      completeHandleClose(input, "handle_close_failed");
    },
  );
};

type ReadHandleInput = {
  readonly handle: ProcfsFileHandle;
  readonly resume: ReadResume;
  readonly settlement: Deferred.Deferred<LifecycleSettlement>;
  readonly state: ProcfsReadState;
};

const closeAfterRead = (
  input: ReadHandleInput,
  continuation: Effect.Effect<string, ResourceUnavailableReason>,
): void => {
  closeHandleOnce({ ...input, continuation });
};

const readContinuation = (
  output: Buffer,
  result: { readonly bytesRead: number },
): Effect.Effect<string, ResourceUnavailableReason> => {
  try {
    return result.bytesRead > processResourcePolicy.maximumProcfsIoBytes
      ? Effect.fail("not_exposed")
      : Effect.succeed(output.subarray(0, result.bytesRead).toString("utf8"));
  } catch (error) {
    return Effect.fail(failureReason(error));
  }
};

const observePendingRead = (
  pending: Promise<{ readonly bytesRead: number }>,
  output: Buffer,
  input: ReadHandleInput,
): void => {
  void pending.then(
    (result) => {
      if (!input.state.closeStarted) {
        closeAfterRead(input, readContinuation(output, result));
      }
    },
    (error: unknown) => {
      closeAfterRead(input, Effect.fail(failureReason(error)));
    },
  );
};

const readHandle = ({
  handle,
  resume,
  settlement,
  state,
}: ReadHandleInput): void => {
  const input = { handle, resume, settlement, state };
  let output: Buffer;
  let pending: Promise<{ readonly bytesRead: number }>;
  try {
    output = Buffer.alloc(processResourcePolicy.maximumProcfsIoBytes + 1);
    pending = Promise.resolve(handle.read(output, 0, output.byteLength, 0));
  } catch (error) {
    closeAfterRead(input, Effect.fail(failureReason(error)));
    return;
  }
  observePendingRead(pending, output, input);
};

type AwaitProcfsReadInput = {
  readonly openFile: ProcfsFileOpener;
  readonly path: string;
  readonly settlement: Deferred.Deferred<LifecycleSettlement>;
  readonly state: ProcfsReadState;
};

type ProcfsReadCallbackInput = AwaitProcfsReadInput & {
  readonly resume: ReadResume;
};

const observePendingHandle = (
  pending: Promise<ProcfsFileHandle>,
  input: ProcfsReadCallbackInput,
): void => {
  void pending.then(
    (handle) => {
      input.state.handle = handle;
      const handleInput = { ...input, handle };
      (input.state.cancelled ? closeHandleOnce : readHandle)(handleInput);
    },
    (error: unknown) => {
      completeLifecycleSettlement(input.settlement, "settled");
      if (!input.state.cancelled) {
        input.resume(Effect.fail(failureReason(error)));
      }
    },
  );
};

const interruptPendingRead = ({
  resume,
  settlement,
  state,
}: ProcfsReadCallbackInput) =>
  Effect.sync(() => {
    state.cancelled = true;
    if (state.handle !== undefined) {
      closeHandleOnce({ handle: state.handle, resume, settlement, state });
    }
  });

const registerProcfsRead = (input: ProcfsReadCallbackInput) => {
  input.state.started = true;
  let pending: Promise<ProcfsFileHandle>;
  try {
    pending = Promise.resolve(input.openFile(input.path));
  } catch (error) {
    completeLifecycleSettlement(input.settlement, "settled");
    input.resume(Effect.fail(failureReason(error)));
    return;
  }
  observePendingHandle(pending, input);
  return interruptPendingRead(input);
};

const awaitProcfsRead = ({
  openFile,
  path,
  settlement,
  state,
}: AwaitProcfsReadInput): Effect.Effect<string, ResourceUnavailableReason> =>
  Effect.callback((resume) =>
    registerProcfsRead({ openFile, path, resume, settlement, state }),
  );

const makeProcfsReadState = (): ProcfsReadState => ({
  cancelled: false,
  closeStarted: false,
  started: false,
});

const settleUnstartedRead = (
  settlement: Deferred.Deferred<LifecycleSettlement>,
  state: ProcfsReadState,
) =>
  Effect.sync(() => {
    if (!state.started) completeLifecycleSettlement(settlement, "settled");
  });

/**
 * Node cannot cancel fs.promises open, read, or close. A detached caretaker
 * retains bounded admission until every started native operation settles and
 * closes an opened handle once while interruption itself stays prompt.
 */
const readProcfsLifecycle = (
  path: string,
  openFile: ProcfsFileOpener,
  options: ProcfsIdentityReadOptions,
): Effect.Effect<string, ResourceUnavailableReason> => {
  const admission = options.openAdmission ?? procfsOpenAdmission;
  const recordHandleCloseFailure =
    options.recordHandleCloseFailure ??
    options.recordLateCloseFailure ??
    recordSamplerHandleCloseFailure();
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      yield* restore(admission.take(1));
      const settlement = yield* Deferred.make<LifecycleSettlement>();
      const caretaker = yield* retainLifecycleAdmissionUntilSettled(
        admission,
        settlement,
        recordHandleCloseFailure,
      );
      options.observeCaretaker?.(caretaker);
      const state = makeProcfsReadState();
      return yield* restore(
        awaitProcfsRead({ openFile, path, settlement, state }),
      ).pipe(Effect.onInterrupt(() => settleUnstartedRead(settlement, state)));
    }),
  );
};

const readFileBounded = Effect.fn("ProcessIdentity.readFileBounded")(function* (
  path: string,
  openFile: ProcfsFileOpener,
  options: ProcfsIdentityReadOptions,
): Effect.fn.Return<string, ResourceUnavailableReason> {
  return yield* readProcfsLifecycle(path, openFile, options).pipe(
    Effect.timeoutOrElse({
      duration: processResourcePolicy.samplerDeadline,
      orElse: () => Effect.fail("sampler_deadline" as const),
    }),
  );
});

export const readLinuxProcessIdentityWithOpen = Effect.fn(
  "ProcessIdentity.readLinuxWithOpen",
)(function* (
  processId: number,
  openFile: ProcfsFileOpener,
  options: ProcfsIdentityReadOptions = {},
): Effect.fn.Return<LinuxProcessIdentity, ResourceUnavailableReason> {
  const output = yield* readFileBounded(
    `/proc/${String(processId)}/stat`,
    openFile,
    options,
  );
  const identity = parseLinuxProcessIdentity(output);
  return identity === undefined
    ? yield* Effect.fail("sampler_output_invalid" as const)
    : identity;
});

export const readLinuxProcessIdentity = Effect.fn("ProcessIdentity.readLinux")(
  function* (
    processId: number,
  ): Effect.fn.Return<LinuxProcessIdentity, ResourceUnavailableReason> {
    return yield* readLinuxProcessIdentityWithOpen(processId, openProcfsFile);
  },
);

const launchIdentityFailure = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The managed process launch identity could not be established.",
  );

export const captureLaunchLeaderIdentity = Effect.fn(
  "ProcessIdentity.captureLaunchLeader",
)(function* (
  processId: number,
  processGroupId: number,
): Effect.fn.Return<LaunchLeaderIdentity, NodeRuntimeError> {
  if (process.platform !== "linux") {
    return {
      platform: process.platform,
      reason: "platform_unsupported",
      state: "unavailable",
    };
  }
  const result = yield* Effect.result(readLinuxProcessIdentity(processId));
  if (
    result._tag === "Failure" ||
    result.success.processId !== processId ||
    result.success.processGroupId !== processGroupId
  ) {
    return yield* Effect.fail(launchIdentityFailure());
  }
  return { platform: "linux", state: "available", value: result.success };
});

export const matchesLaunchLeaderIdentity = (
  expected: LaunchLeaderIdentity,
  current: LinuxProcessIdentity,
): boolean =>
  expected.state === "available" &&
  isSameLinuxProcessIdentity(expected.value, current);
