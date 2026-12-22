import { Clock, Effect, Option, Ref } from "effect";

import {
  installedHarnessCatalog,
  type InstalledHarnessCatalogEntry,
} from "./catalog.js";
import {
  deadlineExceededObservations,
  type InstalledHarnessInventoryObservation,
  type InstalledHarnessLookup,
  type InstalledHarnessScanInput,
  type InventoryBatchOutcome,
  type InventoryBatchRecord,
  type NativeFilesystemAdmission,
  observationFromResolution,
  pathInvalidObservations,
  platformUnsupportedObservations,
  recordBatch,
  recordObservations,
  runNativeFilesystemOperationDirect,
  unavailableNativeFilesystemAdmissionTelemetry,
} from "./observations.js";
import {
  installedHarnessInventoryPolicy,
  isInstalledHarnessDetectionPlatformSupported,
} from "./policy.js";
import {
  type HarnessNativeFilesystemOperation,
  parseHarnessSearchPath,
  resolveHarnessExecutable,
} from "./resolver.js";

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
