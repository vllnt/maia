import { timingSafeEqual } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";

import {
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  nodeApiConnectionDescriptorSchema,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

export type OwnerEvidence = string;

export type OwnerAuthority = {
  readonly capture: Effect.Effect<OwnerEvidence, NodeRuntimeError>;
  readonly verify: (
    evidence: OwnerEvidence,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type OwnerAuthorityInput = {
  readonly credentialPath: string;
  readonly descriptorPath: string;
  readonly epoch: string;
  readonly profile: string;
  readonly readCredential: Effect.Effect<string, NodeRuntimeError>;
  readonly runtimeDirectory: string;
  readonly token: string;
};

type PathKind = "directory" | "file";

const PRIVATE_MODE_MASK = 0o077;
const unavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "bootstrap_authority_unavailable",
    "The OS-account ownership of the profile could not be verified.",
  );
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const ownedByCurrentAccount = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const privateEntry = (metadata: BigIntStats, kind: PathKind): boolean =>
  (kind === "directory" ? metadata.isDirectory() : metadata.isFile()) &&
  !metadata.isSymbolicLink() &&
  (kind === "directory" || metadata.nlink === 1n) &&
  ownedByCurrentAccount(metadata) &&
  (process.platform === "win32" ||
    (Number(metadata.mode) & PRIVATE_MODE_MASK) === 0);

const fingerprintOf = (metadata: BigIntStats): string =>
  [
    metadata.dev,
    metadata.ino,
    metadata.uid,
    metadata.mode,
    metadata.size,
    metadata.mtimeNs,
    metadata.ctimeNs,
    metadata.birthtimeNs,
  ]
    .map((value) => value.toString())
    .join(":");

const inspect = (path: string, kind: PathKind) =>
  Effect.tryPromise({
    catch: unavailable,
    try: () => lstat(path, { bigint: true }),
  }).pipe(
    Effect.flatMap((metadata) =>
      privateEntry(metadata, kind)
        ? Effect.succeed(fingerprintOf(metadata))
        : Effect.fail(unavailable()),
    ),
  );

const readDescriptorText = (handle: FileHandle) =>
  Effect.tryPromise({
    catch: unavailable,
    try: () =>
      handle.read(
        Buffer.alloc(MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES + 1),
        0,
        MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES + 1,
        0,
      ),
  }).pipe(
    Effect.flatMap(({ buffer, bytesRead }) =>
      bytesRead > MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES
        ? Effect.fail(unavailable())
        : Effect.succeed(buffer.toString("utf8", 0, bytesRead)),
    ),
  );

const readDescriptor = (path: string) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: unavailable,
      try: () =>
        open(
          path,
          process.platform === "win32"
            ? constants.O_RDONLY
            : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        ),
    }),
    readDescriptorText,
    (handle) => Effect.promise(() => handle.close()),
  );

const sameSecret = (left: string, right: string): boolean => {
  const first = Buffer.from(left, "utf8");
  const second = Buffer.from(right, "utf8");
  return (
    first.byteLength === second.byteLength && timingSafeEqual(first, second)
  );
};

const requireCredential = (input: OwnerAuthorityInput) =>
  inspect(input.credentialPath, "file").pipe(
    Effect.flatMap((before) =>
      input.readCredential.pipe(
        Effect.mapError(unavailable),
        Effect.filterOrFail(
          (stored) => sameSecret(stored, input.token),
          unavailable,
        ),
        Effect.andThen(inspect(input.credentialPath, "file")),
        Effect.filterOrFail((after) => after === before, unavailable),
      ),
    ),
  );

const requireDescriptor = (input: OwnerAuthorityInput) =>
  inspect(input.descriptorPath, "file").pipe(
    Effect.flatMap((before) =>
      readDescriptor(input.descriptorPath).pipe(
        Effect.flatMap((text) =>
          Effect.try({
            catch: unavailable,
            try: () =>
              nodeApiConnectionDescriptorSchema.parse(decodeJson(text)),
          }),
        ),
        Effect.filterOrFail(
          (descriptor) =>
            descriptor.instanceId === input.epoch &&
            descriptor.pid === process.pid &&
            descriptor.profile === input.profile &&
            descriptor.credentialPath === input.credentialPath,
          unavailable,
        ),
        Effect.andThen(inspect(input.descriptorPath, "file")),
        Effect.filterOrFail((after) => after === before, unavailable),
      ),
    ),
  );

export const makeOwnerAuthority = (
  input: OwnerAuthorityInput,
): OwnerAuthority => {
  const capture = Effect.all([
    inspect(input.runtimeDirectory, "directory"),
    requireCredential(input),
    requireDescriptor(input),
  ]).pipe(Effect.map((parts) => parts.join("|")));
  return {
    capture,
    verify: (evidence) =>
      capture.pipe(
        Effect.filterOrFail((current) => current === evidence, unavailable),
        Effect.asVoid,
      ),
  };
};
