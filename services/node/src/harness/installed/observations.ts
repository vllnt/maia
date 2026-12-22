import { Effect } from "effect";

import {
  installedHarnessCatalog,
  type InstalledHarnessCatalogEntry,
  type InstalledHarnessDisplayName,
  type InstalledHarnessId,
} from "./catalog.js";
import type {
  HarnessExecutableResolution,
  HarnessNativeFilesystemOperation,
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

export type NativeFilesystemAdmissionSnapshot = {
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

export type NativeFilesystemAdmission = {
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

export const scannerNativeFilesystemAdmissionPolicy = {
  maximumOutstandingOperations: 4,
  maximumSaturationCount: Number.MAX_SAFE_INTEGER,
  producerWaitMilliseconds: 0,
} as const;

export const unavailableNativeFilesystemAdmissionTelemetry = {
  outstandingOperations: "unavailable",
  saturatedOperations: "unavailable",
  supervisedFibers: "unavailable",
} as const satisfies NativeFilesystemAdmissionTelemetry;

export const runNativeFilesystemOperationDirect: HarnessNativeFilesystemOperation =
  <TValue>(operation: () => PromiseLike<TValue>) =>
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

export const deadlineExceededObservations = () =>
  catalogObservations((entry) => ({
    ...commonObservation(entry),
    detected: false,
    reason: "deadline_exceeded",
    status: "indeterminate",
  }));

export const pathInvalidObservations = () =>
  catalogObservations((entry) => ({
    ...commonObservation(entry),
    detected: false,
    reason: "path_invalid",
    status: "indeterminate",
  }));

export const platformUnsupportedObservations = () =>
  catalogObservations((entry) => ({
    ...commonObservation(entry),
    detected: false,
    reason: "platform_unsupported",
    status: "unsupported",
  }));

export const observationFromResolution = (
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

export const recordObservations = (
  observations: readonly InstalledHarnessInventoryObservation[],
) =>
  Effect.forEach(
    observations,
    (observation) => recordObservation(observation),
    {
      discard: false,
    },
  );

export type InventoryBatchOutcome =
  | "completed"
  | "deadline_exceeded"
  | "path_invalid"
  | "saturated"
  | "unsupported";

export type InventoryBatchRecord = {
  readonly completedLookups: number;
  readonly nativeFilesystemAdmission: NativeFilesystemAdmissionTelemetry;
  readonly observations: readonly InstalledHarnessInventoryObservation[];
  readonly outcome: InventoryBatchOutcome;
  readonly saturatedLookups: number;
  readonly startedAt: number;
  readonly startedLookups: number;
};

export const recordBatch = (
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
