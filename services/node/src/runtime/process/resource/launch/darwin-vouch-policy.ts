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

const maximumVouchedTargetBytes = 256 * 1024 * 1024;
const targetDigestChunkBytes = 64 * 1024;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
const POSIX_WRITABLE_BY_OTHERS = 0o022;
const POSIX_EXECUTABLE = 0o100;

export type DarwinVouchedAdapter =
  "claude-code" | "codex" | "git" | "pi-rpc" | "terminal";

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
    case "git":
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
  readonly vouchPolicyRevision: string;
};

type TargetIdentity = {
  readonly changedAtNanoseconds: bigint;
  readonly device: bigint;
  readonly inode: bigint;
  readonly modifiedAtNanoseconds: bigint;
  readonly size: bigint;
};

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

const safeOwner = (metadata: BigIntStats): boolean =>
  metadata.uid === 0n ||
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const safeLinkCount = (metadata: BigIntStats): boolean =>
  metadata.uid === 0n ? metadata.nlink > 0n : metadata.nlink === 1n;

const safeMetadata = (metadata: BigIntStats): boolean =>
  metadata.isFile() &&
  !metadata.isSymbolicLink() &&
  safeLinkCount(metadata) &&
  metadata.size > 0n &&
  metadata.size <= BigInt(maximumVouchedTargetBytes) &&
  safeOwner(metadata) &&
  (Number(metadata.mode) & POSIX_WRITABLE_BY_OTHERS) === 0 &&
  (Number(metadata.mode) & POSIX_EXECUTABLE) !== 0;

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
    case "terminal":
      return ownerKind === "interactive-terminal";
    case "claude-code":
    case "codex":
    case "pi-rpc":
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
  readonly currentMetadata: BigIntStats;
  readonly digest: Buffer;
  readonly expectedDigest: string;
  readonly openedMetadata: BigIntStats;
  readonly pathMetadata: BigIntStats;
};

const validateTargetIdentity = (
  input: TargetIdentityVerification,
): TargetIdentity => {
  const identity = identityOf(input.openedMetadata);
  if (
    !safeMetadata(input.openedMetadata) ||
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
}): Promise<TargetIdentity> =>
  validateTargetIdentity({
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
    pathMetadata: input.pathMetadata,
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
  readonly handle: FileHandle;
  readonly path: string;
  readonly pathMetadata: BigIntStats;
  readonly signal: AbortSignal;
}): Promise<DarwinVouchedTargetIdentity> => {
  const openedMetadata = await input.handle.stat({ bigint: true });
  const identity = identityOf(openedMetadata);
  if (
    !safeMetadata(openedMetadata) ||
    !sameIdentity(input.pathMetadata, identity)
  )
    throw vouchError();
  const digest = await readTargetDigest(
    input.handle,
    openedMetadata.size,
    input.signal,
  );
  await requireUnchangedOpenedTarget(input, identity);
  return inspectedTargetIdentity(input.path, identity, digest);
};

const inspectTargetCandidate = async (
  path: string,
  signal: AbortSignal,
): Promise<DarwinVouchedTargetIdentity> => {
  if (!isAbsolute(path) || resolve(path) !== path) throw vouchError();
  const pathMetadata = await lstat(path, { bigint: true });
  if (!safeMetadata(pathMetadata)) throw vouchError();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await inspectOpenedTargetCandidate({
      handle,
      path,
      pathMetadata,
      signal,
    });
  } finally {
    await handle.close();
  }
};

const inspectTarget = async (
  expectation: DarwinVouchedTargetExpectation,
  signal: AbortSignal,
): Promise<{
  readonly handle: FileHandle;
  readonly identity: TargetIdentity;
}> => {
  const pathMetadata = await lstat(expectation.executablePath, {
    bigint: true,
  });
  if (!safeMetadata(pathMetadata)) throw vouchError();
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
    });
    return { handle, identity };
  } catch (error) {
    await handle.close();
    throw error;
  }
};

const targetLease = (
  expectation: DarwinVouchedTargetExpectation,
  handle: FileHandle,
  identity: TargetIdentity,
): DarwinVouchedTargetLease => ({
  adapter: expectation.adapter,
  adapterVersion: expectation.adapterVersion,
  descriptor: handle.fd,
  identity,
  path: expectation.executablePath,
  sandboxPolicyRevision: expectation.sandboxPolicyRevision,
  sha256: expectation.sha256,
  vouchPolicyRevision: expectation.vouchPolicyRevision,
});

export const inspectDarwinVouchedTarget = Effect.fn(
  "DarwinVouch.inspectTarget",
)(function* (
  path: string,
): Effect.fn.Return<DarwinVouchedTargetIdentity, NodeRuntimeError> {
  return yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "The requested executable is not admitted by the vouch policy.",
      ),
    try: (signal) => inspectTargetCandidate(path, signal),
  });
});

const retainExpectation = Effect.fnUntraced(function* (
  expectation: DarwinVouchedTargetExpectation,
): Effect.fn.Return<DarwinVouchedTargetLease, NodeRuntimeError, Scope.Scope> {
  const opened = yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The requested executable is not admitted by the vouch policy.",
        ),
      try: (signal) => inspectTarget(expectation, signal),
    }),
    ({ handle }) => Effect.promise(() => handle.close()).pipe(Effect.ignore),
  );
  return targetLease(expectation, opened.handle, opened.identity);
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
      !safeMetadata(openedMetadata) ||
      !safeMetadata(pathMetadata) ||
      !sameIdentity(openedMetadata, lease.identity) ||
      !sameIdentity(pathMetadata, lease.identity)
    ) {
      throw vouchError();
    }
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
