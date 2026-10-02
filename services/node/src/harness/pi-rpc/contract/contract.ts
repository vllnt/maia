import {
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";

import { type Effect, Schema, type Stream } from "effect";

export const PI_RPC_NODE_VERSION = "24.19.0";
export const PI_RPC_SESSION_PACKAGE_VERSION = "0.87.1";

export const piRpcLimits = {
  exitDrainDeadline: "1 second",
  maximumInputRecordBytes: 64 * 1024,
  maximumMessageEndRecords: 16,
  maximumOutputRecordBytes: 1024 * 1024,
  maximumOutputRecordsPerChunk: 4096,
  maximumOutstandingRequests: 8,
  maximumPendingInputBytes: 128 * 1024,
  maximumPendingInputRecords: 8,
  maximumPromptBytes: 48 * 1024,
  maximumRequestIdBytes: 128,
  maximumStderrBytes: 64 * 1024,
  maximumStdoutBytes: 16 * 1024 * 1024,
  requestDeadline: "10 seconds",
} as const;

const piRpcFailureReasonSchema = Schema.Literals([
  "command_rejected",
  "cleanup_unknown",
  "input_limit_exceeded",
  "invalid_request",
  "lifecycle_invalid",
  "output_limit_exceeded",
  "prompt_acceptance_unknown",
  "protocol_invalid",
  "request_outcome_unknown",
  "runtime_exited",
  "saturated",
  "transport_failed",
]);

export type PiRpcFailureReason = typeof piRpcFailureReasonSchema.Type;

const defineTaggedFailure = Schema.TaggedError;

export class PiRpcFailure extends defineTaggedFailure<PiRpcFailure>(
  "@maiaos/node/pi-rpc-failure",
)("PiRpcFailure", {
  message: Schema.String,
  reason: piRpcFailureReasonSchema,
}) {}

export const piRpcFailureSchema = PiRpcFailure;

export const piRpcFailure = (
  reason: PiRpcFailureReason,
  message: string,
): PiRpcFailure => new PiRpcFailure({ message, reason });

export type PiRpcArtifactIdentity = {
  readonly entryPath: string;
  readonly entrySha256: string;
  readonly interpreterPath: string;
  readonly interpreterSha256: string;
  readonly interpreterVersion: string;
  readonly packageClosureSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
};

export type PiRpcActivationRequest =
  | {
      readonly kind: "fresh";
      readonly sessionFile?: string;
      readonly sessionId: string;
    }
  | {
      readonly kind: "resume";
      readonly sessionFile: string;
      readonly sessionId: string;
    };

export type PiRpcLaunchInput = {
  readonly activation: PiRpcActivationRequest;
  readonly artifact: PiRpcArtifactIdentity;
  readonly nodePrivateRoot: string;
  readonly workingDirectory: string;
};

export type PiRpcLaunchPlan = {
  readonly activation: PiRpcActivationRequest;
  readonly agentDirectory: string;
  readonly arguments_: readonly string[];
  readonly artifact: PiRpcArtifactIdentity;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly executable: string;
  readonly homeDirectory: string;
  readonly sessionDirectory: string;
  readonly temporaryDirectory: string;
  readonly workingDirectory: string;
};

const sessionIdPattern = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u;
const packageNamePattern = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u;
const packageVersionPattern =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

const invalidLaunch = (message: string): never => {
  throw piRpcFailure("invalid_request", message);
};

const requireBoundedText = (
  value: string,
  label: string,
  maximumBytes: number,
): string => {
  if (
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") > maximumBytes
  ) {
    return invalidLaunch(`The Pi RPC ${label} is invalid.`);
  }
  return value;
};

const requireAbsoluteNormalizedPath = (
  value: string,
  label: string,
): string => {
  requireBoundedText(value, label, 4096);
  if (
    !isAbsolute(value) ||
    normalize(value) !== value ||
    resolve(value) !== value
  ) {
    return invalidLaunch(
      `The Pi RPC ${label} must be an absolute normalized path.`,
    );
  }
  return value;
};

const requireDigest = (value: string, label: string): string => {
  if (!sha256Pattern.test(value)) {
    return invalidLaunch(`The Pi RPC ${label} must be a lowercase SHA-256.`);
  }
  return value;
};

const requireSessionId = (value: string): string => {
  requireBoundedText(value, "session id", 128);
  if (!sessionIdPattern.test(value)) {
    return invalidLaunch("The Pi RPC session id is invalid.");
  }
  return value;
};

const isInside = (parent: string, child: string): boolean => {
  const childRelative = relative(parent, child);
  return (
    childRelative.length > 0 &&
    childRelative !== ".." &&
    !childRelative.startsWith(`..${sep}`) &&
    !isAbsolute(childRelative)
  );
};

const validateArtifact = (
  artifact: PiRpcArtifactIdentity,
): PiRpcArtifactIdentity => {
  if (artifact.interpreterVersion !== PI_RPC_NODE_VERSION) {
    return invalidLaunch(
      `Pi RPC requires the exact Node ${PI_RPC_NODE_VERSION} interpreter.`,
    );
  }
  requireAbsoluteNormalizedPath(artifact.interpreterPath, "interpreter path");
  requireAbsoluteNormalizedPath(artifact.entryPath, "entry path");
  requireDigest(artifact.interpreterSha256, "interpreter digest");
  requireDigest(artifact.entrySha256, "entry digest");
  requireDigest(artifact.packageClosureSha256, "package-closure digest");
  requireBoundedText(artifact.packageName, "package name", 214);
  requireBoundedText(artifact.packageVersion, "package version", 128);
  if (!packageNamePattern.test(artifact.packageName)) {
    return invalidLaunch("The Pi RPC package name is invalid.");
  }
  if (!packageVersionPattern.test(artifact.packageVersion)) {
    return invalidLaunch("The Pi RPC package version is invalid.");
  }
  return Object.freeze({ ...artifact });
};

type PiRpcRuntimePaths = Pick<
  PiRpcLaunchPlan,
  "agentDirectory" | "homeDirectory" | "sessionDirectory" | "temporaryDirectory"
>;

const makeRuntimePaths = (
  nodePrivateRoot: string,
  sessionId: string,
): PiRpcRuntimePaths => {
  const runtimeRoot = join(nodePrivateRoot, "harness", "pi-rpc", sessionId);
  return {
    agentDirectory: join(runtimeRoot, "agent"),
    homeDirectory: join(runtimeRoot, "home"),
    sessionDirectory: join(runtimeRoot, "sessions"),
    temporaryDirectory: join(runtimeRoot, "tmp"),
  };
};

const validateActivation = (
  activation: PiRpcActivationRequest,
  paths: PiRpcRuntimePaths,
  sessionId: string,
): PiRpcActivationRequest => {
  if (activation.kind === "fresh" && activation.sessionFile === undefined) {
    return { kind: "fresh", sessionId };
  }
  if (activation.sessionFile === undefined) {
    return invalidLaunch("The Pi RPC session file is missing.");
  }
  const sessionFile = requireAbsoluteNormalizedPath(
    activation.sessionFile,
    activation.kind === "fresh"
      ? "prepared fresh session file"
      : "resume session file",
  );
  if (
    dirname(sessionFile) !== paths.sessionDirectory ||
    !isInside(paths.sessionDirectory, sessionFile) ||
    !sessionFile.endsWith(".jsonl")
  ) {
    invalidLaunch(
      "The Pi RPC resume file must be an exact file in its node-private session directory.",
    );
  }
  return { kind: activation.kind, sessionFile, sessionId };
};

const buildArguments = (
  artifact: PiRpcArtifactIdentity,
  activation: PiRpcActivationRequest,
  sessionDirectory: string,
): readonly string[] => {
  let sessionArguments: readonly string[];
  if (activation.kind === "fresh" && activation.sessionFile === undefined) {
    sessionArguments = ["--session-id", activation.sessionId];
  } else if (activation.sessionFile === undefined) {
    return invalidLaunch("The Pi RPC session file is missing.");
  } else {
    sessionArguments = ["--session", activation.sessionFile];
  }
  return Object.freeze([
    artifact.entryPath,
    "--mode",
    "rpc",
    "--session-dir",
    sessionDirectory,
    ...sessionArguments,
    "--no-tools",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--offline",
  ]);
};

const buildEnvironment = (
  paths: PiRpcRuntimePaths,
): Readonly<NodeJS.ProcessEnv> =>
  Object.freeze({
    ["HOME"]: paths.homeDirectory,
    ["LANG"]: "C",
    ["LC_ALL"]: "C",
    ["NO_COLOR"]: "1",
    // Pi 0.86.1 and later enable Node's compile cache, which would write V8
    // code caches into the node-private temporary directory.
    ["NODE_DISABLE_COMPILE_CACHE"]: "1",
    ["PI_CODING_AGENT_DIR"]: paths.agentDirectory,
    ["PI_CODING_AGENT_SESSION_DIR"]: paths.sessionDirectory,
    ["PI_OFFLINE"]: "1",
    ["PI_TELEMETRY"]: "0",
    ["TMPDIR"]: paths.temporaryDirectory,
  });

const prepareLaunchPaths = (input: PiRpcLaunchInput) => {
  const nodePrivateRoot = requireAbsoluteNormalizedPath(
    input.nodePrivateRoot,
    "node-private root",
  );
  if (dirname(nodePrivateRoot) === nodePrivateRoot) {
    invalidLaunch("The Pi RPC node-private root cannot be a filesystem root.");
  }
  const workingDirectory = requireAbsoluteNormalizedPath(
    input.workingDirectory,
    "working directory",
  );
  const sessionId = requireSessionId(input.activation.sessionId);
  const paths = makeRuntimePaths(nodePrivateRoot, sessionId);
  return {
    activation: validateActivation(input.activation, paths, sessionId),
    paths,
    workingDirectory,
  };
};

/**
 * Builds the fixed conversation-tier Pi invocation. Filesystem identity
 * verification, launch permission, directory creation, and process start
 * remain later composition work.
 */
export const buildPiRpcLaunchPlan = (
  input: PiRpcLaunchInput,
): PiRpcLaunchPlan => {
  const artifact = validateArtifact(input.artifact);
  const { activation, paths, workingDirectory } = prepareLaunchPaths(input);
  if (
    activation.sessionFile !== undefined &&
    artifact.packageVersion !== PI_RPC_SESSION_PACKAGE_VERSION
  ) {
    invalidLaunch(
      `Pi RPC persistent sessions require the exact ${PI_RPC_SESSION_PACKAGE_VERSION} package format.`,
    );
  }
  return Object.freeze({
    activation,
    ...paths,
    arguments_: buildArguments(artifact, activation, paths.sessionDirectory),
    artifact,
    environment: buildEnvironment(paths),
    executable: artifact.interpreterPath,
    workingDirectory,
  });
};

export type PiRpcProcessExit = {
  readonly code: null | number;
  readonly signal: null | string;
};

export type PiRpcProcess = {
  readonly exit: Effect.Effect<PiRpcProcessExit, PiRpcFailure>;
  readonly shutdown: Effect.Effect<void, PiRpcFailure>;
  readonly standardError: Stream.Stream<Uint8Array, PiRpcFailure>;
  readonly standardInput: {
    readonly write: (bytes: Uint8Array) => Effect.Effect<void, PiRpcFailure>;
  };
  readonly standardOutput: Stream.Stream<Uint8Array, PiRpcFailure>;
};
