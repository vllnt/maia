import { Context, Effect, Layer } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  type ManagedProcess,
  normalizeProcessLaunch,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
} from "../contract/index.js";
import {
  cgroupDelegationLayer,
  landlockAbiLayer,
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
  type NativeProcessHostAdapterOptions,
} from "../native-host/index.js";
import type { ProcessHostTargetTriple } from "../native-host/protocol/index.js";
import { recordActiveTrees, recordProcessOutcome } from "../tree/index.js";

import { unavailableProcessResourceManagerHealth } from "./health.js";
import { makeNativeProcessResourceManager } from "./native-manager.js";

const unavailableNativeHost = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "A qualified Maia native process host is unavailable.",
  );

const spawnManaged = Effect.fn("ProcessResourceManager.spawn")(function* (
  request: ProcessResourceLaunchRequest,
): Effect.fn.Return<ManagedProcess, NodeRuntimeError> {
  const normalized = normalizeProcessLaunch(request);
  if (normalized.state === "invalid") {
    return yield* Effect.fail(normalized.error);
  }
  // ADR-009 requires the manager—not its caller—to select a platform tier
  // after verifying the exact helper, adapter and requested limits. No native
  // host exists yet, so fail before admission or product creation.
  yield* recordProcessOutcome("spawn_unavailable:native_host");
  return yield* Effect.fail(unavailableNativeHost());
});

const makeProcessResourceManager = Effect.gen(function* () {
  yield* recordActiveTrees(0);
  return ProcessResourceManager.of({
    activeCount: Effect.succeed(0),
    health: Effect.succeed(unavailableProcessResourceManagerHealth),
    refresh: Effect.void,
    spawn: (request) =>
      spawnManaged(request).pipe(
        Effect.withSpan("maia.node.process_resource.spawn"),
      ),
  });
});

export class ProcessResourceManager extends Context.Service<
  ProcessResourceManager,
  ProcessResourceManagerService
>()("@maiaos/node/runtime/process/ProcessResourceManager") {
  static readonly layer = Layer.effect(
    ProcessResourceManager,
    makeProcessResourceManager,
  );

  /** Internal composition seam. Product consumers remain on `layer` until
   * their exact platform source-enablement gate has passed. */
  static readonly nativeLayer = (targetTriple: ProcessHostTargetTriple) =>
    Layer.effect(
      ProcessResourceManager,
      NativeProcessHostAdapter.use((adapter) =>
        makeNativeProcessResourceManager(adapter, targetTriple),
      ),
    );

  static readonly configuredNativeLayer = (
    options: NativeProcessHostAdapterOptions,
  ) =>
    ProcessResourceManager.nativeLayer(options.artifact.targetTriple).pipe(
      Layer.provide(
        Layer.mergeAll(
          nativeProcessHostAdapterLayer({
            ...options,
            admissionAuthority: "process_resource_manager",
          }),
          cgroupDelegationLayer,
          landlockAbiLayer(options.artifact),
        ),
      ),
    );
}
