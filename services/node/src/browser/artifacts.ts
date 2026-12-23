import { createHash } from "node:crypto";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Layer, Option } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION } from "./host/index.js";

export type BrowserArtifact = {
  readonly artifactId: string;
  readonly bytes: number;
  readonly sha256: string;
};

const ARTIFACT_PATTERN = /^artifact_[0-9a-f-]{36}\.png$/u;

/** Removes the Session's oldest screenshots beyond the per-Session limit, never `keep`. */
const prune = Effect.fn("Browser.pruneArtifacts")(function* (
  directory: string,
  keep: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const listed = yield* fileSystem.readDirectory(directory);
  const names = listed.filter((name) => ARTIFACT_PATTERN.test(name));
  if (names.length <= MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION) return;
  const dated = yield* Effect.forEach(names, (name) =>
    Effect.map(fileSystem.stat(join(directory, name)), (info) => ({
      name,
      time: Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      }),
    })),
  );
  const oldest = dated
    .filter(({ name }) => name !== keep)
    .toSorted((left, right) => left.time - right.time)
    .slice(0, names.length - MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION);
  yield* Effect.forEach(
    oldest,
    ({ name }) => fileSystem.remove(join(directory, name), { force: true }),
    { discard: true },
  );
});

/** A screenshot to store, and the stored one its pair names as before, which pruning keeps. */
export type BrowserArtifactInput = {
  readonly keep?: string;
  readonly png: Uint8Array;
};

const write = Effect.fn("Browser.storeArtifact")(function* (
  root: string,
  sessionId: string,
  { keep, png }: BrowserArtifactInput,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const crypto = yield* SecureRandom.SecureRandom;
  const directory = join(root, sessionId);
  yield* fileSystem.makeDirectory(directory, { mode: 0o700, recursive: true });
  const artifactId = `artifact_${yield* crypto.uuidV4()}`;
  yield* fileSystem.writeFile(join(directory, `${artifactId}.png`), png, {
    flag: "wx",
    mode: 0o600,
  });
  yield* prune(directory, keep === undefined ? undefined : `${keep}.png`);
  return {
    artifactId,
    bytes: png.byteLength,
    sha256: createHash("sha256").update(png).digest("hex"),
  };
});

/**
 * Stores a screenshot as the Session's artifact under the Node's state
 * directory, readable by the Node's user alone, and keeps the newest
 * {@link MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION}, plus `keep`: the before
 * capture of the pair this screenshot completes.
 */
export const storeBrowserArtifact = (
  root: string,
  sessionId: string,
  input: BrowserArtifactInput,
): Effect.Effect<BrowserArtifact, NodeRuntimeError> =>
  write(root, sessionId, input).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Node could not store the screenshot.",
      ),
    ),
    Effect.provide(Layer.merge(NodeFileSystem.layer, NodeCrypto.layer)),
  );

/** A PNG's size in pixels, from its header; none for bytes that are not a PNG. */
export const pngSize = (
  png: Uint8Array,
): undefined | { readonly height: number; readonly width: number } => {
  if (png.byteLength < 24) return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { height: view.getUint32(20), width: view.getUint32(16) };
};

/**
 * A Session's stored screenshot, or none when the Node pruned it, never
 * stored it or cannot read it.
 */
export const readBrowserArtifact = (
  root: string,
  sessionId: string,
  artifactId: string,
): Effect.Effect<Option.Option<Uint8Array>> => {
  const name = `${artifactId}.png`;
  if (!ARTIFACT_PATTERN.test(name)) return Effect.succeedNone;
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.readFile(join(root, sessionId, name));
  }).pipe(
    Effect.map(Option.some),
    Effect.orElseSucceed(Option.none<Uint8Array>),
    Effect.provide(NodeFileSystem.layer),
  );
};
