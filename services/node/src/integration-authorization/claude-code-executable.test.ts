import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { snapshotClaudeCodeExecutable } from "./claude-code-executable.js";

const machOBytes = (version: string): Buffer =>
  Buffer.concat([
    Buffer.from("cffaedfe", "hex"),
    Buffer.from(`fake claude ${version}`),
  ]);

const sha256 = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

const temporaryRoot = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-claude-snapshot-"))),
  (root) => Effect.promise(() => rm(root, { force: true, recursive: true })),
);

/** Mirrors the official installer: PATH symlink to a hard-linked version. */
const installClaude = (root: string, bytes: Buffer) =>
  Effect.promise(async () => {
    const versions = join(root, "share", "claude", "versions");
    const app = join(root, "ClaudeCode.app");
    const bin = join(root, "bin");
    await Promise.all(
      [versions, app, bin].map((path) => mkdir(path, { recursive: true })),
    );
    const installed = join(versions, "claude");
    await writeFile(installed, bytes, { mode: 0o755 });
    await link(installed, join(app, "claude"));
    await symlink(installed, join(bin, "claude"));
    return { bin, installed };
  });

const snapshotFor = (root: string, pathValue: string) =>
  snapshotClaudeCodeExecutable({ pathValue, stateDirectory: root });

it.effect(
  "copies the installed claude into a private content-addressed snapshot",
  () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const bytes = machOBytes("1.0.0");
      const { bin, installed } = yield* installClaude(root, bytes);
      const snapshot = yield* snapshotFor(root, bin);
      const vendor = join(root, "integrations", "claude-code");
      const [file, source, directory, contents] = yield* Effect.promise(() =>
        Promise.all([
          lstat(snapshot, { bigint: true }),
          lstat(installed, { bigint: true }),
          lstat(join(vendor, sha256(bytes))),
          readFile(snapshot),
        ]),
      );

      expect(snapshot).toBe(join(vendor, sha256(bytes), "claude"));
      expect(source.nlink).toBe(2n);
      expect(file.nlink).toBe(1n);
      expect(file.ino).not.toBe(source.ino);
      expect(Number(file.mode) & 0o777).toBe(0o500);
      expect(directory.mode & 0o777).toBe(0o700);
      expect(contents.equals(bytes)).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect("reuses a matching snapshot and rewrites a tampered one", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const { bin } = yield* installClaude(root, machOBytes("1.0.0"));
    const first = yield* snapshotFor(root, bin);
    const firstInode = (yield* Effect.promise(() => lstat(first))).ino;
    yield* snapshotFor(root, bin);
    const reusedInode = (yield* Effect.promise(() => lstat(first))).ino;
    yield* Effect.promise(() => chmod(first, 0o700));
    yield* snapshotFor(root, bin);
    const rewritten = yield* Effect.promise(() => lstat(first));

    expect(reusedInode).toBe(firstInode);
    expect(rewritten.ino).not.toBe(firstInode);
    expect(rewritten.mode & 0o777).toBe(0o500);
  }).pipe(Effect.scoped),
);

it.effect("pins each approved version at its own content address", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const { bin, installed } = yield* installClaude(root, machOBytes("1.0.0"));
    const approved = yield* snapshotFor(root, bin);
    yield* Effect.promise(async () => {
      await rm(installed);
      await writeFile(installed, machOBytes("1.0.1"), { mode: 0o755 });
    });
    const updated = yield* snapshotFor(root, bin);
    const kept = yield* Effect.promise(() => readFile(approved));

    expect(updated).not.toBe(approved);
    expect(kept.equals(machOBytes("1.0.0"))).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("rejects scripts, missing binaries, and a blocked first match", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const script = join(root, "script");
    const blocked = join(root, "blocked");
    const { bin } = yield* installClaude(root, machOBytes("1.0.0"));
    yield* Effect.promise(async () => {
      await mkdir(script);
      await writeFile(join(script, "claude"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      await mkdir(join(blocked, "claude"), { recursive: true });
    });
    const failures = yield* Effect.forEach(
      [script, join(root, "empty"), `${blocked}:${bin}`, "relative/bin"],
      (pathValue) => Effect.flip(snapshotFor(root, pathValue)),
    );

    expect(failures.map((failure) => failure.code)).toEqual([
      "resource_not_found",
      "resource_not_found",
      "resource_not_found",
      "resource_not_found",
    ]);
  }).pipe(Effect.scoped),
);
