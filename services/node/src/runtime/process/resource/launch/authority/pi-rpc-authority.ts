import { dirname, isAbsolute, resolve } from "node:path";

import { PI_RPC_SESSION_PACKAGE_VERSION } from "../../../../../harness/pi-rpc/contract/index.js";
import {
  normalizeProcessLaunch,
  type PiRpcLaunchAuthorization,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
} from "../../contract/index.js";

export const isPiRpcOwner = (
  owner: ProcessResourceLaunchRequest["owner"],
): owner is ProcessResourceLaunchRequest["owner"] & {
  readonly commandId: string;
  readonly kind: "pi-rpc-probe" | "pi-rpc-session";
  readonly sessionId: string;
} =>
  (owner.kind === "pi-rpc-probe" || owner.kind === "pi-rpc-session") &&
  owner.commandId !== undefined &&
  owner.sessionId !== undefined;

const compareText = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

const sameStringEntries = (
  left: Readonly<NodeJS.ProcessEnv>,
  right: Readonly<NodeJS.ProcessEnv>,
): boolean => {
  const leftEntries = Object.entries(left).sort(([a], [b]) =>
    compareText(a, b),
  );
  const rightEntries = Object.entries(right).sort(([a], [b]) =>
    compareText(a, b),
  );
  return (
    leftEntries.length === rightEntries.length &&
    leftEntries.every(
      ([key, value], index) =>
        rightEntries[index]?.[0] === key && rightEntries[index]?.[1] === value,
    )
  );
};

const sameOwner = (
  left: ProcessResourceLaunchRequest["owner"],
  right: ProcessResourceLaunchRequest["owner"],
): boolean =>
  left.kind === right.kind &&
  left.commandId === right.commandId &&
  left.sessionId === right.sessionId &&
  left.taskId === right.taskId &&
  left.terminalId === right.terminalId &&
  left.workspaceId === right.workspaceId;

const sameLaunchRequest = (
  left: ProcessResourceLaunchRequest,
  right: ProcessResourceLaunchRequest,
): boolean =>
  left.executable === right.executable &&
  left.workingDirectory === right.workingDirectory &&
  left.standardInput === right.standardInput &&
  left.arguments_.length === right.arguments_.length &&
  left.arguments_.every((value, index) => right.arguments_[index] === value) &&
  sameStringEntries(left.environment, right.environment) &&
  sameOwner(left.owner, right.owner) &&
  left.limits.maximumCpuTimeMilliseconds ===
    right.limits.maximumCpuTimeMilliseconds &&
  left.limits.maximumMemoryBytes === right.limits.maximumMemoryBytes &&
  left.limits.maximumProcessCount === right.limits.maximumProcessCount &&
  left.limits.maximumWallTimeMilliseconds ===
    right.limits.maximumWallTimeMilliseconds &&
  left.streamLimits.maximumDataChunkBytes ===
    right.streamLimits.maximumDataChunkBytes &&
  left.streamLimits.maximumPendingInputBytes ===
    right.streamLimits.maximumPendingInputBytes &&
  left.streamLimits.maximumPendingOutputBytes ===
    right.streamLimits.maximumPendingOutputBytes &&
  left.interactiveTerminal === undefined &&
  right.interactiveTerminal === undefined &&
  left.repositoryAuthority === undefined &&
  right.repositoryAuthority === undefined;

const piRpcRequiredArguments = (
  authorization: PiRpcLaunchAuthorization,
): readonly string[] => {
  const activation = authorization.nativeSession.activation;
  const sessionArguments: readonly string[] =
    activation.sessionFile === undefined
      ? ["--session-id", authorization.nativeSession.id]
      : ["--session", activation.sessionFile];
  return [
    authorization.artifact.entryPath,
    "--mode",
    "rpc",
    "--session-dir",
    authorization.nativeSession.directory,
    ...sessionArguments,
    "--no-tools",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--offline",
  ];
};

const sameArguments = (
  left: readonly string[],
  right: readonly string[],
): boolean =>
  left.length === right.length &&
  left.every((value, index) => right[index] === value);

const piRpcEnvironmentKeys = new Set([
  "HOME",
  "LANG",
  "LC_ALL",
  "NODE_DISABLE_COMPILE_CACHE",
  "NO_COLOR",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "PI_OFFLINE",
  "PI_TELEMETRY",
  "TMPDIR",
]);

const validPiRpcEnvironment = (
  request: ProcessResourceLaunchRequest,
  sessionDirectory: string,
): boolean => {
  const environment = request.environment;
  const keys = Object.keys(environment);
  return (
    keys.length === piRpcEnvironmentKeys.size &&
    keys.every((key) => piRpcEnvironmentKeys.has(key)) &&
    environment.LANG === "C" &&
    environment.LC_ALL === "C" &&
    environment.NODE_DISABLE_COMPILE_CACHE === "1" &&
    environment.NO_COLOR === "1" &&
    environment.PI_CODING_AGENT_SESSION_DIR === sessionDirectory &&
    environment.PI_OFFLINE === "1" &&
    environment.PI_TELEMETRY === "0" &&
    [
      environment.HOME,
      environment.PI_CODING_AGENT_DIR,
      environment.TMPDIR,
    ].every(
      (path) =>
        path !== undefined && isAbsolute(path) && resolve(path) === path,
    )
  );
};

const boundedAuthorizationText = (value: string): boolean =>
  value.length > 0 &&
  !value.includes("\0") &&
  Buffer.byteLength(value, "utf8") <= 128;

const validPiRpcArtifact = (
  artifact: PiRpcLaunchAuthorization["artifact"],
): boolean =>
  artifact.interpreterVersion === "24.24.0" &&
  isAbsolute(artifact.interpreterPath) &&
  resolve(artifact.interpreterPath) === artifact.interpreterPath &&
  isAbsolute(artifact.entryPath) &&
  resolve(artifact.entryPath) === artifact.entryPath &&
  [
    artifact.interpreterSha256,
    artifact.entrySha256,
    artifact.packageClosureSha256,
  ].every((digest) => /^[0-9a-f]{64}$/u.test(digest)) &&
  /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u.test(artifact.packageName) &&
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(
    artifact.packageVersion,
  );

const validPiRpcNativeSession = (
  nativeSession: PiRpcLaunchAuthorization["nativeSession"],
): boolean =>
  isAbsolute(nativeSession.directory) &&
  resolve(nativeSession.directory) === nativeSession.directory &&
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)$/u.test(nativeSession.id) &&
  (nativeSession.activation.sessionFile === undefined ||
    (isAbsolute(nativeSession.activation.sessionFile) &&
      resolve(nativeSession.activation.sessionFile) ===
        nativeSession.activation.sessionFile &&
      dirname(nativeSession.activation.sessionFile) ===
        nativeSession.directory));

const validPiRpcIdentity = (
  authorization: PiRpcLaunchAuthorization,
): boolean => {
  const {
    artifact,
    authorizationRevision,
    fenceId,
    nativeSession,
    permitId,
    policy,
  } = authorization;
  return (
    boundedAuthorizationText(authorizationRevision) &&
    boundedAuthorizationText(fenceId) &&
    boundedAuthorizationText(permitId) &&
    validPiRpcArtifact(artifact) &&
    validPiRpcNativeSession(nativeSession) &&
    boundedAuthorizationText(policy.adapterVersion) &&
    boundedAuthorizationText(policy.conversationPolicyRevision) &&
    boundedAuthorizationText(policy.vouchPolicyRevision)
  );
};

const validPiRpcAuthorization = (
  piRpc: PiRpcLaunchAuthorization,
  request: ProcessResourceLaunchRequest,
): boolean => {
  const normalized = normalizeProcessLaunch(piRpc.launchRequest);
  return (
    normalized.state === "valid" &&
    isPiRpcOwner(request.owner) &&
    validPiRpcIdentity(piRpc) &&
    (request.owner.kind !== "pi-rpc-session" ||
      (piRpc.nativeSession.activation.sessionFile !== undefined &&
        piRpc.artifact.packageVersion === PI_RPC_SESSION_PACKAGE_VERSION)) &&
    piRpc.launchRequest.owner.kind === request.owner.kind &&
    piRpc.launchRequest.owner.commandId === request.owner.commandId &&
    piRpc.launchRequest.owner.sessionId === request.owner.sessionId &&
    piRpc.artifact.interpreterPath === request.executable &&
    sameArguments(request.arguments_, piRpcRequiredArguments(piRpc)) &&
    validPiRpcEnvironment(request, piRpc.nativeSession.directory) &&
    sameLaunchRequest(normalized.request, request)
  );
};

export const piRpcAuthorizationForRequest = (
  request: ProcessResourceLaunchRequest,
  launchAuthorization?: ProcessLaunchAuthorization,
): PiRpcLaunchAuthorization | undefined => {
  if (!isPiRpcOwner(request.owner)) return;
  const piRpc = launchAuthorization?.piRpc;
  return piRpc !== undefined && validPiRpcAuthorization(piRpc, request)
    ? piRpc
    : undefined;
};
