import { setImmediate as tick } from "node:timers/promises";

import { emptyState, parseFollowArguments, parseState } from "../rules.mjs";

/**
 * A virtual clock and the follower's side effects behind it: sleeping moves
 * the clock, builds finish and apps boot or crash at set times, and nothing
 * touches git, the disk or a real process.
 *
 * @typedef {import("../rules.mjs").AppExit} AppExit
 * @typedef {import("../rules.mjs").AppHandle} AppHandle
 * @typedef {import("../rules.mjs").BuildJob} BuildJob
 * @typedef {import("../rules.mjs").FollowerIo} FollowerIo
 * @typedef {import("../rules.mjs").FollowOptions} FollowOptions
 * @typedef {import("../rules.mjs").FollowState} FollowState
 * @typedef {import("../rules.mjs").ReadyRecord} ReadyRecord
 * @typedef {import("../rules.mjs").Release} Release
 * @typedef {"crash" | "crash-after-ready" | "gated" | "hang" | "ok"} AppMode How a commit's app behaves: "gated" reports ready when a test says so.
 * @typedef {Readonly<{ buildError?: string; buildKilled?: boolean; gatedBuild?: boolean; mode?: AppMode; tree: string }>} CommitSpec A build fails with `buildError`, as a killed one when `buildKilled`; a `gatedBuild` runs until a test calls `finishBuild`.
 * @typedef {AppHandle & { exited: AppExit | undefined; mode: AppMode; release: Release; startedAt: number }} FakeApp
 * @typedef {{ apps: FakeApp[]; builds: Release[]; built: Set<string>; cancelled: number; clock: number; commits: Record<string, CommitSpec>; events: Array<{ at: number; run: () => void }>; head: string | undefined; lines: string[]; ready: ReadyRecord | undefined; removed: string[]; signals: Array<{ name: string; pid: number }>; startError: string | undefined; stopped: boolean; stored: string | undefined; trace: string[]; treeReads: string[] }} World trace orders the builds started and cancelled; a build cannot start while `startError` has text.
 */

export const BUILD_MILLISECONDS = 10_000;
export const BOOT_MILLISECONDS = 2000;
const FIRST_PID = 100;

/** @param {Record<string, CommitSpec>} commits @param {string} [head] the commit the followed ref points at, none when the ref is unreadable @returns {World} */
export const createWorld = (commits, head) => ({
  apps: [],
  builds: [],
  built: new Set(),
  cancelled: 0,
  clock: 0,
  commits,
  events: [],
  head,
  lines: [],
  ready: undefined,
  removed: [],
  signals: [],
  startError: undefined,
  stopped: false,
  stored: undefined,
  trace: [],
  treeReads: [],
});

/** @param {Partial<FollowOptions>} [overrides] @returns {FollowOptions} */
export const testOptions = (overrides = {}) => ({
  ...parseFollowArguments([], { checkout: "/repo", platform: "linux" }),
  intervalMilliseconds: 5000,
  readyTimeoutMilliseconds: 90_000,
  restart: "now",
  stopAfterMilliseconds: 120_000,
  ...overrides,
});

/** Runs `run` once the clock reaches `time`. @param {World} world @param {number} time @param {() => void} run */
export const at = (world, time, run) => {
  world.events.push({ at: time, run });
};

/** @param {World} world @returns {FollowState} */
export const savedState = (world) =>
  world.stored === undefined ? emptyState() : parseState(world.stored);

/** @param {World} world */
export const latestApp = (world) => world.apps.at(-1);

/** The newest app reports ready now. @param {World} world */
export const markReady = (world) => {
  const app = latestApp(world);
  if (app !== undefined && app.exit() === undefined) {
    world.ready = {
      commit: app.release.commit,
      pid: app.pid,
      tree: app.release.tree,
    };
  }
};

/** The newest app quits cleanly, as a person closing the window would. @param {World} world */
export const quitApp = (world) => {
  const app = latestApp(world);
  if (app !== undefined) app.exited = { code: 0, signal: undefined };
};

/** @param {World} world @param {number} milliseconds */
const advance = (world, milliseconds) => {
  world.clock += milliseconds;
  const due = world.events.filter((event) => event.at <= world.clock);
  world.events = world.events.filter((event) => event.at > world.clock);
  due
    .toSorted((left, right) => left.at - right.at)
    .forEach((event) => {
      event.run();
    });
};

/** @param {FakeApp} app @param {number} now @returns {AppExit | undefined} */
const naturalExit = (app, now) => {
  const age = now - app.startedAt;
  const crashAge = app.mode === "crash" ? 1000 : 5000;
  const crashes = app.mode === "crash" || app.mode === "crash-after-ready";
  return crashes && age >= crashAge
    ? { code: 1, signal: undefined }
    : undefined;
};

/** @param {World} world @param {Release} release @returns {FakeApp} */
const launchFake = (world, release) => {
  const mode = world.commits[release.commit]?.mode ?? "ok";
  const startedAt = world.clock;
  /** @type {FakeApp} */
  const app = {
    exit: () => {
      app.exited ??= naturalExit(app, world.clock);
      return app.exited;
    },
    exited: undefined,
    mode,
    pid: FIRST_PID + world.apps.length,
    release,
    signal: (name) => {
      world.signals.push({ name, pid: app.pid });
      if (app.exit() === undefined) {
        app.exited = { code: undefined, signal: name };
      }
    },
    startedAt,
  };
  world.apps.push(app);
  if (mode === "ok" || mode === "crash-after-ready") {
    at(world, startedAt + BOOT_MILLISECONDS, () => {
      if (app === latestApp(world)) markReady(world);
    });
  }
  return app;
};

/** The gated builds of a commit finish. @param {World} world @param {string} commit */
export const finishBuild = (world, commit) => {
  world.built.add(commit);
};

/** @param {World} world @param {Release} release @returns {BuildJob} */
const startFake = (world, release) => {
  if (world.startError !== undefined) throw new Error(world.startError);
  world.builds.push(release);
  world.trace.push(`build ${release.name}`);
  const startedAt = world.clock;
  const spec = world.commits[release.commit];
  return {
    cancel: () => {
      world.cancelled += 1;
      world.trace.push(`cancel ${release.name}`);
      return tick().then(() => {
        world.trace.push(`cancelled ${release.name}`);
      });
    },
    result: () => {
      const running =
        spec?.gatedBuild === true
          ? !world.built.has(release.commit)
          : world.clock - startedAt < BUILD_MILLISECONDS;
      if (running) return;
      if (spec?.buildError === undefined) return { ok: true };
      return {
        ok: false,
        reason: spec.buildError,
        ...(spec.buildKilled === true ? { transient: true } : {}),
      };
    },
  };
};

/** @param {World} world @param {string} commit */
const treeOf = (world, commit) => {
  const tree = world.commits[commit]?.tree;
  if (tree === undefined) throw new Error(`unknown commit ${commit}`);
  world.treeReads.push(commit);
  return tree;
};

/** @param {World} world */
const headOf = ({ head }) => {
  if (head === undefined) throw new Error("no such ref");
  return head;
};

/** What the real `adoptProcess` hands back: it sees that the process has exited, not how it ended. @param {FakeApp} app @returns {AppHandle} */
const adopted = (app) => ({
  exit: () =>
    app.exit() === undefined
      ? undefined
      : { code: undefined, signal: undefined, unknown: true },
  pid: app.pid,
  signal: app.signal,
});

/** @param {World} world @param {number} pid @returns {AppHandle | undefined} */
const adopt = (world, pid) => {
  const app = world.apps.find(
    (candidate) => candidate.pid === pid && candidate.exit() === undefined,
  );
  return app === undefined ? undefined : adopted(app);
};

/** @param {World} world @returns {FollowerIo} */
export const fakeIo = (world) => ({
  adopt: (pid) => adopt(world, pid),
  clearReady: () => {
    world.ready = undefined;
  },
  launch: (release) => launchFake(world, release),
  loadState: () => savedState(world),
  log: (line) => {
    world.lines.push(line);
  },
  now: () => world.clock,
  readReady: () => world.ready,
  removeRelease: (name) => {
    world.removed.push(name);
  },
  resolveCommit: () => headOf(world),
  saveState: (state) => {
    world.stored = JSON.stringify(state);
  },
  sleep: (milliseconds) => {
    advance(world, milliseconds);
    return Promise.resolve();
  },
  sourceTree: (commit) => treeOf(world, commit),
  startBuild: (release) => startFake(world, release),
  stopRequested: () => world.stopped,
});
