import { watch } from "node:fs";
import { access, realpath, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { Effect, Metric } from "effect";

import {
  combineTelemetryWriters,
  logRecordsOnly,
  makeRotatingFileTelemetryRuntime,
  makeTelemetryLayer,
  stderrTelemetryWriter,
} from "../telemetry/index.js";

import type { NodeRuntimeErrorCode } from "./errors/index.js";

export type LifecycleMetricState =
  "draining" | "draining.forced" | "failed" | "ready" | "starting" | "stopped";

const STARTUP_PHASES = [
  "profile_paths",
  "profile_lock",
  "database_runtime",
  "observability",
  "database",
  "local_credential",
  "local_server",
  "readiness_publish",
] as const;

export type StartupPhase = (typeof STARTUP_PHASES)[number];

type RejectedRequestReason = "connection_limit" | NodeRuntimeErrorCode;

const REJECTED_REQUEST_REASONS = [
  "already_running",
  "authentication_failed",
  "connection_limit",
  "deadline_exceeded",
  "frame_invalid",
  "frame_too_large",
  "internal_error",
  "outcome_unknown",
  "path_invalid",
  "resource_cleanup_failed",
  "saturated",
  "transport_failed",
] satisfies readonly RejectedRequestReason[];

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const waitForBarrierRelease = async (path: string): Promise<void> => {
  // Windows runners can expose TEMP through an 8.3 short path. libuv's file
  // watcher requires the canonical directory when it reports long filenames.
  const watchedDirectory = await realpath(dirname(path));
  return new Promise((resolve, reject) => {
    const watcher = watch(watchedDirectory);
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      watcher.close();
      if (error === undefined) resolve();
      else reject(error);
    };
    const inspect = (): void => {
      void access(path)
        .then(() => {
          finish();
        })
        .catch((error: unknown) => {
          if (!isMissing(error)) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        });
    };
    watcher.on("change", inspect);
    watcher.on("error", finish);
    inspect();
  });
};

const makeTestPhysicalWriteBarrier = (path: string) => {
  if (
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_TELEMETRY_WRITE_BARRIER !== "1"
  ) {
    return;
  }
  let entered = false;
  return async (): Promise<void> => {
    if (entered) return;
    entered = true;
    await writeFile(`${path}.physical-write.barrier`, "blocked\n", {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await waitForBarrierRelease(`${path}.physical-write.release`);
  };
};

const makeLifecycleTransitions = () =>
  Metric.frequency("maia_node_lifecycle_transitions_total", {
    description: "Observed Maia node lifecycle transitions.",
  });

const makeStarts = () =>
  Metric.counter("maia_node_starts_total", {
    description: "Maia node startup attempts.",
    incremental: true,
  });

const makeRuntimeStartupDuration = () =>
  Metric.histogram("maia_node_runtime_startup_duration_ms", {
    boundaries: [10, 25, 50, 75, 100, 125, 150, 175, 200, 250, 500, 1000],
    description:
      "Runtime input resolution through authenticated local readiness.",
  });

const makeStartupPhaseDuration = (phase: StartupPhase) =>
  Metric.withAttributes(
    Metric.histogram("maia_node_startup_phase_duration_ms", {
      boundaries: [1, 2, 5, 10, 25, 50, 75, 100, 150, 200, 250, 500],
      description: "Maia node startup duration by bounded phase.",
    }),
    { phase },
  );

const makeRejectedRequests = () =>
  Metric.frequency("maia_node_rejected_requests_total", {
    description: "Rejected local IPC requests by bounded reason code.",
    preregisteredWords: REJECTED_REQUEST_REASONS,
  });

const RESPONSE_TRANSPORT_LOSS_REASONS = [
  "deadline_exceeded",
  "transport_failed",
] as const;

export type ResponseTransportLossReason =
  (typeof RESPONSE_TRANSPORT_LOSS_REASONS)[number];

const makeResponseTransportLosses = () =>
  Metric.frequency("maia_node_response_transport_losses_total", {
    description:
      "Local IPC response-write transport losses after request handling.",
    preregisteredWords: RESPONSE_TRANSPORT_LOSS_REASONS,
  });

export const responseTransportLossReason = (
  code: NodeRuntimeErrorCode,
): ResponseTransportLossReason =>
  code === "deadline_exceeded" ? "deadline_exceeded" : "transport_failed";

export const recordTransition = Effect.fn("NodeObservability.transition")(
  function* (from: LifecycleMetricState, to: LifecycleMetricState) {
    yield* Metric.update(makeLifecycleTransitions(), `${from}->${to}`);
    yield* Effect.logDebug(
      "maia.node.lifecycle_transition",
      new Map<string, unknown>([
        ["from", from],
        ["to", to],
      ]),
    );
  },
);

export const recordStart = Effect.suspend(() => Metric.update(makeStarts(), 1));

export const recordRuntimeStartupDuration = (milliseconds: number) =>
  Metric.update(makeRuntimeStartupDuration(), milliseconds);

type StartupPhaseDuration = {
  readonly milliseconds: number;
  readonly phase: StartupPhase;
};

const collectStartupPhaseDurations = (
  durations: ReadonlyMap<StartupPhase, number>,
): readonly StartupPhaseDuration[] =>
  STARTUP_PHASES.flatMap((phase) => {
    const milliseconds = durations.get(phase);
    return milliseconds === undefined ? [] : [{ milliseconds, phase }];
  });

const startupPhaseLogDetails = (
  phaseDurations: readonly StartupPhaseDuration[],
  totalMilliseconds: number,
) =>
  new Map<string, unknown>([
    ["outcome", "ready"],
    [
      "phaseDurationsMs",
      phaseDurations.map(
        ({ milliseconds, phase }) =>
          new Map<string, unknown>([
            ["milliseconds", milliseconds],
            ["phase", phase],
          ]),
      ),
    ],
    ["totalMilliseconds", totalMilliseconds],
  ]);

export const recordStartupPhaseDurations = Effect.fn(
  "NodeObservability.startupPhases",
)(function* (
  durations: ReadonlyMap<StartupPhase, number>,
  totalMilliseconds: number,
) {
  const phaseDurations = collectStartupPhaseDurations(durations);
  yield* Effect.forEach(
    phaseDurations,
    ({ milliseconds, phase }) =>
      Metric.update(makeStartupPhaseDuration(phase), milliseconds),
    { discard: true },
  );
  yield* Effect.logInfo(
    "maia.node.startup_phases",
    startupPhaseLogDetails(phaseDurations, totalMilliseconds),
  );
});

export const recordRejectedRequest = (reason: RejectedRequestReason) =>
  Metric.update(makeRejectedRequests(), reason);

export const recordResponseTransportLoss = Effect.fn(
  "NodeObservability.responseTransportLoss",
)(function* (code: NodeRuntimeErrorCode) {
  const reason = responseTransportLossReason(code);
  yield* Metric.update(makeResponseTransportLosses(), reason);
  yield* Effect.logWarning(
    "maia.node.ipc_response_transport_failed",
    new Map<string, unknown>([["code", reason]]),
  );
});

export const makeNodeObservability = Effect.fn("NodeObservability.make")(
  function* (path: string) {
    const beforePhysicalWrite = makeTestPhysicalWriteBarrier(path);
    const file = yield* makeRotatingFileTelemetryRuntime(path, {
      ...(beforePhysicalWrite === undefined ? {} : { beforePhysicalWrite }),
    });
    // Under a service manager stderr lands in the journal and syslog, so it
    // carries log records; the file keeps every record.
    const stderrLogs = logRecordsOnly(stderrTelemetryWriter);
    return {
      drain: file.drain,
      layer: makeTelemetryLayer({
        component: "node",
        finalWrite: combineTelemetryWriters([stderrLogs, file.writeFinal]),
        sinkTimeout: "100 millis",
        write: combineTelemetryWriters([stderrLogs, file.write]),
      }),
    };
  },
);
