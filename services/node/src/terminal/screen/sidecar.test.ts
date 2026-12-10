import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { ByteSize, Effect, FileSystem, Layer, Option } from "effect";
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
  await chmod(directory, 0o700);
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

  it("rejects symlinks, writable binaries, non-executable files, and unsafe ancestor directories", async () => {
    const root = await makeTemporaryDirectory();
    const realBin = join(root, "real-bin");
    await writeFile(realBin, "#!/bin/sh\n");
    await chmod(realBin, 0o755);
    const linkBin = join(root, "link-bin");
    await symlink(realBin, linkBin);

    const checkRejected = async (
      options: Parameters<typeof resolveScreenBinary>[0],
      pattern: RegExp,
    ) => {
      const result = await Effect.runPromise(
        Effect.result(
          resolveScreenBinary(options).pipe(Effect.provide(platformLayer)),
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.code).toBe("transport_failed");
        expect(result.failure.retryable).toBe(false);
        expect(result.failure.message).toMatch(pattern);
      }
    };

    await checkRejected(
      { resolveBinary: () => Effect.succeed(linkBin) },
      /symlink/iu,
    );

    const groupWritable = join(root, "group-writable");
    await writeFile(groupWritable, "#!/bin/sh\n");
    await chmod(groupWritable, 0o775);
    await checkRejected(
      { resolveBinary: () => Effect.succeed(groupWritable) },
      /writable/iu,
    );

    const worldWritable = join(root, "world-writable");
    await writeFile(worldWritable, "#!/bin/sh\n");
    await chmod(worldWritable, 0o757);
    await checkRejected(
      { resolveBinary: () => Effect.succeed(worldWritable) },
      /writable/iu,
    );

    const nonExec = join(root, "non-exec");
    await writeFile(nonExec, "#!/bin/sh\n");
    await chmod(nonExec, 0o644);
    await checkRejected(
      { resolveBinary: () => Effect.succeed(nonExec) },
      /executable/iu,
    );

    // Group-writable parent directory fails closed.
    const writableDirectory = join(root, "writable-dir");
    await mkdir(writableDirectory);
    await chmod(writableDirectory, 0o775);
    const insideWritable = join(writableDirectory, "maia-screen");
    await writeFile(insideWritable, "#!/bin/sh\n");
    await chmod(insideWritable, 0o755);
    await checkRejected(
      { resolveBinary: () => Effect.succeed(insideWritable) },
      /parent directory.*writable/iu,
    );

    // Symlinked ancestor directory under developmentRoot fails closed.
    const targetReal = join(root, "real-target");
    await mkdir(join(targetReal, "release"), { recursive: true });
    await chmod(targetReal, 0o755);
    await chmod(join(targetReal, "release"), 0o755);
    const targetBin = join(targetReal, "release", "maia-screen");
    await writeFile(targetBin, "#!/bin/sh\n");
    await chmod(targetBin, 0o755);
    await symlink(targetReal, join(root, "target"));
    await checkRejected({ developmentRoot: root }, /symlink/iu);

    // Reject a symlink at trustedRoot itself (both injected parent and developmentRoot).
    const linkRoot = join(root, "link-root");
    await symlink(join(targetReal, "release"), linkRoot);
    await checkRejected(
      { resolveBinary: () => Effect.succeed(join(linkRoot, "maia-screen")) },
      /symlink/iu,
    );
    const realDevelopmentRoot = join(root, "real-dev-root");
    await mkdir(join(realDevelopmentRoot, "target", "release"), {
      recursive: true,
    });
    await chmod(realDevelopmentRoot, 0o755);
    await chmod(join(realDevelopmentRoot, "target"), 0o755);
    await chmod(join(realDevelopmentRoot, "target", "release"), 0o755);
    await writeFile(
      join(realDevelopmentRoot, "target", "release", "maia-screen"),
      "#!/bin/sh\n",
    );
    await chmod(
      join(realDevelopmentRoot, "target", "release", "maia-screen"),
      0o755,
    );
    const linkDevelopmentRoot = join(root, "link-dev-root");
    await symlink(realDevelopmentRoot, linkDevelopmentRoot);
    await checkRejected({ developmentRoot: linkDevelopmentRoot }, /symlink/iu);

    // Reject an untrusted group-writable ancestor ABOVE trustedRoot (full walk to /).
    const writableGrandparent = join(root, "writable-grandparent");
    const safeChild = join(writableGrandparent, "safe-child");
    const nestedBin = join(safeChild, "maia-screen");
    await mkdir(safeChild, { recursive: true });
    await writeFile(nestedBin, "#!/bin/sh\n");
    await chmod(nestedBin, 0o755);
    await chmod(safeChild, 0o700);
    await chmod(writableGrandparent, 0o775);
    await checkRejected(
      { resolveBinary: () => Effect.succeed(nestedBin) },
      /group- or world-writable/iu,
    );

    // Safe 0755 regular binary in 0700 owner directory returns canonical realpath.
    const resolved = await Effect.runPromise(
      resolveScreenBinary({
        resolveBinary: () => Effect.succeed(realBin),
      }).pipe(Effect.provide(platformLayer)),
    );
    expect(resolved).toBe(await realpath(realBin));
  });

  it("fails closed when file owner UID is unavailable on POSIX", async () => {
    const fakeFileSystem = FileSystem.makeNoop({
      lstat: (candidate) =>
        Effect.succeed({
          atime: Option.none(),
          birthtime: Option.none(),
          blksize: Option.none(),
          blocks: Option.none(),
          dev: 0n,
          gid: Option.none(),
          ino: Option.none(),
          mode: 0o755,
          mtime: Option.none(),
          nlink: Option.none(),
          rdev: Option.none(),
          size: ByteSize.bytes(1),
          type: candidate.endsWith("maia-screen") ? "File" : "Directory",
          uid: Option.none(),
        }),
      realPath: (candidate) => Effect.succeed(candidate),
    });
    const result = await Effect.runPromise(
      Effect.result(
        resolveScreenBinary({
          resolveBinary: () => Effect.succeed("/safe/maia-screen"),
        }).pipe(
          Effect.provide(
            Layer.merge(
              Layer.succeed(FileSystem.FileSystem, fakeFileSystem),
              NodePath.layer,
            ),
          ),
        ),
      ),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.code).toBe("transport_failed");
      expect(result.failure.message).toMatch(/owner/iu);
    }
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
