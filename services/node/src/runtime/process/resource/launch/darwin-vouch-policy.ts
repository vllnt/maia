import { createHash, timingSafeEqual } from "node:crypto";
import { type BigIntStats, constants, fstatSync, lstatSync } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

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
const targetDigestChunkBytes = 64 * 1024;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
const POSIX_EXECUTABLE = 0o100;
const POSIX_PERMISSIONS = 0o7777;

export type DarwinVouchedAdapter =
  | "claude-code"
  | "codex"
  | "git"
  | "pi-rpc"
  | "security"
  | "skills"
  | "systemd-creds"
  | "terminal";

/** The policy vouches a harness CLI at whatever size its vendor ships (D-145). */
const harnessAdapters: ReadonlySet<DarwinVouchedAdapter> = new Set([
  "claude-code",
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
    case "claude-code":
      return ["claude-code-session"];
    case "codex":
      return ["codex-probe", "codex-session"];
    case "pi-rpc":
      return ["pi-rpc-probe", "pi-rpc-session"];
    case "skills":
      return ["skills-listing"];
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
  const { path } = target;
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
    case "git":
      return ownerKind === "git-inspection";
    case "security":
    case "systemd-creds":
      return ownerKind === "secret-store";
    case "terminal":
      return ownerKind === "interactive-terminal";
    case "claude-code":
    case "codex":
    case "pi-rpc":
    case "skills":
      return authorizationOwnerKinds(expectation.adapter).includes(ownerKind);
  }
};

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
    case "skills":
    case "systemd-creds":
      return request.selectedTier === "hard_containment";
    case "terminal":
      return request.selectedTier === "local_user_interactive_terminal";
    case "claude-code":
    case "codex":
      // Hard containment (Linux cgroup v2) is strictly stronger than the
      // macOS cooperative tier that vouches these vendor adapters.
      return (
        request.selectedTier === "cooperative_multi_pgid" ||
        request.selectedTier === "hard_containment"
      );
    case "pi-rpc":
      return request.selectedTier === "cooperative_pi_rpc_conversation";
  }
};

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
    !isAbsolute(expectation.executablePath) ||
    resolve(expectation.executablePath) !== expectation.executablePath ||
    !SHA256_HEX_PATTERN.test(expectation.sha256) ||
    expectation.adapterVersion.length === 0 ||
    expectation.sandboxPolicyRevision.length === 0 ||
    (expectation.adapter === "pi-rpc" &&
      (expectation.conversationPolicyRevision === undefined ||
        expectation.conversationPolicyRevision.length === 0)) ||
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

const readTargetIdentity = async (input: {
  readonly expectation: DarwinVouchedTargetExpectation;
  readonly handle: FileHandle;
  readonly pathMetadata: BigIntStats;
  readonly signal: AbortSignal;
  readonly user: PosixUser;
}): Promise<TargetIdentity> =>
  validateTargetIdentity({
    adapter: input.expectation.adapter,
    currentMetadata: await lstat(input.expectation.executablePath, {
      bigint: true,
    }),
    digest: await readTargetDigest(
      input.handle,
      input.pathMetadata.size,
      input.signal,
    ),
    expectedDigest: input.expectation.sha256,
    openedMetadata: await input.handle.stat({ bigint: true }),
    path: input.expectation.executablePath,
    pathMetadata: input.pathMetadata,
    user: input.user,
  });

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
  (expectation.adapter !== "pi-rpc" ||
    (expectation.conversationPolicyRevision !== undefined &&
      expectation.conversationPolicyRevision.length > 0)) &&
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
