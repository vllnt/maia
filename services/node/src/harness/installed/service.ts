import { Context, Data, Effect, Layer, Option } from "effect";

import {
  installedHarnessCatalog,
  type InstalledHarnessCatalogEntry,
  type InstalledHarnessId,
} from "./catalog.js";
import {
  installedHarnessDetectionPolicy,
  installedHarnessProbeEnvironment,
  isInstalledHarnessDetectionPlatformSupported,
} from "./policy.js";
import {
  type HarnessExecutableResolution,
  type ResolvedHarnessExecutable,
  resolveHarnessExecutable,
} from "./resolver.js";

export type HarnessProbeRequest = {
  readonly arguments_: readonly string[];
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly executable: ResolvedHarnessExecutable;
  readonly harnessId: InstalledHarnessId;
  readonly limits: {
    readonly maximumOutputBytes: number;
    readonly maximumProcessCount: number;
    readonly maximumWallTimeMilliseconds: number;
  };
  readonly shell: false;
  readonly standardInput: "ignore";
  readonly workingDirectory: "/";
};

export type HarnessProbeCompleted = {
  readonly exitCode?: number;
  readonly outputTruncated: boolean;
  readonly signal?: string;
  readonly standardError: Uint8Array;
  readonly standardOutput: Uint8Array;
  readonly state: "completed";
};

export type HarnessProbeOutcome =
  | HarnessProbeCompleted
  | {
      readonly reason: "process_authority_unavailable";
      readonly state: "unsupported";
    };

export class HarnessProbeRunnerError extends Data.TaggedError(
  "HarnessProbeRunnerError",
)<{
  readonly reason: "launch_failed" | "transport_failed";
}> {}

export type HarnessVersionProbeRunnerService = {
  readonly run: (
    request: HarnessProbeRequest,
  ) => Effect.Effect<HarnessProbeOutcome, HarnessProbeRunnerError>;
};

export class HarnessVersionProbeRunner extends Context.Service<
  HarnessVersionProbeRunner,
  HarnessVersionProbeRunnerService
>()("@maiaos/node/harness/installed/HarnessVersionProbeRunner") {
  static readonly unsupportedLayer = Layer.succeed(
    HarnessVersionProbeRunner,
    HarnessVersionProbeRunner.of({
      run: () =>
        Effect.succeed({
          reason: "process_authority_unavailable",
          state: "unsupported",
        }),
    }),
  );
}

type HarnessDetectionCommon = {
  readonly authorized: false;
  readonly displayName: string;
  readonly harnessId: InstalledHarnessId;
  readonly selected: false;
};

export type InstalledHarnessDetectionResult = HarnessDetectionCommon &
  (
    | {
        readonly available: false;
        readonly detected: boolean;
        readonly executableName?: string;
        readonly reason:
          | "output_invalid"
          | "output_truncated"
          | "path_invalid"
          | "path_unsafe"
          | "permission_denied"
          | "probe_failed"
          | "probe_timed_out";
        readonly status: "error";
      }
    | {
        readonly available: false;
        readonly detected: false;
        readonly reason: "executable_not_found";
        readonly status: "unavailable";
      }
    | {
        readonly available: false;
        readonly detected: false;
        readonly reason: "platform_unsupported";
        readonly status: "unsupported";
      }
    | {
        readonly available: false;
        readonly detected: true;
        readonly executableName: string;
        readonly reason: "process_authority_unavailable";
        readonly status: "detected";
      }
    | {
        readonly available: true;
        readonly detected: true;
        readonly executableName: string;
        readonly status: "available";
        readonly version: string;
      }
  );

export class HarnessDetectionBatchError extends Data.TaggedError(
  "HarnessDetectionBatchError",
)<{
  readonly reason: "total_deadline";
}> {}

export type InstalledHarnessDetectionInput = {
  readonly pathValue?: string;
  readonly platform?: NodeJS.Platform;
};

export type InstalledHarnessDetectorService = {
  readonly detect: (
    input?: InstalledHarnessDetectionInput,
  ) => Effect.Effect<
    readonly InstalledHarnessDetectionResult[],
    HarnessDetectionBatchError
  >;
};

const commonResult = (
  entry: InstalledHarnessCatalogEntry,
): HarnessDetectionCommon => ({
  authorized: false,
  displayName: entry.displayName,
  harnessId: entry.id,
  selected: false,
});

const recordResult = (
  result: InstalledHarnessDetectionResult,
): Effect.Effect<InstalledHarnessDetectionResult> =>
  Effect.logInfo(
    "maia.node.installed_harness_detection_result",
    new Map<string, unknown>([
      ["harnessId", result.harnessId],
      ["status", result.status],
      ...(result.status === "available"
        ? []
        : ([["reason", result.reason]] as const)),
    ]),
  ).pipe(Effect.as(result));

const resolutionResult = (
  entry: InstalledHarnessCatalogEntry,
  resolution: Exclude<
    HarnessExecutableResolution,
    { readonly state: "resolved" }
  >,
): InstalledHarnessDetectionResult => {
  const common = commonResult(entry);
  if (resolution.state === "not_found") {
    return {
      ...common,
      available: false,
      detected: false,
      reason: "executable_not_found",
      status: "unavailable",
    };
  }
  return {
    ...common,
    available: false,
    detected: resolution.reason !== "path_invalid",
    ...("executableName" in resolution
      ? { executableName: resolution.executableName }
      : {}),
    reason: resolution.reason,
    status: "error",
  };
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const versionPattern = /\bv?\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?\b/u;

type ParsedVersion =
  | {
      readonly reason: "output_invalid" | "output_truncated";
      readonly state: "invalid";
    }
  | { readonly state: "valid"; readonly version: string };

const decodeProbeOutput = (
  outcome: HarnessProbeCompleted,
): ParsedVersion | string => {
  try {
    return `${utf8Decoder.decode(outcome.standardOutput)}\n${utf8Decoder.decode(
      outcome.standardError,
    )}`;
  } catch {
    return { reason: "output_invalid", state: "invalid" };
  }
};

const parseVersion = (outcome: HarnessProbeCompleted): ParsedVersion => {
  const totalBytes =
    outcome.standardOutput.byteLength + outcome.standardError.byteLength;
  if (
    outcome.outputTruncated ||
    totalBytes > installedHarnessDetectionPolicy.maximumProbeOutputBytes
  ) {
    return { reason: "output_truncated", state: "invalid" };
  }
  const output = decodeProbeOutput(outcome);
  if (typeof output !== "string") return output;
  if (/[^\t\n\r\u0020-\u007E]/u.test(output)) {
    return { reason: "output_invalid", state: "invalid" };
  }
  const match = versionPattern.exec(output)?.[0];
  if (
    match === undefined ||
    Buffer.byteLength(match, "utf8") >
      installedHarnessDetectionPolicy.maximumVersionBytes
  ) {
    return { reason: "output_invalid", state: "invalid" };
  }
  return {
    state: "valid",
    version: match.startsWith("v") ? match.slice(1) : match,
  };
};

const parsedVersionResult = (
  common: HarnessDetectionCommon,
  executableName: string,
  parsed: ParsedVersion,
): InstalledHarnessDetectionResult =>
  parsed.state === "valid"
    ? {
        ...common,
        available: true,
        detected: true,
        executableName,
        status: "available",
        version: parsed.version,
      }
    : {
        ...common,
        available: false,
        detected: true,
        executableName,
        reason: parsed.reason,
        status: "error",
      };

const completedResult = (
  entry: InstalledHarnessCatalogEntry,
  executable: ResolvedHarnessExecutable,
  outcome: HarnessProbeCompleted,
): InstalledHarnessDetectionResult => {
  const common = commonResult(entry);
  if (outcome.exitCode !== 0 || outcome.signal !== undefined) {
    return {
      ...common,
      available: false,
      detected: true,
      executableName: executable.executableName,
      reason: "probe_failed",
      status: "error",
    };
  }
  return parsedVersionResult(
    common,
    executable.executableName,
    parseVersion(outcome),
  );
};

type ProbeExecutableInput = {
  readonly controlledPath: string;
  readonly entry: InstalledHarnessCatalogEntry;
  readonly executable: ResolvedHarnessExecutable;
  readonly runner: HarnessVersionProbeRunnerService;
};

const probeRequest = (input: ProbeExecutableInput): HarnessProbeRequest => ({
  arguments_: input.entry.versionArguments,
  environment: installedHarnessProbeEnvironment(
    input.controlledPath,
    input.entry.id,
  ),
  executable: input.executable,
  harnessId: input.entry.id,
  limits: {
    maximumOutputBytes: installedHarnessDetectionPolicy.maximumProbeOutputBytes,
    maximumProcessCount:
      installedHarnessDetectionPolicy.maximumProbeProcessCount,
    maximumWallTimeMilliseconds:
      installedHarnessDetectionPolicy.perProbeDeadlineMilliseconds,
  },
  shell: false,
  standardInput: "ignore",
  workingDirectory: "/",
});

const failedProbeResult = (
  input: ProbeExecutableInput,
  reason: "probe_failed" | "probe_timed_out",
): InstalledHarnessDetectionResult => ({
  ...commonResult(input.entry),
  available: false,
  detected: true,
  executableName: input.executable.executableName,
  reason,
  status: "error",
});

const successfulProbeResult = (
  input: ProbeExecutableInput,
  outcome: HarnessProbeOutcome,
): InstalledHarnessDetectionResult =>
  outcome.state === "completed"
    ? completedResult(input.entry, input.executable, outcome)
    : {
        ...commonResult(input.entry),
        available: false,
        detected: true,
        executableName: input.executable.executableName,
        reason: outcome.reason,
        status: "detected",
      };

const probeExecutable = Effect.fn("InstalledHarnessDetector.probeExecutable")(
  function* (input: ProbeExecutableInput) {
    const outcome = yield* input.runner
      .run(probeRequest(input))
      .pipe(
        Effect.timeoutOption(installedHarnessDetectionPolicy.perProbeDeadline),
        Effect.result,
      );
    if (outcome._tag === "Failure") {
      return failedProbeResult(input, "probe_failed");
    }
    if (Option.isNone(outcome.success)) {
      return failedProbeResult(input, "probe_timed_out");
    }
    return successfulProbeResult(input, outcome.success.value);
  },
);

const detectOne = Effect.fn("InstalledHarnessDetector.detectOne")(function* (
  runner: HarnessVersionProbeRunnerService,
  entry: InstalledHarnessCatalogEntry,
  pathValue: string,
) {
  const resolution = yield* resolveHarnessExecutable(entry, pathValue);
  const result =
    resolution.state === "resolved"
      ? yield* probeExecutable({
          controlledPath: pathValue,
          entry,
          executable: resolution.executable,
          runner,
        })
      : resolutionResult(entry, resolution);
  return yield* recordResult(result);
});

const platformUnsupportedResults = (
  platform: NodeJS.Platform,
): Effect.Effect<readonly InstalledHarnessDetectionResult[]> =>
  Effect.all(
    installedHarnessCatalog.map((entry) =>
      recordResult({
        ...commonResult(entry),
        available: false,
        detected: false,
        reason: "platform_unsupported",
        status: "unsupported",
      }).pipe(
        Effect.annotateLogs({ platform }),
        Effect.withSpan("maia.node.installed_harness.detect_one", {
          attributes: { harnessId: entry.id },
        }),
      ),
    ),
  );

const detectSupportedPlatform = Effect.fn(
  "InstalledHarnessDetector.detectSupportedPlatform",
)(function* (
  runner: HarnessVersionProbeRunnerService,
  pathValue: string,
): Effect.fn.Return<
  readonly InstalledHarnessDetectionResult[],
  HarnessDetectionBatchError
> {
  const batch = Effect.forEach(
    installedHarnessCatalog,
    (entry) =>
      detectOne(runner, entry, pathValue).pipe(
        Effect.withSpan("maia.node.installed_harness.detect_one", {
          attributes: { harnessId: entry.id },
        }),
      ),
    { concurrency: installedHarnessDetectionPolicy.maximumConcurrentProbes },
  );
  const outcome = yield* batch.pipe(
    Effect.timeoutOption(installedHarnessDetectionPolicy.totalDeadline),
  );
  return Option.isSome(outcome)
    ? outcome.value
    : yield* new HarnessDetectionBatchError({ reason: "total_deadline" });
});

const makeDetect = (
  runner: HarnessVersionProbeRunnerService,
): InstalledHarnessDetectorService["detect"] =>
  Effect.fn("InstalledHarnessDetector.detect")(function* (
    input: InstalledHarnessDetectionInput = {},
  ) {
    const platform = input.platform ?? process.platform;
    if (!isInstalledHarnessDetectionPlatformSupported(platform)) {
      return yield* platformUnsupportedResults(platform);
    }
    const pathValue = input.pathValue ?? process.env.PATH ?? "";
    return yield* detectSupportedPlatform(runner, pathValue);
  });

const makeInstalledHarnessDetector = Effect.gen(function* () {
  const runner = yield* HarnessVersionProbeRunner;
  return InstalledHarnessDetector.of({ detect: makeDetect(runner) });
});

export class InstalledHarnessDetector extends Context.Service<
  InstalledHarnessDetector,
  InstalledHarnessDetectorService
>()("@maiaos/node/harness/installed/InstalledHarnessDetector") {
  static readonly layerNoDeps = Layer.effect(
    InstalledHarnessDetector,
    makeInstalledHarnessDetector,
  );

  static readonly layer = InstalledHarnessDetector.layerNoDeps.pipe(
    Layer.provide(HarnessVersionProbeRunner.unsupportedLayer),
  );
}
