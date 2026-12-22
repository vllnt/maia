import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { expect } from "vitest";

import { makeTestHome, removeTestHome, runLocal } from "../../testing/host.js";
import { NodeDrain } from "../drain/index.js";
import {
  awaitSessionsBack,
  NodeHealth,
  type ReadyReport,
} from "../health/index.js";
import { RemoteInstallError, withInstallLock } from "../step/index.js";
import { applyWithRollback } from "../update.js";

import {
  execute,
  helperA,
  helperB,
  home,
  LOCK_DIRECTORY,
  planFor,
  ROOT,
  stageAndActivate,
} from "./local-install.js";

export type HealthScript = {
  /** The release that never becomes ready. */
  readonly bad?: string;
  /** The home of the host the script judges; the suite's own by default. */
  readonly base?: string;
  /** What each readiness check saw: the release the launcher names, and the lock. */
  readonly checks: { intruder?: string; locked: boolean; names: string }[];
  /** The Session that does not come back. */
  readonly lost?: string;
  /** The lost Session stays lost after the rollback. */
  readonly lostAgain?: boolean;
  /** Reads that show every Session recovering first. */
  readonly recoveringReads?: number;
  readonly sessions?: readonly string[];
  /** The release ready but unsafe across a reboot. */
  readonly unsafe?: string;
};

const notHealthy = (message: string) =>
  new RemoteInstallError({ code: "not_ready", message });

/** The release whose entry script `current/launch` reaches, and that script answering `version`. */
const answeringRelease = async (root: string): Promise<string> => {
  const launch = join(root, "current", "launch");
  const text = await readFile(launch, "utf8");
  await execute(launch, ["--json", "version"]);
  return /\/versions\/([^/\s']+)\//u.exec(text)?.[1] ?? "none";
};

/**
 * Health decided from the Node the entry point starts: a Node is ready when
 * `current/launch` answers `version` and runs a release other than `bad`. It
 * records whether the install lock stood, and whether a second install could
 * take it.
 */
const scriptedHealth = (script: HealthScript) => {
  const sessionChecks: string[] = [];
  const reads: string[] = [];
  const settling = (launcher: string, before: readonly string[]) =>
    awaitSessionsBack(launcher, before, () =>
      Effect.sync(() => {
        reads.push("read");
        const state =
          reads.length <= (script.recoveringReads ?? 0) ? "recovering" : "idle";
        return new Map(before.map((id) => [id, state] as const));
      }),
    );
  return {
    awaitReady: () =>
      Effect.gen(function* () {
        const root = join(script.base ?? home.home, ".maia");
        const names = yield* Effect.tryPromise({
          catch: () => notHealthy("The release's Node does not answer."),
          try: () => answeringRelease(root),
        });
        const locked = (yield* Effect.promise(() => readdir(root))).includes(
          LOCK_DIRECTORY,
        );
        const intruder = yield* withInstallLock(
          { root },
          () => Effect.void,
        ).pipe(
          Effect.match({
            onFailure: (error) => error.detail ?? error.message,
            onSuccess: () => "took the lock",
          }),
        );
        script.checks.push({ intruder, locked, names });
        if (names === script.unsafe) {
          return yield* Effect.fail(
            new RemoteInstallError({
              code: "reboot_unsafe",
              message: "The Node runs but would not survive a reboot.",
              remedy: "Enable linger.",
            }),
          );
        }
        return names === script.bad
          ? yield* Effect.fail(notHealthy("The new release is not ready."))
          : ({} as ReadyReport);
      }),
    awaitSessions: (launcher: string, before: readonly string[]) =>
      script.recoveringReads === undefined
        ? Effect.suspend(() => {
            sessionChecks.push("checked");
            return script.lost !== undefined &&
              before.includes(script.lost) &&
              (sessionChecks.length === 1 || script.lostAgain === true)
              ? Effect.fail(notHealthy(`${script.lost} is no longer alive`))
              : Effect.void;
          })
        : settling(launcher, before),
    listSessions: () =>
      Effect.succeed(
        new Map((script.sessions ?? []).map((id) => [id, "idle"] as const)),
      ),
  };
};

/** Provides the scripted health and no drain: the unit runs a stand-in release with no Node to drain. */
export const withHealth =
  (script: HealthScript) =>
  <TValue, TError, TContext>(effect: Effect.Effect<TValue, TError, TContext>) =>
    effect.pipe(
      Effect.provideService(NodeHealth, scriptedHealth(script)),
      Effect.provideService(NodeDrain, () => Effect.void),
    );

/**
 * An upgrade on a host of its own, so no earlier case can turn it into a
 * reinstall. `unsafe` makes the new release ready but unsafe across a reboot.
 */
export const upgradeOnFreshHome = async (
  script: HealthScript,
  unsafe = false,
) => {
  const fresh = await makeTestHome();
  const linked = () => readlink(join(fresh.home, ".maia", "current"));
  try {
    return await runLocal(
      {
        ...fresh,
        environment: {
          ...fresh.environment,
          ["MAIA_FAKE_ACTIVE_STATE"]: "active",
        },
      },
      Effect.gen(function* () {
        yield* stageAndActivate(yield* planFor(helperA));
        const before = yield* Effect.promise(linked);
        const plan = yield* planFor(helperB);
        expect(plan.mode).toBe("upgrade");
        const result = yield* applyWithRollback(
          ROOT,
          plan,
          join(fresh.home, "never-paused"),
        ).pipe(
          withHealth({
            ...script,
            base: fresh.home,
            unsafe: unsafe ? plan.release.id : undefined,
          }),
          Effect.result,
        );
        return {
          after: yield* Effect.promise(linked),
          before,
          checks: script.checks,
          failure: result._tag === "Failure" ? result.failure : undefined,
          plan,
          result,
        };
      }),
    );
  } finally {
    await removeTestHome(fresh);
  }
};
