import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";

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
const prune = async (directory: string): Promise<void> => {
  const names = (await readdir(directory)).filter((name) =>
    ARTIFACT_PATTERN.test(name),
  );
  if (names.length <= MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      time: (await stat(join(directory, name))).mtimeMs,
    })),
  );
  const oldest = dated
    .toSorted((left, right) => left.time - right.time)
    .slice(0, names.length - MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION);
  await Promise.all(
    oldest.map(({ name }) => rm(join(directory, name), { force: true })),
  );
};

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
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Node could not store the screenshot.",
      ),
    try: async () => {
      const directory = join(root, sessionId);
      await mkdir(directory, { mode: 0o700, recursive: true });
      const artifactId = `artifact_${randomUUID()}`;
      await writeFile(join(directory, `${artifactId}.png`), png, {
        flag: "wx",
        mode: 0o600,
      });
      await prune(directory);
      return {
        artifactId,
        bytes: png.byteLength,
        sha256: createHash("sha256").update(png).digest("hex"),
      };
    },
  });
