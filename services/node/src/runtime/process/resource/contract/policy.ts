import { isAbsolute, posix } from "node:path";

import { Predicate } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

import {
  BUBBLEWRAP_PATH,
  validBubblewrapArguments,
} from "./bubblewrap-launch.js";
import type {
  ProcessResourceLaunchRequest,
  ProcessResourceOwner,
} from "./contract.js";
import {
  admittedTerminalShell,
  TERMINAL_PATH,
  validTerminalShellArguments,
} from "./terminal-launch.js";

/**
 * How long a Node waits for a native helper's cleanup proof once it asks the
 * tree to stop: the helper's own cleanup deadline (`MAIA_CLEANUP_MILLISECONDS`,
 * 3000 ms on Darwin and Linux) plus one 100 ms poll. A Darwin helper spends
 * its first second on SIGTERM grace, so a shorter wait killed helpers whose
 * clean proof was still on time. The tree keeps its admission until a clean
 * proof; an unknown proof, a lost helper or no proof by then still fences it.
 */
const hostCleanupWaitMilliseconds = 3100;

export const processResourcePolicy = {
  admissionWarningAvailableTrees: 8,
  cleanupDeadlineMilliseconds: 2000,
  /**
   * How long a helper keeps a tree whose Node connection closed, before it
   * ends the tree (a lease, ZU1a-1). A launch-level constant: the `[node]`
   * config key waits for CFG-1b or ZU1a-3b-2b. The helper enforces the same
   * bounds, so a lease outside them never starts.
   */
  helperLeaseDefaultMilliseconds: 10 * 60 * 1000,
  helperLeaseMaximumMilliseconds: 60 * 60 * 1000,
  helperLeaseMinimumMilliseconds: 1000,
  hostCleanupWaitMilliseconds,
  launchAcknowledgementDeadline: "2 seconds",
  maximumActiveTrees: 128,
  maximumArgumentBytes: 64 * 1024,
  maximumArguments: 128,
  maximumCleanupAttempts: 2,
  maximumConcurrentProcfsIdentityOpens: 8,
  maximumCpuTimeMilliseconds: 30 * 24 * 60 * 60 * 1000,
  maximumDataChunkBytes: 16 * 1024,
  maximumEnvironmentBytes: 64 * 1024,
  maximumEnvironmentEntries: 64,
  maximumEnvironmentKeyBytes: 256,
  maximumFileDescriptorsPerProcess: 65_536,
  maximumIdentifierBytes: 128,
  maximumIndividualArgumentBytes: 16 * 1024,
  maximumInteractiveDataChunkBytes: 32 * 1024,
  maximumMemoryBytes: 64 * 1024 * 1024 * 1024,
  maximumPathBytes: 4096,
  maximumPendingInputBytes: 64 * 1024,
  /**
   * The process host's own limit (`MAIA_MAX_PENDING_OUTPUT_BYTES`); a
   * policy test keeps the two equal. Every launcher takes its budget from here.
   */
  maximumPendingOutputBytes: 256 * 1024,
  maximumPendingOutputChunks: 256,
  maximumProcessCount: 1024,
  maximumProcfsIoBytes: 4096,
  maximumPsOutputBytes: 8 * 1024 * 1024,
  maximumPsRows: 65_536,
  maximumRawSamplesPerTree: 60,
  maximumTrackedMembersPerTree: 1024,
  maximumWallTimeMilliseconds: 7 * 24 * 60 * 60 * 1000,
  sampleInterval: "1 second",
  samplerDeadline: "500 millis",
  /**
   * How long a Session stop waits for its worker's activation to end: the
   * host wait plus 100 ms for the finalizers that close the worker's scope
   * before its process tree stops. A stuck finalizer still answers false.
   */
  sessionStopWaitMilliseconds: hostCleanupWaitMilliseconds + 100,
  streamOfferDeadline: "250 millis",
  terminalAcknowledgementDeadline: "2 seconds",
  terminalCloseAcknowledgementDeadline: "4 seconds",
} as const;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

const boundedText = (value: string, maximumBytes: number): boolean =>
  value.length > 0 && utf8Bytes(value) <= maximumBytes && !value.includes("\0");

const identifierValues = (
  owner: ProcessResourceOwner,
): readonly (string | undefined)[] => [
  owner.commandId,
  owner.sessionId,
  owner.taskId,
  owner.terminalId,
  owner.workspaceId,
];

const validPiOwner = (
  owner: ProcessResourceOwner,
  workspaceRequired: boolean,
): boolean =>
  owner.commandId !== undefined &&
  owner.sessionId !== undefined &&
  owner.taskId === undefined &&
  owner.terminalId === undefined &&
  (workspaceRequired
    ? owner.workspaceId !== undefined
    : owner.workspaceId === undefined);

const validExecutionCommandOwner = (owner: ProcessResourceOwner): boolean =>
  owner.commandId !== undefined &&
  owner.workspaceId !== undefined &&
  owner.sessionId === undefined &&
  owner.terminalId === undefined;

const validSecretStoreOwner = (owner: ProcessResourceOwner): boolean =>
  owner.commandId !== undefined &&
  owner.sessionId === undefined &&
  owner.taskId === undefined &&
  owner.terminalId === undefined &&
  owner.workspaceId === undefined;

const ownerIdentifiersValid = (owner: ProcessResourceOwner): boolean =>
  identifierValues(owner).every(
    (value) =>
      value === undefined ||
      boundedText(value, processResourcePolicy.maximumIdentifierBytes),
  );

/** A person's Terminal names its terminal and Workspace, never a Session. */
const validTerminalOwner = (owner: ProcessResourceOwner): boolean =>
  owner.terminalId !== undefined &&
  owner.workspaceId !== undefined &&
  owner.sessionId === undefined;

const validOwner = (owner: ProcessResourceOwner): boolean => {
  if (!ownerIdentifiersValid(owner)) return false;
  switch (owner.kind) {
    case "antigravity-session":
    case "claude-code-session":
    case "codex-session":
    case "grok-cli-session":
    case "maia-agent-session":
    case "pi-session":
      return owner.sessionId !== undefined && owner.workspaceId !== undefined;
    case "claude-code-login":
    case "codex-probe":
      return owner.commandId !== undefined && owner.sessionId === undefined;
    case "execution-command":
      return validExecutionCommandOwner(owner);
    case "git-inspection":
      return owner.commandId !== undefined || owner.workspaceId !== undefined;
    case "interactive-terminal":
      return validTerminalOwner(owner);
    case "pi-managed-session":
    case "pi-rpc-session":
      return validPiOwner(owner, true);
    case "pi-rpc-probe":
      return validPiOwner(owner, false);
    case "secret-store":
    case "skills-listing":
      return validSecretStoreOwner(owner);
  }
};

const interactiveTerminalEnvironmentKeys = new Set([
  "COLORTERM",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
  "LOGNAME",
  "MAIA_TERMINAL_PANE",
  "PATH",
  "SHELL",
  "TERM",
  "USER",
]);

const localeEnvironmentKeys = new Set([
  "LANG",
  "LC_ALL",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
]);

const validLocaleValue = (value: string | undefined): boolean =>
  value !== undefined &&
  utf8Bytes(value) <= 64 &&
  /^(?:C|POSIX|[A-Za-z]{2,3}(?:_[A-Za-z]{2})?(?:\.[A-Za-z0-9-]+)?(?:@[A-Za-z0-9-]+)?)$/u.test(
    value,
  );

const validInteractiveTerminalDimensions = (
  terminal: NonNullable<ProcessResourceLaunchRequest["interactiveTerminal"]>,
): boolean =>
  Number.isSafeInteger(terminal.columns) &&
  terminal.columns >= 2 &&
  terminal.columns <= 500 &&
  Number.isSafeInteger(terminal.generation) &&
  terminal.generation >= 1 &&
  terminal.generation <= 65_535 &&
  Number.isSafeInteger(terminal.nativeOperationSequence) &&
  terminal.nativeOperationSequence >= 1 &&
  terminal.nativeOperationSequence <= 2_147_483_647 &&
  Number.isSafeInteger(terminal.rows) &&
  terminal.rows >= 2 &&
  terminal.rows <= 300;

const validRepositoryAuthority = (
  request: ProcessResourceLaunchRequest,
): boolean => {
  const authority = request.repositoryAuthority;
  return (
    authority?.rootPath === request.workingDirectory &&
    isAbsolute(authority.rootPath) &&
    isAbsolute(authority.gitCommonDirectory) &&
    [
      authority.rootDevice,
      authority.rootInode,
      authority.gitCommonDevice,
      authority.gitCommonInode,
    ].every((value) => /^(?:0|[1-9]\d*)$/u.test(value))
  );
};

const validInteractiveEnvironment = (
  environment: Readonly<NodeJS.ProcessEnv>,
  shell: string,
): boolean => {
  const keys = Object.keys(environment);
  const user = environment.USER;
  return (
    typeof environment.HOME === "string" &&
    isAbsolute(environment.HOME) &&
    typeof user === "string" &&
    /^[A-Za-z0-9._-]{1,128}$/u.test(user) &&
    environment.LOGNAME === user &&
    environment.SHELL === shell &&
    environment.PATH === TERMINAL_PATH &&
    environment.TERM === "xterm-256color" &&
    environment.COLORTERM === "truecolor" &&
    (environment.MAIA_TERMINAL_PANE ?? "1") === "1" &&
    keys
      .filter((key) => localeEnvironmentKeys.has(key))
      .every((key) => validLocaleValue(environment[key])) &&
    keys.every((key) => interactiveTerminalEnvironmentKeys.has(key))
  );
};

const validInteractiveTerminalPolicy = (
  request: ProcessResourceLaunchRequest,
): boolean => {
  const terminal = request.interactiveTerminal;
  if (request.owner.kind !== "interactive-terminal") {
    return terminal === undefined;
  }
  if (terminal === undefined) return false;
  return (
    admittedTerminalShell(request.executable) &&
    validTerminalShellArguments(request.arguments_) &&
    request.standardInput === "pipe" &&
    validInteractiveTerminalDimensions(terminal) &&
    terminal.terminalId === request.owner.terminalId &&
    validRepositoryAuthority(request) &&
    validInteractiveEnvironment(request.environment, request.executable)
  );
};

const SECRET_STORE_COMMAND_ID =
  /^secret_store_[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

/**
 * The exact argument lists each secret-store tool may run. The credential
 * name and the host key are part of the list, so a launch cannot pick
 * another name, another key or another scope.
 */
const SECRET_STORE_LAUNCHES: ReadonlyMap<
  string,
  readonly (readonly string[])[]
> = new Map([
  ["/usr/bin/security", [["-i"]]],
  [
    "/usr/bin/systemd-creds",
    [
      ["--version"],
      [
        "--user",
        "--name=maia.secret.v1",
        "--with-key=host",
        "encrypt",
        "-",
        "-",
      ],
      ["--user", "--name=maia.secret.v1", "decrypt", "-", "-"],
    ],
  ],
]);

const sameArguments = (
  left: readonly string[],
  right: readonly string[],
): boolean =>
  left.length === right.length &&
  left.every((argument, index) => argument === right[index]);

/**
 * The secret-store owner runs a fixed launch: one admitted tool with one of
 * its exact argument lists, piped input, no environment and a command
 * identity the store generates. Any other tool, arguments or environment
 * never reach the platform's secret facility.
 */
const validSecretStorePolicy = (
  request: ProcessResourceLaunchRequest,
): boolean =>
  request.owner.kind !== "secret-store" ||
  ((SECRET_STORE_LAUNCHES.get(request.executable) ?? []).some((allowed) =>
    sameArguments(allowed, request.arguments_),
  ) &&
    Object.keys(request.environment).length === 0 &&
    request.standardInput === "pipe" &&
    request.workingDirectory === "/" &&
    SECRET_STORE_COMMAND_ID.test(request.owner.commandId ?? ""));

const snapshotRepositoryAuthority = (
  value: unknown,
): ProcessResourceLaunchRequest["repositoryAuthority"] | undefined => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "non_array") return;
  const gitCommonDirectory = dataProperty(value, "gitCommonDirectory");
  const gitCommonDevice = dataProperty(value, "gitCommonDevice");
  const gitCommonInode = dataProperty(value, "gitCommonInode");
  const rootDevice = dataProperty(value, "rootDevice");
  const rootInode = dataProperty(value, "rootInode");
  const rootPath = dataProperty(value, "rootPath");
  if (
    typeof gitCommonDirectory !== "string" ||
    typeof gitCommonDevice !== "string" ||
    typeof gitCommonInode !== "string" ||
    typeof rootDevice !== "string" ||
    typeof rootInode !== "string" ||
    typeof rootPath !== "string"
  ) {
    return;
  }
  return Object.freeze({
    gitCommonDevice,
    gitCommonDirectory,
    gitCommonInode,
    rootDevice,
    rootInode,
    rootPath,
  });
};

const environmentSize = (environment: Readonly<NodeJS.ProcessEnv>): number =>
  Object.entries(environment).reduce(
    (total, [key, value]) =>
      total + utf8Bytes(key) + (value === undefined ? 0 : utf8Bytes(value)),
    0,
  );

const argumentsSize = (arguments_: readonly string[]): number =>
  arguments_.reduce((total, value) => total + utf8Bytes(value), 0);

const invalidLaunch = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

const malformedLaunch = (): NodeRuntimeError =>
  invalidLaunch("The managed process launch request is invalid.");

const validateLaunchPaths = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined =>
  isAbsolute(request.executable) &&
  isAbsolute(request.workingDirectory) &&
  boundedText(request.executable, processResourcePolicy.maximumPathBytes) &&
  boundedText(request.workingDirectory, processResourcePolicy.maximumPathBytes)
    ? undefined
    : invalidLaunch("The managed process path is invalid.");

const validateLaunchArguments = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined =>
  request.arguments_.length <= processResourcePolicy.maximumArguments &&
  argumentsSize(request.arguments_) <=
    processResourcePolicy.maximumArgumentBytes &&
  request.arguments_.every(
    (argument) =>
      utf8Bytes(argument) <=
        processResourcePolicy.maximumIndividualArgumentBytes &&
      !argument.includes("\0"),
  )
    ? undefined
    : invalidLaunch("The managed process arguments exceed their bound.");

const validateLaunchEnvironment = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined => {
  const entries = Object.entries(request.environment);
  const invalid =
    entries.length > processResourcePolicy.maximumEnvironmentEntries ||
    environmentSize(request.environment) >
      processResourcePolicy.maximumEnvironmentBytes ||
    entries.some(
      ([key, value]) =>
        !boundedText(key, processResourcePolicy.maximumEnvironmentKeyBytes) ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) ||
        value?.includes("\0") === true,
    );
  return invalid
    ? invalidLaunch("The managed process environment exceeds its bound.")
    : undefined;
};

const positiveBoundedInteger = (value: number, maximum: number): boolean =>
  Number.isSafeInteger(value) && value > 0 && value <= maximum;

const validateResourceLimits = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined => {
  const { limits } = request;
  const valid =
    positiveBoundedInteger(
      limits.maximumCpuTimeMilliseconds,
      processResourcePolicy.maximumCpuTimeMilliseconds,
    ) &&
    positiveBoundedInteger(
      limits.maximumProcessCount,
      processResourcePolicy.maximumProcessCount,
    ) &&
    positiveBoundedInteger(
      limits.maximumMemoryBytes,
      processResourcePolicy.maximumMemoryBytes,
    ) &&
    positiveBoundedInteger(
      limits.maximumWallTimeMilliseconds,
      processResourcePolicy.maximumWallTimeMilliseconds,
    );
  return valid
    ? undefined
    : invalidLaunch("The managed process limits are invalid.");
};

/** A pending output budget above the host's limit fails here, before the host refuses the launch. */
const validatePendingOutputMaximum = (
  pendingOutputBytes: number,
): NodeRuntimeError | undefined =>
  Number.isSafeInteger(pendingOutputBytes) &&
  pendingOutputBytes > processResourcePolicy.maximumPendingOutputBytes
    ? invalidLaunch(
        `The managed process pending output limit ${String(pendingOutputBytes)} exceeds the process host's ${String(processResourcePolicy.maximumPendingOutputBytes)} bytes.`,
      )
    : undefined;

const validateStreamLimits = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined => {
  const { owner, streamLimits } = request;
  const maximumDataChunkBytes =
    owner.kind === "interactive-terminal"
      ? processResourcePolicy.maximumInteractiveDataChunkBytes
      : processResourcePolicy.maximumDataChunkBytes;
  const pendingOutputBytes = streamLimits.maximumPendingOutputBytes;
  const pendingOutputRefusal = validatePendingOutputMaximum(pendingOutputBytes);
  if (pendingOutputRefusal !== undefined) return pendingOutputRefusal;
  const valid =
    positiveBoundedInteger(
      streamLimits.maximumDataChunkBytes,
      maximumDataChunkBytes,
    ) &&
    positiveBoundedInteger(
      streamLimits.maximumPendingInputBytes,
      processResourcePolicy.maximumPendingInputBytes,
    ) &&
    positiveBoundedInteger(
      pendingOutputBytes,
      processResourcePolicy.maximumPendingOutputBytes,
    );
  return valid
    ? undefined
    : invalidLaunch("The managed process stream limits are invalid.");
};

const validateNormalizedLaunch = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined => {
  const invalid =
    validateLaunchPaths(request) ??
    validateLaunchArguments(request) ??
    validateLaunchEnvironment(request) ??
    validateReadDenials(request) ??
    validateDarwinSeatbelt(request) ??
    validateFilesystemMode(request) ??
    validateResourceLimits(request) ??
    validateStreamLimits(request);
  if (invalid !== undefined) return invalid;
  const repositoryAuthorityValid =
    request.owner.kind !== "execution-command" ||
    validRepositoryAuthority(request);
  return validOwner(request.owner) &&
    validInteractiveTerminalPolicy(request) &&
    validSecretStorePolicy(request) &&
    repositoryAuthorityValid
    ? undefined
    : invalidLaunch("The managed process owner is invalid.");
};

const invalidValue = Symbol("invalid process launch value");

const dataProperty = (value: object, key: PropertyKey): unknown => {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor
      ? descriptor.value
      : invalidValue;
  } catch {
    return invalidValue;
  }
};

const optionalDataProperty = (value: object, key: PropertyKey): unknown => {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) return undefined;
    return "value" in descriptor ? descriptor.value : invalidValue;
  } catch {
    return invalidValue;
  }
};

type ArrayShape = "array" | "non_array" | "uninspectable";

/** Array.isArray throws for a revoked Proxy, so caller-owned shape inspection
 * must stay behind the same fail-closed boundary as the other Proxy traps. */
const inspectArrayShape = (value: object): ArrayShape => {
  try {
    return Array.isArray(value) ? "array" : "non_array";
  } catch {
    return "uninspectable";
  }
};

const snapshotArguments = (value: unknown): readonly string[] | undefined => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "array") return;
  const length = dataProperty(value, "length");
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > processResourcePolicy.maximumArguments
  ) {
    return;
  }
  const copied = Array.from({ length }, (_, index) =>
    dataProperty(value, String(index)),
  );
  if (
    !copied.every(
      (argument): argument is string => typeof argument === "string",
    )
  ) {
    return;
  }
  return Object.freeze(copied);
};

const environmentKeys = (value: object): readonly PropertyKey[] | undefined => {
  try {
    return Reflect.ownKeys(value);
  } catch {
    return;
  }
};

const snapshotEnvironment = (
  value: unknown,
): Readonly<NodeJS.ProcessEnv> | undefined => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "non_array") return;
  const keys = environmentKeys(value);
  if (
    keys === undefined ||
    keys.length > processResourcePolicy.maximumEnvironmentEntries ||
    keys.some((key) => typeof key !== "string")
  ) {
    return;
  }
  const entries = (keys as readonly string[]).map(
    (key) => [key, dataProperty(value, key)] as const,
  );
  const invalidEntry = entries.some(
    ([, entry]) => entry !== undefined && typeof entry !== "string",
  );
  if (invalidEntry) return;
  return Object.freeze(
    Object.fromEntries(
      entries.filter(
        (entry): entry is readonly [string, string] =>
          typeof entry[1] === "string",
      ),
    ),
  );
};

const snapshotLimits = (
  value: unknown,
): ProcessResourceLaunchRequest["limits"] | undefined => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "non_array") return;
  const cpuTime = dataProperty(value, "maximumCpuTimeMilliseconds");
  const processCount = dataProperty(value, "maximumProcessCount");
  const memoryBytes = dataProperty(value, "maximumMemoryBytes");
  const wallTime = dataProperty(value, "maximumWallTimeMilliseconds");
  if (
    typeof cpuTime !== "number" ||
    typeof processCount !== "number" ||
    typeof memoryBytes !== "number" ||
    typeof wallTime !== "number"
  ) {
    return;
  }
  return Object.freeze({
    maximumCpuTimeMilliseconds: cpuTime,
    maximumMemoryBytes: memoryBytes,
    maximumProcessCount: processCount,
    maximumWallTimeMilliseconds: wallTime,
  });
};

const snapshotStreamLimits = (
  value: unknown,
): ProcessResourceLaunchRequest["streamLimits"] | undefined => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "non_array") return;
  const dataChunkBytes = dataProperty(value, "maximumDataChunkBytes");
  const pendingInputBytes = dataProperty(value, "maximumPendingInputBytes");
  const pendingOutputBytes = dataProperty(value, "maximumPendingOutputBytes");
  if (
    typeof dataChunkBytes !== "number" ||
    typeof pendingInputBytes !== "number" ||
    typeof pendingOutputBytes !== "number"
  ) {
    return;
  }
  return Object.freeze({
    maximumDataChunkBytes: dataChunkBytes,
    maximumPendingInputBytes: pendingInputBytes,
    maximumPendingOutputBytes: pendingOutputBytes,
  });
};

const optionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

const isProcessOwnerKind = (
  value: unknown,
): value is ProcessResourceOwner["kind"] =>
  value === "antigravity-session" ||
  value === "claude-code-login" ||
  value === "claude-code-session" ||
  value === "codex-probe" ||
  value === "codex-session" ||
  value === "execution-command" ||
  value === "git-inspection" ||
  value === "grok-cli-session" ||
  value === "interactive-terminal" ||
  value === "maia-agent-session" ||
  value === "pi-managed-session" ||
  value === "pi-rpc-probe" ||
  value === "pi-rpc-session" ||
  value === "pi-session" ||
  value === "secret-store" ||
  value === "skills-listing";

const freezeSnapshotOwner = (
  kind: ProcessResourceOwner["kind"],
  optionalFields: readonly (string | undefined)[],
): ProcessResourceOwner => {
  const [commandId, sessionId, taskId, terminalId, workspaceId] =
    optionalFields;
  return Object.freeze({
    ...(commandId === undefined ? {} : { commandId }),
    kind,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(taskId === undefined ? {} : { taskId }),
    ...(terminalId === undefined ? {} : { terminalId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
  });
};

const snapshotOwner = (value: unknown): ProcessResourceOwner | undefined => {
  if (
    !Predicate.isObjectOrArray(value) ||
    inspectArrayShape(value) !== "non_array"
  ) {
    return;
  }
  const kind = dataProperty(value, "kind");
  const commandId = optionalDataProperty(value, "commandId");
  const sessionId = optionalDataProperty(value, "sessionId");
  const taskId = optionalDataProperty(value, "taskId");
  const terminalId = optionalDataProperty(value, "terminalId");
  const workspaceId = optionalDataProperty(value, "workspaceId");
  const optionalFields = [
    commandId,
    sessionId,
    taskId,
    terminalId,
    workspaceId,
  ] as const;
  if (!isProcessOwnerKind(kind) || !optionalFields.every(optionalString)) {
    return;
  }
  return freezeSnapshotOwner(kind, optionalFields);
};

const snapshotInteractiveTerminal = (
  value: unknown,
): ProcessResourceLaunchRequest["interactiveTerminal"] | undefined => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "non_array") return;
  const columns = dataProperty(value, "columns");
  const generation = dataProperty(value, "generation");
  const nativeOperationSequence = dataProperty(
    value,
    "nativeOperationSequence",
  );
  const rows = dataProperty(value, "rows");
  const terminalId = dataProperty(value, "terminalId");
  if (
    typeof columns !== "number" ||
    typeof generation !== "number" ||
    typeof nativeOperationSequence !== "number" ||
    typeof rows !== "number" ||
    typeof terminalId !== "string"
  ) {
    return;
  }
  return Object.freeze({
    columns,
    generation,
    nativeOperationSequence,
    rows,
    terminalId,
  });
};

export type ProcessLaunchNormalization =
  | {
      readonly error: NodeRuntimeError;
      readonly state: "invalid";
    }
  | {
      readonly request: ProcessResourceLaunchRequest;
      readonly state: "valid";
    };

type NormalizedLaunchFields = ProcessResourceLaunchRequest;

type LaunchSnapshotContext = {
  readonly darwinSeatbeltValue: unknown;
  readonly filesystemValue: unknown;
  readonly interactiveTerminalValue: unknown;
  readonly readDenialsValue: unknown;
  readonly repositoryAuthorityValue: unknown;
};

/** Read denials name 1 to 8 exact absolute paths, one per line on the wire. */
const MAXIMUM_READ_DENIALS = 8;

const snapshotReadDenials = (value: unknown): readonly string[] | undefined => {
  const copied = snapshotArguments(value);
  return copied !== undefined &&
    copied.length > 0 &&
    copied.length <= MAXIMUM_READ_DENIALS
    ? copied
    : undefined;
};

/**
 * A reading Claude Code Session's tree, a Maia agent, pi or ACP Session's
 * tree (which always reads) and the Skills listing's get Landlock read denials. A
 * Codex tree and a coding Claude Code tree run their vendor's own filesystem
 * sandbox, which Landlock filesystem rules would break, so the Node writes
 * the same denials into the vendor's settings instead.
 */
const READ_DENIAL_OWNERS: ReadonlySet<string> = new Set([
  "antigravity-session",
  "claude-code-session",
  "grok-cli-session",
  "maia-agent-session",
  "pi-session",
  "skills-listing",
]);

const validateReadDenials = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined =>
  request.readDenials === undefined ||
  (READ_DENIAL_OWNERS.has(request.owner.kind) &&
    request.readDenials.every(
      (path) =>
        isAbsolute(path) &&
        path !== "/" &&
        posix.normalize(path) === path &&
        !path.endsWith("/") &&
        boundedText(path, processResourcePolicy.maximumPathBytes) &&
        !path.includes("\0") &&
        !path.includes("\n"),
    ))
    ? undefined
    : invalidLaunch("The managed process read denials are invalid.");

/** The ACP trees, which run under a macOS Seatbelt profile (ACP-2). */
export const DARWIN_SEATBELT_OWNERS: ReadonlySet<string> = new Set([
  "antigravity-session",
  "grok-cli-session",
]);

/** A rendered profile stays far below this. */
const MAXIMUM_SEATBELT_PROFILE_BYTES = 16 * 1024;

/** The parameters a profile names: its roots, their ancestors, its denials. */
const SEATBELT_PARAMETER = /^(?:ANCESTOR|DENY|ROOT)_\d{1,2}$/u;

const snapshotDarwinSeatbelt = (
  value: unknown,
): ProcessResourceLaunchRequest["darwinSeatbelt"] => {
  if (!Predicate.isObjectOrArray(value)) return;
  if (inspectArrayShape(value) !== "non_array") return;
  const profile = dataProperty(value, "profile");
  const parameters = snapshotEnvironment(dataProperty(value, "parameters"));
  return typeof profile === "string" && parameters !== undefined
    ? Object.freeze({
        parameters: parameters as Readonly<Record<string, string>>,
        profile,
      })
    : undefined;
};

const seatbeltPath = (path: string): boolean =>
  isAbsolute(path) &&
  !path.endsWith("/") &&
  posix.normalize(path) === path &&
  boundedText(path, processResourcePolicy.maximumPathBytes) &&
  !path.includes("\n");

/** An ACP tree's profile: a worktree root, and every parameter a path. */
const validateDarwinSeatbelt = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined => {
  const seatbelt = request.darwinSeatbelt;
  if (seatbelt === undefined) return;
  const entries = Object.entries(seatbelt.parameters);
  return DARWIN_SEATBELT_OWNERS.has(request.owner.kind) &&
    boundedText(seatbelt.profile, MAXIMUM_SEATBELT_PROFILE_BYTES) &&
    "ROOT_0" in seatbelt.parameters &&
    entries.every(
      ([key, path]) => SEATBELT_PARAMETER.test(key) && seatbeltPath(path),
    )
    ? undefined
    : invalidLaunch("The managed process Seatbelt profile is invalid.");
};

/**
 * Who may run its own filesystem sandbox: a coding Claude Code tree, and a
 * Project command that is bubblewrap at its one path with the argument vector
 * a contained script runs under. The launch still fails unless the vouch
 * policy admits that file as root's bubblewrap.
 */
const runsOwnSandbox = (request: ProcessResourceLaunchRequest): boolean => {
  if (request.owner.kind === "claude-code-session") return true;
  const authority = request.repositoryAuthority;
  return (
    request.owner.kind === "execution-command" &&
    request.executable === BUBBLEWRAP_PATH &&
    authority !== undefined &&
    validBubblewrapArguments(request.arguments_, authority)
  );
};

/** A tree asks for its own sandbox where it runs one, never elsewhere and never beside read denials. */
const validateFilesystemMode = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined =>
  request.filesystem === undefined ||
  (request.filesystem === "vendor-sandbox" &&
    runsOwnSandbox(request) &&
    request.readDenials === undefined)
    ? undefined
    : invalidLaunch("The managed process filesystem mode is invalid.");

const snapshotLaunchFieldValues = (
  input: object,
  context: LaunchSnapshotContext,
) => ({
  arguments_: snapshotArguments(dataProperty(input, "arguments_")),
  ...(context.darwinSeatbeltValue === undefined
    ? {}
    : { darwinSeatbelt: snapshotDarwinSeatbelt(context.darwinSeatbeltValue) }),
  environment: snapshotEnvironment(dataProperty(input, "environment")),
  executable: dataProperty(input, "executable"),
  ...(context.filesystemValue === undefined
    ? {}
    : { filesystem: context.filesystemValue }),
  interactiveTerminal: snapshotInteractiveTerminal(
    context.interactiveTerminalValue,
  ),
  limits: snapshotLimits(dataProperty(input, "limits")),
  owner: snapshotOwner(dataProperty(input, "owner")),
  ...(context.readDenialsValue === undefined
    ? {}
    : { readDenials: snapshotReadDenials(context.readDenialsValue) }),
  repositoryAuthority: snapshotRepositoryAuthority(
    context.repositoryAuthorityValue,
  ),
  standardInput: dataProperty(input, "standardInput"),
  streamLimits: snapshotStreamLimits(dataProperty(input, "streamLimits")),
  workingDirectory: dataProperty(input, "workingDirectory"),
});

const validSnapshotLaunchFields = (
  fields: ReturnType<typeof snapshotLaunchFieldValues>,
  context: LaunchSnapshotContext,
): boolean =>
  fields.arguments_ !== undefined &&
  fields.environment !== undefined &&
  typeof fields.executable === "string" &&
  fields.limits !== undefined &&
  fields.owner !== undefined &&
  (fields.standardInput === "ignore" || fields.standardInput === "pipe") &&
  fields.streamLimits !== undefined &&
  typeof fields.workingDirectory === "string" &&
  (context.interactiveTerminalValue === undefined ||
    fields.interactiveTerminal !== undefined) &&
  (context.repositoryAuthorityValue === undefined ||
    fields.repositoryAuthority !== undefined) &&
  (context.readDenialsValue === undefined ||
    fields.readDenials !== undefined) &&
  (context.darwinSeatbeltValue === undefined ||
    fields.darwinSeatbelt !== undefined);

const snapshotLaunchFields = (
  input: object,
): NormalizedLaunchFields | undefined => {
  const context: LaunchSnapshotContext = {
    darwinSeatbeltValue: optionalDataProperty(input, "darwinSeatbelt"),
    filesystemValue: optionalDataProperty(input, "filesystem"),
    interactiveTerminalValue: optionalDataProperty(
      input,
      "interactiveTerminal",
    ),
    readDenialsValue: optionalDataProperty(input, "readDenials"),
    repositoryAuthorityValue: optionalDataProperty(
      input,
      "repositoryAuthority",
    ),
  };
  const fields = snapshotLaunchFieldValues(input, context);
  return validSnapshotLaunchFields(fields, context)
    ? (fields as NormalizedLaunchFields)
    : undefined;
};

/**
 * Reads every caller-controlled launch field at most once, copies it into a
 * deeply frozen snapshot, and validates that snapshot. It rejects accessors
 * without execution; later Proxy/getter changes cannot affect the launch.
 */
export const normalizeProcessLaunch = (
  input: unknown,
): ProcessLaunchNormalization => {
  if (!Predicate.isObjectOrArray(input)) {
    return { error: malformedLaunch(), state: "invalid" };
  }
  if (inspectArrayShape(input) !== "non_array") {
    return { error: malformedLaunch(), state: "invalid" };
  }
  const fields = snapshotLaunchFields(input);
  if (fields === undefined) {
    return { error: malformedLaunch(), state: "invalid" };
  }
  const request = Object.freeze(fields);
  const error = validateNormalizedLaunch(request);
  return error === undefined
    ? { request, state: "valid" }
    : { error, state: "invalid" };
};

export const validateProcessLaunch = (
  request: ProcessResourceLaunchRequest,
): NodeRuntimeError | undefined => {
  const normalized = normalizeProcessLaunch(request);
  return normalized.state === "invalid" ? normalized.error : undefined;
};
