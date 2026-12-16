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

import { MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION } from "./policy.js";

export type BrowserArtifact = {
  readonly artifactId: string;
  readonly bytes: number;
  readonly sha256: string;
};

const ARTIFACT_PATTERN = /^artifact_[0-9a-f-]{36}\.png$/u;

/** Removes the Session's oldest screenshots beyond the per-Session limit. */
const prune = Effect.fn("Browser.pruneArtifacts")(function* (
  directory: string,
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
    .toSorted((left, right) => left.time - right.time)
    .slice(0, names.length - MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION);
  yield* Effect.forEach(
    oldest,
    ({ name }) => fileSystem.remove(join(directory, name), { force: true }),
    { discard: true },
  );
});

const write = Effect.fn("Browser.storeArtifact")(function* (
  root: string,
  sessionId: string,
  png: Uint8Array,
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
  yield* prune(directory);
  return {
    artifactId,
    bytes: png.byteLength,
    sha256: createHash("sha256").update(png).digest("hex"),
  };
});

/**
 * Stores a screenshot as the Session's artifact under the Node's state
 * directory, readable by the Node's user alone, and keeps the newest
 * {@link MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION}.
 */
export const storeBrowserArtifact = (
  root: string,
  sessionId: string,
  png: Uint8Array,
): Effect.Effect<BrowserArtifact, NodeRuntimeError> =>
  write(root, sessionId, png).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Node could not store the screenshot.",
      ),
    ),
    Effect.provide(Layer.merge(NodeFileSystem.layer, NodeCrypto.layer)),
  );

/**
 * The SHA-256 of a Session's stored screenshot, or none when the Node
 * pruned it, never stored it or cannot read it.
 */
export const readBrowserArtifactDigest = (
  root: string,
  sessionId: string,
  artifactId: string,
): Effect.Effect<Option.Option<string>> => {
  const name = `${artifactId}.png`;
  if (!ARTIFACT_PATTERN.test(name)) return Effect.succeedNone;
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.readFile(join(root, sessionId, name));
  }).pipe(
    Effect.map((png) =>
      Option.some(createHash("sha256").update(png).digest("hex")),
    ),
    Effect.orElseSucceed(Option.none<string>),
    Effect.provide(NodeFileSystem.layer),
  );
};
