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
    await mkdir(join(base, "vault"));
    await symlink(join(base, "vault"), join(base, "alias"));

    const { parameters, profile } = await render(link, [
      join(base, "secret"),
      join(base, "alias", "missing", "leaf"),
    ]);

    const roots = [worktree, gitDirectory, join(main, ".git")];
    const denials = [
      join(base, "secret"),
      join(base, "vault", "missing", "leaf"),
    ];
    const named = [...roots, ...denials];
    const expectedAncestors = [...new Set(named.flatMap(ancestors))].filter(
      (path) => !named.some((p) => path === p || path.startsWith(`${p}/`)),
    );
    const values = Object.values(parameters);
    expect(group(parameters, "ROOT_")).toEqual(roots);
    expect(group(parameters, "DENY_")).toEqual(denials);
    expect(group(parameters, "ANCESTOR_")).toEqual(expectedAncestors);
    expect(expectedAncestors).toContain(join(base, "vault", "missing"));
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain(join(base, "linked"));
    expect(values).not.toContain("/");
    expect(profile).not.toContain(base);
    expect(profile).toContain(
      '(deny file-write* file-link\n  (subpath (param "ROOT_0"))',
    );
    expect(profile).toContain('(literal (param "ANCESTOR_0"))');
    expect(profile).toContain('(deny file*\n  (subpath (param "DENY_0"))');
  });

  it("denies a SQLite database together with its write-ahead log, shared memory and journal", async () => {
    const folder = join(base, "database-tree");
    await mkdir(folder);
    const database = join(base, "node", "maia.sqlite");
    const { parameters } = await render(folder, [database]);
    expect(group(parameters, "DENY_")).toEqual([
      database,
      `${database}-wal`,
      `${database}-shm`,
      `${database}-journal`,
    ]);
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
      "an empty commondir",
      async () => {
        const tree = join(base, "empty-common");
        await mkdir(join(tree, ".git"), { recursive: true });
        await writeFile(join(tree, ".git", "commondir"), " \n");
        return tree;
      },
    ],
    [
      "a .git symbolic link whose target is gone",
      async () => {
        const tree = join(base, "dangling-link");
        await mkdir(tree);
        await symlink(join(base, "gone"), join(tree, ".git"));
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
