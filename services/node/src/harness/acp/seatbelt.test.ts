import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { acpDarwinSeatbelt } from "./seatbelt.js";

let base = "";

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "maia-seatbelt-")));
});

afterAll(async () => {
  await rm(base, { force: true, recursive: true });
});

const render = (
  workingDirectory: string,
  readDenials: readonly string[] = [],
) =>
  FileSystem.FileSystem.use((fs) =>
    acpDarwinSeatbelt(fs, workingDirectory, readDenials),
  ).pipe(Effect.provide(NodeFileSystem.layer), Effect.runPromise);

const group = (
  parameters: Readonly<Record<string, string>>,
  prefix: string,
): readonly string[] =>
  Object.entries(parameters)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, path]) => path);

const ancestors = (path: string): readonly string[] =>
  path === dirname(path) || dirname(path) === "/"
    ? []
    : [dirname(path), ...ancestors(dirname(path))];

describe("the macOS Seatbelt profile of an ACP reading Session (ACP-2)", () => {
  it("resolves a linked worktree through its symbolic link, gitdir and commondir, naming every ancestor once", async () => {
    const main = join(base, "linked", "main");
    const gitDirectory = join(main, ".git", "worktrees", "tree");
    const worktree = join(base, "linked", "trees", "tree");
    await mkdir(gitDirectory, { recursive: true });
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, ".git"), `gitdir: ${gitDirectory}\n`);
    await writeFile(join(gitDirectory, "commondir"), "../..\n");
    const link = join(base, "linked", "shortcut");
    await symlink(worktree, link);

    const { parameters, profile } = await render(link, [
      join(base, "secret"),
      join(base, "missing", "leaf"),
    ]);

    const roots = [worktree, gitDirectory, join(main, ".git")];
    const expectedAncestors = [...new Set(roots.flatMap(ancestors))].filter(
      (path) => !roots.includes(path),
    );
    const values = Object.values(parameters);
    expect(group(parameters, "ROOT_")).toEqual(roots);
    expect(group(parameters, "ANCESTOR_")).toEqual(expectedAncestors);
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain(join(base, "linked"));
    expect(values).not.toContain("/");
    expect(parameters).toMatchObject({
      ["DENY_0"]: join(base, "secret"),
      ["DENY_1"]: join(base, "missing", "leaf"),
    });
    expect(profile).not.toContain(base);
    expect(profile).toContain(
      '(deny file-write*\n  (subpath (param "ROOT_0"))',
    );
    expect(profile).toContain('(literal (param "ANCESTOR_0"))');
    expect(profile).toContain(
      '(deny file-read* file-write*\n  (subpath (param "DENY_0"))',
    );
  });

  it("protects a plain repository's .git directory and a folder without Git as roots", async () => {
    const repository = join(base, "plain");
    await mkdir(join(repository, ".git"), { recursive: true });
    const plain = await render(repository);
    expect(group(plain.parameters, "ROOT_")).toEqual([
      repository,
      join(repository, ".git"),
    ]);
    expect(group(plain.parameters, "ANCESTOR_")).not.toContain(repository);
    const folder = join(base, "folder");
    await mkdir(folder);
    const bare = await render(folder);
    expect(group(bare.parameters, "ROOT_")).toEqual([folder]);
    expect(bare.profile).not.toContain("DENY_");
  });

  it.each([
    ["a missing worktree", () => Promise.resolve(join(base, "absent"))],
    [
      "a .git file without gitdir",
      async () => {
        const tree = join(base, "broken");
        await mkdir(tree);
        await writeFile(join(tree, ".git"), "not a pointer\n");
        return tree;
      },
    ],
    [
      "a gitdir that does not exist",
      async () => {
        const tree = join(base, "dangling");
        await mkdir(tree);
        await writeFile(join(tree, ".git"), "gitdir: ../nowhere\n");
        return tree;
      },
    ],
    [
      "a worktree path with a line break",
      async () => {
        const tree = join(base, "line\nbreak");
        await mkdir(tree);
        return tree;
      },
    ],
  ])("fails closed on %s", async (_name, prepare) => {
    await expect(render(await prepare())).rejects.toMatchObject({
      code: "path_invalid",
    });
  });
});
