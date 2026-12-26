import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { StoryFailure } from "../onboarding/drive.mjs";

import { picked, releaseStoryRun } from "./update-keeps-two.mjs";
import { homeOf } from "./update-keeps-two-home.mjs";

/**
 * The release stories' shared run (`releaseStoryRun`) and release picks
 * (`picked`), on stand-ins: a `maia` that reads its input to the end, as
 * the CLI does, and reports the version update-keeps-two recorded, and a `pnpm`, first on the PATH, that lists the two canaries
 * before it with a nightly between them. Each run's steps write the home
 * update-keeps-two's recording leaves and return that recording with the
 * releases `picked` read, so the story's own verifier judges them.
 *
 * @typedef {import("./update-keeps-two-home.mjs").Releases} Releases
 * @typedef {{ releases: Releases; steps: Array<{ result?: { pruned?: { removed?: unknown } } }> }} Run
 */

/** @type {{ after: { record: Run } }} */
const recorded = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../fixtures/bench-stories/updates/update-keeps-two.json",
    ),
    "utf8",
  ),
);
const { releases } = recorded.after.record;

const scratch = mkdtempSync(join(tmpdir(), "maia-update-keeps-two-run-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
writeFileSync(
  join(scratch, "pnpm"),
  `#!/bin/sh\nprintf '["${releases.oldest}","0.1.0-nightly.20261216.1","${releases.middle}","${releases.target}"]'\n`,
  { mode: 0o755 },
);
writeFileSync(
  join(scratch, "maia"),
  `#!/bin/sh\ncat > /dev/null\nprintf '{"ok":true,"result":{"command":"version","version":"${releases.target}"}}'\n`,
  { mode: 0o755 },
);
writeFileSync(join(scratch, "maia-node"), "#!/bin/sh\nexit 1\n", {
  mode: 0o755,
});
const product = {
  cli: join(scratch, "maia"),
  node: join(scratch, "maia-node"),
};

/**
 * Runs `releaseStoryRun` for update-keeps-two with the stand-ins first on
 * the PATH; its steps pick the releases, write the home the recording
 * leaves and return the recording, changed by `change`. It gives the run's
 * outcome, the releases picked and the fixture's root.
 * @param {(run: Run) => void} [change]
 */
const runStory = async (change) => {
  /** @type {{ picked?: Releases; root?: string }} */
  const seen = {};
  const path = process.env.PATH;
  process.env.PATH = `${scratch}:${String(path)}`;
  try {
    const outcome = await releaseStoryRun(
      "update-keeps-two",
      async (fixture) => {
        seen.root = fixture.root;
        seen.picked = await picked(fixture);
        [seen.picked.oldest, seen.picked.target].forEach((version) => {
          mkdirSync(join(homeOf(fixture), "versions", version), {
            recursive: true,
          });
        });
        /** @type {Run} */
        const run = JSON.parse(JSON.stringify(recorded.after.record));
        change?.(run);
        return { ...run, releases: seen.picked };
      },
    )(product).catch((/** @type {unknown} */ error) => error);
    return { outcome, ...seen };
  } finally {
    process.env.PATH = path;
  }
};

void test("picked reads the CLI's version and the two canaries before it, past a nightly, and a passing verifier ends the run", async () => {
  const { outcome, picked: read, root } = await runStory();
  assert.deepEqual(read, releases);
  assert.deepEqual(
    { .../** @type {object} */ (outcome), ms: 0 },
    { ms: 0, settings: [] },
  );
  assert.equal(existsSync(String(root)), false);
});

void test("a failing verifier fails the run as a story failure, and the fixture still goes", async () => {
  const { outcome, root } = await runStory((run) => {
    const update = run.steps[3]?.result?.pruned;
    if (update !== undefined) update.removed = [];
  });
  assert.ok(outcome instanceof StoryFailure, String(outcome));
  assert.match(
    outcome.message,
    /^the update-keeps-two verifier: release update \S+ removed \[\], not \S+ alone/u,
  );
  assert.equal(existsSync(String(root)), false);
});

void test("a run without published packages refuses to start", async () => {
  await assert.rejects(
    releaseStoryRun("update-keeps-two", () => Promise.resolve({}))(),
    /the update-keeps-two story installs published releases: run it with --from/u,
  );
});
