import { chmod, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeRoot, removeRoot } from "../testing/fixture.js";

import { resolveSetupExecutable } from "./executable.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRoot));
});

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

const resolveIn = (worktreeRoot: string, name: string, pathValue?: string) =>
  Effect.runPromise(
    resolveSetupExecutable(fileSystem, {
      name,
      ...(pathValue === undefined ? {} : { pathValue }),
      worktreeRoot,
    }),
  );

describe("Project setup executable", () => {
  it("finds an absolute, worktree-relative or PATH executable, never one outside through a relative path", async () => {
    const root = await makeRoot();
    roots.push(root);
    const worktree = join(root, "worktree");
    const outside = join(root, "outside");
    await mkdir(join(worktree, "scripts"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(worktree, "scripts", "setup.sh"), "#!/bin/sh\n");
    await writeFile(join(outside, "evil.sh"), "#!/bin/sh\n");
    await chmod(join(worktree, "scripts", "setup.sh"), 0o755);
    await chmod(join(outside, "evil.sh"), 0o755);
    await symlink(
      join(outside, "evil.sh"),
      join(worktree, "scripts", "link.sh"),
    );
    const real = await realpath(join(worktree, "scripts", "setup.sh"));
    const found = await Promise.all([
      resolveIn(worktree, "/bin/sh"),
      resolveIn(worktree, "./scripts/setup.sh"),
      resolveIn(worktree, "sh", "relative/bin:/bin"),
      resolveIn(worktree, "../outside/evil.sh"),
      resolveIn(worktree, "./scripts/link.sh"),
      resolveIn(worktree, "missing-tool", "/bin"),
    ]);
    expect(found.map((value) => Option.getOrUndefined(value))).toEqual([
      await realpath("/bin/sh"),
      real,
      await realpath("/bin/sh"),
      undefined,
      undefined,
      undefined,
    ]);
  });
});
