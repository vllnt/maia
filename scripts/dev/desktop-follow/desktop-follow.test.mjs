import assert from "node:assert/strict";
import test from "node:test";

import { runFollower } from "./desktop-follow.mjs";
import {
  at,
  BOOT_MILLISECONDS,
  createWorld,
  fakeIo,
  finishBuild,
  latestApp,
  markReady,
  quitApp,
  savedState,
  testOptions,
} from "./fixtures/fake-world.mjs";
import {
  BUILD_ATTEMPTS,
  CRASH_LIMIT,
  CRASH_WINDOW_MILLISECONDS,
  formatSeconds,
  RELEASES_KEPT,
} from "./rules.mjs";

const READY_TIMEOUT = testOptions().readyTimeoutMilliseconds;
const CRASH_MINUTES = String(CRASH_WINDOW_MILLISECONDS / 60_000);
const BUILD_DEADLINE = 60_000;

/** Lines of the follower's log that equal a string or match a pattern. @param {import("./fixtures/fake-world.mjs").World} world @param {RegExp | string} expected */
const count = (world, expected) =>
  world.lines.filter((line) =>
    typeof expected === "string" ? line === expected : expected.test(line),
  ).length;

/** @param {import("./fixtures/fake-world.mjs").World} world @param {Partial<import("./rules.mjs").FollowOptions>} [overrides] */
const follow = (world, overrides) =>
  runFollower(testOptions(overrides), fakeIo(world));

/** c2 changes the source tree and its build never finishes by itself. */
const hungBuildWorld = () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { gatedBuild: true, tree: "T2" } },
    "c1",
  );
  at(world, 20_000, () => {
    world.head = "c2";
  });
  return world;
};

void test("does not rebuild when a new commit leaves the source tree unchanged", async () => {
  const world = createWorld({ c1: { tree: "T1" }, c2: { tree: "T1" } }, "c1");
  at(world, 30_000, () => {
    world.head = "c2";
  });
  assert.equal(await follow(world), 0);
  assert.deepEqual(
    world.builds.map(({ commit }) => commit),
    ["c1"],
  );
  assert.ok(world.treeReads.includes("c2"), "the new commit was read");
  assert.equal(savedState(world).current?.commit, "c1");
  assert.equal(world.apps.length, 1);
});

void test("builds a changed tree, swaps it in and confirms it ready", async () => {
  const world = createWorld({ c1: { tree: "T1" }, c2: { tree: "T2" } }, "c1");
  at(world, 30_000, () => {
    world.head = "c2";
  });
  assert.equal(await follow(world), 0);
  const state = savedState(world);
  assert.equal(state.current?.commit, "c2");
  assert.equal(state.previous?.commit, "c1");
  assert.equal(count(world, /^swapped in c2 /u), 1);
  assert.equal(
    count(world, `c2 ready after ${formatSeconds(BOOT_MILLISECONDS)}`),
    1,
  );
  assert.deepEqual(world.signals, [{ name: "SIGTERM", pid: 100 }]);
  assert.equal(state.launches.at(-1)?.stopped, undefined);
  assert.equal(state.launches[0]?.stopped, true);
});

void test("with --restart on-exit waits for the app to quit", async () => {
  const world = createWorld({ c1: { tree: "T1" }, c2: { tree: "T2" } }, "c1");
  at(world, 20_000, () => {
    world.head = "c2";
  });
  at(world, 80_000, () => {
    assert.equal(savedState(world).pending?.commit, "c2");
    assert.equal(savedState(world).current?.commit, "c1");
    quitApp(world);
  });
  assert.equal(await follow(world, { restart: "on-exit" }), 0);
  assert.equal(savedState(world).current?.commit, "c2");
  assert.deepEqual(world.signals, [], "the running app was never signalled");
  assert.equal(count(world, "c2 is built; it starts when the app exits"), 1);
  assert.equal(count(world, /^c1 quit after/u), 1);
});

void test("drops a build waiting for the app to exit when the ref returns to the running tree", async () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { tree: "T2" }, c3: { tree: "T1" } },
    "c1",
  );
  at(world, 20_000, () => {
    world.head = "c2";
  });
  at(world, 60_000, () => {
    assert.equal(savedState(world).pending?.commit, "c2", "c2 is waiting");
    world.head = "c3";
  });
  at(world, 90_000, () => {
    assert.equal(savedState(world).pending, undefined, "c2 was dropped");
    quitApp(world);
  });
  assert.equal(await follow(world, { restart: "on-exit" }), 0);
  const state = savedState(world);
  assert.equal(count(world, /^dropped c2: c3 /u), 1);
  assert.equal(state.current?.commit, "c1");
  assert.equal(state.pending, undefined);
  assert.equal(world.apps.length, 1, "the dropped build never started");
});

void test("rolls back when a new build is not ready in time", async () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { mode: "hang", tree: "T2" } },
    "c1",
  );
  at(world, 30_000, () => {
    world.head = "c2";
  });
  assert.equal(await follow(world, { stopAfterMilliseconds: 240_000 }), 0);
  const state = savedState(world);
  assert.equal(
    count(
      world,
      `rolled back c2 -> c1: ready timeout after ${formatSeconds(READY_TIMEOUT)}`,
    ),
    1,
  );
  assert.equal(state.bad.T2?.commit, "c2");
  assert.equal(state.current?.commit, "c1");
  assert.equal(state.previous, undefined);
  const hung = state.launches.find(({ commit }) => commit === "c2");
  assert.ok((state.bad.T2?.at ?? 0) - (hung?.startedAt ?? 0) > READY_TIMEOUT);
  assert.equal(latestApp(world)?.release.commit, "c1");
  assert.deepEqual(world.signals, [
    { name: "SIGTERM", pid: 100 },
    { name: "SIGTERM", pid: 101 },
  ]);
});

void test("rolls back to the last build that came up, not to one that never did", async () => {
  const world = createWorld(
    {
      c1: { tree: "T1" },
      c2: { mode: "hang", tree: "T2" },
      c3: { mode: "hang", tree: "T3" },
    },
    "c1",
  );
  at(world, 20_000, () => {
    world.head = "c2";
  });
  at(world, 50_000, () => {
    const { current } = savedState(world);
    assert.equal(current?.commit, "c2", "c2 runs but is not ready");
    world.head = "c3";
  });
  assert.equal(await follow(world, { stopAfterMilliseconds: 240_000 }), 0);
  const state = savedState(world);
  assert.deepEqual(
    world.apps.map(({ release }) => release.commit),
    ["c1", "c2", "c3", "c1"],
  );
  assert.equal(count(world, /^rolled back c3 -> c1: /u), 1);
  assert.equal(state.current?.commit, "c1");
  assert.equal(state.previous, undefined);
  assert.deepEqual(Object.keys(state.bad), ["T3"], "c2 is not marked bad");
});

void test("rolls back at the crash limit inside the crash window", async () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { mode: "crash", tree: "T2" } },
    "c1",
  );
  at(world, 30_000, () => {
    world.head = "c2";
  });
  assert.equal(await follow(world), 0);
  const state = savedState(world);
  const reason = `${String(CRASH_LIMIT)} exits in ${CRASH_MINUTES} minutes`;
  assert.equal(count(world, /^c2 exited \(code 1\)/u), CRASH_LIMIT);
  assert.equal(count(world, /^relaunched c2 /u), CRASH_LIMIT - 1);
  assert.equal(count(world, `rolled back c2 -> c1: ${reason}`), 1);
  assert.equal(
    state.launches.filter(({ commit }) => commit === "c2").length,
    CRASH_LIMIT,
  );
  assert.equal(state.current?.commit, "c1");
  assert.equal(state.bad.T2?.reason, reason);
});

void test("keeps a build that crashes once and then stays up", async () => {
  const world = createWorld({ c1: { tree: "T1" } }, "c1");
  at(world, 20_000, () => {
    world.apps[0]?.signal("SIGKILL");
  });
  assert.equal(await follow(world), 0);
  const state = savedState(world);
  assert.equal(count(world, /^relaunched c1 /u), 1);
  assert.equal(state.current?.commit, "c1");
  assert.deepEqual(state.bad, {});
});

void test("does not build a source tree that was bad, now or after a restart", async () => {
  const world = createWorld(
    {
      c1: { tree: "T1" },
      c2: { mode: "hang", tree: "T2" },
      c3: { tree: "T3" },
    },
    "c1",
  );
  at(world, 30_000, () => {
    world.head = "c2";
  });
  await follow(world, { stopAfterMilliseconds: 240_000 });
  assert.equal(count(world, /^skipping c2: /u), 1);
  world.stopped = false;
  await follow(world, { stopAfterMilliseconds: 60_000 });
  assert.deepEqual(
    world.builds.map(({ commit }) => commit),
    ["c1", "c2"],
  );
  world.head = "c3";
  await follow(world, { stopAfterMilliseconds: 60_000 });
  assert.equal(savedState(world).current?.commit, "c3");
});

void test("--retry-bad forgets the bad source trees, so the next run tries them", async () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { mode: "hang", tree: "T2" } },
    "c1",
  );
  at(world, 30_000, () => {
    world.head = "c2";
  });
  await follow(world, { stopAfterMilliseconds: 240_000 });
  assert.equal(count(world, /^swapped in c2 /u), 1);
  assert.equal(savedState(world).bad.T2?.commit, "c2");
  const skipped = count(world, /^skipping c2: /u);
  await follow(world, { retryBad: true, stopAfterMilliseconds: 240_000 });
  assert.equal(count(world, "forgot 1 bad source tree(s)"), 1);
  assert.equal(count(world, /^swapped in c2 /u), 2, "c2 started again");
  assert.equal(
    count(world, /^skipping c2: /u),
    skipped + 1,
    "c2 is skipped again only once it is bad again",
  );
});

void test("marks a failed build bad and reports it with --once", async () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { buildError: "compile error", tree: "T2" } },
    "c1",
  );
  assert.equal(await follow(world, { once: true }), 0);
  world.head = "c2";
  assert.equal(await follow(world, { once: true }), 3);
  const state = savedState(world);
  assert.equal(count(world, "build of c2 failed: compile error"), 1);
  assert.equal(state.bad.T2?.reason, "compile error");
  assert.equal(state.current?.commit, "c1");
  assert.equal(
    await follow(world, { once: true }),
    0,
    "a bad tree is not retried",
  );
  assert.equal(world.builds.length, 2);
});

void test("retries a build that ran past its deadline, and never marks it bad", async () => {
  const world = hungBuildWorld();
  at(world, 100_000, () => {
    finishBuild(world, "c2");
  });
  const options = {
    buildTimeoutMilliseconds: BUILD_DEADLINE,
    stopAfterMilliseconds: 200_000,
  };
  assert.equal(await follow(world, options), 0);
  const state = savedState(world);
  assert.deepEqual(
    world.builds.map(({ commit }) => commit),
    ["c1", "c2", "c2"],
  );
  assert.equal(
    count(
      world,
      `build of c2 was interrupted: the build ran longer than ${formatSeconds(BUILD_DEADLINE)}`,
    ),
    1,
  );
  assert.deepEqual(state.bad, {});
  assert.equal(state.current?.commit, "c2");
});

void test("logs a retry that cannot start and builds at a later check, without exiting", async () => {
  const world = hungBuildWorld();
  at(world, 50_000, () => {
    world.startError = "no space left on device";
  });
  at(world, 100_000, () => {
    finishBuild(world, "c2");
  });
  at(world, 120_000, () => {
    world.startError = undefined;
  });
  const exitCode = await follow(world, {
    buildTimeoutMilliseconds: BUILD_DEADLINE,
    stopAfterMilliseconds: 240_000,
  });
  const state = savedState(world);
  assert.equal(exitCode, 0);
  assert.ok(
    count(world, "cannot start the build of c2: no space left on device") > 1,
    "the failed start was logged and tried again",
  );
  assert.deepEqual(
    world.builds.map(({ commit }) => commit),
    ["c1", "c2", "c2"],
  );
  assert.deepEqual(state.bad, {});
  assert.equal(state.current?.commit, "c2");
});

void test("starts the retry only after the stopped build is gone", async () => {
  const world = hungBuildWorld();
  at(world, 100_000, () => {
    finishBuild(world, "c2");
  });
  await follow(world, {
    buildTimeoutMilliseconds: BUILD_DEADLINE,
    stopAfterMilliseconds: 200_000,
  });
  assert.deepEqual(world.trace, [
    "build c1",
    "build c2",
    "cancel c2",
    "cancelled c2",
    "build c2",
  ]);
});

void test("stops trying a build that a signal killed, without marking it bad", async () => {
  const world = createWorld(
    {
      c1: { tree: "T1" },
      c2: { buildError: "killed", buildKilled: true, tree: "T2" },
    },
    "c1",
  );
  assert.equal(await follow(world, { once: true }), 0);
  world.head = "c2";
  assert.equal(await follow(world, { once: true }), 3);
  const attempts = world.builds.filter(({ commit }) => commit === "c2");
  assert.equal(attempts.length, BUILD_ATTEMPTS);
  assert.equal(
    count(world, "build of c2 was interrupted: killed"),
    BUILD_ATTEMPTS,
  );
  assert.deepEqual(savedState(world).bad, {});
  world.commits.c2 = { tree: "T2" };
  assert.equal(
    await follow(world, { once: true }),
    0,
    "the next run builds it",
  );
  assert.equal(savedState(world).current?.commit, "c2");
});

void test("waits for the whole process group of a build a signal killed before it retries", async () => {
  // The shell is dead, but cargo and rustc may still run in its group.
  const world = createWorld(
    { c2: { buildError: "killed", buildKilled: true, tree: "T2" } },
    "c2",
  );
  assert.equal(await follow(world, { once: true }), 3);
  assert.deepEqual(world.trace, [
    "build c2",
    "cancel c2",
    "cancelled c2",
    "build c2",
    "cancel c2",
    "cancelled c2",
  ]);
});

void test("does not time a build out because the machine slept", async () => {
  const world = hungBuildWorld();
  at(world, 40_000, () => {
    world.clock += 300_000;
  });
  at(world, 360_000, () => {
    finishBuild(world, "c2");
  });
  await follow(world, {
    buildTimeoutMilliseconds: BUILD_DEADLINE,
    stopAfterMilliseconds: 500_000,
  });
  assert.equal(world.cancelled, 0, "the sleeping build was left alone");
  assert.equal(world.builds.length, 2);
  assert.equal(savedState(world).current?.commit, "c2");
});

void test("keeps the current and previous release plus the kept ones", async () => {
  const names = Array.from(
    { length: RELEASES_KEPT + 3 },
    (_, index) => `c${String(index + 1)}`,
  );
  const world = createWorld(
    Object.fromEntries(
      names.map((name) => [name, { tree: `T${name.slice(1)}` }]),
    ),
    "c1",
  );
  names.slice(1).forEach((name, index) => {
    at(world, 40_000 * (index + 1), () => {
      world.head = name;
    });
  });
  await follow(world, {
    stopAfterMilliseconds: 40_000 * names.length + 160_000,
  });
  const state = savedState(world);
  assert.equal(world.builds.length, names.length);
  assert.deepEqual(world.removed, ["c1"]);
  assert.deepEqual(
    state.releases.map(({ name }) => name),
    names.slice(1),
  );
  assert.equal(state.current?.name, names.at(-1));
  assert.equal(state.previous?.name, names.at(-2));
});

void test("follows a running app after a restart, or starts it again", async () => {
  const world = createWorld({ c1: { tree: "T1" } }, "c1");
  await follow(world, { stopAfterMilliseconds: 30_000 });
  assert.equal(world.apps.length, 1);
  await follow(world, { stopAfterMilliseconds: 30_000 });
  assert.equal(world.apps.length, 1, "the running app was adopted");
  assert.equal(count(world, /^following c1 /u), 1);
  const app = latestApp(world);
  if (app !== undefined) app.exited = { code: 1, signal: undefined };
  await follow(world, { stopAfterMilliseconds: 30_000 });
  assert.equal(world.apps.length, 2, "the dead app was started again");
  assert.equal(savedState(world).launches[0]?.unknown, true);
  assert.deepEqual(savedState(world).bad, {});
});

void test("leaves an adopted app closed when it ends where the follower cannot see how", async () => {
  const world = createWorld({ c1: { tree: "T1" } }, "c1");
  await follow(world, { stopAfterMilliseconds: 30_000 });
  at(world, world.clock + 20_000, () => {
    quitApp(world);
  });
  assert.equal(await follow(world, { stopAfterMilliseconds: 60_000 }), 0);
  const state = savedState(world);
  assert.equal(count(world, /^c1 quit after/u), 1);
  assert.equal(world.apps.length, 1, "a quit app is not relaunched");
  assert.equal(state.launches[0]?.unknown, true);
});

void test("does not fail a booting build because the machine slept", async () => {
  const world = createWorld(
    { c1: { tree: "T1" }, c2: { mode: "gated", tree: "T2" } },
    "c1",
  );
  at(world, 20_000, () => {
    world.head = "c2";
  });
  at(world, 50_000, () => {
    world.clock += 300_000;
  });
  at(world, 360_000, () => {
    markReady(world);
  });
  await follow(world, { stopAfterMilliseconds: 500_000 });
  const state = savedState(world);
  assert.equal(count(world, /^rolled back/u), 0);
  assert.equal(state.current?.commit, "c2");
  assert.ok(state.launches.at(-1)?.readyAt !== undefined, "c2 was confirmed");
});

void test("reports an unreadable ref and keeps the app running", async () => {
  const world = createWorld({ c1: { tree: "T1" } });
  assert.equal(await follow(world, { once: true }), 3);
  assert.equal(count(world, "cannot read main: no such ref"), 1);
  assert.equal(world.apps.length, 0);
});

void test("stops at once on a stop request and leaves the app running", async () => {
  const world = createWorld({ c1: { tree: "T1" } }, "c1");
  at(world, 20_000, () => {
    world.stopped = true;
  });
  assert.equal(await follow(world, { stopAfterMilliseconds: undefined }), 0);
  assert.equal(latestApp(world)?.exit(), undefined);
  assert.deepEqual(world.signals, []);
});
