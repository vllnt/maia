import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Deferred, Effect, Fiber, type FileSystem, Random } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { platformLayer } from "../../testing/host.js";

import { lockPathOf, withUpdateLock } from "./lock.js";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-lock-"));
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const lockPath = () =>
  lockPathOf(join(directory, "state", "update-state.json"));

const exists = async (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromise(Effect.exit(effect.pipe(Effect.provide(platformLayer))));

const failureText = (exit: Awaited<ReturnType<typeof run>>): string =>
  exit._tag === "Failure" ? JSON.stringify(exit.cause) : "";

/** A lock file as a dead run could leave it, of any age. */
const plant = async (text: string, ageHours: number) => {
  const path = lockPath();
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  await writeFile(path, text);
  const past = new Date(Date.now() - ageHours * 60 * 60 * 1000);
  await utimes(path, past, past);
  return path;
};

describe("updater lock", () => {
  it("refuses a second run while the first holds the lock, and frees it after", async () => {
    const path = lockPath();
    const inner = await Effect.runPromise(
      withUpdateLock(
        path,
        withUpdateLock(path, Effect.succeed("never")).pipe(Effect.flip),
      ).pipe(Effect.provide(platformLayer)),
    );
    expect(inner).toMatchObject({ code: "busy" });
    expect(await exists(path)).toBe(false);
    const again = await run(withUpdateLock(path, Effect.succeed("ran")));
    expect(again._tag).toBe("Success");
  });

  it("names the holder and the lock path in the refusal", async () => {
    const path = lockPath();
    const message = await Effect.runPromise(
      withUpdateLock(
        path,
        withUpdateLock(path, Effect.void).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        ),
      ).pipe(Effect.provide(platformLayer)),
    );
    expect(message).toContain(path);
    expect(message).toContain(`process ${String(process.pid)}`);
    expect(message).toContain("started 20");
  });

  it("frees the lock when the run fails", async () => {
    const path = lockPath();
    await run(withUpdateLock(path, Effect.fail("boom")));
    const left = await readdir(dirname(path));
    expect(left).toEqual([]);
  });

  it.each([
    [
      "a dead holder's record of any age",
      JSON.stringify({ pid: 2_147_483_647, startedAt: "2020", token: "t" }),
    ],
    ["an unreadable record", "not json"],
    ["an empty file", ""],
  ])("never takes over a lock that holds %s", async (_name, text) => {
    const path = await plant(text, 48);
    const exit = await run(withUpdateLock(path, Effect.succeed("ran")));
    expect(failureText(exit)).toContain("busy");
    expect(failureText(exit)).toContain(path);
    expect(await readFile(path, "utf8")).toBe(text);
  });

  it("never deletes a lock another run holds when its own run ends", async () => {
    const path = lockPath();
    const successor = JSON.stringify({
      pid: 1,
      startedAt: "2020",
      token: "successor",
    });
    await run(
      withUpdateLock(
        path,
        Effect.promise(() => writeFile(path, successor)),
      ),
    );
    expect(await readFile(path, "utf8")).toBe(successor);
  });

  it("frees the lock of a run interrupted while it holds it", async () => {
    const path = lockPath();
    const held = await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<boolean>();
        const fiber = yield* Effect.forkChild(
          withUpdateLock(
            path,
            Deferred.succeed(started, true).pipe(Effect.andThen(Effect.never)),
          ),
        );
        yield* Deferred.await(started);
        const whileHeld = yield* Effect.promise(() => exists(path));
        yield* Fiber.interrupt(fiber);
        return whileHeld;
      }).pipe(Effect.provide(platformLayer)),
    );
    expect(held).toBe(true);
    expect(await exists(path)).toBe(false);
  });
});

describe("updater lock directory and draft", () => {
  it("refuses a lock directory that is a symbolic link", async () => {
    const path = lockPath();
    const target = join(directory, "elsewhere");
    await mkdir(target, { mode: 0o700 });
    await mkdir(dirname(dirname(path)), { recursive: true });
    await symlink(target, dirname(path));
    const exit = await run(withUpdateLock(path, Effect.succeed("ran")));
    expect(failureText(exit)).toContain("blocked");
    expect(await readdir(target)).toEqual([]);
  });

  it("refuses a lock directory the group can write", async () => {
    const path = lockPath();
    await mkdir(dirname(path), { mode: 0o700, recursive: true });
    await chmod(dirname(path), 0o770);
    const exit = await run(withUpdateLock(path, Effect.succeed("ran")));
    expect(failureText(exit)).toContain("blocked");
    expect(failureText(exit)).toContain(dirname(path));
    expect(await exists(path)).toBe(false);
  });

  it("refuses a state directory the group can write", async () => {
    const path = lockPath();
    const state = dirname(dirname(path));
    await mkdir(dirname(path), { mode: 0o700, recursive: true });
    await chmod(state, 0o770);
    const exit = await run(withUpdateLock(path, Effect.succeed("ran")));
    expect(failureText(exit)).toContain("blocked");
    expect(failureText(exit)).toContain(state);
    expect(await exists(path)).toBe(false);
  });

  it.each(["file", "link"])(
    "fails without writing through a %s at the draft path",
    async (kind) => {
      const path = lockPath();
      await mkdir(dirname(path), { mode: 0o700, recursive: true });
      const draw = await Effect.runPromise(
        Random.nextInt.pipe(Random.withSeed("draft")),
      );
      const draft = `${path}.${String(process.pid)}-${Math.abs(draw).toString(16)}`;
      const victim = join(directory, "victim");
      await writeFile(victim, "keep");
      await (kind === "file"
        ? writeFile(draft, "keep")
        : symlink(victim, draft));
      const exit = await Effect.runPromise(
        Effect.exit(
          withUpdateLock(path, Effect.succeed("ran")).pipe(
            Random.withSeed("draft"),
            Effect.provide(platformLayer),
          ),
        ),
      );
      expect(exit._tag).toBe("Failure");
      expect(await readFile(victim, "utf8")).toBe("keep");
      expect(await readFile(draft, "utf8")).toBe("keep");
      expect(await exists(path)).toBe(false);
    },
  );

  it("creates the directory and the lock private to the owner under umask 000", async () => {
    const path = lockPath();
    const modes = await Effect.runPromise(
      Effect.acquireUseRelease(
        Effect.sync(() => process.umask(0)),
        () =>
          withUpdateLock(
            path,
            Effect.promise(async () => {
              const directoryInfo = await stat(dirname(path));
              const fileInfo = await stat(path);
              return {
                directory: directoryInfo.mode & 0o777,
                file: fileInfo.mode & 0o777,
              };
            }),
          ).pipe(Effect.provide(platformLayer)),
        (previous) => Effect.sync(() => process.umask(previous)),
      ),
    );
    expect(modes).toEqual({ directory: 0o700, file: 0o600 });
  });
});
