import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import {
  publishBudgetMilliseconds,
  publishCommandMilliseconds,
  publishRelease,
  registryReadMilliseconds,
} from "./publish-npm.mjs";

/**
 * @typedef {Readonly<{ already?: Readonly<{ latest?: string; other?: boolean; tag?: string; visibleAt: number }>; lag?: number; refusal?: string }>} Script
 * @typedef {{ sleepers: Array<{ wake: number; wakeUp: () => void }>; time: number }} Time
 * @typedef {import("./publish-npm.mjs").Release} Release
 * @typedef {Map<string, { integrity: string; visibleAt: number }>} Documents
 * @typedef {{ lines: string[]; publishes: Array<{ at: number; id: string; timeoutMilliseconds: number }>; reads: Array<{ at: number; timeoutMilliseconds: number }> }} Seen
 * @typedef {Readonly<{ documents: Documents; publishMilliseconds: number; readMilliseconds: number; scripts: Readonly<Record<string, Script>>; seen: Seen; state: Time; tags: Map<string, Record<string, string>> }>} World
 */

const version = "0.1.0-canary.7";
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
    const already = scripts[step.id]?.already;
    if (already === undefined) return;
    documents.set(step.id, {
      integrity: already.other === true ? "sha512-other" : packedOf(step),
      visibleAt: already.visibleAt,
    });
    tags.set(step.id, {
      canary: already.tag ?? version,
      latest: already.latest ?? "",
    });
  });
  return { documents, tags };
};

/**
 * @param {World} world
 * @returns {Release["lookups"]}
 */
const lookupsOf = ({ documents, readMilliseconds, seen, state, tags }) => ({
  integrity: (id, _version, timeoutMilliseconds) => {
    seen.reads.push({ at: state.time, timeoutMilliseconds });
    const found = documents.get(id);
    const answer =
      found !== undefined && state.time >= found.visibleAt
        ? found.integrity
        : "";
    state.time += readMilliseconds;
    return Promise.resolve(answer);
  },
  tagged: (id, tag, timeoutMilliseconds) => {
    seen.reads.push({ at: state.time, timeoutMilliseconds });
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
    tags.set(step.id, { canary: version, latest: "" });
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
 * `readMilliseconds` of that clock.
 * @param {Readonly<Record<string, Script>>} scripts
 */
const simulate = (scripts, publishMilliseconds = 0, readMilliseconds = 0) => {
  const world = worldOf(scripts, publishMilliseconds, readMilliseconds);
  const release = {
    clock: clockOf(world.state),
    deadline: publishBudgetMilliseconds,
    lookups: lookupsOf(world),
    publish: npmOf(world),
    report: (/** @type {string} */ line) => {
      world.seen.lines.push(line);
    },
    version,
  };
  return {
    run: () => finish(world.state, publishRelease(release, steps)),
    seen: world.seen,
    state: world.state,
  };
};

/** @param {{ at: number; id: string }} publish */
const secondsAt = ({ at, id }) => `${String(at / 1000)} s ${id}`;

void test("publishes the unpublished, skips the served and checks a held one before the packages after it", async () => {
  const world = simulate({
    [cli.id]: { lag: 60_000 },
    [node.id]: { already: { visibleAt: 300_000 } },
    [protocol.id]: { already: { visibleAt: 0 } },
    [sdk.id]: { lag: 400_000 },
  });
  await world.run();
  assert.deepEqual(world.seen.publishes.map(secondsAt), [
    `0 s ${sdk.id}`,
    `0 s ${node.id}`,
    `300 s ${cli.id}`,
  ]);
  assert.deepEqual(world.seen.lines.toSorted(), [
    `${cli.id}@${version}: on canary, served after 60 s`,
    `${node.id}@${version}: on canary, served after 300 s, npm already held it`,
    `${protocol.id}@${version}: already published`,
    `${sdk.id}@${version}: on canary, served after 400 s`,
  ]);
  assert.equal(world.state.time, 400_000);
});

void test("with nothing held, publishes every tarball first and waits once for the slowest", async () => {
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
  assert.deepEqual(
    world.seen.publishes.map(secondsAt),
    steps.map(({ id }, index) => `${String(index * 5)} s ${id}`),
  );
  assert.deepEqual(world.seen.lines.toSorted(), [
    `${cli.id}@${version}: on canary, served after 150 s`,
    `${node.id}@${version}: on canary, served after 55 s`,
    `${protocol.id}@${version}: on canary, served after 105 s`,
    `${sdk.id}@${version}: on canary, served after 200 s`,
  ]);
  assert.equal(world.state.time, 210_000);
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

void test("refuses a served package that fails the byte or tag checks, before publishing anything", async () => {
  const cases = [
    { already: { other: true, visibleAt: 0 }, failure: /with other bytes/u },
    {
      already: { tag: "0.1.0-canary.3", visibleAt: 0 },
      failure:
        /@maiaos\/protocol: canary names 0\.1\.0-canary\.3, not 0\.1\.0-canary\.7 or newer\./u,
    },
    {
      already: { latest: version, visibleAt: 0 },
      failure:
        /@maiaos\/protocol: latest names the canary 0\.1\.0-canary\.7\./u,
    },
  ];
  await Promise.all(
    cases.map(async ({ already, failure }) => {
      const world = simulate({ [protocol.id]: { already } });
      await assert.rejects(world.run(), failure);
      assert.deepEqual(world.seen.publishes, []);
    }),
  );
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
  const world = simulate({}, 700_000);
  await assert.rejects(world.run(), /npm never served/u);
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
  const world = simulate({}, 800_000);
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
  const world = simulate({}, 400_000, 300_000);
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
    [sdk.id]: { lag: 100 * publishBudgetMilliseconds },
  });
  await assert.rejects(world.run(), /npm never served @maiaos\/sdk@/u);
  const { reads } = world.seen;
  assert.ok(
    reads.every(
      ({ at, timeoutMilliseconds }) =>
        timeoutMilliseconds <= registryReadMilliseconds &&
        at + timeoutMilliseconds <= publishBudgetMilliseconds,
    ),
  );
  assert.ok(
    reads.some(
      ({ timeoutMilliseconds }) =>
        timeoutMilliseconds < registryReadMilliseconds,
    ),
  );
});
