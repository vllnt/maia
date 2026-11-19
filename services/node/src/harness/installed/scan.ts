import { EXECUTOR_IDS } from "@maiaos/protocol";
import type { Scope } from "effect";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  FiberSet,
  Layer,
  Option,
  Ref,
  Semaphore,
} from "effect";

import {
  installedHarnessCatalog,
  type InstalledHarnessCatalogEntry,
  type InstalledHarnessDisplayName,
  type InstalledHarnessId,
} from "./catalog.js";
import {
  installedHarnessInventoryPolicy,
  isInstalledHarnessDetectionPlatformSupported,
} from "./policy.js";
import {
  type HarnessExecutableResolution,
  type HarnessNativeFilesystemOperation,
  type HarnessNativeFilesystemOperationResult,
  parseHarnessSearchPath,
  resolveHarnessExecutable,
} from "./resolver.js";

export type InstalledHarnessInventoryReason =
  | "deadline_exceeded"
  | "executable_not_found"
  | "path_invalid"
  | "path_unsafe"
  | "permission_denied"
  | "platform_unsupported";

export type InstalledHarnessInventoryStatus =
  "detected" | "indeterminate" | "not_detected" | "unsupported";

type InventoryCommon = {
  readonly authorized: false;
  readonly displayName: InstalledHarnessDisplayName;
  readonly harnessId: InstalledHarnessId;
  readonly selected: false;
};

export type InstalledHarnessInventoryObservation = InventoryCommon &
  (
    | {
        readonly detected: false;
        readonly reason: "executable_not_found";
        readonly status: "not_detected";
      }
    | {
        readonly detected: false;
        readonly reason: "platform_unsupported";
        readonly status: "unsupported";
      }
    | {
        readonly detected: false;
        readonly reason: Exclude<
          InstalledHarnessInventoryReason,
          "executable_not_found" | "platform_unsupported"
        >;
        readonly status: "indeterminate";
      }
    | {
        readonly detected: true;
        readonly status: "detected";
      }
  );

export type InstalledHarnessLookup = (
  entry: InstalledHarnessCatalogEntry,
  pathValue: string,
  runNativeFilesystemOperation: HarnessNativeFilesystemOperation,
) => Effect.Effect<HarnessExecutableResolution>;

type NativeFilesystemAdmissionSnapshot = {
  readonly outstandingOperations: number;
  readonly saturatedOperations: number;
  readonly supervisedFibers: number;
};

type NativeFilesystemAdmissionTelemetry =
  | NativeFilesystemAdmissionSnapshot
  | {
      readonly outstandingOperations: "unavailable";
      readonly saturatedOperations: "unavailable";
      readonly supervisedFibers: "unavailable";
    };

type NativeFilesystemAdmission = {
  readonly run: HarnessNativeFilesystemOperation;
  readonly snapshot: () => Effect.Effect<NativeFilesystemAdmissionSnapshot>;
};

export type InstalledHarnessScanInput = {
  readonly lookup?: InstalledHarnessLookup;
  readonly nativeFilesystemAdmission?: NativeFilesystemAdmission;
  readonly pathValue: string;
  readonly platform: NodeJS.Platform;
};

export type InstalledHarnessScannerConfig = {
  readonly lookup?: InstalledHarnessLookup;
  readonly pathValue: string;
  readonly platform?: NodeJS.Platform;
};

export type InstalledHarnessScannerService = {
  readonly resolveCodexForAuthorization?: () => Effect.Effect<HarnessExecutableResolution>;
  readonly resolvePiForAuthorization?: () => Effect.Effect<HarnessExecutableResolution>;
  readonly scan: () => Effect.Effect<
    readonly InstalledHarnessInventoryObservation[]
  >;
};

const scannerNativeFilesystemAdmissionPolicy = {
  maximumOutstandingOperations: 4,
  maximumSaturationCount: Number.MAX_SAFE_INTEGER,
  producerWaitMilliseconds: 0,
} as const;

const unavailableNativeFilesystemAdmissionTelemetry = {
  outstandingOperations: "unavailable",
  saturatedOperations: "unavailable",
  supervisedFibers: "unavailable",
} as const satisfies NativeFilesystemAdmissionTelemetry;

const runNativeFilesystemOperationDirect: HarnessNativeFilesystemOperation = <
  TValue,
>(
  operation: () => PromiseLike<TValue>,
) =>
  Effect.promise(operation).pipe(
    Effect.map((value) => ({ state: "settled" as const, value })),
  );

const commonObservation = (
  entry: InstalledHarnessCatalogEntry,
): InventoryCommon => ({
  authorized: false,
  displayName: entry.displayName,
  harnessId: entry.id,
  selected: false,
});

const catalogObservations = (
  project: (
    entry: InstalledHarnessCatalogEntry,
  ) => InstalledHarnessInventoryObservation,
): readonly InstalledHarnessInventoryObservation[] =>
  installedHarnessCatalog.map(project);

const deadlineExceededObservations = () =>
  catalogObservations((entry) => ({
    ...commonObservation(entry),
    detected: false,
    reason: "deadline_exceeded",
    status: "indeterminate",
  }));

const pathInvalidObservations = () =>
  catalogObservations((entry) => ({
    ...commonObservation(entry),
    detected: false,
    reason: "path_invalid",
    status: "indeterminate",
  }));

const platformUnsupportedObservations = () =>
  catalogObservations((entry) => ({
    ...commonObservation(entry),
    detected: false,
    reason: "platform_unsupported",
    status: "unsupported",
  }));

const observationFromResolution = (
  entry: InstalledHarnessCatalogEntry,
  resolution: HarnessExecutableResolution,
): InstalledHarnessInventoryObservation => {
  const common = commonObservation(entry);
  if (resolution.state === "resolved") {
    return {
      ...common,
      detected: true,
      status: "detected",
    };
  }
  if (resolution.state === "not_found") {
    return {
      ...common,
      detected: false,
      reason: "executable_not_found",
      status: "not_detected",
    };
  }
  return {
    ...common,
    detected: false,
    reason: resolution.reason,
    status: "indeterminate",
  };
};

const recordObservation = (
  observation: InstalledHarnessInventoryObservation,
): Effect.Effect<InstalledHarnessInventoryObservation> =>
  Effect.logInfo(
    "maia.node.harness.installed.item",
    new Map<string, unknown>([
      ["harnessId", observation.harnessId],
      ["status", observation.status],
      ...(observation.status === "detected"
        ? []
        : ([["reason", observation.reason]] as const)),
    ]),
  ).pipe(Effect.as(observation));

const recordObservations = (
  observations: readonly InstalledHarnessInventoryObservation[],
) =>
  Effect.forEach(
    observations,
    (observation) => recordObservation(observation),
    {
      discard: false,
    },
  );

type InventoryBatchOutcome =
  | "completed"
  | "deadline_exceeded"
  | "path_invalid"
  | "saturated"
  | "unsupported";

type InventoryBatchRecord = {
  readonly completedLookups: number;
  readonly nativeFilesystemAdmission: NativeFilesystemAdmissionTelemetry;
  readonly observations: readonly InstalledHarnessInventoryObservation[];
  readonly outcome: InventoryBatchOutcome;
  readonly saturatedLookups: number;
  readonly startedAt: number;
  readonly startedLookups: number;
};

const recordBatch = (
  record: InventoryBatchRecord,
  durationMilliseconds: number,
) =>
  Effect.logInfo(
    "maia.node.harness.installed.list",
    batchLogFields(record, durationMilliseconds),
  ).pipe(Effect.as(record.observations));

const nativeFilesystemBatchLogFields = (
  admission: NativeFilesystemAdmissionTelemetry,
) =>
  [
    [
      "maximumOutstandingNativeFilesystemOperations",
      scannerNativeFilesystemAdmissionPolicy.maximumOutstandingOperations,
    ],
    [
      "nativeFilesystemOperationProducerWaitMilliseconds",
      scannerNativeFilesystemAdmissionPolicy.producerWaitMilliseconds,
    ],
    ["outstandingNativeFilesystemOperations", admission.outstandingOperations],
    ["saturatedNativeFilesystemOperations", admission.saturatedOperations],
    ["supervisedNativeFilesystemOperationFibers", admission.supervisedFibers],
  ] as const;

const batchLogFields = (
  record: InventoryBatchRecord,
  durationMilliseconds: number,
) =>
  new Map<string, unknown>([
    ["completedLookups", record.completedLookups],
    ["durationMilliseconds", durationMilliseconds],
    ["itemCount", record.observations.length],
    ["outcome", record.outcome],
    ["saturatedLookups", record.saturatedLookups],
    ["startedLookups", record.startedLookups],
    ...nativeFilesystemBatchLogFields(record.nativeFilesystemAdmission),
  ]);

type LookupCounts = {
  readonly completed: Ref.Ref<number>;
  readonly saturated: Ref.Ref<number>;
  readonly started: Ref.Ref<number>;
};

const makeLookupCounts = () =>
  Effect.all({
    completed: Ref.make(0),
    saturated: Ref.make(0),
    started: Ref.make(0),
  });

const snapshotLookupCounts = (counts: LookupCounts) =>
  Effect.all({
    completedLookups: Ref.get(counts.completed),
    saturatedLookups: Ref.get(counts.saturated),
    startedLookups: Ref.get(counts.started),
  });

const scanOne = Effect.fn("scanInstalledHarnesses.scanOne")(function* (input: {
  readonly counts: LookupCounts;
  readonly entry: InstalledHarnessCatalogEntry;
  readonly lookup: InstalledHarnessLookup;
  readonly nativeFilesystemOperation: HarnessNativeFilesystemOperation;
  readonly pathValue: string;
}): Effect.fn.Return<InstalledHarnessInventoryObservation> {
  yield* Ref.update(input.counts.started, (count) => count + 1);
  const saturated = yield* Ref.make(false);
  const resolution = yield* input.lookup(
    input.entry,
    input.pathValue,
    (operation) =>
      input
        .nativeFilesystemOperation(operation)
        .pipe(
          Effect.tap((result) =>
            result.state === "saturated"
              ? Ref.set(saturated, true)
              : Effect.void,
          ),
        ),
  );
  if (yield* Ref.get(saturated)) {
    yield* Ref.update(input.counts.saturated, (count) => count + 1);
  }
  yield* Ref.update(input.counts.completed, (count) => count + 1);
  return observationFromResolution(input.entry, resolution);
});

type CatalogResolutionInput = {
  readonly counts: LookupCounts;
  readonly lookup: InstalledHarnessLookup;
  readonly nativeFilesystemOperation: HarnessNativeFilesystemOperation;
  readonly pathValue: string;
};

const resolveCatalog = (input: CatalogResolutionInput) =>
  Effect.forEach(
    installedHarnessCatalog,
    (entry) =>
      scanOne({
        counts: input.counts,
        entry,
        lookup: input.lookup,
        nativeFilesystemOperation: input.nativeFilesystemOperation,
        pathValue: input.pathValue,
      }).pipe(
        Effect.withSpan("maia.node.harness.installed.scan_one", {
          attributes: { harnessId: entry.id },
        }),
      ),
    {
      concurrency: installedHarnessInventoryPolicy.maximumConcurrentResolutions,
    },
  ).pipe(Effect.timeoutOption(installedHarnessInventoryPolicy.totalDeadline));

const elapsedMilliseconds = (startedAt: number) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => Math.max(0, now - startedAt)),
  );

const finishBatch = Effect.fn("scanInstalledHarnesses.finishBatch")(function* (
  record: InventoryBatchRecord,
): Effect.fn.Return<readonly InstalledHarnessInventoryObservation[]> {
  return yield* recordBatch(
    record,
    yield* elapsedMilliseconds(record.startedAt),
  );
});

const scanFixedOutcome = Effect.fn("scanInstalledHarnesses.fixedOutcome")(
  function* (input: {
    readonly nativeFilesystemAdmission?: NativeFilesystemAdmission;
    readonly observations: readonly InstalledHarnessInventoryObservation[];
    readonly outcome: Exclude<
      InventoryBatchOutcome,
      "completed" | "deadline_exceeded"
    >;
    readonly startedAt: number;
  }): Effect.fn.Return<readonly InstalledHarnessInventoryObservation[]> {
    return yield* finishBatch({
      completedLookups: 0,
      nativeFilesystemAdmission:
        input.nativeFilesystemAdmission === undefined
          ? unavailableNativeFilesystemAdmissionTelemetry
          : yield* input.nativeFilesystemAdmission.snapshot(),
      observations: yield* recordObservations(input.observations),
      outcome: input.outcome,
      saturatedLookups: 0,
      startedAt: input.startedAt,
      startedLookups: 0,
    });
  },
);

const completedCatalogOutcome = (timedOut: boolean, saturated: boolean) => {
  if (timedOut) return "deadline_exceeded" as const;
  return saturated ? ("saturated" as const) : ("completed" as const);
};

const scanCatalog = Effect.fn("scanInstalledHarnesses.scanCatalog")(function* (
  input: InstalledHarnessScanInput,
  lookup: InstalledHarnessLookup,
  startedAt: number,
): Effect.fn.Return<readonly InstalledHarnessInventoryObservation[]> {
  const counts = yield* makeLookupCounts();
  const nativeFilesystemOperation =
    input.nativeFilesystemAdmission?.run ?? runNativeFilesystemOperationDirect;
  const outcome = yield* resolveCatalog({
    counts,
    lookup,
    nativeFilesystemOperation,
    pathValue: input.pathValue,
  });
  const timedOut = Option.isNone(outcome);
  const lookupCounts = yield* snapshotLookupCounts(counts);
  const saturated = lookupCounts.saturatedLookups > 0;
  return yield* finishBatch({
    ...lookupCounts,
    nativeFilesystemAdmission:
      input.nativeFilesystemAdmission === undefined
        ? unavailableNativeFilesystemAdmissionTelemetry
        : yield* input.nativeFilesystemAdmission.snapshot(),
    observations: yield* recordObservations(
      timedOut || saturated ? deadlineExceededObservations() : outcome.value,
    ),
    outcome: completedCatalogOutcome(timedOut, saturated),
    startedAt,
  });
});

export const scanInstalledHarnesses = Effect.fn("scanInstalledHarnesses")(
  function* (
    input: InstalledHarnessScanInput,
  ): Effect.fn.Return<readonly InstalledHarnessInventoryObservation[]> {
    const startedAt = yield* Clock.currentTimeMillis;
    if (!isInstalledHarnessDetectionPlatformSupported(input.platform)) {
      return yield* scanFixedOutcome({
        nativeFilesystemAdmission: input.nativeFilesystemAdmission,
        observations: platformUnsupportedObservations(),
        outcome: "unsupported",
        startedAt,
      });
    }
    if (parseHarnessSearchPath(input.pathValue).state === "invalid") {
      return yield* scanFixedOutcome({
        nativeFilesystemAdmission: input.nativeFilesystemAdmission,
        observations: pathInvalidObservations(),
        outcome: "path_invalid",
        startedAt,
      });
    }
    return yield* scanCatalog(
      input,
      input.lookup ?? resolveHarnessExecutable,
      startedAt,
    );
  },
  Effect.withSpan("maia.node.harness.installed.list"),
);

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
