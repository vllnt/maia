import { EXECUTOR_IDS } from "@maiaos/protocol";
import type { Scope } from "effect";
import {
  Context,
  Deferred,
  Effect,
  FiberSet,
  Layer,
  Ref,
  Semaphore,
} from "effect";

import { installedHarnessCatalog } from "./catalog.js";
import { scanInstalledHarnesses } from "./lookup.js";
import {
  type InstalledHarnessLookup,
  type InstalledHarnessScannerConfig,
  type InstalledHarnessScannerService,
  type NativeFilesystemAdmission,
  type NativeFilesystemAdmissionSnapshot,
  scannerNativeFilesystemAdmissionPolicy,
} from "./observations.js";
import { isInstalledHarnessDetectionPlatformSupported } from "./policy.js";
import {
  type HarnessNativeFilesystemOperation,
  type HarnessNativeFilesystemOperationResult,
  resolveHarnessExecutable,
} from "./resolver.js";
export { scanInstalledHarnesses } from "./lookup.js";
export {
  type InstalledHarnessInventoryObservation,
  type InstalledHarnessInventoryReason,
  type InstalledHarnessInventoryStatus,
  type InstalledHarnessLookup,
  type InstalledHarnessScanInput,
  type InstalledHarnessScannerConfig,
  type InstalledHarnessScannerService,
} from "./observations.js";

type NativeFilesystemAdmissionState = {
  readonly fibers: FiberSet.FiberSet<unknown, never>;
  readonly outstandingOperations: Ref.Ref<number>;
  readonly saturatedOperations: Ref.Ref<number>;
  readonly semaphore: Semaphore.Semaphore;
  readonly used: Ref.Ref<boolean>;
};

const makeNativeFilesystemAdmissionState = Effect.fn(
  "InstalledHarnessScanner.makeNativeFilesystemAdmissionState",
)(function* (): Effect.fn.Return<
  NativeFilesystemAdmissionState,
  never,
  Scope.Scope
> {
  return {
    fibers: yield* FiberSet.make<unknown, never>(),
    outstandingOperations: yield* Ref.make(0),
    saturatedOperations: yield* Ref.make(0),
    semaphore: yield* Semaphore.make(
      scannerNativeFilesystemAdmissionPolicy.maximumOutstandingOperations,
    ),
    used: yield* Ref.make(false),
  };
});

const snapshotNativeFilesystemAdmission = Effect.fn(
  "InstalledHarnessScanner.nativeFilesystemAdmissionSnapshot",
)(function* (
  state: NativeFilesystemAdmissionState,
): Effect.fn.Return<NativeFilesystemAdmissionSnapshot> {
  return {
    outstandingOperations: yield* Ref.get(state.outstandingOperations),
    saturatedOperations: yield* Ref.get(state.saturatedOperations),
    supervisedFibers: yield* FiberSet.size(state.fibers),
  };
});

const releaseNativeFilesystemAdmission = (
  state: NativeFilesystemAdmissionState,
) =>
  Ref.update(state.outstandingOperations, (count) =>
    Math.max(0, count - 1),
  ).pipe(Effect.andThen(Semaphore.release(state.semaphore, 1)), Effect.asVoid);

const installNativeFilesystemSettlement = Effect.fn(
  "InstalledHarnessScanner.installNativeFilesystemSettlement",
)(
  <TValue>(input: {
    readonly operation: () => PromiseLike<TValue>;
    readonly result: Deferred.Deferred<TValue>;
    readonly state: NativeFilesystemAdmissionState;
  }) =>
    Effect.sync(() => {
      let settled = false;
      const settle = (effect: Effect.Effect<TValue>): void => {
        if (settled) return;
        settled = true;
        Effect.runSync(releaseNativeFilesystemAdmission(input.state));
        Deferred.doneUnsafe(input.result, effect);
      };
      try {
        input.operation().then(
          (value) => {
            settle(Effect.succeed(value));
          },
          (error: unknown) => {
            settle(Effect.die(error));
          },
        );
      } catch (error) {
        settle(Effect.die(error));
      }
    }),
);

const recordNativeFilesystemSaturation = (
  state: NativeFilesystemAdmissionState,
) =>
  Ref.update(state.saturatedOperations, (count) =>
    Math.min(
      scannerNativeFilesystemAdmissionPolicy.maximumSaturationCount,
      count + 1,
    ),
  );

type NativeFilesystemAdmissionSetup<TValue> =
  | {
      readonly result: Deferred.Deferred<TValue>;
      readonly state: "started";
    }
  | { readonly state: "saturated" };

const admitNativeFilesystemOperation = Effect.fn(
  "InstalledHarnessScanner.admitNativeFilesystemOperation",
)(function* <TValue>(input: {
  readonly operation: () => PromiseLike<TValue>;
  readonly state: NativeFilesystemAdmissionState;
}): Effect.fn.Return<NativeFilesystemAdmissionSetup<TValue>> {
  const admitted = yield* Semaphore.takeIfAvailable(input.state.semaphore, 1);
  if (!admitted) {
    yield* recordNativeFilesystemSaturation(input.state);
    return { state: "saturated" };
  }
  const result = yield* Deferred.make<TValue>();
  yield* Ref.set(input.state.used, true);
  yield* Ref.update(input.state.outstandingOperations, (count) => count + 1);
  yield* installNativeFilesystemSettlement({
    operation: input.operation,
    result,
    state: input.state,
  });
  yield* FiberSet.run(input.state.fibers, Deferred.await(result));
  return { result, state: "started" };
});

const makeNativeFilesystemOperationRunner = (
  state: NativeFilesystemAdmissionState,
): HarnessNativeFilesystemOperation =>
  Effect.fn("InstalledHarnessScanner.runNativeFilesystemOperation")(
    <TValue>(operation: () => PromiseLike<TValue>) =>
      Effect.uninterruptible(
        admitNativeFilesystemOperation({ operation, state }),
      ).pipe(
        Effect.flatMap(
          (
            setup,
          ): Effect.Effect<HarnessNativeFilesystemOperationResult<TValue>> => {
            if (setup.state === "saturated") return Effect.succeed(setup);
            return Deferred.await(setup.result).pipe(
              Effect.map((value) => ({ state: "settled" as const, value })),
            );
          },
        ),
      ),
  );

const nativeFilesystemShutdownLogFields = (
  state: NativeFilesystemAdmissionSnapshot,
) =>
  new Map<string, unknown>([
    [
      "cleanupState",
      state.outstandingOperations === 0 ? "settled" : "cleanup_unavailable",
    ],
    [
      "maximumOutstandingNativeFilesystemOperations",
      scannerNativeFilesystemAdmissionPolicy.maximumOutstandingOperations,
    ],
    ["outstandingNativeFilesystemOperations", state.outstandingOperations],
    [
      "producerWaitMilliseconds",
      scannerNativeFilesystemAdmissionPolicy.producerWaitMilliseconds,
    ],
    ["saturatedNativeFilesystemOperations", state.saturatedOperations],
    ["supervisedNativeFilesystemOperationFibers", state.supervisedFibers],
  ]);

const recordNativeFilesystemShutdown = Effect.fn(
  "InstalledHarnessScanner.recordNativeFilesystemShutdown",
)((state: NativeFilesystemAdmissionSnapshot) => {
  const log =
    state.outstandingOperations === 0 ? Effect.logInfo : Effect.logWarning;
  return log(
    "maia.node.harness.installed.native_filesystem_shutdown",
    nativeFilesystemShutdownLogFields(state),
  );
});

const finalizeNativeFilesystemAdmission = Effect.fn(
  "InstalledHarnessScanner.finalizeNativeFilesystemAdmission",
)(function* (state: NativeFilesystemAdmissionState): Effect.fn.Return<void> {
  if (!(yield* Ref.get(state.used))) return;
  yield* snapshotNativeFilesystemAdmission(state).pipe(
    Effect.flatMap(recordNativeFilesystemShutdown),
  );
});

const makeNativeFilesystemAdmission = Effect.fn(
  "InstalledHarnessScanner.makeNativeFilesystemAdmission",
)(function* (): Effect.fn.Return<
  NativeFilesystemAdmission,
  never,
  Scope.Scope
> {
  const state = yield* makeNativeFilesystemAdmissionState();
  const snapshot = () => snapshotNativeFilesystemAdmission(state);
  const run = makeNativeFilesystemOperationRunner(state);
  yield* Effect.addFinalizer(() => finalizeNativeFilesystemAdmission(state));
  return { run, snapshot };
});

const makeAuthorizationResolver = (input: {
  readonly admission: NativeFilesystemAdmission;
  readonly harnessId: "codex" | typeof EXECUTOR_IDS.pi;
  readonly lookup?: InstalledHarnessLookup;
  readonly pathValue: string;
  readonly platform: NodeJS.Platform;
}) =>
  Effect.fn(`InstalledHarnessScanner.resolve.${input.harnessId}`)(function* () {
    const harness = installedHarnessCatalog.find(
      (entry) => entry.id === input.harnessId,
    );
    if (
      harness === undefined ||
      !isInstalledHarnessDetectionPlatformSupported(input.platform)
    ) {
      return { state: "not_found" as const };
    }
    return yield* (input.lookup ?? resolveHarnessExecutable)(
      harness,
      input.pathValue,
      input.admission.run,
    );
  });

type ScannerRuntimeConfig = {
  readonly lookup?: InstalledHarnessLookup;
  readonly pathValue: string;
  readonly platform: NodeJS.Platform;
};

const makeScannerService = (
  config: ScannerRuntimeConfig,
  admission: NativeFilesystemAdmission,
): InstalledHarnessScannerService => {
  const resolver = (harnessId: "codex" | typeof EXECUTOR_IDS.pi) =>
    makeAuthorizationResolver({
      admission,
      harnessId,
      ...(config.lookup === undefined ? {} : { lookup: config.lookup }),
      pathValue: config.pathValue,
      platform: config.platform,
    });
  return InstalledHarnessScanner.of({
    resolveCodexForAuthorization: resolver("codex"),
    resolvePiForAuthorization: resolver(EXECUTOR_IDS.pi),
    scan: Effect.fn("InstalledHarnessScanner.scan")(() =>
      scanInstalledHarnesses({
        ...config,
        nativeFilesystemAdmission: admission,
      }),
    ),
  });
};

const makeInstalledHarnessScanner = Effect.fn("InstalledHarnessScanner.make")(
  function* (
    config: InstalledHarnessScannerConfig,
  ): Effect.fn.Return<InstalledHarnessScannerService, never, Scope.Scope> {
    const admission = yield* makeNativeFilesystemAdmission();
    return makeScannerService(
      {
        ...(config.lookup === undefined ? {} : { lookup: config.lookup }),
        pathValue: config.pathValue,
        platform: config.platform ?? process.platform,
      },
      admission,
    );
  },
);

export class InstalledHarnessScanner extends Context.Service<
  InstalledHarnessScanner,
  InstalledHarnessScannerService
>()("@maiaos/node/harness/installed/InstalledHarnessScanner") {
  static readonly layer = (config: InstalledHarnessScannerConfig) =>
    Layer.effect(InstalledHarnessScanner, makeInstalledHarnessScanner(config));

  static readonly layerFromStartupPath = (
    pathValue: string,
    platform: NodeJS.Platform = process.platform,
  ) => InstalledHarnessScanner.layer({ pathValue, platform });
}
