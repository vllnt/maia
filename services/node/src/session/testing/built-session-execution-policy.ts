export const BUILT_SESSION_STRONG_PROVIDER_NAME =
  "linux-delegated-cgroup-v2" as const;

export const BUILT_SESSION_FAKE_PROVIDER_NAME = "fake-test-boundary" as const;

export const BUILT_SESSION_FAKE_PROVIDER_VERSION = "test-v1" as const;

export const BUILT_SESSION_AUTHORITY_PROVIDER_NAME =
  "built-session-test-authority" as const;

export const BUILT_SESSION_AUTHORITY_PROVIDER_VERSION = "test-v1" as const;

export const BUILT_SESSION_PROVIDER_VERSION_UNAVAILABLE =
  "unavailable" as const;

export type BuiltSessionOwnerKind = "built-session-cli" | "built-session-node";

export type BuiltSessionPhase =
  | "admission"
  | "census"
  | "cleanup_census"
  | "empty_proof"
  | "helper_open"
  | "observer"
  | "prepare"
  | "reclaim"
  | "register"
  | "session_empty"
  | "start"
  | "stdin"
  | "stream_close"
  | "terminate"
  | "wait";

export const builtSessionExecutionLimits = Object.freeze({
  admissionPermits: 8,
  cleanupReserveMilliseconds: 600,
  maxArgumentBytes: 16 * 1024,
  maxArgumentCount: 32,
  maxCleanupReserveMilliseconds: 600,
  maxEnvironmentBytes: 16 * 1024,
  maxEnvironmentCount: 64,
  maxEventWaiters: 32,
  maximumTotalMilliseconds: 2100,
  maxMaximumTotalMilliseconds: 10_000,
  maxOutputBytes: 64 * 1024,
  maxProgramBytes: 4096,
  maxRetainedBoundaryIds: 256,
  maxRetainedInvocations: 256,
  maxRetainedSessions: 64,
  maxStdinBytes: 16 * 1024,
  nodeStartupCleanupReserveMilliseconds: 400,
  nodeStartupTotalMilliseconds: 2000,
  phaseMaximums: Object.freeze({
    admission: 200,
    census: 200,
    ["cleanup_census"]: 200,
    ["empty_proof"]: 200,
    ["helper_open"]: 200,
    observer: 200,
    prepare: 200,
    reclaim: 200,
    register: 200,
    ["session_empty"]: 200,
    start: 200,
    stdin: 200,
    ["stream_close"]: 200,
    terminate: 200,
    wait: 1500,
  }),
  version: "built-session-execution-limits/v3",
} as const);

export const hasBuiltSessionWaiterCapacity = (
  currentWaiters: number,
): boolean =>
  Number.isSafeInteger(currentWaiters) &&
  currentWaiters >= 0 &&
  currentWaiters < builtSessionExecutionLimits.maxEventWaiters;

export type BuiltSessionStrongProviderStatus = {
  readonly available: false;
  readonly message: string;
  readonly name: typeof BUILT_SESSION_STRONG_PROVIDER_NAME;
  readonly platform: NodeJS.Platform;
  readonly reason: "platform_unsupported";
};

const unsupportedMessage = (platform: NodeJS.Platform): string => {
  if (platform === "darwin") {
    return "macOS has no exact empty-proof kernel boundary for built-session execution.";
  }
  if (platform === "linux") {
    return "The Linux delegated cgroup/namespace provider is not implemented in this slice.";
  }
  return "Built-session execution is unsupported on this platform.";
};

export const inspectBuiltSessionStrongProvider =
  (): BuiltSessionStrongProviderStatus => ({
    available: false,
    message: unsupportedMessage(process.platform),
    name: BUILT_SESSION_STRONG_PROVIDER_NAME,
    platform: process.platform,
    reason: "platform_unsupported",
  });

export type BuiltSessionRequestLimitInput = {
  readonly cliArguments: readonly string[];
  readonly environment: Record<string, string | undefined>;
  readonly maxOutputBytes: number;
  readonly program: string;
  readonly stdin?: string;
};

const invalidRequest = (message: string) => ({
  message,
  reason: "spawn" as const,
});

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

const isSafePositiveInteger = (value: number): boolean =>
  Number.isFinite(value) &&
  Number.isInteger(value) &&
  Number.isSafeInteger(value) &&
  value > 0;

const rejectOutputLimit = (maxOutputBytes: number) =>
  !isSafePositiveInteger(maxOutputBytes) ||
  maxOutputBytes > builtSessionExecutionLimits.maxOutputBytes
    ? invalidRequest(
        "maxOutputBytes must be a finite positive safe integer within the configured maximum.",
      )
    : undefined;

const rejectProgramLimit = (program: string) =>
  utf8Bytes(program) > builtSessionExecutionLimits.maxProgramBytes
    ? invalidRequest("The program path exceeds the configured byte maximum.")
    : undefined;

const rejectArgumentLimits = (cliArguments: readonly string[]) => {
  if (cliArguments.length > builtSessionExecutionLimits.maxArgumentCount) {
    return invalidRequest(
      "The argument list exceeds the configured count maximum.",
    );
  }
  const argumentBytes = cliArguments.reduce(
    (total, argument) => total + utf8Bytes(argument),
    0,
  );
  return argumentBytes > builtSessionExecutionLimits.maxArgumentBytes
    ? invalidRequest("The argument list exceeds the configured byte maximum.")
    : undefined;
};

const rejectEnvironmentLimits = (
  environment: Record<string, string | undefined>,
) => {
  const environmentKeys = Object.keys(environment);
  if (
    environmentKeys.length > builtSessionExecutionLimits.maxEnvironmentCount
  ) {
    return invalidRequest(
      "The environment exceeds the configured entry-count maximum.",
    );
  }
  const environmentBytes = environmentKeys.reduce((total, key) => {
    const value = environment[key];
    return total + utf8Bytes(key) + utf8Bytes(value ?? "");
  }, 0);
  return environmentBytes > builtSessionExecutionLimits.maxEnvironmentBytes
    ? invalidRequest("The environment exceeds the configured byte maximum.")
    : undefined;
};

const rejectStdinLimit = (stdin: string | undefined) =>
  utf8Bytes(stdin ?? "") > builtSessionExecutionLimits.maxStdinBytes
    ? invalidRequest("stdin exceeds the configured byte maximum.")
    : undefined;

export const validateBuiltSessionRequestLimits = (
  input: BuiltSessionRequestLimitInput,
): undefined | { readonly message: string; readonly reason: "spawn" } =>
  rejectOutputLimit(input.maxOutputBytes) ??
  rejectProgramLimit(input.program) ??
  rejectArgumentLimits(input.cliArguments) ??
  rejectEnvironmentLimits(input.environment) ??
  rejectStdinLimit(input.stdin);
