import { type BigIntStats, lstatSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { Effect, type FileSystem, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

export const skillsPackageLimits = Object.freeze({
  maximumEntries: 4096,
  maximumFileBytes: 8 * 1024 * 1024,
  maximumTotalBytes: 16 * 1024 * 1024,
});

/** Code and manifests run or steer the CLI; documentation and type files do not. */
export const EXECUTABLE_FILE = /\.(?:c?js|mjs|json)$/u;

export const manifestSchema = Schema.fromJsonString(
  Schema.Struct({
    bin: Schema.optionalKey(Schema.Unknown),
    dependencies: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Unknown),
    ),
    name: Schema.optionalKey(Schema.Unknown),
    version: Schema.optionalKey(Schema.Unknown),
  }),
);
export type Manifest = typeof manifestSchema.Type;

export const refused = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The bundled Skills CLI does not match the package this Node was built with.",
  );

export const fail = Effect.fail(refused());

/** Owned by this user or root, and writable by nobody else. */
const safeOwner = (metadata: BigIntStats): boolean => {
  const user = process.getuid?.();
  return (
    (user === undefined ||
      Number(metadata.uid) === user ||
      Number(metadata.uid) === 0) &&
    (Number(metadata.mode) & 0o022) === 0
  );
};

type NodeKind = "directory" | "file";

const kindOf = (metadata: BigIntStats): NodeKind | undefined => {
  if (metadata.isFile()) return "file";
  return metadata.isDirectory() ? "directory" : undefined;
};

/** The no-follow kind and size of one path; a link, device or unsafe owner fails. */
export const inspectNode = (path: string, expected?: NodeKind) =>
  Effect.try({
    catch: refused,
    try: () => {
      const metadata = lstatSync(path, { bigint: true });
      const kind = kindOf(metadata);
      if (
        kind === undefined ||
        (expected !== undefined && kind !== expected) ||
        !safeOwner(metadata)
      ) {
        throw refused();
      }
      return { kind, size: metadata.size };
    },
  });

export const insideDirectory = (base: string, path: string): boolean => {
  const from = relative(base, path);
  return from !== "" && !from.startsWith("..") && !isAbsolute(from);
};

const MAXIMUM_MANIFEST_BYTES = 1024 * 1024;

export const readManifest = (fs: FileSystem.FileSystem, root: string) => {
  const path = join(root, "package.json");
  return inspectNode(path, "file").pipe(
    Effect.filterOrFail(
      ({ size }) => size <= BigInt(MAXIMUM_MANIFEST_BYTES),
      refused,
    ),
    Effect.flatMap(() => fs.readFileString(path)),
    Effect.flatMap(Schema.decodeUnknownEffect(manifestSchema)),
  );
};

export const dependencyNames = (manifest: Manifest): string[] =>
  Object.keys(manifest.dependencies ?? {}).toSorted();
