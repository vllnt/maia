import { isAbsolute, resolve } from "node:path";

import {
  type ManagedPiLaunchAuthorization,
  normalizeProcessLaunch,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
} from "../../contract/index.js";

const orderEntries = (
  [leftKey]: readonly [string, unknown],
  [rightKey]: readonly [string, unknown],
): number => {
  if (leftKey < rightKey) return -1;
  if (leftKey > rightKey) return 1;
  return 0;
};

const sameEntries = (
  left: Readonly<NodeJS.ProcessEnv>,
  right: Readonly<NodeJS.ProcessEnv>,
): boolean => {
  const leftEntries = Object.entries(left).toSorted(orderEntries);
  const rightEntries = Object.entries(right).toSorted(orderEntries);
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

export const sameRequest = (
  left: ProcessResourceLaunchRequest,
  right: ProcessResourceLaunchRequest,
): boolean =>
  left.executable === right.executable &&
  left.workingDirectory === right.workingDirectory &&
  left.standardInput === right.standardInput &&
  left.arguments_.length === right.arguments_.length &&
  left.arguments_.every((value, index) => right.arguments_[index] === value) &&
  sameEntries(left.environment, right.environment) &&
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

const validArtifact = (
  artifact: ManagedPiLaunchAuthorization["artifact"],
): boolean =>
  artifact.interpreterVersion === "24.22.1" &&
  artifact.packageName === "@maiaos/agent" &&
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(
    artifact.packageVersion,
  ) &&
  [artifact.entryPath, artifact.interpreterPath].every(
    (path) => isAbsolute(path) && resolve(path) === path,
  ) &&
  [
    artifact.entrySha256,
    artifact.interpreterSha256,
    artifact.packageClosureSha256,
  ].every((digest) => /^[0-9a-f]{64}$/u.test(digest));

const validEnvironment = (
  environment: Readonly<NodeJS.ProcessEnv>,
): boolean => {
  const keys = Object.keys(environment).toSorted();
  return (
    keys.length === 2 &&
    keys[0] === "LANG" &&
    keys[1] === "LC_ALL" &&
    environment.LANG === "C" &&
    environment.LC_ALL === "C"
  );
};

const validManagedPiAuthorization = (
  authorization: ManagedPiLaunchAuthorization,
  request: ProcessResourceLaunchRequest,
): boolean => {
  const normalized = normalizeProcessLaunch(authorization.launchRequest);
  return (
    normalized.state === "valid" &&
    request.owner.kind === "pi-managed-session" &&
    request.owner.commandId !== undefined &&
    request.owner.sessionId !== undefined &&
    request.owner.workspaceId !== undefined &&
    validArtifact(authorization.artifact) &&
    authorization.artifact.interpreterPath === request.executable &&
    request.arguments_.length === 1 &&
    request.arguments_[0] === authorization.artifact.entryPath &&
    request.standardInput === "pipe" &&
    validEnvironment(request.environment) &&
    sameRequest(normalized.request, request)
  );
};

export const managedPiAuthorizationForRequest = (
  request: ProcessResourceLaunchRequest,
  launchAuthorization?: ProcessLaunchAuthorization,
): ManagedPiLaunchAuthorization | undefined => {
  if (request.owner.kind !== "pi-managed-session") return;
  const authorization = launchAuthorization?.managedPi;
  return authorization !== undefined &&
    validManagedPiAuthorization(authorization, request)
    ? authorization
    : undefined;
};

/**
 * The managed Pi authorization of a launch that carries no other authority,
 * or nothing: a launch with managed Pi beside Pi RPC, a vendor or Skills
 * authorization gets none.
 */
export const soleManagedPiAuthorization = (
  launchAuthorization?: ProcessLaunchAuthorization,
): ManagedPiLaunchAuthorization | undefined => {
  const authorization = launchAuthorization?.managedPi;
  if (authorization === undefined) return;
  return Object.entries(launchAuthorization ?? {}).every(
    ([kind, value]) => kind === "managedPi" || value === undefined,
  )
    ? authorization
    : undefined;
};
