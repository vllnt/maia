import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  directoryIdentity,
  requireLaunchDirectory,
  resolveStartDirectory,
} from "./start-directory.js";

let base = "";
let root = "";

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "maia-start-directory-")));
  root = join(base, "root");
  mkdirSync(join(root, "packages", "sdk"), { recursive: true });
  mkdirSync(join(base, "outside"));
  mkdirSync(join(base, "start"));
  mkdirSync(join(root, "..hidden"));
  writeFileSync(join(root, "file.txt"), "x");
  symlinkSync(join(base, "outside"), join(root, "escape"));
  symlinkSync(join(root, "packages"), join(root, "inside-link"));
});

afterAll(() => {
  rmSync(base, { force: true, recursive: true });
});

const resolve = (requested: string) =>
  Effect.runPromise(Effect.result(resolveStartDirectory(root, requested)));

describe("Session start directory", () => {
  it("resolves a relative folder, the root and an absolute folder inside it", async () => {
    expect(await resolve("packages/sdk")).toMatchObject({
      success: { path: join(root, "packages", "sdk") },
    });
    expect(await resolve(".")).toMatchObject({ success: { path: root } });
    expect(await resolve(join(root, "packages"))).toMatchObject({
      success: { path: join(root, "packages") },
    });
    expect(await resolve("..hidden")).toMatchObject({
      success: { path: join(root, "..hidden") },
    });
    expect(await resolve("inside-link/sdk")).toMatchObject({
      success: { path: join(root, "packages", "sdk") },
    });
  });

  it("fails closed for a missing path, a file, and anything outside the root", async () => {
    const outcomes = await Promise.all(
      ["missing", "file.txt", "escape", join(base, "outside"), "/"].map(
        resolve,
      ),
    );
    expect(outcomes).toHaveLength(5);
    outcomes.forEach((outcome) => {
      expect(outcome).toMatchObject({ failure: { code: "path_invalid" } });
    });
  });

  it("checks a stored folder again on each start, so a retargeted link is refused", async () => {
    symlinkSync(join(root, "packages"), join(root, "moving-link"));
    expect(await resolve("moving-link/sdk")).toMatchObject({
      success: { path: join(root, "packages", "sdk") },
    });
    renameSync(join(root, "moving-link"), join(root, "old-link"));
    symlinkSync(join(base, "outside"), join(root, "moving-link"));
    expect(await resolve("moving-link")).toMatchObject({
      failure: { code: "path_invalid" },
    });
  });

  it("never repeats the path in the error", async () => {
    const outcome = await resolve(join(base, "outside"));
    expect(JSON.stringify(outcome)).not.toContain(base);
  });

  it("starts outside the root only in a folder the same-repository check accepts (SELF-FU4)", async () => {
    const asked: string[] = [];
    const resolveWith = (requested: string) =>
      Effect.runPromise(
        Effect.result(
          resolveStartDirectory(root, requested, (path) => {
            asked.push(path);
            return Effect.succeed(path === join(base, "outside"));
          }),
        ),
      );
    expect(await resolveWith(join(base, "outside"))).toMatchObject({
      success: { path: join(base, "outside") },
    });
    expect(await resolveWith("escape")).toMatchObject({
      success: { path: join(base, "outside") },
    });
    expect(await resolveWith(join(base, "start"))).toMatchObject({
      failure: { code: "path_invalid" },
    });
    expect(await resolveWith("missing")).toMatchObject({
      failure: { code: "path_invalid" },
    });
    expect(await resolveWith("packages")).toMatchObject({
      success: { path: join(root, "packages") },
    });
    expect(asked).toEqual([
      join(base, "outside"),
      join(base, "outside"),
      join(base, "start"),
    ]);
  });
});

const identityOf = (path: string) =>
  Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fs) => directoryIdentity(fs, path)),
      Effect.provide(NodeFileSystem.layer),
    ),
  );

const launch = (directory: Parameters<typeof requireLaunchDirectory>[0]) =>
  Effect.runPromise(Effect.result(requireLaunchDirectory(directory)));

describe("launch directory", () => {
  it("passes while the checked folder is unchanged", async () => {
    const identity = Option.getOrThrow(await identityOf(join(base, "start")));
    expect(
      await launch({ ...identity, path: join(base, "start") }),
    ).toMatchObject({ success: undefined });
  });

  it("fails closed when the folder is swapped for a link after the check", async () => {
    const path = join(base, "start");
    const identity = Option.getOrThrow(await identityOf(path));
    renameSync(path, join(base, "moved"));
    symlinkSync(join(base, "outside"), path);
    expect(await launch({ ...identity, path })).toMatchObject({
      failure: { code: "path_invalid" },
    });
  });
});
