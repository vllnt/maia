import {
  chmod,
  link,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadCursorKey, makeCursorKeyLoader } from "./cursor-key.js";

describe("loadCursorKey", () => {
  let directory = "";
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "maia-cursor-key-"));
  });
  afterEach(() => rm(directory, { force: true, recursive: true }));

  const load = (name = "key") =>
    Effect.runPromise(
      Effect.result(loadCursorKey(join(directory, name))).pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
    );

  it("agrees on one key when concurrent reads load it for the first time", async () => {
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const load_ = yield* makeCursorKeyLoader(join(directory, "shared"));
        return yield* Effect.all(
          Array.from({ length: 8 }, () => Effect.result(load_)),
          { concurrency: "unbounded" },
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    const keys = results.map((result) =>
      result._tag === "Success" ? result.success.toString("hex") : "failed",
    );
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).not.toBe("failed");
    expect(await readdir(directory)).toEqual(["shared"]);
  });

  it("retries after a failed load instead of keeping the failure", async () => {
    await load("retry");
    await chmod(join(directory, "retry"), 0o644);
    const outcomes = await Effect.runPromise(
      Effect.gen(function* () {
        const loader = yield* makeCursorKeyLoader(join(directory, "retry"));
        const failed = yield* Effect.result(loader);
        yield* Effect.promise(() => chmod(join(directory, "retry"), 0o600));
        const loaded = yield* Effect.result(loader);
        return [failed._tag, loaded._tag];
      }).pipe(Effect.provide(NodeFileSystem.layer)),
    );
    expect(outcomes).toEqual(["Failure", "Success"]);
  });

  it("creates a readable key under a restrictive umask", async () => {
    const previous = process.umask(0o400);
    try {
      const created = await load("masked");
      expect(created._tag).toBe("Success");
    } finally {
      process.umask(previous);
    }
    const masked = await stat(join(directory, "masked"));
    expect(masked.mode & 0o777).toBe(0o600);
    const reread = await load("masked");
    expect(reread._tag).toBe("Success");
    expect(await readdir(directory)).toEqual(["masked"]);
  });

  it("creates a private 32-byte key once and returns it again", async () => {
    const first = await load();
    const second = await load();
    expect(first._tag).toBe("Success");
    expect(second).toEqual(first);
    const metadata = await stat(join(directory, "key"));
    expect(metadata.size).toBe(32);
    expect(metadata.mode & 0o777).toBe(0o600);
  });

  it.each([
    [
      "short",
      async (path: string) =>
        writeFile(path, Buffer.alloc(31), { mode: 0o600 }),
    ],
    [
      "long",
      async (path: string) =>
        writeFile(path, Buffer.alloc(33), { mode: 0o600 }),
    ],
    [
      "empty",
      async (path: string) => writeFile(path, Buffer.alloc(0), { mode: 0o600 }),
    ],
    [
      "group readable",
      async (path: string) => {
        await writeFile(path, Buffer.alloc(32, 1), { mode: 0o600 });
        await chmod(path, 0o640);
      },
    ],
    [
      "other readable",
      async (path: string) => {
        await writeFile(path, Buffer.alloc(32, 1), { mode: 0o600 });
        await chmod(path, 0o604);
      },
    ],
    [
      "symlink",
      async (path: string) => {
        await writeFile(`${path}.real`, Buffer.alloc(32, 1), { mode: 0o600 });
        await symlink(`${path}.real`, path);
      },
    ],
    [
      "extra hard link",
      async (path: string) => {
        await writeFile(path, Buffer.alloc(32, 1), { mode: 0o600 });
        await link(path, `${path}.twin`);
      },
    ],
    [
      "unreadable",
      async (path: string) =>
        writeFile(path, Buffer.alloc(32, 1), { mode: 0o000 }),
    ],
  ])(
    "fails closed on a %s key and leaves it untouched",
    async (_name, plant) => {
      const path = join(directory, "key");
      await plant(path);
      const before = await stat(path);
      const result = await load();
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure")
        expect(result.failure.code).toBe("storage_corrupt");
      const after = await stat(path);
      expect(after.size).toBe(before.size);
      expect(after.mode).toBe(before.mode);
    },
  );
});
