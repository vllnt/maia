import console from "node:console";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../environment.mjs";

import {
  acquireLock,
  createFollowerIo,
  FollowLockedError,
} from "./effects.mjs";
import {
  BUILD_ATTEMPTS,
  CRASH_LIMIT,
  CRASH_WINDOW_MILLISECONDS,
  crashesWithin,
  describeExit,
  EXIT_CODES,
  FollowUsageError,
  formatSeconds,
  LAUNCHES_KEPT,
  parseFollowArguments,
  releasesToRemove,
  shortName,
} from "./rules.mjs";

/**
 * Follows a local ref, builds the Desktop app from it in a persistent build
 * worktree, swaps the new build in, and rolls back to the previous good build
 * when the new one does not report ready in time or keeps exiting. See
 * apps/desktop/README.md ("Self-update while dogfooding").
 *
 * @typedef {import("./rules.mjs").AppExit} AppExit
 * @typedef {import("./rules.mjs").AppHandle} AppHandle
 * @typedef {import("./rules.mjs").BuildJob} BuildJob
 * @typedef {import("./rules.mjs").BuildResult} BuildResult
 * @typedef {import("./rules.mjs").FollowerIo} FollowerIo
 * @typedef {import("./rules.mjs").FollowOptions} FollowOptions
 * @typedef {import("./rules.mjs").FollowState} FollowState
 * @typedef {import("./rules.mjs").Launch} Launch
 * @typedef {import("./rules.mjs").ReadyRecord} ReadyRecord
 * @typedef {import("./rules.mjs").Release} Release
 * @typedef {{ job: BuildJob; release: Release; startedAt: number }} ActiveBuild
 * @typedef {{ app: AppHandle | undefined; build: ActiveBuild | undefined; checked: boolean; failed: boolean; interrupted: Map<string, number>; lastTickAt: number; launch: Launch | undefined; nextCheckAt: number; seen: { commit: string; tree: string } | undefined; skipped: Set<string>; waiting: boolean }} Run The mutable part of a follower; `interrupted` counts, per source tree, the builds this run ended by a signal or the deadline.
 * @typedef {Readonly<{ io: FollowerIo; options: FollowOptions; run: Run; state: FollowState }>} Follower
 */

const TICK_MILLISECONDS = 1000;
const STOP_GRACE_MILLISECONDS = 10_000;
const KILL_GRACE_MILLISECONDS = 5000;
const STOP_POLL_MILLISECONDS = 100;
const SUSPENDED_GAP_MILLISECONDS = 30_000;

/** @param {unknown} error */
const message = (error) =>
  error instanceof Error ? error.message : String(error);

/** @param {Follower} follower */
const persist = ({ io, state }) => {
  io.saveState(state);
};

/** @param {Follower} follower @param {Release} release @param {string} verb */
const launchRelease = (follower, release, verb) => {
  const { io, run, state } = follower;
  io.clearReady();
  const app = io.launch(release);
  state.launches.push({
    commit: release.commit,
    pid: app.pid,
    startedAt: io.now(),
    tree: release.tree,
  });
  state.launches.splice(0, Math.max(0, state.launches.length - LAUNCHES_KEPT));
  run.app = app;
  run.launch = state.launches.at(-1);
  io.log(`${verb} ${release.name} (pid ${String(app.pid)})`);
  persist(follower);
};

/**
 * Starts a release; a failure comes back as its text.
 * @param {Follower} follower @param {Release} release @param {string} verb
 * @returns {string | undefined}
 */
const tryLaunch = (follower, release, verb) => {
  try {
    launchRelease(follower, release, verb);
    return;
  } catch (error) {
    return message(error);
  }
};

/** @param {Follower} follower @param {AppExit} exit @param {boolean} stopped */
const recordExit = (follower, exit, stopped) => {
  const { io, run } = follower;
  const { launch } = run;
  run.app = undefined;
  run.launch = undefined;
  if (launch === undefined) return;
  Object.assign(launch, {
    code: exit.code,
    exitedAt: io.now(),
    signal: exit.signal,
    ...(stopped ? { stopped } : {}),
    ...(exit.unknown === true ? { unknown: true } : {}),
  });
  persist(follower);
};

/**
 * @param {FollowerIo} io @param {AppHandle} app @param {number} grace
 * @returns {Promise<AppExit | undefined>}
 */
const waitForExit = async (io, app, grace) => {
  const deadline = io.now() + grace;
  const exit = app.exit();
  if (exit !== undefined || io.now() >= deadline) return exit;
  await io.sleep(STOP_POLL_MILLISECONDS);
  return waitForExit(io, app, deadline - io.now());
};

/**
 * SIGTERM, then SIGKILL after a grace period.
 * @param {FollowerIo} io @param {AppHandle} app
 * @returns {Promise<AppExit>}
 */
const terminate = async (io, app) => {
  app.signal("SIGTERM");
  const stopped = await waitForExit(io, app, STOP_GRACE_MILLISECONDS);
  if (stopped !== undefined) return stopped;
  app.signal("SIGKILL");
  const killed = await waitForExit(io, app, KILL_GRACE_MILLISECONDS);
  if (killed === undefined) {
    throw new Error(
      `The app (pid ${String(app.pid)}) did not exit after SIGKILL.`,
    );
  }
  return killed;
};

/** @param {Follower} follower */
const stopApp = async (follower) => {
  const { io, run } = follower;
  if (run.app === undefined) return;
  recordExit(follower, await terminate(io, run.app), true);
};

/** @param {Follower} follower */
const prune = (follower) => {
  const { io, state } = follower;
  const inUse = new Set(
    [state.current, state.previous, state.pending].flatMap((release) =>
      release === undefined ? [] : [release.name],
    ),
  );
  const doomed = releasesToRemove(state.releases, inUse);
  if (doomed.length === 0) return;
  doomed.forEach((name) => {
    io.removeRelease(name);
  });
  state.releases = state.releases.filter(({ name }) => !doomed.includes(name));
  io.log(`removed old releases ${doomed.join(", ")}`);
  persist(follower);
};

/**
 * Marks the current build bad and runs the previous one again.
 * @param {Follower} follower @param {string} reason
 */
const rollBack = async (follower, reason) => {
  const { io, run, state } = follower;
  const failed = state.current;
  if (failed === undefined) return;
  await stopApp(follower);
  state.bad[failed.tree] = { at: io.now(), commit: failed.commit, reason };
  run.failed = true;
  const target = state.previous;
  state.current = target;
  state.previous = undefined;
  if (target === undefined) {
    io.log(`${failed.name} is bad (${reason}); no earlier build to run`);
  } else {
    io.log(`rolled back ${failed.name} -> ${target.name}: ${reason}`);
    const problem = tryLaunch(follower, target, "launched");
    if (problem !== undefined) {
      io.log(`cannot launch ${target.name}: ${problem}`);
      state.current = undefined;
    }
  }
  persist(follower);
  prune(follower);
};

/**
 * The app ended by itself. A quit stays quit; a crash starts the same build
 * again, or rolls back at the crash limit.
 * @param {Follower} follower @param {AppExit} exit
 */
const handleExit = async (follower, exit) => {
  const { io, run, state } = follower;
  const { launch } = run;
  const release = state.current;
  recordExit(follower, exit, false);
  if (launch === undefined || release === undefined) return;
  const lived = formatSeconds(io.now() - launch.startedAt);
  if (
    exit.unknown === true ||
    (launch.readyAt !== undefined && exit.code === 0)
  ) {
    io.log(`${release.name} quit after ${lived}`);
    return;
  }
  io.log(`${release.name} exited (${describeExit(exit)}) after ${lived}`);
  const crashes = crashesWithin(state.launches, release.tree, io.now());
  const minutes = String(CRASH_WINDOW_MILLISECONDS / 60_000);
  if (crashes >= CRASH_LIMIT) {
    await rollBack(follower, `${String(crashes)} exits in ${minutes} minutes`);
  } else if (state.pending === undefined) {
    const problem = tryLaunch(follower, release, "relaunched");
    if (problem !== undefined) {
      await rollBack(follower, `cannot launch: ${problem}`);
    }
  }
};

/**
 * The ready file proves this launch when its commit, tree and pid match.
 * @param {ReadyRecord | undefined} record @param {Release} release @param {Launch} launch
 */
const proves = (record, release, launch) =>
  record?.commit === release.commit &&
  record.tree === release.tree &&
  record.pid === launch.pid;

/** @param {Follower} follower */
const confirmReady = async (follower) => {
  const { io, options, run, state } = follower;
  const { app, launch } = run;
  const release = state.current;
  if (app === undefined || launch === undefined || release === undefined)
    return;
  if (launch.readyAt !== undefined) return;
  if (proves(io.readReady(), release, launch)) {
    launch.readyAt = io.now();
    const took = formatSeconds(launch.readyAt - launch.startedAt);
    io.log(`${release.name} ready after ${took}`);
    persist(follower);
  } else if (io.now() - launch.startedAt > options.readyTimeoutMilliseconds) {
    const limit = formatSeconds(options.readyTimeoutMilliseconds);
    await rollBack(follower, `ready timeout after ${limit}`);
  }
};

/**
 * A build that cannot start, say on a full disk, gets a log line and a new
 * start at the next check of the ref.
 * @param {Follower} follower @param {string} commit @param {string} tree
 */
const startBuild = (follower, commit, tree) => {
  const { io, run } = follower;
  /** @type {Release} */
  const release = { builtAt: io.now(), commit, name: shortName(commit), tree };
  io.log(`building ${release.name} (source tree ${tree.slice(0, 12)})`);
  try {
    run.build = { job: io.startBuild(release), release, startedAt: io.now() };
  } catch (error) {
    run.failed = true;
    io.log(`cannot start the build of ${release.name}: ${message(error)}`);
  }
};

/**
 * The build's result, or an interrupted one once it runs past its deadline.
 * @param {Follower} follower @param {ActiveBuild} build
 * @returns {BuildResult | undefined}
 */
const buildOutcome = ({ io, options }, build) => {
  const result = build.job.result();
  const limit = options.buildTimeoutMilliseconds;
  if (result !== undefined || io.now() - build.startedAt <= limit)
    return result;
  return {
    ok: false,
    reason: `the build ran longer than ${formatSeconds(limit)}`,
    transient: true,
  };
};

/**
 * A build that its own source did not fail: try it once more, then leave it
 * alone for the rest of this run. The follower never marks it bad, because the
 * next run may finish it.
 * @param {Follower} follower @param {Release} release @param {string} reason
 */
const interrupted = (follower, release, reason) => {
  const { io, run } = follower;
  const attempts = (run.interrupted.get(release.tree) ?? 0) + 1;
  run.interrupted.set(release.tree, attempts);
  io.log(`build of ${release.name} was interrupted: ${reason}`);
  if (attempts < BUILD_ATTEMPTS) {
    startBuild(follower, release.commit, release.tree);
  } else {
    run.failed = true;
  }
};

/** @param {Follower} follower */
const pollBuild = async (follower) => {
  const { io, run, state } = follower;
  const { build } = run;
  const result =
    build === undefined ? undefined : buildOutcome(follower, build);
  if (build === undefined || result === undefined) return;
  run.build = undefined;
  const { job, release, startedAt } = build;
  if (result.ok) {
    const built = { ...release, builtAt: io.now() };
    state.releases.push(built);
    state.pending = built;
    const took = formatSeconds(io.now() - startedAt);
    io.log(`built ${release.name} in ${took}`);
  } else if (result.transient === true) {
    // A signal can kill the shell and leave cargo and rustc running: wait for
    // the whole group before the retry checks out over them.
    await job.cancel();
    interrupted(follower, release, result.reason);
  } else {
    state.bad[release.tree] = {
      at: io.now(),
      commit: release.commit,
      reason: result.reason,
    };
    run.failed = true;
    io.log(`build of ${release.name} failed: ${result.reason}`);
  }
  persist(follower);
};

/**
 * Why a source tree gets no build, or undefined when it gets one.
 * @param {Follower} follower @param {string} tree
 */
const refusal = ({ run, state }, tree) => {
  const bad = state.bad[tree];
  if (bad !== undefined) return `that source tree was bad (${bad.reason})`;
  return (run.interrupted.get(tree) ?? 0) >= BUILD_ATTEMPTS
    ? "its build was interrupted twice; restart the follower to try again"
    : undefined;
};

/**
 * A source tree the follower has not run: skip a refused one, reuse a release
 * already built from it, or build it.
 * @param {Follower} follower @param {string} commit @param {string} tree
 */
const handleNewTree = (follower, commit, tree) => {
  const { io, run, state } = follower;
  const refused = refusal(follower, tree);
  const existing = state.releases.find((release) => release.tree === tree);
  if (refused !== undefined) {
    if (!run.skipped.has(tree)) {
      run.skipped.add(tree);
      io.log(`skipping ${shortName(commit)}: ${refused}`);
    }
  } else if (existing === undefined) {
    startBuild(follower, commit, tree);
  } else {
    state.pending = existing;
    io.log(`reusing release ${existing.name} for ${shortName(commit)}`);
    persist(follower);
  }
};

/**
 * The ref went back to the tree that is running: a build waiting to swap in
 * is stale, and would replace the app the ref now matches.
 * @param {Follower} follower @param {string} commit
 */
const dropPending = (follower, commit) => {
  const { io, run, state } = follower;
  const { pending } = state;
  if (pending === undefined) return;
  state.pending = undefined;
  run.waiting = false;
  io.log(
    `dropped ${pending.name}: ${shortName(commit)} has the running source tree`,
  );
  persist(follower);
};

/** Reads the ref on schedule and acts on a new source tree. @param {Follower} follower */
const checkRef = (follower) => {
  const { io, options, run, state } = follower;
  if (run.build !== undefined || io.now() < run.nextCheckAt) return;
  run.nextCheckAt = io.now() + options.intervalMilliseconds;
  run.checked = true;
  try {
    const commit = io.resolveCommit(options.ref);
    const tree =
      run.seen?.commit === commit ? run.seen.tree : io.sourceTree(commit);
    run.seen = { commit, tree };
    if (tree === state.current?.tree) {
      dropPending(follower, commit);
    } else if (tree !== state.pending?.tree) {
      handleNewTree(follower, commit, tree);
    }
  } catch (error) {
    run.failed = true;
    io.log(`cannot read ${options.ref}: ${message(error)}`);
  }
};

/**
 * Whether the current release's latest launch reported ready. A build that
 * never came up is no rollback target and must not replace the last good one.
 * @param {FollowState} state
 */
const cameUp = ({ current, launches }) =>
  current !== undefined &&
  launches.findLast(({ tree }) => tree === current.tree)?.readyAt !== undefined;

/**
 * Starts the pending build: at once with --restart now, else when the app
 * has exited.
 * @param {Follower} follower
 */
const swapIn = async (follower) => {
  const { io, options, run, state } = follower;
  const next = state.pending;
  if (next === undefined) return;
  if (run.app !== undefined) {
    if (options.restart !== "now") {
      if (!run.waiting)
        io.log(`${next.name} is built; it starts when the app exits`);
      run.waiting = true;
      return;
    }
    await stopApp(follower);
  }
  const verb = state.current === undefined ? "started" : "swapped in";
  run.waiting = false;
  state.pending = undefined;
  if (cameUp(state)) state.previous = state.current;
  state.current = next;
  const problem = tryLaunch(follower, next, verb);
  persist(follower);
  if (problem !== undefined) {
    await rollBack(follower, `cannot launch: ${problem}`);
  }
  prune(follower);
};

/** A pause far longer than a tick means the machine slept; that must not fail a booting app or a running build. @param {Follower} follower */
const forgiveSleep = ({ io, run }) => {
  const { build, lastTickAt, launch } = run;
  const now = io.now();
  const gap = now - lastTickAt;
  run.lastTickAt = now;
  if (gap <= SUSPENDED_GAP_MILLISECONDS) return;
  if (launch !== undefined && launch.readyAt === undefined) {
    launch.startedAt += gap;
  }
  if (build !== undefined) build.startedAt += gap;
};

/** @param {Follower} follower */
const step = async (follower) => {
  forgiveSleep(follower);
  const exit = follower.run.app?.exit();
  if (exit !== undefined) await handleExit(follower, exit);
  await confirmReady(follower);
  await pollBuild(follower);
  checkRef(follower);
  await swapIn(follower);
};

/** Nothing remains to build, boot or swap: where --once ends. @param {Follower} follower */
const settled = ({ options, run, state }) =>
  run.checked &&
  run.build === undefined &&
  (run.launch === undefined || run.launch.readyAt !== undefined) &&
  (state.pending === undefined ||
    (run.app !== undefined && options.restart === "on-exit"));

/** @param {Follower} follower @param {number} startedAt */
const finished = (follower, startedAt) => {
  const { io, options } = follower;
  const { once, stopAfterMilliseconds } = options;
  return (
    io.stopRequested() ||
    (stopAfterMilliseconds !== undefined &&
      io.now() - startedAt >= stopAfterMilliseconds) ||
    (once && settled(follower))
  );
};

/** An app an earlier follower started keeps running; otherwise the current build starts. @param {Follower} follower */
const resume = (follower) => {
  const { io, run, state } = follower;
  const release = state.current;
  if (release === undefined) return;
  const last = state.launches.at(-1);
  if (last?.exitedAt === undefined && last?.tree === release.tree) {
    const app = io.adopt(last.pid, release);
    if (app !== undefined) {
      run.app = app;
      run.launch = last;
      io.log(`following ${release.name} (pid ${String(last.pid)})`);
      return;
    }
    last.exitedAt = io.now();
    last.unknown = true;
  }
  const problem = tryLaunch(follower, release, "started");
  if (problem !== undefined)
    io.log(`cannot launch ${release.name}: ${problem}`);
};

/**
 * Steps on every tick until the run finishes. A chain of timers keeps the
 * memory of a long run flat, unlike a loop of awaits.
 * @param {Follower} follower @param {number} startedAt
 * @returns {Promise<void>}
 */
const drive = (follower, startedAt) =>
  new Promise((resolve, reject) => {
    const { io, options } = follower;
    const pause = Math.min(TICK_MILLISECONDS, options.intervalMilliseconds);
    const done = () => finished(follower, startedAt);
    const tick = () => {
      step(follower)
        .then(() => done() || io.sleep(pause).then(done))
        .then((over) => {
          if (over) resolve();
          else tick();
        })
        .catch(reject);
    };
    tick();
  });

/** With --retry-bad, source trees marked bad build again. @param {Follower} follower */
const forgetBad = (follower) => {
  const { io, options, state } = follower;
  const trees = Object.keys(state.bad).length;
  if (!options.retryBad || trees === 0) return;
  state.bad = {};
  io.log(`forgot ${String(trees)} bad source tree(s)`);
  persist(follower);
};

/** @param {FollowOptions} options @param {FollowerIo} io @returns {Follower} */
const createFollower = (options, io) => ({
  io,
  options,
  run: {
    app: undefined,
    build: undefined,
    checked: false,
    failed: false,
    interrupted: new Map(),
    lastTickAt: io.now(),
    launch: undefined,
    nextCheckAt: io.now(),
    seen: undefined,
    skipped: new Set(),
    waiting: false,
  },
  state: io.loadState(),
});

/**
 * Runs the follower until a stop request, `--stop-after`, or (with `--once`)
 * full settling. A running app keeps running.
 * @param {FollowOptions} options @param {FollowerIo} io
 * @returns {Promise<number>} the process exit code
 */
export const runFollower = async (options, io) => {
  const startedAt = io.now();
  const follower = createFollower(options, io);
  try {
    forgetBad(follower);
    resume(follower);
    await drive(follower, startedAt);
  } finally {
    await follower.run.build?.job
      .cancel()
      .catch((/** @type {unknown} */ error) => {
        io.log(`cannot stop the build: ${message(error)}`);
      });
    persist(follower);
  }
  return options.once && follower.run.failed
    ? EXIT_CODES.rolledBack
    : EXIT_CODES.ok;
};

/** @param {string} line */
const logLine = (line) => {
  console.info(`desktop-follow: ${line}`);
};

/** @returns {() => boolean} whether SIGINT or SIGTERM arrived */
const stopSignal = () => {
  let stopped = false;
  ["SIGINT", "SIGTERM"].forEach((signal) => {
    process.once(signal, () => {
      stopped = true;
    });
  });
  return () => stopped;
};

/** @param {ReadonlyArray<string>} argv @returns {Promise<number>} */
export const main = async (argv) => {
  try {
    const options = parseFollowArguments(argv, {
      checkout: repositoryRoot,
      environment: process.env,
      platform: process.platform,
    });
    const unlock = acquireLock(options.state);
    try {
      const io = createFollowerIo(options, logLine, stopSignal());
      return await runFollower(options, io);
    } finally {
      unlock();
    }
  } catch (error) {
    console.error(message(error));
    if (error instanceof FollowUsageError) return EXIT_CODES.usage;
    return error instanceof FollowLockedError
      ? EXIT_CODES.locked
      : EXIT_CODES.failed;
  }
};

if (isDirectRun(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
