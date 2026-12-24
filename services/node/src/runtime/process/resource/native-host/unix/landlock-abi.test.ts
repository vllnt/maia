import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import type { NativeProcessHostArtifactLease } from "../artifact/index.js";

import {
  type LandlockScopedState,
  landlockScopedState,
  makeLandlockAbiFrom,
} from "./landlock-abi.js";
import { probeHelperLandlockAbi } from "./posix-bootstrap.js";

describe("landlockScopedState", () => {
  it.each([
    ["6\n", "scoped"],
    ["8\n", "scoped"],
    ["5\n", "landlock_scoped_unavailable"],
    ["0\n", "landlock_scoped_unavailable"],
    ["", "landlock_scoped_unavailable"],
    ["6", "landlock_scoped_unavailable"],
    ["six\n", "landlock_scoped_unavailable"],
    ["6\nextra\n", "landlock_scoped_unavailable"],
    ["-1\n", "landlock_scoped_unavailable"],
  ] as const)("reads %j as %s", (output, state) => {
    expect(landlockScopedState(output)).toBe(state);
  });
});

/** Past the probe's own deadline and the client's 5 s: the probe must have settled by itself. */
const DEADLINE_MILLISECONDS = 4500;

/**
 * Runs an effect and cancels it if it has not settled by the deadline. The
 * interrupt kills the helper through the probe's own finalizer, so a probe
 * that ignores its deadline fails the test instead of leaking a child.
 */
const runWithDeadline = async <TValue>(
  effect: Effect.Effect<TValue>,
): Promise<TValue> => {
  const controller = new AbortController();
  const deadline = setTimeout(() => {
    controller.abort();
  }, DEADLINE_MILLISECONDS);
  try {
    return await Effect.runPromise(effect, { signal: controller.signal });
  } catch (error) {
    throw controller.signal.aborted
      ? new Error(
          "The probe ignored its deadline; the deadline cancelled it.",
          {
            cause: error,
          },
        )
      : error;
  } finally {
    clearTimeout(deadline);
  }
};

const stateOf = async (script: string, timeout?: number) => {
  const root = await mkdtemp(join(tmpdir(), "maia-abi-probe-"));
  try {
    const path = join(root, "helper");
    await writeFile(path, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    const metadata = await lstat(path, { bigint: true });
    const lease: NativeProcessHostArtifactLease = {
      changedAtNanoseconds: metadata.ctimeNs,
      descriptor: -1,
      device: metadata.dev,
      inode: metadata.ino,
      modifiedAtNanoseconds: metadata.mtimeNs,
      path,
      sha256: "0".repeat(64),
      size: metadata.size,
      targetTriple: "linux-x64",
    };
    const output = await runWithDeadline(
      Effect.result(probeHelperLandlockAbi(lease, timeout)),
    );
    return output._tag === "Success"
      ? landlockScopedState(output.success)
      : "landlock_scoped_unavailable";
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

describe("probeHelperLandlockAbi failure modes", () => {
  it("reports scoped only for a short ABI number at 6 or more", async () => {
    expect(await stateOf("echo 8")).toBe("scoped");
  });

  it.each([
    ["a non-zero exit", "echo 8; exit 3"],
    ["output over the cap", "echo 123456789012345678901234567890"],
    ["a low ABI", "echo 5"],
    ["no output", "exit 0"],
  ])("reports unavailable for %s", async (_name, script) => {
    expect(await stateOf(script)).toBe("landlock_scoped_unavailable");
  });

  it("kills and reaps a stopped helper at the deadline, inside the client's 5 s", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-abi-stopped-"));
    try {
      const pidFile = join(root, "pid");
      expect(await stateOf(`echo $$ > '${pidFile}'; kill -STOP $$`)).toBe(
        "landlock_scoped_unavailable",
      );
      const pid = Number(await readFile(pidFile, "utf8"));
      expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
      expect(() => process.kill(pid, 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("reports unavailable on a timeout", async () => {
    expect(await stateOf("exec sleep 5", 100)).toBe(
      "landlock_scoped_unavailable",
    );
  });
});

describe("the LandlockAbi cache and retry window", () => {
  const UNAVAILABLE = "landlock_scoped_unavailable";
  const withProbe = (
    outcomes: readonly ("defect" | "fail" | LandlockScopedState)[],
  ) =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const service = yield* makeLandlockAbiFrom(
        Effect.gen(function* () {
          const call = yield* Ref.getAndUpdate(calls, (count) => count + 1);
          const outcome = outcomes[Math.min(call, outcomes.length - 1)];
          if (outcome === "defect") return yield* Effect.die("boom");
          if (outcome === "fail") return yield* Effect.fail("failed");
          yield* Effect.yieldNow;
          return outcome ?? UNAVAILABLE;
        }),
      );
      return { calls, service };
    });

  it("keeps a success forever", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { calls, service } = yield* withProbe(["scoped", "fail"]);
        yield* service.state;
        yield* TestClock.adjust("1 hour");
        return [yield* service.state, yield* Ref.get(calls)];
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(result).toEqual(["scoped", 1]);
  });

  it.each(["fail", "defect"] as const)(
    "reuses a %s for 30 seconds, then probes again",
    async (kind) => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const { calls, service } = yield* withProbe([kind, "scoped"]);
          const first = yield* service.state;
          yield* TestClock.adjust("29 seconds");
          const second = yield* service.state;
          const before = yield* Ref.get(calls);
          yield* TestClock.adjust("1 second");
          const third = yield* service.state;
          return [first, second, before, third, yield* Ref.get(calls)];
        }).pipe(Effect.provide(TestClock.layer())),
      );
      expect(result).toEqual([UNAVAILABLE, UNAVAILABLE, 1, "scoped", 2]);
    },
  );

  it("runs one probe for concurrent reads", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { calls, service } = yield* withProbe(["scoped"]);
        const states = yield* Effect.all(
          Array.from({ length: 8 }, () => service.state),
          { concurrency: "unbounded" },
        );
        return [new Set(states).size, yield* Ref.get(calls)];
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(result).toEqual([1, 1]);
  });
});
