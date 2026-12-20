import { createHash, timingSafeEqual } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  statfsSync,
} from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import type {
  ProcessOwnerKind,
  RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";

import {
  ownershipProblem,
  type PosixUser,
  readPosixUser,
} from "./private-group.js";

/** Bounds the targets Maia ships or picks: Git, the terminal, Pi's interpreter. */
const maximumVouchedTargetBytes = 256 * 1024 * 1024;
/**
 * One read per mebibyte: a 122 MB Node binary hashed in 64 KiB reads took
 * 0.9 to 1.4 s on a loaded 12-core host, and 0.6 to 0.7 s in 1 MiB reads.
 */
const targetDigestChunkBytes = 1024 * 1024;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
const POSIX_EXECUTABLE = 0o100;
const POSIX_PERMISSIONS = 0o7777;

export type DarwinVouchedAdapter =
  | "bubblewrap"
  | "codex"
  | "git"
  | "pi-managed"
  | "pi-rpc"
  | "security"
  | "skills"
  | "systemd-creds"
  | "terminal"
  | typeof EXECUTOR_IDS.antigravity
  | typeof EXECUTOR_IDS.claudeCode
  | typeof EXECUTOR_IDS.grokCli
  | typeof EXECUTOR_IDS.maiaAgent
  | typeof EXECUTOR_IDS.pi;

/** The policy vouches a harness CLI at whatever size its vendor ships (D-145). */
const harnessAdapters: ReadonlySet<DarwinVouchedAdapter> = new Set([
  EXECUTOR_IDS.antigravity,
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.grokCli,
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
  "codex",
]);

/** The file a check names in its refusal, and the adapter that launches it. */
type VouchedTarget = {
  readonly adapter: DarwinVouchedAdapter;
  readonly path: string;
};

/** Owner kinds each authorization-backed adapter may launch; none for others. */
const authorizationOwnerKinds = (
  adapter: DarwinVouchedAdapter,
): readonly ProcessOwnerKind[] => {
  switch (adapter) {
    case EXECUTOR_IDS.antigravity:
      return ["antigravity-session"];
    case EXECUTOR_IDS.claudeCode:
      return ["claude-code-login", "claude-code-session"];
    case EXECUTOR_IDS.grokCli:
      return ["grok-cli-session"];
    case EXECUTOR_IDS.maiaAgent:
      return ["maia-agent-session"];
    case EXECUTOR_IDS.pi:
      return ["pi-session"];
    case "codex":
      return ["codex-probe", "codex-session"];
    case "pi-managed":
      return ["pi-managed-session"];
    case "pi-rpc":
      return ["pi-rpc-probe", "pi-rpc-session"];
    case "skills":
      return ["skills-listing"];
    case "bubblewrap":
    case "git":
    case "security":
    case "systemd-creds":
    case "terminal":
      return [];
  }
};

export type DarwinVouchedTargetExpectation = {
  readonly adapter: DarwinVouchedAdapter;
  readonly adapterVersion: string;
  readonly conversationPolicyRevision?: string;
  /** The one argument a managed Pi interpreter runs: its worker entry. */
  readonly entryPath?: string;
  readonly executablePath: string;
  readonly ownerKinds: readonly ProcessOwnerKind[];
  readonly sandboxPolicyRevision: string;
  readonly sha256: string;
  readonly vouchPolicyRevision: string;
};

export type DarwinVouchedTargetIdentity = {
  readonly device: string;
  readonly inode: string;
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: string;
};

export type DarwinVouchedTargetLease = {
  readonly adapter: DarwinVouchedAdapter;
  readonly adapterVersion: string;
  readonly descriptor: number;
  readonly identity: TargetIdentity;
  readonly path: string;
  readonly sandboxPolicyRevision: string;
  readonly sha256: string;
  /** The user the policy checked the target for; a launch re-checks for it. */
  readonly user: PosixUser;
  readonly vouchPolicyRevision: string;
};

type TargetIdentity = {
  readonly changedAtNanoseconds: bigint;
  readonly device: bigint;
  readonly inode: bigint;
  readonly modifiedAtNanoseconds: bigint;
  readonly size: bigint;
};

const SKILLS_POLICY_REVISION = "skills-listing-1";

/** The vouch target of the one interpreter a Skills listing runs. */
export const skillsVouchTarget = (artifact: {
  readonly interpreterPath: string;
  readonly interpreterSha256: string;
  readonly version: string;
}): DarwinVouchedTargetExpectation => ({
  adapter: "skills",
  adapterVersion: artifact.version,
  executablePath: artifact.interpreterPath,
  ownerKinds: ["skills-listing"],
  sandboxPolicyRevision: SKILLS_POLICY_REVISION,
  sha256: artifact.interpreterSha256,
  vouchPolicyRevision: SKILLS_POLICY_REVISION,
});

const MANAGED_PI_POLICY_REVISION = "pi-managed-session-1";

/**
 * The vouch target of the one interpreter a managed Pi Session runs, bound to
 * the worker entry, path and digest of the artifact its authorization names.
 */
export const managedPiVouchTarget = (artifact: {
  readonly entryPath: string;
  readonly interpreterPath: string;
  readonly interpreterSha256: string;
  readonly packageVersion: string;
}): DarwinVouchedTargetExpectation => ({
  adapter: "pi-managed",
  adapterVersion: artifact.packageVersion,
  entryPath: artifact.entryPath,
  executablePath: artifact.interpreterPath,
  ownerKinds: ["pi-managed-session"],
  sandboxPolicyRevision: MANAGED_PI_POLICY_REVISION,
  sha256: artifact.interpreterSha256,
  vouchPolicyRevision: MANAGED_PI_POLICY_REVISION,
});

const vouchError = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The requested executable is not admitted by the vouch policy.",
  );

const identityOf = (metadata: BigIntStats): TargetIdentity => ({
  changedAtNanoseconds: metadata.ctimeNs,
  device: metadata.dev,
  inode: metadata.ino,
  modifiedAtNanoseconds: metadata.mtimeNs,
  size: metadata.size,
});

const sameIdentity = (
  metadata: BigIntStats,
  identity: TargetIdentity,
): boolean =>
  metadata.ctimeNs === identity.changedAtNanoseconds &&
  metadata.dev === identity.device &&
  metadata.ino === identity.inode &&
  metadata.mtimeNs === identity.modifiedAtNanoseconds &&
  metadata.size === identity.size;

const safeLinkCount = (metadata: BigIntStats): boolean =>
  metadata.uid === 0n ? metadata.nlink > 0n : metadata.nlink === 1n;

const octalMode = (metadata: BigIntStats): string =>
  `0${(Number(metadata.mode) & POSIX_PERMISSIONS).toString(8)}`;

/** A file the policy cannot hash and launch, whoever owns it. */
const shapeProblem = (
  { adapter, path }: VouchedTarget,
  metadata: BigIntStats,
): string | undefined => {
  if (metadata.isSymbolicLink())
    return `${path}: a symbolic link; fix: approve the file it points to.`;
  if (!metadata.isFile()) return `${path}: not a regular file.`;
  if (metadata.size === 0n) return `${path}: an empty file.`;
  if (
    !harnessAdapters.has(adapter) &&
    metadata.size > BigInt(maximumVouchedTargetBytes)
  )
    return `${path}: ${metadata.size.toString()} bytes, over the 256 MiB limit.`;
  return undefined;
};

/**
 * Why the vouch policy refuses the file at `path`, with its mode and the
 * fix, or nothing for a file it accepts. The path comes first, so the
 * 256-byte failure detail keeps it.
 */
const metadataProblem = (
  target: VouchedTarget,
  metadata: BigIntStats,
  user: PosixUser,
): string | undefined => {
  const shape = shapeProblem(target, metadata);
  if (shape !== undefined) return shape;
  const { adapter, path } = target;
  if (adapter === "bubblewrap" && metadata.uid !== 0n)
    return `${path}: owner uid ${metadata.uid.toString()}, not root; fix: install bubblewrap from the system's packages.`;
  const mode = octalMode(metadata);
  const problem = ownershipProblem(
    {
      gid: Number(metadata.gid),
      mode: Number(metadata.mode),
      uid: Number(metadata.uid),
    },
    user,
  );
  if (problem === "foreign_owner")
    return `${path}: mode ${mode}, owner uid ${metadata.uid.toString()}, not this user (${String(user.uid)}) or root; fix: install it as this user.`;
  if (problem === "writable_by_others")
    return `${path}: mode ${mode}, gid ${metadata.gid.toString()}, writable by others or a shared group; fix: chmod go-w on it.`;
  if (!safeLinkCount(metadata))
    return `${path}: ${metadata.nlink.toString()} hard links; fix: approve a copy with one link.`;
  if ((Number(metadata.mode) & POSIX_EXECUTABLE) === 0)
    return `${path}: mode ${mode}, not executable by its owner; fix: chmod u+x on it.`;
  return undefined;
};

/** Refuses an unsafe file with `configuration_invalid`: the person fixes the host. */
const requireSafeMetadata = (
  target: VouchedTarget,
  metadata: BigIntStats,
  user: PosixUser,
): void => {
  const problem = metadataProblem(target, metadata, user);
  if (problem !== undefined)
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `The vouch policy refuses ${problem}`,
    );
};

const digestMatches = (actual: Buffer, expected: string): boolean => {
  const expectedBytes = Buffer.from(expected, "hex");
  return (
    actual.byteLength === expectedBytes.byteLength &&
    timingSafeEqual(actual, expectedBytes)
  );
};

const ownerMatchesExpectation = (
  expectation: DarwinVouchedTargetExpectation,
  ownerKind: ProcessOwnerKind,
): boolean => {
  switch (expectation.adapter) {
    case "bubblewrap":
      return ownerKind === "execution-command";
    case "git":
      return ownerKind === "git-inspection";
    case "security":
    case "systemd-creds":
      return ownerKind === "secret-store";
    case "terminal":
      return ownerKind === "interactive-terminal";
    case EXECUTOR_IDS.antigravity:
    case EXECUTOR_IDS.claudeCode:
    case EXECUTOR_IDS.grokCli:
    case EXECUTOR_IDS.maiaAgent:
    case EXECUTOR_IDS.pi:
    case "codex":
    case "pi-managed":
    case "pi-rpc":
    case "skills":
      return authorizationOwnerKinds(expectation.adapter).includes(ownerKind);
  }
};

/**
 * A vendor adapter's tier: hard containment (Linux cgroup v2) is strictly
 * stronger than the macOS cooperative tier that vouches these adapters.
 */
const vendorTierMatches = (
  request: RegisteredProcessResourceLaunchRequest,
): boolean =>
  request.selectedTier === "cooperative_multi_pgid" ||
  request.selectedTier === "hard_containment";

const tierMatchesExpectation = (
  expectation: DarwinVouchedTargetExpectation,
  request: RegisteredProcessResourceLaunchRequest,
): boolean => {
  switch (expectation.adapter) {
    case "git":
      return (
        request.selectedTier === "vouched_runtime" ||
        request.selectedTier === "hard_containment"
      );
    case "security":
      return request.selectedTier === "vouched_runtime";
    case "bubblewrap":
    case "pi-managed":
    case "skills":
    case "systemd-creds":
      return request.selectedTier === "hard_containment";
    case "terminal":
      return request.selectedTier === "local_user_interactive_terminal";
    case EXECUTOR_IDS.antigravity:
    case EXECUTOR_IDS.claudeCode:
    case EXECUTOR_IDS.grokCli:
    case EXECUTOR_IDS.maiaAgent:
    case EXECUTOR_IDS.pi:
    case "codex":
      return vendorTierMatches(request);
    case "pi-rpc":
      return request.selectedTier === "cooperative_pi_rpc_conversation";
  }
};

/** The fields one adapter adds: Pi RPC's conversation, managed Pi's entry. */
const adapterFieldsValid = ({
  adapter,
  conversationPolicyRevision,
  entryPath,
}: DarwinVouchedTargetExpectation): boolean => {
  if (adapter === "pi-rpc")
    return (
      conversationPolicyRevision !== undefined &&
      conversationPolicyRevision.length > 0
    );
  if (adapter === "pi-managed")
    return (
      entryPath !== undefined &&
      isAbsolute(entryPath) &&
      resolve(entryPath) === entryPath
    );
  return true;
};

/** A managed Pi interpreter runs its worker entry and nothing else. */
const argumentsMatchExpectation = (
  expectation: DarwinVouchedTargetExpectation,
  request: RegisteredProcessResourceLaunchRequest,
): boolean =>
  expectation.adapter !== "pi-managed" ||
  (request.arguments_.length === 1 &&
    request.arguments_[0] === expectation.entryPath);

const expectationFor = (
  request: RegisteredProcessResourceLaunchRequest,
  expectations: readonly DarwinVouchedTargetExpectation[],
): DarwinVouchedTargetExpectation => {
  const expectation = expectations.find(
    (candidate) =>
      candidate.executablePath === request.executable &&
      candidate.ownerKinds.includes(request.owner.kind),
  );
  if (
    expectation === undefined ||
    !ownerMatchesExpectation(expectation, request.owner.kind) ||
    !tierMatchesExpectation(expectation, request) ||
    !argumentsMatchExpectation(expectation, request) ||
    !isAbsolute(expectation.executablePath) ||
    resolve(expectation.executablePath) !== expectation.executablePath ||
    !SHA256_HEX_PATTERN.test(expectation.sha256) ||
    expectation.adapterVersion.length === 0 ||
    expectation.sandboxPolicyRevision.length === 0 ||
    !adapterFieldsValid(expectation) ||
    expectation.vouchPolicyRevision.length === 0
  ) {
    throw vouchError();
  }
  return expectation;
};

type TargetIdentityVerification = {
  readonly adapter: DarwinVouchedAdapter;
  readonly currentMetadata: BigIntStats;
  readonly digest: Buffer;
  readonly expectedDigest: string;
  readonly openedMetadata: BigIntStats;
  readonly path: string;
  readonly pathMetadata: BigIntStats;
  readonly user: PosixUser;
};

const validateTargetIdentity = (
  input: TargetIdentityVerification,
): TargetIdentity => {
  requireSafeMetadata(input, input.openedMetadata, input.user);
  const identity = identityOf(input.openedMetadata);
  if (
    !sameIdentity(input.pathMetadata, identity) ||
    !sameIdentity(input.currentMetadata, identity) ||
    !digestMatches(input.digest, input.expectedDigest)
  ) {
    throw vouchError();
  }
  return identity;
};

/**
 * The identity at which each Skills interpreter last matched its digest, keyed
 * by path and digest. A launch whose open file still has that identity, ctime
 * included, skips the re-read: a content change moves ctime, which an
 * unprivileged process cannot set.
 */
const hashedSkillsTargets = new Map<string, string>();

/**
 * Linux refuses writes to a running executable (ETXTBSY), so the running Node
 * binary cannot change content under a mapping without moving ctime. That
 * binary skips the re-read on Linux when it sits on a local file system from
 * the list below, whose ctime a remote or user-space file system cannot
 * forge. Any other interpreter, file system or read error gets a full read.
 * The identity and file system type come from `/proc/self/exe` on first use.
 */
const LOCAL_FILESYSTEM_TYPES: ReadonlySet<bigint> = new Set([
  16_914_836n, // tmpfs
  1_481_003_842n, // xfs
  2_435_016_766n, // btrfs
  61_267n, // ext2, ext3 and ext4
]);

type RunningNode = {
  readonly filesystemType: bigint;
  readonly identity: BigIntStats;
};

const runningNodeCache = new Map<"exe", RunningNode>();

const readRunningNodeIdentity = (): readonly BigIntStats[] => {
  try {
    const descriptor = openSync("/proc/self/exe", constants.O_RDONLY);
    try {
      return [fstatSync(descriptor, { bigint: true })];
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return [];
  }
};

const readRunningNode = (): readonly RunningNode[] => {
  if (process.platform !== "linux") return [];
  const [identity] = readRunningNodeIdentity();
  if (identity === undefined) return [];
  try {
    const { type } = statfsSync("/proc/self/exe", { bigint: true });
    return [{ filesystemType: type, identity }];
  } catch {
    return [];
  }
};

const runningNode = (): readonly RunningNode[] => {
  const known = runningNodeCache.get("exe");
  if (known !== undefined) return [known];
  const read = readRunningNode();
  const [found] = read;
  if (found !== undefined) runningNodeCache.set("exe", found);
  return read;
};

export const identityKey = (metadata: BigIntStats): string =>
  [
    metadata.dev,
    metadata.ino,
    metadata.size,
    metadata.mode,
    metadata.uid,
    metadata.ctimeNs,
    metadata.mtimeNs,
  ].join(":");

/** Whether an interpreter of this identity may be the running Node binary. */
export const isRunningNodeCandidate = (input: {
  readonly adapter: DarwinVouchedAdapter;
  readonly metadata: BigIntStats;
  readonly platform: NodeJS.Platform;
  readonly running: readonly RunningNode[];
}): boolean =>
  input.platform === "linux" &&
  input.adapter === "skills" &&
  input.running.some(
    ({ filesystemType, identity }) =>
      LOCAL_FILESYSTEM_TYPES.has(filesystemType) &&
      input.metadata.dev === identity.dev &&
      input.metadata.ino === identity.ino,
  );

/** The skip decision: a candidate whose identity is the one last hashed. */
export const canSkipReread = (input: {
  readonly adapter: DarwinVouchedAdapter;
  readonly metadata: BigIntStats;
  readonly platform: NodeJS.Platform;
  readonly remembered: null | string;
  readonly running: readonly RunningNode[];
}): boolean =>
  isRunningNodeCandidate(input) &&
  input.remembered === identityKey(input.metadata);

const skipsReread = (
  adapter: DarwinVouchedAdapter,
  metadata: BigIntStats,
  running: readonly RunningNode[],
): boolean =>
  isRunningNodeCandidate({
    adapter,
    metadata,
    platform: process.platform,
    running,
  });

type TargetReading = {
  readonly expectation: DarwinVouchedTargetExpectation;
  readonly handle: FileHandle;
  readonly pathMetadata: BigIntStats;
  readonly signal: AbortSignal;
  readonly user: PosixUser;
};

const memoKeyOf = ({
  executablePath,
  sha256,
}: DarwinVouchedTargetExpectation) => `${executablePath}\0${sha256}`;

/** The path's own identity stands in for a re-read: the open file must still match it, which the caller checks. */
const targetDigest = (
  input: TargetReading,
  running: readonly RunningNode[],
): Promise<Buffer> => {
  const { expectation, handle, pathMetadata, signal } = input;
  return canSkipReread({
    adapter: expectation.adapter,
    metadata: pathMetadata,
    platform: process.platform,
    remembered: hashedSkillsTargets.get(memoKeyOf(expectation)) ?? "",
    running,
  })
    ? Promise.resolve(Buffer.from(expectation.sha256, "hex"))
    : readTargetDigest(handle, pathMetadata.size, signal);
};

const readTargetIdentity = async (
  input: TargetReading,
): Promise<TargetIdentity> => {
  const { expectation, handle, pathMetadata, user } = input;
  const digest = await targetDigest(input, runningNode());
  const openedMetadata = await handle.stat({ bigint: true });
  const identity = validateTargetIdentity({
    adapter: expectation.adapter,
    currentMetadata: await lstat(expectation.executablePath, {
      bigint: true,
    }),
    digest,
    expectedDigest: expectation.sha256,
    openedMetadata,
    path: expectation.executablePath,
    pathMetadata,
    user,
  });
  if (expectation.adapter === "skills") {
    hashedSkillsTargets.set(
      memoKeyOf(expectation),
      identityKey(openedMetadata),
    );
  }
  return identity;
};

const readTargetDigest = async (
  handle: FileHandle,
  size: bigint,
  signal: AbortSignal,
): Promise<Buffer> => {
  const digest = createHash("sha256");
  const chunk = Buffer.allocUnsafe(targetDigestChunkBytes);
  const expectedBytes = Number(size);
  const readNext = async (position: number): Promise<void> => {
    if (position >= expectedBytes) return;
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(
      chunk,
      0,
      Math.min(chunk.byteLength, expectedBytes - position),
      position,
    );
    if (bytesRead <= 0) throw vouchError();
    digest.update(chunk.subarray(0, bytesRead));
    await readNext(position + bytesRead);
  };
  await readNext(0);
  signal.throwIfAborted();
  return digest.digest();
};

const requireUnchangedOpenedTarget = async (
  input: { readonly handle: FileHandle; readonly path: string },
  identity: TargetIdentity,
): Promise<void> => {
  const [currentMetadata, currentPathMetadata] = await Promise.all([
    input.handle.stat({ bigint: true }),
    lstat(input.path, { bigint: true }),
  ]);
  if (
    !sameIdentity(currentMetadata, identity) ||
    !sameIdentity(currentPathMetadata, identity)
  ) {
    throw vouchError();
  }
};

const inspectedTargetIdentity = (
  path: string,
  identity: TargetIdentity,
  digest: Buffer,
): DarwinVouchedTargetIdentity => ({
  device: identity.device.toString(),
  inode: identity.inode.toString(),
  path,
  sha256: digest.toString("hex"),
  sizeBytes: identity.size.toString(),
});

const inspectOpenedTargetCandidate = async (input: {
  readonly adapter: DarwinVouchedAdapter;
  readonly handle: FileHandle;
  readonly path: string;
  readonly pathMetadata: BigIntStats;
  readonly signal: AbortSignal;
  readonly user: PosixUser;
}): Promise<DarwinVouchedTargetIdentity> => {
  const openedMetadata = await input.handle.stat({ bigint: true });
  requireSafeMetadata(input, openedMetadata, input.user);
  const identity = identityOf(openedMetadata);
  if (!sameIdentity(input.pathMetadata, identity)) throw vouchError();
  const digest = await readTargetDigest(
    input.handle,
    openedMetadata.size,
    input.signal,
  );
  await requireUnchangedOpenedTarget(input, identity);
  if (skipsReread(input.adapter, openedMetadata, runningNode())) {
    hashedSkillsTargets.set(
      `${input.path}\0${digest.toString("hex")}`,
      identityKey(openedMetadata),
    );
  }
  return inspectedTargetIdentity(input.path, identity, digest);
};

const inspectTargetCandidate = async (
  target: VouchedTarget,
  user: PosixUser,
  signal: AbortSignal,
): Promise<DarwinVouchedTargetIdentity> => {
  const { path } = target;
  if (!isAbsolute(path) || resolve(path) !== path) throw vouchError();
  const pathMetadata = await lstat(path, { bigint: true });
  requireSafeMetadata(target, pathMetadata, user);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await inspectOpenedTargetCandidate({
      ...target,
      handle,
      pathMetadata,
      signal,
      user,
    });
  } finally {
    await handle.close();
  }
};

const expectedTarget = (
  expectation: DarwinVouchedTargetExpectation,
): VouchedTarget => ({
  adapter: expectation.adapter,
  path: expectation.executablePath,
});

const inspectTarget = async (
  expectation: DarwinVouchedTargetExpectation,
  user: PosixUser,
  signal: AbortSignal,
): Promise<{
  readonly handle: FileHandle;
  readonly identity: TargetIdentity;
}> => {
  const pathMetadata = await lstat(expectation.executablePath, {
    bigint: true,
  });
  requireSafeMetadata(expectedTarget(expectation), pathMetadata, user);
  const handle = await open(
    expectation.executablePath,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const identity = await readTargetIdentity({
      expectation,
      handle,
      pathMetadata,
      signal,
      user,
    });
    return { handle, identity };
  } catch (error) {
    await handle.close();
    throw error;
  }
};

const targetLease = (
  expectation: DarwinVouchedTargetExpectation,
  opened: { readonly handle: FileHandle; readonly identity: TargetIdentity },
  user: PosixUser,
): DarwinVouchedTargetLease => ({
  adapter: expectation.adapter,
  adapterVersion: expectation.adapterVersion,
  descriptor: opened.handle.fd,
  identity: opened.identity,
  path: expectation.executablePath,
  sandboxPolicyRevision: expectation.sandboxPolicyRevision,
  sha256: expectation.sha256,
  user,
  vouchPolicyRevision: expectation.vouchPolicyRevision,
});

export const inspectDarwinVouchedTarget = Effect.fn(
  "DarwinVouch.inspectTarget",
)(function* (
  path: string,
  adapter: DarwinVouchedAdapter,
): Effect.fn.Return<DarwinVouchedTargetIdentity, NodeRuntimeError> {
  const user = yield* readPosixUser;
  return yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "The requested executable is not admitted by the vouch policy.",
      ),
    try: (signal) => inspectTargetCandidate({ adapter, path }, user, signal),
  });
});

const retainExpectation = Effect.fnUntraced(function* (
  expectation: DarwinVouchedTargetExpectation,
): Effect.fn.Return<DarwinVouchedTargetLease, NodeRuntimeError, Scope.Scope> {
  const user = yield* readPosixUser;
  const opened = yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The requested executable is not admitted by the vouch policy.",
        ),
      try: (signal) => inspectTarget(expectation, user, signal),
    }),
    ({ handle }) => Effect.promise(() => handle.close()).pipe(Effect.ignore),
  );
  return targetLease(expectation, opened, user);
});

const ownerKindsAuthorizedFor = (
  expectation: DarwinVouchedTargetExpectation,
): boolean => {
  const allowed = authorizationOwnerKinds(expectation.adapter);
  return (
    expectation.ownerKinds.length > 0 &&
    expectation.ownerKinds.every((owner) => allowed.includes(owner))
  );
};

const validAuthorizationExpectation = (
  expectation: DarwinVouchedTargetExpectation,
): boolean =>
  ownerKindsAuthorizedFor(expectation) &&
  isAbsolute(expectation.executablePath) &&
  resolve(expectation.executablePath) === expectation.executablePath &&
  SHA256_HEX_PATTERN.test(expectation.sha256) &&
  expectation.adapterVersion.length > 0 &&
  expectation.sandboxPolicyRevision.length > 0 &&
  adapterFieldsValid(expectation) &&
  expectation.vouchPolicyRevision.length > 0;

export const retainDarwinVouchedAuthorizationTarget = Effect.fnUntraced(
  function* (
    expectation: DarwinVouchedTargetExpectation,
  ): Effect.fn.Return<DarwinVouchedTargetLease, NodeRuntimeError, Scope.Scope> {
    if (!validAuthorizationExpectation(expectation))
      return yield* Effect.fail(vouchError());
    return yield* retainExpectation(expectation);
  },
);

export const verifyRetainedDarwinVouchedTargetPath = (
  lease: DarwinVouchedTargetLease,
): void => {
  try {
    const openedMetadata = fstatSync(lease.descriptor, { bigint: true });
    const pathMetadata = lstatSync(lease.path, { bigint: true });
    if (
      !sameIdentity(openedMetadata, lease.identity) ||
      !sameIdentity(pathMetadata, lease.identity)
    ) {
      throw vouchError();
    }
    requireSafeMetadata(lease, openedMetadata, lease.user);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "transport_failed",
      "The requested executable is not admitted by the vouch policy.",
    );
  }
};

export const openDarwinVouchedTarget = Effect.fnUntraced(function* (
  request: RegisteredProcessResourceLaunchRequest,
  expectations: readonly DarwinVouchedTargetExpectation[],
): Effect.fn.Return<DarwinVouchedTargetLease, NodeRuntimeError, Scope.Scope> {
  const expectation = yield* Effect.try({
    catch: () => vouchError(),
    try: () => expectationFor(request, expectations),
  });
  return yield* retainExpectation(expectation);
});
