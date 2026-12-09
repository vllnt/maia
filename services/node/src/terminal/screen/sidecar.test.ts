import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  developmentRootFromNodeExecutable,
  resolveScreenBinary,
  spawnScreenSidecar,
} from "./sidecar.js";

const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

const temporaryRoots: string[] = [];

const makeTemporaryDirectory = async () => {
  const directory = await mkdtemp(join(tmpdir(), "maia-screen-sidecar-"));
  temporaryRoots.push(directory);
  return directory;
};

afterEach(async () => {
  const pending = temporaryRoots.splice(0);
  await Promise.all(
    pending.map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe("maia-screen binary resolution and safety", () => {
  it("reports unavailable cleanly when no binary exists", async () => {
    const root = await makeTemporaryDirectory();
    const exit = await Effect.runPromiseExit(
      resolveScreenBinary({
        nodeExecutablePath: join(root, "maia-node.mjs"),
      }).pipe(Effect.provide(platformLayer)),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      const error = exit.cause.reasons[0];
      expect(error && "error" in error ? error.error.code : undefined).toBe(
        "command_not_implemented",
      );
    }
  });

  it("rejects symlinks, group-writable, world-writable, and non-executable files", async () => {
    const root = await makeTemporaryDirectory();
    const realBin = join(root, "real-bin");
    await writeFile(realBin, "#!/bin/sh\n", { mode: 0o755 });
    const linkBin = join(root, "link-bin");
    await symlink(realBin, linkBin);

    const checkRejected = async (candidate: string, pattern: RegExp) => {
      const result = await Effect.runPromise(
        Effect.result(
          resolveScreenBinary({
            resolveBinary: () => Effect.succeed(candidate),
          }).pipe(Effect.provide(platformLayer)),
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.code).toBe("transport_failed");
        expect(result.failure.retryable).toBe(false);
        expect(result.failure.message).toMatch(pattern);
      }
    };

    await checkRejected(linkBin, /symlink/iu);

    const groupWritable = join(root, "group-writable");
    await writeFile(groupWritable, "#!/bin/sh\n");
    await chmod(groupWritable, 0o775);
    await checkRejected(groupWritable, /writable/iu);

    const worldWritable = join(root, "world-writable");
    await writeFile(worldWritable, "#!/bin/sh\n");
    await chmod(worldWritable, 0o757);
    await checkRejected(worldWritable, /writable/iu);

    const nonExec = join(root, "non-exec");
    await writeFile(nonExec, "#!/bin/sh\n");
    await chmod(nonExec, 0o644);
    await checkRejected(nonExec, /executable/iu);

    // Owner-writable 0755 regular file passes verification.
    await chmod(realBin, 0o755);
    const resolved = await Effect.runPromise(
      resolveScreenBinary({
        resolveBinary: () => Effect.succeed(realBin),
      }).pipe(Effect.provide(platformLayer)),
    );
    expect(resolved).toBe(realBin);
  });

  it("derives developmentRoot for non-release source node paths", () => {
    expect(
      developmentRootFromNodeExecutable(
        "/repo/services/node/dist/bin/maia-node.mjs",
      ),
    ).toBe("/repo");
    expect(
      developmentRootFromNodeExecutable(
        "/repo/services/node/dist/bin/maia-node.mjs",
        "deadbeef",
      ),
    ).toBeUndefined();
    expect(
      developmentRootFromNodeExecutable("/usr/local/lib/maia/maia-node.mjs"),
    ).toBeUndefined();
  });

  it("rejects oversized stdout frames from a misbehaving sidecar", async () => {
    const root = await makeTemporaryDirectory();
    const noisy = join(root, "noisy-screen");
    await writeFile(
      noisy,
      `#!/usr/bin/env node\nprocess.stdin.once('data', () => process.stdout.write('x'.repeat(800 * 1024) + '\\n'));\n`,
    );
    await chmod(noisy, 0o755);
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawnScreenSidecar({
            resolveBinary: () => Effect.succeed(noisy),
          });
          return yield* Effect.result(
            handle.send({ cols: 80, id: "t1", op: "open", rows: 24 }),
          ).pipe(Effect.ensuring(handle.close));
        }),
      ).pipe(Effect.provide(platformLayer)),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.code).toBe("frame_invalid");
      expect(result.failure.message).toMatch(/768 KiB/u);
    }
  });
});
