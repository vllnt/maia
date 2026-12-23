import { open } from "node:fs/promises";

import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  processResourcePolicy,
  type ResourceUnavailableReason,
} from "../contract/index.js";

import {
  isSameLinuxProcessIdentity,
  type LinuxProcessIdentity,
  parseLinuxProcessIdentity,
} from "./linux-process-identity.js";
import {
  awaitProcfsRead,
  type LifecycleSettlement,
  makeProcfsReadState,
  type ProcfsFileOpener,
  type ProcfsIdentityReadOptions,
  procfsOpenAdmission,
  retainLifecycleAdmissionUntilSettled,
  settleUnstartedRead,
} from "./process-identity/index.js";
import { recordSamplerHandleCloseFailure } from "./telemetry.js";
export { type ProcfsIdentityReadOptions } from "./process-identity/index.js";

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

const openProcfsFile: ProcfsFileOpener = (path) => open(path, "r");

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
