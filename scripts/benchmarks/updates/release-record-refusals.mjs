import { Buffer } from "node:buffer";
import {
  link,
  readdir,
  readFile,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { verifiedRuns } from "../harness/verified-story.mjs";
import { storyStep } from "../onboarding/drive.mjs";

import { called } from "./release-channels.mjs";
import {
  picked,
  ranInOrder,
  releaseStoryRun,
  updated,
} from "./update-keeps-two.mjs";
import { homeOf } from "./update-keeps-two-home.mjs";

/**
 * The release-record-refusals story's runner: the published `maia-node`
 * under test sets up a fresh Maia home as update-keeps-two does (it
 * installs the two canaries before its own version, selects the oldest,
 * installs the middle one and updates to its own version), then installs
 * the middle release again, so nothing but the clean-up stands between
 * it and removal. Then it plants one wrong file at a time and runs the command
 * whose clean-up must refuse it and remove nothing: ten restore points
 * (`.restore-point`), each wrong in one way, before an install of the
 * target, and two update records (`updates/<id>.json`), a symbolic link
 * and a file another hard link names, each before `release status` and an
 * install of the target. Each planted file goes before the next one, and
 * the last switch's own restore point comes back after each. A last
 * install of the target, the control, must then remove the middle
 * release. It records each command's exit code, its JSON reply and the
 * home's `versions/` after it; the story's verifier judges that record
 * (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("./update-keeps-two-home.mjs").Step} Step
 * @typedef {import("./update-keeps-two-home.mjs").Releases} Releases
 * @typedef {Readonly<{ arguments: ReadonlyArray<string>; body: unknown; case: string; exit: number; versions: ReadonlyArray<string> }>} Outcome one command after the setup: the case it belongs to, its exit code, its JSON reply and the home's `versions/` after it
 * @typedef {Readonly<{ releases: Releases; steps: ReadonlyArray<Outcome | Step> }>} Run
 * @typedef {() => Promise<void>} Undo
 * @typedef {Readonly<{ name: string; plant: (path: string, written: string) => Promise<Undo> }>} Plant one wrong restore point: its name, and how it replaces the file the last switch wrote, which the undo it returns puts back
 */

const STORY = "release-record-refusals";

/** The most a record Maia reads in its home holds, in bytes. */
const HOME_FILE_BYTES = 65_536;

/** The id of the update record the story plants, as an update names one. */
const PLANTED_ID = "5eed".repeat(8);

/** How far past an ASCII letter its full-width form lies in Unicode. */
const FULL_WIDTH_OFFSET = 65_248;

/** `text` in the full-width forms of its ASCII letters, which NFKC folds back. @param {string} text */
const fullWidth = (text) =>
  text.replaceAll(/[a-z]/gu, (letter) =>
    String.fromCodePoint((letter.codePointAt(0) ?? 0) + FULL_WIDTH_OFFSET),
  );

/** The line of `written` that sets `key`. @param {string} written @param {string} key */
const lineOf = (written, key) => {
  const found = written.split("\n").find((line) => line.startsWith(`${key}=`));
  if (found === undefined)
    throw new Error(`the restore point the switch wrote has no ${key}= line`);
  return found;
};

/**
 * `written` with `extra` on a line of its own right after its `key=` line.
 * @param {string} written @param {string} key @param {(line: string) => string} extra
 */
const besideKey = (written, key, extra) => {
  const line = lineOf(written, key);
  return written.replace(`${line}\n`, `${line}\n${extra(line)}\n`);
};

/** A restore point the switch wrote, rewritten by `change`, put back after. @param {string} name @param {(written: string) => string} change @returns {Plant} */
const rewritten = (name, change) => ({
  name,
  plant: async (path, written) => {
    await writeFile(path, change(written), { mode: 0o600 });
    return () => writeFile(path, written, { mode: 0o600 });
  },
});

/** The value of a `key=value` line. @param {string} line */
const valueOf = (line) => line.slice(line.indexOf("=") + 1);

/** The ten restore points, each wrong in one way and right in every other. @type {ReadonlyArray<Plant>} */
export const RESTORE_POINTS = [
  {
    name: "a restore point another hard link names",
    plant: async (path) => {
      const other = `${path}.story`;
      await link(path, other);
      return () => unlink(other);
    },
  },
  rewritten(
    "a restore point one byte over 64 KiB",
    (written) =>
      `${written}${"\n".repeat(HOME_FILE_BYTES + 1 - Buffer.byteLength(written))}`,
  ),
  rewritten("a restore point naming release= twice", (written) =>
    besideKey(written, "release", (line) => line),
  ),
  rewritten("a restore point naming to= twice", (written) =>
    besideKey(written, "to", (line) => line),
  ),
  rewritten("a restore point spelling a key in capitals", (written) =>
    besideKey(written, "release", (line) => `RELEASE=${valueOf(line)}`),
  ),
  rewritten("a restore point spelling a key in full-width letters", (written) =>
    besideKey(
      written,
      "release",
      (line) => `${fullWidth("release")}=${valueOf(line)}`,
    ),
  ),
  rewritten("a restore point with spaces around a key", (written) =>
    besideKey(written, "release", (line) => ` release = ${valueOf(line)}`),
  ),
  rewritten("a restore point ending before its target", (written) => {
    const target = lineOf(written, "to");
    return `${written.replace(`${target}\n`, "")}${target}\n`;
  }),
  rewritten(
    "a restore point with two end lines",
    (written) => `${written}end\n`,
  ),
  rewritten(
    "a restore point with a line after its end line",
    (written) => `${written}note=after the end line\n`,
  ),
];

/**
 * The two update records: each a valid record of its own id, planted at
 * `path` beside the update's own, as a symbolic link to a file outside the
 * home or as a file another name outside `updates/` names. The undo
 * removes both names.
 * @type {ReadonlyArray<Readonly<{ name: string; plant: (path: string, other: string, text: string) => Promise<Undo> }>>}
 */
export const UPDATE_RECORDS = [
  {
    name: "an update record that is a symbolic link",
    plant: async (path, other, text) => {
      await writeFile(other, text, { mode: 0o600 });
      await symlink(other, path);
      return async () => {
        await unlink(path);
        await unlink(other);
      };
    },
  },
  {
    name: "an update record another hard link names",
    plant: async (path, other, text) => {
      await writeFile(path, text, { mode: 0o600 });
      await link(path, other);
      return async () => {
        await unlink(other);
        await unlink(path);
      };
    },
  },
];

/** The names in the home's `versions/`, sorted. @param {Guarded} fixture */
const versionsIn = async (fixture) => {
  const names = await readdir(join(homeOf(fixture), "versions"));
  return names.toSorted();
};

/**
 * One `maia-node` command of the case `name`: its exit code, the JSON it
 * printed and the home's `versions/` after it. A reply that is not JSON
 * fails the story; the runner records a refusal for the verifier to judge.
 * @param {Guarded} fixture @param {string} name @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<Outcome>}
 */
const outcomeOf = (fixture, name, arguments_) =>
  storyStep(
    `maia-node ${arguments_.join(" ")} (${name})`,
    (async () => {
      const { code, stderr, stdout } = await called(
        fixture,
        join(fixture.bin, "maia-node"),
        [...arguments_, "--json"],
      );
      /** @type {unknown} */
      const body = JSON.parse(stdout.trim() === "" ? stderr : stdout);
      return {
        arguments: arguments_,
        body,
        case: name,
        exit: code,
        versions: await versionsIn(fixture),
      };
    })(),
  );

/**
 * A valid update record under the planted id, from the record the update
 * left in `updates/`. @param {string} updates
 */
const plantedRecord = async (updates) => {
  const names = await readdir(updates);
  const own = names.find((name) => /^[\da-f]{32}\.json$/u.test(name));
  if (own === undefined) throw new Error("the update left no update record");
  /** @type {Record<string, unknown>} */
  const record = JSON.parse(await readFile(join(updates, own), "utf8"));
  return `${JSON.stringify({ ...record, id: PLANTED_ID })}\n`;
};

/**
 * What `each` gives for every item, run in turn, never two at once.
 * @template T @param {ReadonlyArray<T>} items @param {(item: T) => Promise<ReadonlyArray<Outcome>>} each
 * @returns {Promise<Outcome[]>}
 */
const inTurn = (items, each) =>
  items.reduce(
    async (/** @type {Promise<Outcome[]>} */ previous, item) => [
      ...(await previous),
      ...(await each(item)),
    ],
    Promise.resolve([]),
  );

/**
 * The commands `steps` runs while a planted file stands, which `undo`
 * removes after them, whatever their outcome.
 * @param {Undo} undo @param {() => Promise<ReadonlyArray<Outcome>>} steps
 */
const whilePlanted = async (undo, steps) => {
  try {
    return await steps();
  } finally {
    await undo();
  }
};

/**
 * Each wrong restore point, then each wrong update record, planted alone,
 * with the commands whose clean-up must refuse it.
 * @param {Guarded} fixture @param {Releases} releases @returns {Promise<Outcome[]>}
 */
const planted = async (fixture, { target }) => {
  const point = join(homeOf(fixture), ".restore-point");
  const written = await readFile(point, "utf8");
  const install = ["release", "install", target];
  const points = await inTurn(RESTORE_POINTS, async ({ name, plant }) =>
    whilePlanted(await plant(point, written), async () => [
      await outcomeOf(fixture, name, install),
    ]),
  );
  const updates = join(homeOf(fixture), "updates");
  const text = await plantedRecord(updates);
  const records = await inTurn(UPDATE_RECORDS, async ({ name, plant }) =>
    whilePlanted(
      await plant(
        join(updates, `${PLANTED_ID}.json`),
        join(fixture.root, "update-record.story.json"),
        text,
      ),
      async () => [
        await outcomeOf(fixture, name, ["release", "status"]),
        await outcomeOf(fixture, name, install),
      ],
    ),
  );
  return [...points, ...records];
};

/**
 * The run on `fixture` with `releases`: the setup, the middle release
 * installed again, each planted file with its commands, and the control.
 * @param {Guarded} fixture @param {Releases} releases @returns {Promise<Run>}
 */
export const ran = async (fixture, releases) => {
  const setup = await ranInOrder(fixture, updated(releases));
  const again = await outcomeOf(fixture, "the middle release again", [
    "release",
    "install",
    releases.middle,
  ]);
  const refusals = await planted(fixture, releases);
  const control = await outcomeOf(fixture, "the control", [
    "release",
    "install",
    releases.target,
  ]);
  return { releases, steps: [...setup, again, ...refusals, control] };
};

/** The release-record-refusals story's measure: each run its commands and its verifier. */
export const releaseRecordRefusals = verifiedRuns(
  {
    note: "the published maia-node sets up a home as update-keeps-two does and installs the middle release again; then ten restore points, each wrong in one way, and an update record that is a symbolic link or a file another hard link names, each planted alone, make the clean-up of an install remove nothing and say why, and make release status fail; with the planted files gone, the next install removes the middle release",
    series: STORY,
    story: STORY,
  },
  releaseStoryRun(STORY, async (fixture) =>
    ran(fixture, await picked(fixture)),
  ),
);
