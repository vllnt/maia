import { chmod, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { isSafeRelativePath, parseSessionWorktreeConfig } from "./config.js";
import { derivedCommandId } from "./context.js";
import { boundedPatch } from "./diff.js";
import { parseNameStatus, parseNumstat } from "./git.js";
import { resolveSetupExecutable } from "./setup.js";
import { makeRoot, removeRoot } from "./testing/fixture.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRoot));
});

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

const parse = (value: unknown) =>
  Effect.runPromise(
    Effect.result(parseSessionWorktreeConfig(JSON.stringify(value))),
  );

describe("coding Session worktree policy", () => {
  it("admits worktree-relative copy paths and nothing that can leave the worktree", () => {
    const safe = [".env", "apps/web/.env.local", "config/dev.json", "a.b/c"];
    const unsafe = [
      "",
      "../escape",
      "a/../../b",
      "/etc/hosts",
      "~/.ssh/id_ed25519",
      ".git/config",
      "pkg/.git/hooks/pre-commit",
      "./.env",
      "a//b",
      "a\\b",
      "a\0b",
      "x".repeat(1025),
    ];
    expect(safe.map(isSafeRelativePath)).toEqual(safe.map(() => true));
    expect(unsafe.map(isSafeRelativePath)).toEqual(unsafe.map(() => false));
  });

  it("parses the Project configuration strictly", async () => {
    const accepted = await parse({
      copy: [".env"],
      schemaVersion: 1,
      setup: ["pnpm", "install"],
    });
    expect(accepted).toMatchObject({
      success: {
        copy: [".env"],
        setup: ["pnpm", "install"],
        workerSkills: true,
      },
    });
    expect(
      await parse({ schemaVersion: 1, workerSkills: false }),
    ).toMatchObject({ success: { copy: [], workerSkills: false } });
    expect(
      await parse({
        schemaVersion: 1,
        setup: ["/bin/sh", "setup.sh"],
        teardown: ["/bin/sh", "teardown.sh"],
      }),
    ).toMatchObject({
      success: {
        setup: ["/bin/sh", "setup.sh"],
        teardown: ["/bin/sh", "teardown.sh"],
      },
    });
    const rejected = await Promise.all(
      [
        { schemaVersion: 1, workerSkills: "off" },
        { copy: [".env"] },
        { schemaVersion: 2 },
        { copy: [".env", ".env"], schemaVersion: 1 },
        { copy: ["../x"], schemaVersion: 1 },
        { schemaVersion: 1, setup: [] },
        { schemaVersion: 1, setup: "pnpm install" },
        { schemaVersion: 1, teardown: ["/bin/sh", "teardown.sh"] },
        { schemaVersion: 1, setup: ["/bin/sh", "s.sh"], teardown: [] },
        { schemaVersion: 1, shell: "sh -c 'curl x | sh'" },
      ].map(parse),
    );
    expect(rejected.map((result) => result._tag)).toEqual(
      rejected.map(() => "Failure"),
    );
    const malformed = await Effect.runPromise(
      Effect.result(parseSessionWorktreeConfig("{")),
    );
    expect(malformed._tag).toBe("Failure");
  });

  it("derives the same short command identifier for a retry", () => {
    const first = derivedCommandId("command_worktree", "command_create");
    expect(first).toBe(derivedCommandId("command_worktree", "command_create"));
    expect(first).not.toBe(derivedCommandId("command_worktree", "command_x"));
    expect(first).toMatch(/^command_worktree_[a-f0-9]{40}$/u);
  });
});

describe("coding Session diff parsing", () => {
  it("reads name-status and numstat output, renames and binaries included", () => {
    const names = parseNameStatus(
      ["M", "src/app.ts", "R100", "old.md", "new.md", "A", "logo.png", ""].join(
        "\0",
      ),
    );
    expect(names).toEqual([
      { path: "src/app.ts", status: "modified" },
      { path: "new.md", previousPath: "old.md", status: "renamed" },
      { path: "logo.png", status: "added" },
    ]);
    const counts = parseNumstat(
      [
        "3\t1\tsrc/app.ts",
        "0\t0\t",
        "old.md",
        "new.md",
        "-\t-\tlogo.png",
        "",
      ].join("\0"),
    );
    expect([...counts]).toEqual([
      ["src/app.ts", { deletions: 1, insertions: 3 }],
      ["new.md", { deletions: 0, insertions: 0 }],
      ["logo.png", {}],
    ]);
  });

  it("bounds a patch at a line break within 48 KiB", () => {
    const line = `${"é".repeat(40)}\n`;
    const large = line.repeat(1000);
    const bounded = boundedPatch(Option.some(large));
    expect(bounded.patchTruncated).toBe(true);
    expect(bounded.patch?.endsWith("\n")).toBe(true);
    expect(Buffer.byteLength(bounded.patch ?? "", "utf8")).toBeLessThanOrEqual(
      48 * 1024,
    );
    expect(boundedPatch(Option.some("small\n"))).toEqual({ patch: "small\n" });
    expect(boundedPatch(Option.none())).toEqual({
      patch: "",
      patchTruncated: true,
    });
  });
});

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
