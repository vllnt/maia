import { createHash, timingSafeEqual } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import { Effect, type Scope } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import {
  PROCESS_HOST_PROTOCOL_VERSION,
  type ProcessHostTargetTriple,
} from "../protocol/index.js";

const maximumNativeHostArtifactBytes = 4 * 1024 * 1024;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
const POSIX_WRITABLE_BY_OTHERS = 0o022;
const POSIX_EXECUTABLE = 0o100;

export type NativeProcessHostArtifactExpectation = {
  readonly basename: string;
  readonly nodeExecutablePath: string;
  readonly protocolVersion: number;
  readonly sha256: string;
  readonly targetTriple: ProcessHostTargetTriple;
};

/**
 * Private inspected lease passed to the target-specific bootstrap. Platform
 * signature/ACL checks and descriptor-bound launch remain bootstrap gates; an
 * artifact lease alone never enables a platform.
 */
export type NativeProcessHostArtifactLease = {
  readonly changedAtNanoseconds: bigint;
  readonly descriptor: number;
  readonly device: bigint;
  readonly inode: bigint;
  readonly modifiedAtNanoseconds: bigint;
  readonly path: string;
  readonly sha256: string;
  readonly size: bigint;
  readonly targetTriple: ProcessHostTargetTriple;
};

type ArtifactIdentity = {
  readonly changedAtNanoseconds: bigint;
  readonly device: bigint;
  readonly inode: bigint;
  readonly modifiedAtNanoseconds: bigint;
  readonly size: bigint;
};

const artifactError = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    "The Maia native process-host artifact is not qualified.",
  );

const ownedByCurrentUser = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const safeArtifactMetadata = (metadata: BigIntStats): boolean =>
  metadata.isFile() &&
  !metadata.isSymbolicLink() &&
  metadata.nlink === 1n &&
  metadata.size > 0n &&
  metadata.size <= BigInt(maximumNativeHostArtifactBytes) &&
  ownedByCurrentUser(metadata) &&
  (process.platform === "win32" ||
    ((Number(metadata.mode) & POSIX_WRITABLE_BY_OTHERS) === 0 &&
      (Number(metadata.mode) & POSIX_EXECUTABLE) !== 0));

const identityOf = (metadata: BigIntStats): ArtifactIdentity => ({
  changedAtNanoseconds: metadata.ctimeNs,
  device: metadata.dev,
  inode: metadata.ino,
  modifiedAtNanoseconds: metadata.mtimeNs,
  size: metadata.size,
});

const sameIdentity = (
  metadata: BigIntStats,
  identity: ArtifactIdentity,
): boolean =>
  metadata.ctimeNs === identity.changedAtNanoseconds &&
  metadata.dev === identity.device &&
  metadata.ino === identity.inode &&
  metadata.mtimeNs === identity.modifiedAtNanoseconds &&
  metadata.size === identity.size;

const expectedArtifactPath = (
  expectation: NativeProcessHostArtifactExpectation,
): string => {
  if (
    !isAbsolute(expectation.nodeExecutablePath) ||
    expectation.basename.length === 0 ||
    basename(expectation.basename) !== expectation.basename ||
    expectation.protocolVersion !== PROCESS_HOST_PROTOCOL_VERSION ||
    !SHA256_HEX_PATTERN.test(expectation.sha256)
  ) {
    throw artifactError();
  }
  return resolve(dirname(expectation.nodeExecutablePath), expectation.basename);
};

const digestMatches = (actual: Buffer, expected: string): boolean => {
  const expectedBytes = Buffer.from(expected, "hex");
  return (
    actual.byteLength === expectedBytes.byteLength &&
    timingSafeEqual(actual, expectedBytes)
  );
};

const openArtifactHandle = async (
  path: string,
  pathMetadata: BigIntStats,
): Promise<{
  readonly handle: FileHandle;
  readonly identity: ArtifactIdentity;
}> => {
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const handle = await open(path, flags);
  const openedMetadata = await handle.stat({ bigint: true });
  const identity = identityOf(openedMetadata);
  if (
    !safeArtifactMetadata(openedMetadata) ||
    !sameIdentity(pathMetadata, identity)
  ) {
    await handle.close();
    throw artifactError();
  }
  return { handle, identity };
};

const verifyArtifactContent = async (input: {
  readonly expectedDigest: string;
  readonly handle: FileHandle;
  readonly identity: ArtifactIdentity;
  readonly path: string;
}): Promise<void> => {
  const content = await input.handle.readFile();
  const digest = createHash("sha256").update(content).digest();
  const currentPathMetadata = await lstat(input.path, { bigint: true });
  if (
    !digestMatches(digest, input.expectedDigest) ||
    !sameIdentity(currentPathMetadata, input.identity)
  ) {
    throw artifactError();
  }
};

const artifactLease = (input: {
  readonly expectation: NativeProcessHostArtifactExpectation;
  readonly handle: FileHandle;
  readonly identity: ArtifactIdentity;
  readonly path: string;
}): NativeProcessHostArtifactLease => ({
  ...input.identity,
  descriptor: input.handle.fd,
  path: input.path,
  sha256: input.expectation.sha256,
  targetTriple: input.expectation.targetTriple,
});

const inspectOpenedArtifact = async (
  expectation: NativeProcessHostArtifactExpectation,
): Promise<{
  readonly handle: FileHandle;
  readonly lease: NativeProcessHostArtifactLease;
}> => {
  const path = expectedArtifactPath(expectation);
  const pathMetadata = await lstat(path, { bigint: true });
  if (!safeArtifactMetadata(pathMetadata)) throw artifactError();
  const { handle, identity } = await openArtifactHandle(path, pathMetadata);
  try {
    await verifyArtifactContent({
      expectedDigest: expectation.sha256,
      handle,
      identity,
      path,
    });
    return {
      handle,
      lease: artifactLease({ expectation, handle, identity, path }),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
};

export const openNativeProcessHostArtifact = Effect.fnUntraced(function* (
  expectation: NativeProcessHostArtifactExpectation,
): Effect.fn.Return<
  NativeProcessHostArtifactLease,
  NodeRuntimeError,
  Scope.Scope
> {
  const opened = yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "path_invalid",
          "The Maia native process-host artifact is not qualified.",
        ),
      try: () => inspectOpenedArtifact(expectation),
    }),
    ({ handle }) => Effect.promise(() => handle.close()).pipe(Effect.ignore),
  );
  return opened.lease;
});
