import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { RELEASE_PACKAGES } from "./npm-packages.mjs";
import {
  moveTag,
  publishBudgetMilliseconds,
  publishCommandMilliseconds,
  publishRelease,
  registryReadMilliseconds,
  servedBudgetMilliseconds,
  servedRelease,
} from "./publish/publish-npm.mjs";

/**
 * @typedef {Readonly<{ already?: Readonly<{ other?: boolean; tag?: string; visibleAt: number }>; lag?: number; refusal?: string; tagged?: string }>} Script
 * @typedef {{ sleepers: Array<{ wake: number; wakeUp: () => void }>; time: number }} Time
 * @typedef {import("./publish/publish-npm.mjs").Release} Release
 * @typedef {import("./publish/publish-npm.mjs").TagMove} TagMove
 * @typedef {Map<string, { integrity: string; visibleAt: number }>} Documents
 * @typedef {{ lines: string[]; publishes: Array<{ at: number; id: string; timeoutMilliseconds: number }>; reads: Array<{ at: number; id: string; kind: "integrity" | "tagged"; timeoutMilliseconds: number }> }} Seen
 * @typedef {Readonly<{ documents: Documents; publishMilliseconds: number; readMilliseconds: number; scripts: Readonly<Record<string, Script>>; seen: Seen; state: Time; tags: Map<string, Record<string, string>> }>} World
 */

const version = "0.1.0-canary.7";
const newerCanary = "0.1.0-canary.10";
const heldStderr =
  "npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/x - Cannot publish over previously staged/published version 0.1.0-canary.7";
const directory = mkdtempSync(join(tmpdir(), "publish-release-test-"));

after(() => {
  rmSync(directory, { force: true, recursive: true });
});

/** @param {string} name */
const stepOf = (name) => {
  const tarball = join(directory, `${name}.tgz`);
  writeFileSync(tarball, `bytes of ${name}`);
  return { id: `@maiaos/${name}`, tag: "canary", tarball };
};

const protocol = stepOf("protocol");
const sdk = stepOf("sdk");
const node = stepOf("node");
const cli = stepOf("cli");
const steps = [protocol, sdk, node, cli];

/** @param {{ tarball: string }} step */
const packedOf = ({ tarball }) =>
  `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;

/** @param {Time} state */
const wakeNext = (state) => {
  const wake = Math.min(...state.sleepers.map((sleeper) => sleeper.wake));
  if (!Number.isFinite(wake)) throw new Error("Nothing sleeps; the run hangs.");
  state.time = wake;
  const due = state.sleepers.filter((sleeper) => sleeper.wake === wake);
  state.sleepers = state.sleepers.filter((sleeper) => sleeper.wake !== wake);
  due.forEach(({ wakeUp }) => {
    wakeUp();
  });
};

/** @param {Time} state @param {{ done: boolean }} outcome */
const drive = async (state, outcome) => {
  await nextTurn();
  if (outcome.done) return;
  wakeNext(state);
  await drive(state, outcome);
};

/** @param {Time} state */
const clockOf = (state) => ({
  now: () => state.time,
  sleep: (/** @type {number} */ milliseconds) => {
    const gate = /** @type {PromiseWithResolvers<void>} */ (
      Promise.withResolvers()
    );
    state.sleepers.push({
      wake: state.time + milliseconds,
      wakeUp: () => {
        gate.resolve();
      },
    });
    return gate.promise;
  },
});

/**
 * Lets virtual time pass whenever every task is asleep, until `promise` ends.
 * @param {Time} state @param {Promise<void>} promise
 */
const finish = async (state, promise) => {
  const outcome = { done: false };
  const watched = Promise.allSettled([promise]).then(() => {
    outcome.done = true;
  });
  await drive(state, outcome);
  await watched;
  return promise;
};

/** @param {Readonly<Record<string, Script>>} scripts */
const seeded = (scripts) => {
  /** @type {Documents} */
  const documents = new Map();
  /** @type {World["tags"]} */
  const tags = new Map();
  steps.forEach((step) => {
    const { already, tagged } = scripts[step.id] ?? {};
    if (tagged !== undefined) tags.set(step.id, { canary: tagged });
    if (already === undefined) return;
    documents.set(step.id, {
      integrity: already.other === true ? "sha512-other" : packedOf(step),
      visibleAt: already.visibleAt,
    });
    tags.set(step.id, { canary: already.tag ?? version });
  });
  return { documents, tags };
};

/**
 * @param {World} world
 * @returns {Release["lookups"]}
 */
const lookupsOf = ({ documents, readMilliseconds, seen, state, tags }) => ({
  integrity: (id, _version, timeoutMilliseconds) => {
    seen.reads.push({
      at: state.time,
      id,
      kind: "integrity",
      timeoutMilliseconds,
    });
    const found = documents.get(id);
    const answer =
      found !== undefined && state.time >= found.visibleAt
        ? found.integrity
        : "";
    state.time += readMilliseconds;
    return Promise.resolve(answer);
  },
  tagged: (id, tag, timeoutMilliseconds) => {
    seen.reads.push({
      at: state.time,
      id,
      kind: "tagged",
      timeoutMilliseconds,
    });
    state.time += readMilliseconds;
    return Promise.resolve(tags.get(id)?.[tag] ?? "");
  },
});

/**
 * @param {World} world
 * @returns {Release["publish"]}
 */
const npmOf =
  ({ documents, publishMilliseconds, scripts, seen, state, tags }) =>
  (step, timeoutMilliseconds) => {
    seen.publishes.push({ at: state.time, id: step.id, timeoutMilliseconds });
    const script = scripts[step.id];
    if (script?.refusal !== undefined) {
      return { status: 1, stderr: script.refusal };
    }
    if (documents.has(step.id)) return { status: 1, stderr: heldStderr };
    state.time += publishMilliseconds;
    documents.set(step.id, {
      integrity: packedOf(step),
      visibleAt: state.time + (script?.lag ?? 0),
    });
    tags.set(step.id, { ...tags.get(step.id), staged: version });
    return { status: 0, stderr: "" };
  };

/**
 * @param {Readonly<Record<string, Script>>} scripts
 * @param {number} publishMilliseconds @param {number} readMilliseconds
 * @returns {World}
 */
const worldOf = (scripts, publishMilliseconds, readMilliseconds) => ({
  publishMilliseconds,
  readMilliseconds,
  scripts,
  seen: { lines: [], publishes: [], reads: [] },
  state: { sleepers: [], time: 0 },
  ...seeded(scripts),
});

/**
 * A registry and an npm that lag like the real ones, on a virtual clock.
 * Publishing takes `publishMilliseconds` and each registry read
 * `readMilliseconds` of that clock. `run` is the publish job and `wait` the
 * job after it, each with its own budget.
 * @param {Readonly<Record<string, Script>>} scripts
 */
const simulate = (scripts, publishMilliseconds = 0, readMilliseconds = 0) => {
  const world = worldOf(scripts, publishMilliseconds, readMilliseconds);
  const served = {
    clock: clockOf(world.state),
    deadline: servedBudgetMilliseconds,
    lookups: lookupsOf(world),
    report: (/** @type {string} */ line) => {
      world.seen.lines.push(line);
    },
    version,
  };
  const release = {
    ...served,
    deadline: publishBudgetMilliseconds,
    publish: npmOf(world),
  };
  return {
    run: () => finish(world.state, publishRelease(release, steps)),
    seen: world.seen,
    state: world.state,
    tags: world.tags,
    wait: () => finish(world.state, servedRelease(served, steps)),
  };
};

/** @param {{ at: number; id: string }} publish */
const secondsAt = ({ at, id }) => `${String(at / 1000)} s ${id}`;

void test("publishes the unpublished, verifies held and served ones, and checks a held one before the packages after it", async () => {
  const world = simulate({
    [cli.id]: { lag: 60_000 },
    [node.id]: { already: { visibleAt: 300_000 } },
    [protocol.id]: { already: { visibleAt: 0 } },
    [sdk.id]: { lag: 400_000 },
  });
  await world.run();
  assert.deepEqual(world.seen.publishes.map(secondsAt), [
    `0 s ${protocol.id}`,
    `0 s ${sdk.id}`,
    `0 s ${node.id}`,
    `300 s ${cli.id}`,
  ]);
  assert.deepEqual(world.seen.lines, [
    `${protocol.id}@${version}: already published`,
    `${sdk.id}@${version}: published`,
    `${node.id}@${version}: npm already held it`,
    `${cli.id}@${version}: published`,
  ]);
  assert.deepEqual(
    world.seen.reads
      .filter(({ kind }) => kind === "integrity")
      .map(({ id }) => id)
      .filter((id) => id === sdk.id || id === cli.id),
    [],
  );
  assert.equal(world.state.time, 300_000);
});

/** @param {Seen} seen */
const integrityReads = (seen) =>
  seen.reads.filter(({ kind }) => kind === "integrity");

void test("with nothing held, publishes every tarball without waiting or pre-reading version docs; the wait then follows the slowest", async () => {
  const world = simulate(
    {
      [cli.id]: { lag: 150_000 },
      [node.id]: { lag: 50_000 },
      [protocol.id]: { lag: 100_000 },
      [sdk.id]: { lag: 200_000 },
    },
    5000,
  );
  await world.run();
  assert.deepEqual(integrityReads(world.seen), []);
  assert.deepEqual(
    world.seen.publishes.map(secondsAt),
    steps.map(({ id }, index) => `${String(index * 5)} s ${id}`),
  );
  assert.deepEqual(
    world.seen.lines,
    steps.map(({ id }) => `${id}@${version}: published`),
  );
  assert.equal(world.state.time, 20_000);
  await world.wait();
  assert.deepEqual(world.seen.lines.slice(steps.length).toSorted(), [
    `${cli.id}@${version}: served after 150 s`,
    `${node.id}@${version}: served after 50 s`,
    `${protocol.id}@${version}: served after 90 s`,
    `${sdk.id}@${version}: served after 190 s`,
  ]);
  assert.equal(world.state.time, 210_000);
});

void test("the publish and the wait leave canary on the previous release for every package", async () => {
  const previous = "0.1.0-canary.6";
  const world = simulate(
    Object.fromEntries(
      steps.map(({ id }) => [id, { lag: 30_000, tagged: previous }]),
    ),
  );
  await world.run();
  await world.wait();
  assert.deepEqual(
    steps.map(({ id }) => world.tags.get(id)),
    steps.map(() => ({ canary: previous, staged: version })),
  );
});

void test("when npm never serves one package, the wait fails and canary stays on the previous release for every package", async () => {
  const previous = "0.1.0-canary.6";
  const world = simulate(
    Object.fromEntries(
      steps.map(({ id }) => [
        id,
        {
          lag: id === cli.id ? 100 * servedBudgetMilliseconds : 0,
          tagged: previous,
        },
      ]),
    ),
  );
  await world.run();
  await assert.rejects(world.wait(), /npm never served @maiaos\/cli@/u);
  assert.deepEqual(
    steps.map(({ id }) => world.tags.get(id)?.canary),
    steps.map(() => previous),
  );
});

void test("the wait alone takes a release npm serves already, and publishes nothing", async () => {
  const world = simulate(
    Object.fromEntries(
      steps.map(({ id }) => [id, { already: { visibleAt: 0 } }]),
    ),
  );
  await world.wait();
  assert.deepEqual(
    world.seen.lines,
    steps.map(({ id }) => `${id}@${version}: served after 0 s`),
  );
  assert.deepEqual(world.seen.publishes, []);
});

void test("the wait fails on other bytes at once, and at its budget when nothing was published", async () => {
  const other = simulate({
    [protocol.id]: { already: { other: true, visibleAt: 0 } },
  });
  await assert.rejects(other.wait(), /@maiaos\/protocol@.* with other bytes/u);
  assert.equal(other.state.time, 0);
  const nothing = simulate({});
  await assert.rejects(nothing.wait(), /npm never served @maiaos\//u);
  assert.equal(nothing.state.time, servedBudgetMilliseconds);
});

void test("publishes nothing after a held package turns out to hold other bytes", async () => {
  const world = simulate({
    [protocol.id]: { already: { other: true, visibleAt: 300_000 } },
  });
  await assert.rejects(
    world.run(),
    /npm already holds @maiaos\/protocol@0\.1\.0-canary\.7 with other bytes\./u,
  );
  assert.deepEqual(world.seen.publishes.map(secondsAt), [`0 s ${protocol.id}`]);
  assert.equal(world.state.time, 300_000);
});

void test("refuses a held served package with other bytes, before publishing any later package", async () => {
  const world = simulate({
    [protocol.id]: { already: { other: true, visibleAt: 0 } },
  });
  await assert.rejects(world.run(), /with other bytes/u);
  assert.deepEqual(
    world.seen.publishes.map(({ id }) => id),
    [protocol.id],
  );
});

void test("a rerun takes a held package with our bytes while canary still names the previous release", async () => {
  const world = simulate({
    [protocol.id]: { already: { tag: "0.1.0-canary.3", visibleAt: 0 } },
  });
  await world.run();
  assert.deepEqual(
    world.seen.publishes.map(({ id }) => id),
    steps.map(({ id }) => id),
  );
  assert.equal(
    world.seen.lines[0],
    `${protocol.id}@${version}: already published`,
  );
});

void test("does not publish a missing version under a newer canary tag, which it would take back", async () => {
  const world = simulate({
    [protocol.id]: { already: { tag: newerCanary, visibleAt: 0 } },
    [sdk.id]: { tagged: newerCanary },
  });
  await assert.rejects(
    world.run(),
    /@maiaos\/sdk: canary names 0\.1\.0-canary\.10, newer than 0\.1\.0-canary\.7; publishing would move it back\./u,
  );
  assert.deepEqual(world.seen.publishes, []);
});

void test("publishes a missing version under an older tag, a nightly or the same canary", async () => {
  const world = simulate({
    [cli.id]: { tagged: version },
    [node.id]: { tagged: "0.1.0-nightly.20261027.2" },
    [sdk.id]: { tagged: "0.1.0-canary.3" },
  });
  await world.run();
  assert.deepEqual(
    world.seen.publishes.map(({ id }) => id),
    steps.map(({ id }) => id),
  );
});

void test("fails closed when the channel tag cannot be read before a publish", async () => {
  /** @type {string[]} */
  const publishes = [];
  const release = {
    clock: { now: () => 0, sleep: () => Promise.resolve() },
    deadline: publishBudgetMilliseconds,
    lookups: {
      integrity: () => Promise.resolve(""),
      tagged: () =>
        Promise.reject(new Error("npm answered 503 for dist-tags.")),
    },
    publish: (/** @type {{ id: string }} */ step) => {
      publishes.push(step.id);
      return { status: 0, stderr: "" };
    },
    report: () => {
      /* nothing to report */
    },
    version,
  };
  await assert.rejects(publishRelease(release, steps), /npm answered 503/u);
  assert.deepEqual(publishes, []);
});

void test("fails at once on any other npm publish error, publishing nothing after it", async () => {
  const world = simulate({
    [sdk.id]: {
      refusal: "npm error code E500\nnpm error 500 Internal Server Error",
    },
  });
  await assert.rejects(world.run(), /npm error code E500/u);
  assert.deepEqual(world.seen.publishes.map(secondsAt), [
    `0 s ${protocol.id}`,
    `0 s ${sdk.id}`,
  ]);
});

void test("bounds each npm publish by the time the budget has left", async () => {
  const world = simulate({}, publishBudgetMilliseconds / 4);
  await world.run();
  const left = world.seen.publishes.map(
    ({ at }) => publishBudgetMilliseconds - at,
  );
  assert.equal(left.length, steps.length);
  assert.deepEqual(
    world.seen.publishes.map(({ timeoutMilliseconds }) => timeoutMilliseconds),
    left.map((remaining) => Math.min(publishCommandMilliseconds, remaining)),
  );
  assert.ok(left.some((remaining) => remaining < publishCommandMilliseconds));
});

void test("starts no registry read once the budget is spent", async () => {
  const world = simulate({}, Math.ceil(publishBudgetMilliseconds / 3));
  await assert.rejects(
    world.run(),
    /budget ran out before reading @maiaos\/cli\./u,
  );
  assert.deepEqual(
    world.seen.publishes.map(({ id }) => id),
    [protocol.id, sdk.id, node.id],
  );
});

void test("starts no npm publish once a slow read has spent the budget", async () => {
  // Three packages, each one dist-tag read and a publish, then the dist-tag
  // read of the fourth takes the budget's last millisecond.
  const read = 30_000;
  const world = simulate({}, (publishBudgetMilliseconds - 4 * read) / 3, read);
  await assert.rejects(
    world.run(),
    /budget ran out before publishing @maiaos\/cli\./u,
  );
  assert.deepEqual(
    world.seen.publishes.map(({ id }) => id),
    [protocol.id, sdk.id, node.id],
  );
});

void test("bounds every registry read by the time the budget has left", async () => {
  const world = simulate({
    [sdk.id]: { lag: 100 * servedBudgetMilliseconds },
  });
  await world.run();
  await assert.rejects(world.wait(), /npm never served @maiaos\/sdk@/u);
  const { reads } = world.seen;
  assert.ok(
    reads.every(
      ({ at, timeoutMilliseconds }) =>
        timeoutMilliseconds <= registryReadMilliseconds &&
        at + timeoutMilliseconds <= servedBudgetMilliseconds,
    ),
  );
  assert.ok(
    reads.some(
      ({ timeoutMilliseconds }) =>
        timeoutMilliseconds < registryReadMilliseconds,
    ),
  );
});

/**
 * @typedef {Readonly<{ current?: Readonly<Record<string, string>>; refuse?: Readonly<Record<string, string>>; served?: boolean; tag?: "canary" | "latest"; tagLag?: number; version?: string }>} TagScript
 */

const nightly = "0.1.0-nightly.20261027.2";
const previousCanary = "0.1.0-canary.6";
const packageIds = RELEASE_PACKAGES.map(({ id }) => id);

/**
 * @typedef {Map<string, { at: number; version: string }>} MovedTags
 */

/** @param {Readonly<Record<string, string>>} current */
const tagsOf = (current) =>
  /** @type {MovedTags} */ (
    new Map(
      Object.entries(current).map(([id, tagged]) => [
        id,
        { at: 0, version: tagged },
      ]),
    )
  );

/**
 * @param {MovedTags} tags @param {Time} state @param {boolean} served
 * @returns {TagMove["lookups"]}
 */
const tagLookups = (tags, state, served) => ({
  integrity: () => Promise.resolve(served ? "sha512-served" : ""),
  tagged: (id) => {
    const tag = tags.get(id);
    return Promise.resolve(
      tag !== undefined && state.time >= tag.at ? tag.version : "",
    );
  },
});

/**
 * An npm whose dist-tag move takes `tagLag` ms of the virtual clock to show,
 * and which refuses the packages named in `refuse`.
 * @param {TagScript} script
 * @param {Readonly<{ moves: string[]; state: Time; tags: MovedTags }>} world
 * @returns {TagMove["addTag"]}
 */
const tagNpm =
  ({ refuse = {}, tag: moved = "latest", tagLag = 0 }, world) =>
  (spec, tag) => {
    const { moves, state, tags } = world;
    assert.equal(tag, moved);
    moves.push(`${spec} at ${String(state.time)}`);
    const at = spec.lastIndexOf("@");
    const id = spec.slice(0, at);
    const refusal = refuse[id];
    if (refusal !== undefined) return { status: 1, stderr: refusal };
    tags.set(id, { at: state.time + tagLag, version: spec.slice(at + 1) });
    return { status: 0, stderr: "" };
  };

/**
 * A registry that serves the canary and holds one tag per package, and an npm
 * that moves it after `tagLag` ms of the virtual clock.
 * @param {TagScript} script
 */
const simulateTag = (script = {}) => {
  const {
    current = {},
    served = true,
    tag = "latest",
    version: moved = version,
  } = script;
  /** @type {Time} */
  const state = { sleepers: [], time: 0 };
  const tags = tagsOf(current);
  /** @type {string[]} */
  const moves = [];
  /** @type {string[]} */
  const lines = [];
  const run = () =>
    finish(
      state,
      moveTag({
        addTag: tagNpm(script, { moves, state, tags }),
        clock: clockOf(state),
        lookups: tagLookups(tags, state, served),
        report: (line) => {
          lines.push(line);
        },
        tag,
        version: moved,
      }),
    );
  return { lines, moves, run, state, tags };
};

/** @param {string} id */
const at0 = (id) => `${id}@${version} at 0`;

/** @param {Readonly<{ tags: MovedTags }>} world */
const namedVersions = ({ tags }) =>
  packageIds.map((id) => tags.get(id)?.version ?? "");

void test("moves latest of every package to the canary, from nothing, a nightly or an older canary", async () => {
  const world = simulateTag({
    current: {
      [packageIds[1] ?? ""]: nightly,
      [packageIds[2] ?? ""]: "0.1.0-canary.3",
    },
  });
  await world.run();
  assert.deepEqual(world.moves, packageIds.map(at0));
  assert.deepEqual(
    world.lines,
    packageIds.map((id) => `${id}@${version}: now latest`),
  );
});

void test("moves canary of every package back to back before any wait, so packages disagree for seconds, not minutes", async () => {
  const world = simulateTag({
    current: Object.fromEntries(packageIds.map((id) => [id, previousCanary])),
    tag: "canary",
    tagLag: 60_000,
  });
  await world.run();
  assert.deepEqual(world.moves, packageIds.map(at0));
  assert.deepEqual(
    namedVersions(world),
    packageIds.map(() => version),
  );
  assert.deepEqual(
    world.lines,
    packageIds.map((id) => `${id}@${version}: now canary`),
  );
  assert.ok(world.state.time >= 60_000 && world.state.time < 2 * 60_000);
});

void test("leaves a tag on the same canary or a newer one, so a rerun never takes it back", async () => {
  const world = simulateTag({
    current: {
      [packageIds[0] ?? ""]: version,
      [packageIds[1] ?? ""]: "0.1.0-canary.9",
    },
  });
  await world.run();
  assert.deepEqual(world.moves, packageIds.slice(2).map(at0));
  assert.deepEqual(world.lines.slice(0, 2), [
    `${packageIds[0] ?? ""}@${version}: latest stays on ${version}`,
    `${packageIds[1] ?? ""}@${version}: latest stays on 0.1.0-canary.9`,
  ]);
});

void test("fails when npm never serves the new tag", async () => {
  const world = simulateTag({ tagLag: 100 * publishBudgetMilliseconds });
  await assert.rejects(world.run(), /npm never served @maiaos\/.* latest/u);
  assert.equal(world.moves.length, packageIds.length);
});

void test("moves nothing unless npm serves the canary of every package", async () => {
  const world = simulateTag({ served: false, tag: "canary" });
  await assert.rejects(
    world.run(),
    /npm does not serve @maiaos\/protocol@0\.1\.0-canary\.7; publish it first\./u,
  );
  assert.deepEqual(world.moves, []);
});

void test("at a refused move, puts canary back on the previous release for the packages already moved", async () => {
  const refused = packageIds[2] ?? "";
  const world = simulateTag({
    current: Object.fromEntries(packageIds.map((id) => [id, previousCanary])),
    refuse: { [refused]: "npm error code E403\nnpm error 403 Forbidden" },
    tag: "canary",
  });
  await assert.rejects(
    world.run(),
    /E403[\s\S]*dist-tag changes allowed on the package's npm trusted publisher\.\ncanary is back on its previous version for every package\./u,
  );
  assert.deepEqual(world.moves, [
    ...packageIds.slice(0, 3).map(at0),
    ...packageIds.slice(0, 2).map((id) => `${id}@${previousCanary} at 0`),
  ]);
  assert.deepEqual(
    namedVersions(world),
    packageIds.map(() => previousCanary),
  );
});

void test("names the packages it cannot put back, such as one that had no tag", async () => {
  const refused = packageIds[1] ?? "";
  const world = simulateTag({
    refuse: { [refused]: "npm error code E403\nnpm error 403 Forbidden" },
  });
  await assert.rejects(
    world.run(),
    new RegExp(
      `latest still names the new version for ${packageIds[0] ?? ""}; rerun this job to move the rest\\.`,
      "u",
    ),
  );
  assert.deepEqual(world.moves, packageIds.slice(0, 2).map(at0));
});

void test("moves nothing to a version that is not a canary", async () => {
  await Promise.all(
    ["0.1.0", "0.1.0-rc.1", nightly].map(async (other) => {
      const world = simulateTag({ tag: "canary", version: other });
      await assert.rejects(world.run(), /canary builds only.*D-202/u);
      assert.deepEqual(world.moves, []);
    }),
  );
});
