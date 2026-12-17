import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { cli, execShim, sandboxFixture, tearDown } from "./measure-node.mjs";
import { at, storyStep } from "./onboarding-drive.mjs";
import { hostPnpm, releaseBefore } from "./release-channels.mjs";
import {
  failedUpdate,
  inUse,
  pinnedRuntime,
  PROFILE,
  ranStep,
  restoredPoint,
} from "./update-keeps-two-home.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The update-keeps-two story's runner: the published `maia-node` under test
 * installs the two canaries before its own version into a fresh Maia home,
 * selects the oldest, installs the middle one, then updates the profile to
 * its own version (`release update`), as the macOS updater does. Then it
 * puts the home in each state another keep rule covers, with the middle
 * release installed again (`update-keeps-two-home.mjs`): a runtime pinned
 * in its tree, a running process that uses it, a failed update, the restore
 * point of an interrupted switch to it, that restore point as a link, and a
 * removal's leftover. It records each command and what it answered; the
 * story's verifier then judges that record (`MAIA_BENCH_EXPECTED`) and
 * reads the home's `versions/` itself.
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./update-keeps-two-home.mjs").Step} Step
 * @typedef {Readonly<{ releases: Readonly<{ middle: string; oldest: string; target: string }>; steps: ReadonlyArray<Step> }>} Run
 */

const STORY = "update-keeps-two";

/**
 * The first commands, in order: install the oldest release and select it,
 * install the middle one, update to the target, then read the status.
 * @param {Run["releases"]} releases @returns {ReadonlyArray<ReadonlyArray<string>>}
 */
const updated = ({ middle, oldest, target }) => [
  ["release", "install", oldest],
  ["release", "use", oldest, "--profile", PROFILE, "--yes"],
  ["release", "install", middle],
  ["release", "update", target, "--profile", PROFILE, "--yes"],
  ["release", "status"],
];

/**
 * The run on `fixture`: the releases it picks from the registry and each
 * command with its result. @param {Guarded} fixture @returns {Promise<Run>}
 */
const ran = async (fixture) => {
  const version = await storyStep("maia version", cli(fixture, ["version"]));
  const target = String(at(version, ["version"]));
  const middle = await releaseBefore(fixture, target);
  const releases = {
    middle,
    oldest: await releaseBefore(fixture, middle),
    target,
  };
  const first = await updated(releases).reduce(
    async (/** @type {Promise<Step[]>} */ previous, arguments_) => [
      ...(await previous),
      await ranStep(fixture, arguments_),
    ],
    Promise.resolve([]),
  );
  const later = [
    ...(await pinnedRuntime(fixture, releases)),
    ...(await inUse(fixture, releases)),
    ...(await failedUpdate(fixture, releases)),
    ...(await restoredPoint(fixture, releases)),
  ];
  return { releases, steps: [...first, ...later] };
};

/**
 * One run on a fresh fixture with the host's `pnpm` on its PATH: the
 * commands, then the verifier over their record and the home.
 * @param {Options["product"]} product
 */
const once = async (product) => {
  if (product === undefined)
    throw new Error(
      "the update-keeps-two story installs published releases: run it with --from",
    );
  const fixture = await sandboxFixture(product);
  try {
    await writeFile(join(fixture.bin, "pnpm"), execShim(hostPnpm()), {
      mode: 0o700,
    });
    const began = Date.now();
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify(await ran(fixture)), {
      mode: 0o600,
    });
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings: [] };
  } finally {
    await tearDown(fixture);
  }
};

/** The update-keeps-two story's measure: each run its commands and its verifier. */
export const updateKeepsTwo = verifiedRuns(
  {
    note: "the published maia-node installs the two canaries before its own version, selects the oldest, installs the middle one and updates to its own version; the verifier checks the update removed the middle one alone. Then, with the middle one installed again each time, the home keeps it while the selected Node.js runs from its tree, while a running process names it and while the restore point of an interrupted switch names it; a failed update still removes it; a restore point that is a symbolic link removes nothing; and the last clean-up removes it and a removal's leftover, so the home keeps exactly the selected and the previous version",
    series: STORY,
    story: STORY,
  },
  once,
);
