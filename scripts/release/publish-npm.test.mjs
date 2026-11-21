import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";

import { ambientCredentials, RELEASE_PACKAGES } from "./npm-packages.mjs";
import {
  awaitServed,
  latestPackages,
  missNote,
  movesLatestForward,
  movesTagsOverOidc,
  pollMilliseconds,
  publishBudgetMilliseconds,
  publishCommandMilliseconds,
  publishOutcome,
  publishSteps,
  publishTagProblem,
  publishTokenVariable,
  publishUserConfig,
  registryReadMilliseconds,
  rerunTagProblem,
  settleStep,
  timeAllowed,
  versionAlreadyHeld,
  withSystemClock,
} from "./publish-npm.mjs";

/**
 * @typedef {import("./publish-npm.mjs").Clock} Clock
 * @typedef {import("./publish-npm.mjs").Pending} Pending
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

void test("moves latest to a canary only, for every public package", () => {
  assert.deepEqual(
    latestPackages("0.1.0-canary.4"),
    RELEASE_PACKAGES.map(({ id }) => id),
  );
  ["0.1.0", "1.0.0", "0.1.0-rc.1", "0.1.0-nightly.20261022.2"].forEach(
    (version) => {
      assert.throws(() => latestPackages(version), /D-202/u, version);
    },
  );
});

void test("moves latest forward from nothing, another channel or an older canary only", () => {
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
    assert.equal(movesLatestForward(current, canary), true, current);
  });
  ["0.1.0-canary.7", "0.1.0-canary.10", "0.2.0-canary.1"].forEach((current) => {
    assert.equal(movesLatestForward(current, canary), false, current);
  });
});

void test("writes a token into the private config only when one is given", () => {
  const base = "registry=https://registry.npmjs.org/\nprovenance=false\n";
  assert.equal(publishUserConfig(), base);
  assert.equal(publishUserConfig(""), base);
  assert.equal(
    publishUserConfig("npm_example"),
    `${base}//registry.npmjs.org/:_authToken=npm_example\n`,
  );
  assert.throws(
    () => publishUserConfig("npm_a\nregistry=x"),
    /without whitespace/u,
  );
});

void test("takes the token from a variable npm itself never reads", () => {
  assert.equal(publishTokenVariable, "MAIA_NPM_PUBLISH_TOKEN");
  assert.deepEqual(ambientCredentials({ [publishTokenVariable]: "x" }), []);
});

void test("needs npm 11.21.0 or later to move dist-tags over OIDC", () => {
  assert.equal(movesTagsOverOidc("11.21.0\n"), true);
  assert.equal(movesTagsOverOidc("11.22.3"), true);
  assert.equal(movesTagsOverOidc("12.0.0"), true);
  assert.equal(movesTagsOverOidc("11.19.1"), false);
  assert.equal(movesTagsOverOidc("10.99.0"), false);
});

void test("a rerun skips a held version once its channel tag names it or newer", () => {
  const canary = { channel: "canary", version: "0.1.0-canary.4" };
  assert.equal(rerunTagProblem({ ...canary, tagged: "0.1.0-canary.4" }), "");
  assert.equal(rerunTagProblem({ ...canary, tagged: "0.1.0-canary.10" }), "");
  [
    { ...canary, tagged: "" },
    { ...canary, tagged: "0.1.0-canary.3" },
    { ...canary, tagged: "0.1.0-nightly.20261023.1" },
  ].forEach((tags) => {
    assert.notEqual(rerunTagProblem(tags), "");
  });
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

/** @param {Pending["status"]} status @param {Pending["step"]} step */
const pendingOf = (status, step = cli) => ({
  expected: packed,
  publishedAt: 0,
  status,
  step,
});

/**
 * @param {ReadonlyArray<string>} integrity
 * @param {Readonly<Record<string, string>>} tags
 * @param {number} deadline
 */
const waitOf = (integrity, tags, deadline = publishBudgetMilliseconds) => {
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
    deadline: publishBudgetMilliseconds,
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

void test("polls about every 10 seconds within a budget of about 38 minutes", () => {
  assert.ok(pollMilliseconds >= 5000 && pollMilliseconds <= 15_000);
  assert.ok(publishBudgetMilliseconds >= 35 * 60_000);
  assert.ok(publishBudgetMilliseconds <= 40 * 60_000);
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

void test("reports how long npm took to serve a published version", async () => {
  const { state, wait } = waitOf(["", "", packed], { canary: version });
  assert.equal(
    await settleStep(wait, pendingOf("published")),
    `${cli.id}@${version}: on canary, served after ${String((2 * pollMilliseconds) / 1000)} s`,
  );
  assert.deepEqual(state.sleeps, [pollMilliseconds, pollMilliseconds]);
});

void test("leaves a version npm serves already alone", async () => {
  const { wait } = waitOf([], {});
  const reads = {
    ...wait.reads,
    integrity: () => Promise.reject(new Error("must not read")),
  };
  assert.equal(
    await settleStep({ ...wait, reads }, pendingOf("served")),
    `${cli.id}@${version}: already published`,
  );
});

void test("waits out a version npm holds but does not serve yet", async () => {
  const { state, wait } = waitOf(["", packed], { canary: newer });
  assert.equal(
    await settleStep(wait, pendingOf("held")),
    `${cli.id}@${version}: on canary, served after ${String(pollMilliseconds / 1000)} s, npm already held it`,
  );
  assert.deepEqual(state.sleeps, [pollMilliseconds]);
});

void test("keeps waiting while a held version's tag names an older release or another channel", async () => {
  await Promise.all(
    ["0.1.0-canary.2", "0.1.0-nightly.20270101.1", ""].map(async (tagged) => {
      const { wait } = waitOf([packed], { canary: tagged }, pollMilliseconds);
      await assert.rejects(
        settleStep(wait, pendingOf("held")),
        new RegExp(`npm never served ${cli.id} canary on ${version}\\.`, "u"),
        tagged,
      );
    }),
  );
});

void test("still wants the tag on the version itself after a fresh publish", async () => {
  const { wait } = waitOf([packed], { canary: newer }, pollMilliseconds);
  await assert.rejects(
    settleStep(wait, pendingOf("published")),
    new RegExp(`npm never served ${cli.id} canary on ${version}\\.`, "u"),
  );
});

void test("fails at once when npm serves other bytes than were packed", async () => {
  await Promise.all(
    /** @type {ReadonlyArray<Pending["status"]>} */ (["held", "published"]).map(
      async (status) => {
        const { state, wait } = waitOf(["", "sha512-other"], {
          canary: version,
        });
        await assert.rejects(
          settleStep(wait, pendingOf(status)),
          /already holds @maiaos\/cli@0\.1\.0-canary\.7 with other bytes/u,
        );
        assert.deepEqual(state.sleeps, [pollMilliseconds], status);
      },
    ),
  );
});

void test("reports a held version from when its bytes were verified, without reading again", async () => {
  const { wait } = waitOf([], { canary: version });
  const reads = {
    ...wait.reads,
    integrity: () => Promise.reject(new Error("must not read")),
  };
  assert.equal(
    await settleStep(
      { ...wait, reads },
      { ...pendingOf("held"), publishedAt: 5000, servedAt: 305_000 },
    ),
    `${cli.id}@${version}: on canary, served after 300 s, npm already held it`,
  );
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
