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

/** Whether the install lock stands, and what a second install that tries to take it gets. */
const lockState = (root: string) =>
  Effect.gen(function* () {
    const locked = (yield* Effect.promise(() => readdir(root))).includes(
      LOCK_DIRECTORY,
    );
    const intruder = yield* withInstallLock({ root }, () => Effect.void).pipe(
      Effect.match({
        onFailure: (error) => error.detail ?? error.message,
        onSuccess: () => "took the lock",
      }),
    );
    return { intruder, locked };
  });

/** Ready unless the release `names` is the script's unsafe or bad one. */
const readyVerdict = (
  script: HealthScript,
  names: string,
): Effect.Effect<ReadyReport, RemoteInstallError> => {
  if (names === script.unsafe) {
    return Effect.fail(
      new RemoteInstallError({
        code: "reboot_unsafe",
        message: "The Node runs but would not survive a reboot.",
        remedy: "Enable linger.",
      }),
    );
  }
  return names === script.bad
    ? Effect.fail(notHealthy("The new release is not ready."))
    : Effect.succeed({} as ReadyReport);
};

const awaitReadyFor = (script: HealthScript) => () =>
  Effect.gen(function* () {
    const root = join(script.base ?? home.home, ".maia");
    const names = yield* Effect.tryPromise({
      catch: () => notHealthy("The release's Node does not answer."),
      try: () => answeringRelease(root),
    });
    const { intruder, locked } = yield* lockState(root);
    script.checks.push({ intruder, locked, names });
    return yield* readyVerdict(script, names);
  });

/** Every Session reads as recovering for the first `recoveringReads` reads, then idle. */
const settlingSessions = (script: HealthScript) => {
  const reads: string[] = [];
  return (launcher: string, before: readonly string[]) =>
    awaitSessionsBack(launcher, before, () =>
      Effect.sync(() => {
        reads.push("read");
        const state =
          reads.length <= (script.recoveringReads ?? 0) ? "recovering" : "idle";
        return new Map(before.map((id) => [id, state] as const));
      }),
    );
};

/** `lost` fails the first check, or every check with `lostAgain`. */
const losingSessions = (script: HealthScript) => {
  const sessionChecks: string[] = [];
  return (_launcher: string, before: readonly string[]) =>
    Effect.suspend(() => {
      sessionChecks.push("checked");
      return script.lost !== undefined &&
        before.includes(script.lost) &&
        (sessionChecks.length === 1 || script.lostAgain === true)
        ? Effect.fail(notHealthy(`${script.lost} is no longer alive`))
        : Effect.void;
    });
};

/**
 * Health decided from the Node the entry point starts: a Node is ready when
 * `current/launch` answers `version` and runs a release other than `bad`. It
 * records whether the install lock stood, and whether a second install could
 * take it.
 */
const scriptedHealth = (script: HealthScript) => ({
  awaitReady: awaitReadyFor(script),
  awaitSessions:
    script.recoveringReads === undefined
      ? losingSessions(script)
      : settlingSessions(script),
  listSessions: () =>
    Effect.succeed(
      new Map((script.sessions ?? []).map((id) => [id, "idle"] as const)),
    ),
});

/** Provides the scripted health and no drain: the unit runs a stand-in release with no Node to drain. */
export const withHealth =
  (script: HealthScript) =>
  <TValue, TError, TContext>(effect: Effect.Effect<TValue, TError, TContext>) =>
    effect.pipe(
      Effect.provideService(NodeHealth, scriptedHealth(script)),
      Effect.provideService(NodeDrain, () => Effect.void),
    );

const linkedRelease = (base: string) =>
  readlink(join(base, ".maia", "current"));

/** Installs release A on `base`, then upgrades it to B under the scripted health. */
const upgradeOn = (base: string, script: HealthScript, unsafe: boolean) =>
  Effect.gen(function* () {
    yield* stageAndActivate(yield* planFor(helperA));
    const before = yield* Effect.promise(() => linkedRelease(base));
    const plan = yield* planFor(helperB);
    expect(plan.mode).toBe("upgrade");
    const result = yield* applyWithRollback(
      ROOT,
      plan,
      join(base, "never-paused"),
    ).pipe(
      withHealth({
        ...script,
        base,
        unsafe: unsafe ? plan.release.id : undefined,
      }),
      Effect.result,
    );
    return {
      after: yield* Effect.promise(() => linkedRelease(base)),
      before,
      checks: script.checks,
      failure: result._tag === "Failure" ? result.failure : undefined,
      plan,
      result,
    };
  });

/**
 * An upgrade on a host of its own, so no earlier case can turn it into a
 * reinstall. `unsafe` makes the new release ready but unsafe across a reboot.
 */
export const upgradeOnFreshHome = async (
  script: HealthScript,
  unsafe = false,
) => {
  const fresh = await makeTestHome();
  try {
    return await runLocal(
      {
        ...fresh,
        environment: {
          ...fresh.environment,
          ["MAIA_FAKE_ACTIVE_STATE"]: "active",
        },
      },
      upgradeOn(fresh.home, script, unsafe),
    );
  } finally {
    await removeTestHome(fresh);
  }
};
