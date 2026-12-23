import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { ambientCredentials, RELEASE_PACKAGES } from "../npm-packages.mjs";

import {
  alignedWaitMilliseconds,
  awaitAligned,
  awaitServed,
  missNote,
  movesTagForward,
  movesTagsOverOidc,
  pollMilliseconds,
  publishArguments,
  publishBudgetMilliseconds,
  publishCommandMilliseconds,
  publishOutcome,
  publishRelease,
  publishSteps,
  publishTagProblem,
  publishUserConfig,
  registryReadMilliseconds,
  servedBudgetMilliseconds,
  servedStep,
  stagingTag,
  tagDrift,
  tagPackages,
  timeAllowed,
  versionAlreadyHeld,
  withSystemClock,
} from "./publish-npm.mjs";

/**
 * @typedef {import("./publish-npm.mjs").Clock} Clock
 */

const packages = [
  { file: "maiaos-protocol-v.tgz", id: "@maiaos/protocol" },
  { file: "maiaos-cli-v.tgz", id: "@maiaos/cli" },
];

void test("publishes each package on its channel's tag, in order", () => {
  assert.deepEqual(
    publishSteps({ directory: "out", packages, version: "0.1.0-canary.4" }),
    packages.map(({ file, id }) => ({
      id,
      tag: "canary",
      tarball: join(resolve("out"), file),
    })),
  );
});

void test("publishes under the staging tag, never the channel tag or latest", () => {
  const [step] = publishSteps({
    directory: "out",
    packages,
    version: "0.1.0-canary.4",
  });
  assert.ok(step);
  const npmArguments = publishArguments(step);
  assert.equal(stagingTag, "staged");
  assert.deepEqual(npmArguments.slice(-2), ["--tag", "staged"]);
  assert.ok(!npmArguments.includes("canary"));
  assert.ok(!npmArguments.includes("latest"));
});

void test("never plans a stable, next or nightly publish", () => {
  ["0.1.0", "1.0.0", "0.1.0-rc.1", "0.1.0-nightly.20261022.2"].forEach(
    (version) => {
      assert.throws(
        () => publishSteps({ directory: "out", packages, version }),
        /D-202/u,
        version,
      );
    },
  );
});

void test("moves canary and latest to a canary only, for every public package", () => {
  assert.deepEqual(
    tagPackages("0.1.0-canary.4"),
    RELEASE_PACKAGES.map(({ id }) => id),
  );
  ["0.1.0", "1.0.0", "0.1.0-rc.1", "0.1.0-nightly.20261022.2"].forEach(
    (version) => {
      assert.throws(() => tagPackages(version), /D-202/u, version);
    },
  );
});

void test("moves a tag forward from nothing, another channel or an older canary only", () => {
  const canary = "0.1.0-canary.7";
  [
    "",
    "0.1.0-nightly.20261027.2",
    "0.1.0",
    "0.1.0-rc.1",
    "0.1.0-beta.1",
    "0.1.0-canary.6",
    "0.0.9-canary.40",
  ].forEach((current) => {
    assert.equal(movesTagForward(current, canary), true, current);
  });
  ["0.1.0-canary.7", "0.1.0-canary.10", "0.2.0-canary.1"].forEach((current) => {
    assert.equal(movesTagForward(current, canary), false, current);
  });
});

/**
 * A dist-tags read that answers each package's tags from `tags`, and the
 * newest canary on both tags for any package `tags` leaves out.
 * @param {Readonly<Record<string, Readonly<Record<string, string>>>>} tags
 */
const tagReads = (tags) => (/** @type {string} */ id) =>
  Promise.resolve(
    tags[id] ?? { canary: "0.1.0-canary.302", latest: "0.1.0-canary.302" },
  );

const drifted = {
  ["@maiaos/cli"]: { canary: "0.1.0-canary.302", latest: "0.1.0-canary.64" },
  ["@maiaos/node"]: { latest: "0.1.0-canary.64" },
  ["@maiaos/sdk"]: { canary: "0.1.0-canary.302" },
};

void test("finds no drift when canary and latest name one version of every package", async () => {
  assert.deepEqual(await tagDrift(tagReads({})), []);
});

void test("names each package whose latest lags its canary or has no canary", async () => {
  assert.deepEqual(await tagDrift(tagReads(drifted)), [
    "@maiaos/sdk: latest (none), canary 0.1.0-canary.302",
    "@maiaos/cli: latest 0.1.0-canary.64, canary 0.1.0-canary.302",
    "@maiaos/node: latest 0.1.0-canary.64, canary (none)",
    "@maiaos/node: canary (none), @maiaos/cli canary 0.1.0-canary.302",
  ]);
});

void test("names each package whose canary differs from the CLI's, the mix an install from canary would get", async () => {
  const mixed = { canary: "0.1.0-canary.303", latest: "0.1.0-canary.303" };
  assert.deepEqual(
    await tagDrift(
      tagReads({ ["@maiaos/agent"]: mixed, ["@maiaos/node"]: mixed }),
    ),
    [
      "@maiaos/agent: canary 0.1.0-canary.303, @maiaos/cli canary 0.1.0-canary.302",
      "@maiaos/node: canary 0.1.0-canary.303, @maiaos/cli canary 0.1.0-canary.302",
    ],
  );
});

void test("reads each package's dist-tags once per attempt", async () => {
  /** @type {string[]} */
  const read = [];
  await tagDrift((id) => {
    read.push(id);
    return tagReads({})(id);
  });
  assert.deepEqual(
    read,
    RELEASE_PACKAGES.map(({ id }) => id),
  );
});

void test("retries a failed registry read, then passes once latest is aligned", async () => {
  const { clock, state } = fakeClock();
  let attempts = 0;
  const drift = await awaitAligned({
    clock,
    deadline: alignedWaitMilliseconds,
    readTags: (id) => {
      if (id === "@maiaos/cli") attempts += 1;
      return attempts === 1 && id === "@maiaos/cli"
        ? Promise.reject(new Error("npm answered 503"))
        : tagReads({})(id);
    },
  });
  assert.deepEqual(drift, []);
  assert.deepEqual(state.sleeps, [pollMilliseconds]);
});

void test("still fails on drift that lasts past the wait, and on a read that keeps failing", async () => {
  const lasting = fakeClock();
  const drift = await awaitAligned({
    clock: lasting.clock,
    deadline: alignedWaitMilliseconds,
    readTags: tagReads(drifted),
  });
  assert.equal(drift.length, 4);
  assert.equal(
    lasting.state.sleeps.reduce((sum, sleep) => sum + sleep, 0),
    alignedWaitMilliseconds,
  );
  const failing = fakeClock();
  assert.deepEqual(
    await awaitAligned({
      clock: failing.clock,
      deadline: alignedWaitMilliseconds,
      readTags: () => Promise.reject(new Error("npm answered 503")),
    }),
    ["the registry read failed: npm answered 503"],
  );
});

void test("writes no credential into the private config", () => {
  assert.equal(
    publishUserConfig,
    "registry=https://registry.npmjs.org/\nprovenance=false\n",
  );
  assert.doesNotMatch(publishUserConfig, /_authToken|_auth\b|token/u);
});

const scriptPath = fileURLToPath(new URL("publish-npm.mjs", import.meta.url));

/**
 * A directory with a fake npm that copies the user config it receives to
 * `record` and reports an old version, so the script stops before it reads the
 * registry.
 * @param {string} directory @param {string} record
 */
const writeFakeNpm = (directory, record) => {
  const bin = join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "npm"),
    `#!/bin/sh\ncp "$NPM_CONFIG_USERCONFIG" "${record}"\necho 10.0.0\n`,
    { mode: 0o755 },
  );
  return bin;
};

/**
 * The script's environment: no npm credential, the fake npm first on the path
 * and the caller's config when there is one.
 * @param {string} directory @param {string} bin @param {string | undefined} callerConfig
 */
const scriptEnvironment = (directory, bin, callerConfig) => {
  const credentials = ambientCredentials(process.env);
  const inherited = Object.entries(process.env).filter(
    ([name]) => !credentials.includes(name) && name !== "NPM_CONFIG_USERCONFIG",
  );
  const environment = {
    ...Object.fromEntries(inherited),
    ["PATH"]: `${bin}:${process.env.PATH ?? ""}`,
  };
  if (callerConfig === undefined) return environment;
  const file = join(directory, "caller.npmrc");
  writeFileSync(file, callerConfig, { mode: 0o600 });
  return { ...environment, ["NPM_CONFIG_USERCONFIG"]: file };
};

/**
 * Runs `publish-npm.mjs` with the fake npm.
 * @param {Readonly<{ arguments?: ReadonlyArray<string>; callerConfig?: string; environment?: Readonly<Record<string, string>> }>} options
 */
const runWithFakeNpm = ({
  arguments: scriptArguments = ["latest", "--version", "0.1.0-canary.4"],
  callerConfig,
  environment = {},
}) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-publish-test-"));
  try {
    const record = join(directory, "recorded.npmrc");
    const bin = writeFakeNpm(directory, record);
    const result = spawnSync(
      process.execPath,
      [scriptPath, ...scriptArguments],
      {
        encoding: "utf8",
        env: {
          ...scriptEnvironment(directory, bin, callerConfig),
          ...environment,
        },
      },
    );
    return {
      recorded: existsSync(record) ? readFileSync(record, "utf8") : undefined,
      status: result.status,
      stderr: result.stderr,
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("gives npm a private config with no credential, whatever config the caller names", () => {
  // OIDC is the one way in (D-276): no line of a caller's npm config reaches
  // npm, so none can change the registry, turn provenance on or add a token.
  assert.equal(runWithFakeNpm({}).recorded, publishUserConfig);
  const caller = runWithFakeNpm({
    callerConfig:
      "registry=https://other.example/\nprovenance=true\n_auth=caller\n",
  });
  assert.equal(caller.recorded, publishUserConfig);
});

void test("stops before npm runs when the environment holds an npm credential", () => {
  ["NPM_TOKEN", "NODE_AUTH_TOKEN", "npm_config__authToken"].forEach((name) => {
    const result = runWithFakeNpm({ environment: { [name]: "leaky" } });
    assert.equal(result.recorded, undefined, name);
    assert.match(
      result.stderr,
      /npm credentials in the environment are forbidden/u,
    );
    assert.doesNotMatch(result.stderr, /leaky/u);
  });
});

void test("names its five commands when one is missing its options", () => {
  [
    ["served", "--version", "0.1.0-canary.4"],
    ["publish", "--version", "0.1.0-canary.4"],
    ["promote", "--version", "0.1.0-canary.4"],
  ].forEach((scriptArguments) => {
    const result = runWithFakeNpm({ arguments: scriptArguments });
    assert.equal(result.status, 1, scriptArguments[0]);
    assert.match(
      result.stderr,
      /Usage: publish-npm\.mjs publish --directory D --version V \| served --directory D --version V \| canary --version V \| latest --version V \| aligned/u,
    );
    assert.equal(result.recorded, undefined);
  });
});

void test("needs npm 11.21.0 or later to move dist-tags over OIDC", () => {
  assert.equal(movesTagsOverOidc("11.21.0\n"), true);
  assert.equal(movesTagsOverOidc("11.22.3"), true);
  assert.equal(movesTagsOverOidc("12.0.0"), true);
  assert.equal(movesTagsOverOidc("11.19.1"), false);
  assert.equal(movesTagsOverOidc("10.99.0"), false);
});

void test("a missing version does not publish under a newer channel tag", () => {
  const canary = { channel: "canary", version: "0.1.0-canary.9" };
  [
    "",
    "0.1.0-canary.9",
    "0.1.0-canary.8",
    "0.1.0-nightly.20261023.1",
    "0.0.9-canary.12",
  ].forEach((tagged) => {
    assert.equal(publishTagProblem({ ...canary, tagged }), "", tagged);
  });
  ["0.1.0-canary.10", "0.1.1-canary.1", "0.2.0-canary.1"].forEach((tagged) => {
    assert.match(
      publishTagProblem({ ...canary, tagged }),
      /would move it back/u,
      tagged,
    );
  });
  assert.throws(
    () => publishTagProblem({ ...canary, tagged: "preview" }),
    /Invalid version/u,
  );
});

const version = "0.1.0-canary.7";
const newer = "0.1.0-canary.9";
const packed = "sha512-packed";
const cli = { id: "@maiaos/cli", tag: "canary", tarball: "cli.tgz" };
const packedCli = { expected: packed, step: cli };

/** @param {number} start */
const fakeClock = (start = 0) => {
  const state = { sleeps: /** @type {number[]} */ ([]), time: start };
  const clock = {
    now: () => state.time,
    sleep: (/** @type {number} */ milliseconds) => {
      state.sleeps.push(milliseconds);
      state.time += milliseconds;
      return Promise.resolve();
    },
  };
  return { clock, state };
};

/** @param {ReadonlyArray<string>} answers */
const answering = (answers) => {
  const state = { reads: 0 };
  const read = () => {
    const answer = answers[Math.min(state.reads, answers.length - 1)] ?? "";
    state.reads += 1;
    return Promise.resolve(answer);
  };
  return { read, state };
};

/**
 * @param {ReadonlyArray<string>} integrity
 * @param {Readonly<Record<string, string>>} tags
 * @param {number} deadline
 */
const waitOf = (integrity, tags, deadline = servedBudgetMilliseconds) => {
  const { clock, state } = fakeClock();
  const served = answering(integrity);
  const reads = {
    integrity: served.read,
    tagged: (/** @type {string} */ _id, /** @type {string} */ tag) =>
      Promise.resolve(tags[tag] ?? ""),
  };
  return { state, wait: { clock, deadline, reads, version } };
};

const heldFailures = [
  "npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/@maiaos%2fcli - Cannot publish over previously staged/published version 0.1.0-canary.2",
  "npm error code E403\nnpm error 403 403 Forbidden - PUT https://registry.npmjs.org/@maiaos%2fcli - You cannot publish over the previously published versions: 0.1.0-canary.2.",
];

const otherFailures = [
  "npm error code E403\nnpm error 403 403 Forbidden - PUT https://registry.npmjs.org/@maiaos%2fcli - Unable to authenticate, your authentication token seems to be invalid.",
  "npm error code E404\nnpm error 404 Not Found - PUT https://registry.npmjs.org/@maiaos%2fcli",
  "npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/@maiaos%2fcli - Another change is in progress.",
  "npm error code E500\nnpm error 500 Internal Server Error - Cannot publish over previously published version",
  "",
];

void test("allows whole milliseconds only, and refuses under one", () => {
  const { clock } = fakeClock(0.5);
  assert.equal(
    timeAllowed({ clock, deadline: 240_001 }, 300_000, "x"),
    240_000,
  );
  assert.throws(
    () => timeAllowed({ clock, deadline: 1 }, 300_000, "x"),
    /budget ran out before x/u,
  );
});

void test("never sleeps past the deadline after a slow read", async () => {
  const { clock, state } = fakeClock();
  const read = () => {
    state.time += 900;
    return Promise.resolve("");
  };
  const wait = { accept: () => false, clock, deadline: 1000, read, what: "x" };
  await assert.rejects(awaitServed(wait), /never served x/u);
  assert.deepEqual(state.sleeps, [100]);
});

void test("tells a version npm already holds from any other publish failure", () => {
  heldFailures.forEach((stderr) => {
    assert.equal(versionAlreadyHeld(stderr), true, stderr);
  });
  otherFailures.forEach((stderr) => {
    assert.equal(versionAlreadyHeld(stderr), false, stderr);
  });
});

void test("a publish either lands, finds the version held, or fails at once with npm's stderr", () => {
  assert.equal(publishOutcome({ status: 0, stderr: "" }), "published");
  heldFailures.forEach((stderr) => {
    assert.equal(publishOutcome({ status: 1, stderr }), "held", stderr);
  });
  otherFailures.forEach((stderr) => {
    assert.throws(
      () => publishOutcome({ status: 1, stderr: `${stderr}\n` }),
      { message: stderr },
      stderr,
    );
  });
});

void test("polls at a fixed interval until npm serves, then stops", async () => {
  const { clock, state } = fakeClock();
  const answers = answering(["", "", "served"]);
  await awaitServed({
    accept: (value) => value === "served",
    clock,
    deadline: servedBudgetMilliseconds,
    read: answers.read,
    what: "the thing",
  });
  assert.deepEqual(state.sleeps, [pollMilliseconds, pollMilliseconds]);
  assert.equal(answers.state.reads, 3);
});

/** @param {Clock} clock @param {number} deadline @param {() => Promise<string>} read */
const polling = (clock, deadline, read) =>
  awaitServed({ accept: Boolean, clock, deadline, read, what: "the thing" });

void test("sleeps up to the deadline and then gives up", async () => {
  const { clock, state } = fakeClock(500);
  const answers = answering([""]);
  const deadline = 500 + 2.5 * pollMilliseconds;
  await assert.rejects(
    polling(clock, deadline, answers.read),
    /npm never served the thing\./u,
  );
  assert.deepEqual(state.sleeps, [
    pollMilliseconds,
    pollMilliseconds,
    pollMilliseconds / 2,
  ]);
  assert.equal(state.time, deadline);
  assert.equal(answers.state.reads, 3);
});

void test("starts no read at or past the deadline, even one that would succeed", async () => {
  const { clock } = fakeClock(500);
  const answers = answering(["served"]);
  await assert.rejects(
    polling(clock, 500, answers.read),
    /npm never served the thing\./u,
  );
  assert.equal(answers.state.reads, 0);
});

void test("polls about every 10 seconds within a wait of about 38 minutes", () => {
  assert.ok(pollMilliseconds >= 5000 && pollMilliseconds <= 15_000);
  assert.ok(servedBudgetMilliseconds >= 35 * 60_000);
  assert.ok(servedBudgetMilliseconds <= 40 * 60_000);
});

void test("gives the writes minutes, not the wait's budget: the publish job runs on hosted minutes", () => {
  // Room for every package's npm publish at a normal pace, and for one that
  // runs to its cap; never the twenty minutes npm may take to serve a version.
  assert.ok(
    publishBudgetMilliseconds >=
      publishCommandMilliseconds + RELEASE_PACKAGES.length * 30_000,
  );
  assert.ok(publishBudgetMilliseconds <= 10 * 60_000);
  assert.ok(publishBudgetMilliseconds < servedBudgetMilliseconds / 3);
});

void test("caps one npm publish at minutes and one registry read at seconds", () => {
  assert.ok(publishCommandMilliseconds >= 60_000);
  assert.ok(publishCommandMilliseconds <= 10 * 60_000);
  assert.ok(registryReadMilliseconds >= 5000);
  assert.ok(registryReadMilliseconds <= 30_000);
});

void test("lets a command or read take at most its cap and the time left", () => {
  const { clock } = fakeClock(1000);
  assert.equal(
    timeAllowed({ clock, deadline: 1000 + 90_000 }, 15_000, "x"),
    15_000,
  );
  assert.equal(
    timeAllowed({ clock, deadline: 1000 + 4000 }, 15_000, "x"),
    4000,
  );
  [1000, 999].forEach((deadline) => {
    assert.throws(
      () => timeAllowed({ clock, deadline }, 15_000, "publishing it"),
      /budget ran out before publishing it\./u,
    );
  });
});

void test("notes how npm's CDN answers a path it does not serve, once per change", () => {
  const path = "@maiaos%2fcli/0.1.0-nightly.1";
  const hit = new globalThis.Headers([
    ["age", "412"],
    ["cf-cache-status", "HIT"],
  ]);
  assert.equal(
    missNote(undefined, path, hit),
    `npm does not serve ${path} yet (CDN HIT, age 412 s).`,
  );
  assert.equal(missNote("HIT", path, hit), "");
  assert.equal(
    missNote("HIT", path, new globalThis.Headers()),
    `npm does not serve ${path} yet (CDN none, age none s).`,
  );
});

void test("reports how long the wait for a published version took", async () => {
  const { state, wait } = waitOf(["", "", packed], { canary: version });
  assert.equal(
    await servedStep(wait, packedCli),
    `${cli.id}@${version}: served after ${String((2 * pollMilliseconds) / 1000)} s`,
  );
  assert.deepEqual(state.sleeps, [pollMilliseconds, pollMilliseconds]);
});

void test("takes a version npm serves already, whatever its channel tag names, and reads no tag", async () => {
  await Promise.all(
    [version, newer, "0.1.0-canary.2", ""].map(async (tagged) => {
      const { state, wait } = waitOf([packed], { canary: tagged });
      const untagged = {
        ...wait,
        reads: {
          ...wait.reads,
          tagged: () => Promise.reject(new Error("the wait read a tag")),
        },
      };
      assert.equal(
        await servedStep(untagged, packedCli),
        `${cli.id}@${version}: served after 0 s`,
        tagged,
      );
      assert.deepEqual(state.sleeps, []);
    }),
  );
});

void test("gives up when npm never serves the version, naming it", async () => {
  const { wait } = waitOf([""], { canary: version }, 3 * pollMilliseconds);
  await assert.rejects(
    servedStep(wait, packedCli),
    new RegExp(
      `npm never served ${cli.id}@${version} with the packed integrity\\.`,
      "u",
    ),
  );
});

void test("fails at once when npm serves other bytes than were packed", async () => {
  const { state, wait } = waitOf(["", "sha512-other"], { canary: version });
  await assert.rejects(
    servedStep(wait, packedCli),
    /already holds @maiaos\/cli@0\.1\.0-canary\.7 with other bytes/u,
  );
  assert.deepEqual(state.sleeps, [pollMilliseconds]);
});

void test("stops pending sleeps when the wait ends, so a failure never holds the process", async () => {
  const held = {
    sleeping: /** @type {Promise<void> | undefined} */ (undefined),
  };
  await assert.rejects(
    withSystemClock((clock) => {
      held.sleeping = clock.sleep(5000);
      return Promise.reject(new Error("stop"));
    }),
    /stop/u,
  );
  assert.ok(held.sleeping);
  await assert.rejects(held.sleeping, { name: "AbortError" });
});

/**
 * Runs a callback with two temporary tarballs and removes them once it settles.
 * @param {(context: Readonly<{ packedById: ReadonlyMap<string, string>; steps: ReadonlyArray<import("./publish-npm.mjs").PublishStep> }>) => Promise<void>} callback
 */
const withTemporaryTarballs = async (callback) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-publish-step-"));
  try {
    const steps = ["@maiaos/protocol", "@maiaos/cli"].map((id, index) => {
      const tarball = join(directory, `pkg-${String(index)}.tgz`);
      writeFileSync(tarball, `tarball:${id}`);
      return { id, tag: "canary", tarball };
    });
    const packedById = new Map(
      steps.map(({ id, tarball }) => [
        id,
        `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`,
      ]),
    );
    await callback({ packedById, steps });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/**
 * @param {string[]} events
 * @param {Readonly<{ integrity: (id: string) => string; tagged: (id: string) => string }>} readers
 */
const recordedLookups = (events, { integrity, tagged }) => ({
  integrity: (/** @type {string} */ id) => {
    events.push(`integrity:${id}`);
    return Promise.resolve(integrity(id));
  },
  tagged: (/** @type {string} */ id) => {
    events.push(`tagged:${id}`);
    return Promise.resolve(tagged(id));
  },
});

/**
 * Builds a recorded `publishRelease` harness over `steps`.
 * @param {Readonly<{ integrity?: (id: string) => string; publish: (id: string) => Readonly<{ status: number; stderr: string }>; steps: ReadonlyArray<import("./publish-npm.mjs").PublishStep>; tagged?: (id: string) => string }>} options
 */
const recordedPublish = ({
  integrity = () => "",
  publish,
  steps,
  tagged = () => "",
}) => {
  /** @type {string[]} */
  const events = [];
  /** @type {string[]} */
  const lines = [];
  const release = {
    clock: fakeClock().clock,
    deadline: publishBudgetMilliseconds,
    lookups: recordedLookups(events, { integrity, tagged }),
    publish: (/** @type {import("./publish-npm.mjs").PublishStep} */ step) => {
      events.push(`publish:${step.id}`);
      return publish(step.id);
    },
    report: (/** @type {string} */ line) => {
      lines.push(line);
    },
    version,
  };
  return { events, lines, run: () => publishRelease(release, steps) };
};

void test("fresh publish checks dist-tags and publishes directly with zero integrity reads", async () => {
  await withTemporaryTarballs(async ({ steps }) => {
    const { events, lines, run } = recordedPublish({
      publish: () => ({ status: 0, stderr: "" }),
      steps,
      tagged: () => "0.1.0-canary.6",
    });
    await run();
    assert.deepEqual(events, [
      "tagged:@maiaos/protocol",
      "publish:@maiaos/protocol",
      "tagged:@maiaos/cli",
      "publish:@maiaos/cli",
    ]);
    assert.deepEqual(
      events.filter((entry) => entry.startsWith("integrity:")),
      [],
    );
    assert.deepEqual(lines, [
      `@maiaos/protocol@${version}: published`,
      `@maiaos/cli@${version}: published`,
    ]);
  });
});

void test("idempotent rerun reads integrity only after E403/E409 held and verifies bytes", async () => {
  await Promise.all(
    heldFailures.map((stderr) =>
      withTemporaryTarballs(async ({ packedById, steps }) => {
        const { events, lines, run } = recordedPublish({
          integrity: (id) => packedById.get(id) ?? "",
          publish: () => ({ status: 1, stderr }),
          steps,
          tagged: () => version,
        });
        await run();
        assert.deepEqual(events, [
          "tagged:@maiaos/protocol",
          "publish:@maiaos/protocol",
          "integrity:@maiaos/protocol",
          "tagged:@maiaos/cli",
          "publish:@maiaos/cli",
          "integrity:@maiaos/cli",
        ]);
        assert.deepEqual(lines, [
          `@maiaos/protocol@${version}: already published`,
          `@maiaos/cli@${version}: already published`,
        ]);
      }),
    ),
  );
});

void test("held rerun fails closed on integrity mismatch before later packages", async () => {
  await withTemporaryTarballs(async ({ steps }) => {
    const mismatch = recordedPublish({
      integrity: () => "sha512-other",
      publish: () => ({ status: 1, stderr: heldFailures[0] ?? "" }),
      steps,
      tagged: () => version,
    });
    await assert.rejects(
      mismatch.run(),
      /npm already holds @maiaos\/protocol@0\.1\.0-canary\.7 with other bytes\./u,
    );
    assert.deepEqual(mismatch.events, [
      "tagged:@maiaos/protocol",
      "publish:@maiaos/protocol",
      "integrity:@maiaos/protocol",
    ]);
  });
});

void test("held rerun takes our bytes while canary still names the previous release, which moves only after the release", async () => {
  await withTemporaryTarballs(async ({ packedById, steps }) => {
    const rerun = recordedPublish({
      integrity: (id) => packedById.get(id) ?? "",
      publish: () => ({ status: 1, stderr: heldFailures[1] ?? "" }),
      steps,
      tagged: () => "0.1.0-canary.6",
    });
    await rerun.run();
    assert.deepEqual(rerun.lines, [
      `@maiaos/protocol@${version}: already published`,
      `@maiaos/cli@${version}: already published`,
    ]);
  });
});

void test("non-held publish error fails immediately with zero integrity reads", async () => {
  await withTemporaryTarballs(async ({ steps }) => {
    const failure =
      "npm error code E500\nnpm error 500 Internal Server Error - registry down";
    const { events, run } = recordedPublish({
      publish: () => ({ status: 1, stderr: failure }),
      steps,
      tagged: () => "0.1.0-canary.6",
    });
    await assert.rejects(run(), /npm error code E500/u);
    assert.deepEqual(events, [
      "tagged:@maiaos/protocol",
      "publish:@maiaos/protocol",
    ]);
  });
});

void test("under a newer channel tag, skips served matching packages without publishing", async () => {
  await withTemporaryTarballs(async ({ packedById, steps }) => {
    const rerun = recordedPublish({
      integrity: (id) => packedById.get(id) ?? "",
      publish: () => ({ status: 0, stderr: "" }),
      steps,
      tagged: () => newer,
    });
    await rerun.run();
    assert.deepEqual(rerun.events, [
      "tagged:@maiaos/protocol",
      "integrity:@maiaos/protocol",
      "tagged:@maiaos/cli",
      "integrity:@maiaos/cli",
    ]);
    assert.deepEqual(rerun.lines, [
      `@maiaos/protocol@${version}: already published`,
      `@maiaos/cli@${version}: already published`,
    ]);
  });
});

void test("under a newer channel tag, fails closed on mismatched bytes without publishing", async () => {
  await withTemporaryTarballs(async ({ steps }) => {
    const mismatch = recordedPublish({
      integrity: () => "sha512-other",
      publish: () => ({ status: 0, stderr: "" }),
      steps,
      tagged: () => newer,
    });
    await assert.rejects(mismatch.run(), /with other bytes/u);
    assert.deepEqual(mismatch.events, [
      "tagged:@maiaos/protocol",
      "integrity:@maiaos/protocol",
    ]);
  });
});
