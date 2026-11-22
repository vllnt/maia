import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import type * as FileSystem from "node:fs/promises";
import {
  appendFile,
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect, vi } from "vitest";

import { snapshotClaudeCodeExecutable } from "./claude-code-executable.js";

/**
 * Lets one test change the source file while the snapshot reads or copies it:
 * once armed, the first data read of `path` (`hash`) or the first write to the
 * snapshot's temporary file (`copy`) runs `change` on `path`.
 */
const sourceChange = vi.hoisted(() => {
  const state = {
    afterCall: (
      handle: object,
      method: "read" | "write",
      after: (callArguments: readonly unknown[]) => Promise<void>,
    ): void => {
      const original = Reflect.get(handle, method) as (
        ...callArguments: unknown[]
      ) => Promise<unknown>;
      Reflect.set(handle, method, async (...callArguments: unknown[]) => {
        const result = await Reflect.apply(original, handle, callArguments);
        await after(callArguments);
        return result;
      });
    },
    armed: undefined as
      | undefined
      | {
          change: (path: string) => Promise<void>;
          path: string;
          phase: "copy" | "hash";
        },
    /** Runs the armed change once and disarms it. */
    changeOnce: async (): Promise<void> => {
      const armed = state.armed;
      state.armed = undefined;
      if (armed !== undefined) await armed.change(armed.path);
    },
  };
  return state;
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystem>();
  return {
    ...actual,
    open: async (...openArguments: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...openArguments);
      const [path, flags] = openArguments;
      const writing = typeof flags === "number" && (flags & 1) !== 0;
      if (sourceChange.armed?.phase === "copy" && writing) {
        sourceChange.afterCall(handle, "write", sourceChange.changeOnce);
      }
      if (
        sourceChange.armed?.phase === "hash" &&
        !writing &&
        path === sourceChange.armed.path
      ) {
        sourceChange.afterCall(handle, "read", async ([buffer]) => {
          if (buffer instanceof Buffer && buffer.byteLength >= 1024 * 1024) {
            await sourceChange.changeOnce();
          }
        });
      }
      return handle;
    },
  };
});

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

const sha256OfFile = (path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .once("error", reject)
      .once("end", () => {
        resolve(hash.digest("hex"));
      });
  });

/** Every file the snapshot flow left under the profile's `integrations` tree. */
const snapshotFiles = (root: string): Promise<readonly string[]> =>
  readdir(join(root, "integrations"), { recursive: true }).catch(() => []);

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

it.effect(
  "snapshots a claude larger than 256 MiB, whatever its size",
  () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const { bin, installed } = yield* installClaude(
        root,
        machOBytes("1.0.0"),
      );
      const size = 256 * 1024 * 1024 + 4096;
      yield* Effect.promise(() => truncate(installed, size));
      const snapshot = yield* snapshotFor(root, bin);
      const [file, digest] = yield* Effect.promise(() =>
        Promise.all([stat(snapshot), sha256OfFile(installed)]),
      );

      expect(file.size).toBe(size);
      expect(snapshot).toBe(
        join(root, "integrations", "claude-code", digest, "claude"),
      );
      expect(file.mode & 0o777).toBe(0o500);
    }).pipe(Effect.scoped),
  60_000,
);

const changingBytes = Buffer.concat([
  machOBytes("1.0.0"),
  Buffer.alloc(3 * 1024 * 1024),
]);

const sourceBytes = changingBytes.byteLength;
const shrunkBytes = 2 * 1024 * 1024;

const appendByte = (path: string): Promise<void> => appendFile(path, "x");

/** Ends the file before the reader does, so a read comes back empty. */
const shrink = (path: string): Promise<void> => truncate(path, shrunkBytes);

/** Keeps the size, so the file's times alone show the change. */
const rewriteByteAt =
  (offset: number) =>
  async (path: string): Promise<void> => {
    const handle = await open(path, constants.O_WRONLY);
    try {
      await handle.write("X", offset);
    } finally {
      await handle.close();
    }
  };

it.effect.each([
  { change: appendByte, how: "grows", phase: "hash", size: sourceBytes + 1 },
  { change: appendByte, how: "grows", phase: "copy", size: sourceBytes + 1 },
  { change: shrink, how: "shrinks", phase: "hash", size: shrunkBytes },
  {
    change: rewriteByteAt(sourceBytes - 1),
    how: "is rewritten ahead of the reader",
    phase: "hash",
    size: sourceBytes,
  },
  {
    change: rewriteByteAt(16),
    how: "is rewritten behind the copy",
    phase: "copy",
    size: sourceBytes,
  },
] as const)(
  "refuses a claude that $how while it is read ($phase pass)",
  ({ change, phase, size }) =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const { bin, installed } = yield* installClaude(root, changingBytes);
      // An old mtime, so a change in the same coarse clock tick still moves it.
      const past = new Date("2026-01-01T00:00:00Z");
      yield* Effect.promise(() => utimes(installed, past, past));
      sourceChange.armed = {
        change,
        path: yield* Effect.promise(() => realpath(installed)),
        phase,
      };
      const failure = yield* Effect.flip(snapshotFor(root, bin)).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            sourceChange.armed = undefined;
          }),
        ),
      );
      const changed = yield* Effect.promise(() => stat(installed));

      expect(failure.code).toBe("resource_not_found");
      expect(changed.size).toBe(size);
      expect(changed.mtimeMs).toBeGreaterThan(past.getTime());
      expect(
        (yield* Effect.promise(() => snapshotFiles(root))).filter(
          (path) => path.endsWith("claude") || path.endsWith(".tmp"),
        ),
      ).toEqual([]);
    }).pipe(Effect.scoped),
);

/**
 * Runs `change` on the stored snapshot, then plans again from the same claude.
 * The rewrite must land on a new inode, so the test compares the rewritten
 * file with the one the replan found. That file stays live while the rewrite
 * creates its own, so the two cannot share a number. The inode from before
 * `change` proves nothing: a replaced file frees its number, and the
 * filesystem may hand it out again.
 */
const replanAfterChange = (change: (snapshot: string) => Promise<void>) =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const bytes = machOBytes("1.0.0");
    const { bin } = yield* installClaude(root, bytes);
    const snapshot = yield* snapshotFor(root, bin);
    yield* Effect.promise(() => change(snapshot));
    const found = yield* Effect.promise(() => lstat(snapshot));
    const replanned = yield* snapshotFor(root, bin);
    const [after, contents] = yield* Effect.promise(() =>
      Promise.all([lstat(snapshot), readFile(snapshot)]),
    );

    expect(replanned).toBe(snapshot);
    expect(after.ino).not.toBe(found.ino);
    expect(after.mode & 0o777).toBe(0o500);
    expect(contents.equals(bytes)).toBe(true);
  }).pipe(Effect.scoped);

it.effect("rewrites a snapshot whose bytes changed in place", () =>
  replanAfterChange(async (snapshot) => {
    await chmod(snapshot, 0o700);
    const handle = await open(snapshot, constants.O_WRONLY);
    try {
      await handle.write("X", 4);
    } finally {
      await handle.close();
    }
    await chmod(snapshot, 0o500);
  }),
);

it.effect("rewrites a snapshot another file replaced", () =>
  replanAfterChange(async (snapshot) => {
    await rm(snapshot);
    await writeFile(snapshot, machOBytes("9.9.9"), { mode: 0o500 });
  }),
);
