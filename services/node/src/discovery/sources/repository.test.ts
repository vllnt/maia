import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { writeGitLayout } from "../testing/fixtures.js";

import { locateSession, makeSessionLocator } from "./repository.js";

const locate = (cwd: string) =>
  Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fileSystem) => locateSession(fileSystem, cwd)),
      Effect.provide(NodeFileSystem.layer),
    ),
  );

let root = "";
let main = "";
let linked = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-locate-")));
  main = join(root, "app");
  linked = join(root, "app-feature");
  await writeGitLayout({ repository: main, worktree: linked });
  await mkdir(join(root, "plain"));
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

describe("session location", () => {
  it("groups a main checkout, its subdirectory and a linked worktree by one common directory", async () => {
    const atRoot = await locate(main);
    const inside = await locate(join(main, "src"));
    const worktree = await locate(linked);
    const common = join(main, ".git");
    expect(atRoot).toEqual({
      directory: main,
      orphaned: false,
      repository: {
        branch: "main",
        gitCommonDirectory: common,
        rootPath: main,
      },
    });
    expect(inside.repository).toEqual(atRoot.repository);
    expect(inside.directory).toBe(join(main, "src"));
    expect(worktree.repository).toEqual({
      branch: "feature",
      gitCommonDirectory: common,
      rootPath: linked,
    });
  });

  it("reports a directory outside Git and a missing directory apart", async () => {
    expect(await locate(join(root, "plain"))).toEqual({
      directory: join(root, "plain"),
      orphaned: false,
    });
    expect(await locate(join(root, "gone"))).toEqual({ orphaned: true });
  });

  it("locates each directory once per scan", async () => {
    const locations = await Effect.runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) => {
          const locator = makeSessionLocator(fileSystem);
          return Effect.all([locator(main), locator(main)]);
        }),
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    expect(locations[0]).toBe(locations[1]);
  });
});
