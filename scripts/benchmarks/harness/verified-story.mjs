import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

import { at, REPOSITORY_ROOT, StoryFailure } from "../onboarding/drive.mjs";
import { load1, seriesOf } from "../runs/kpi-result.mjs";
import { recorded, sentValues } from "../runs/record-cli.mjs";
import { partOfValue } from "../security/secret-forms.mjs";

import { cli, readyNode, tearDown, textAt } from "./measure-node.mjs";

/**
 * A KPI whose story its own verifier judges: each run is a fresh, set-up
 * Node, where the story's steps run through the public CLI and the story's
 * verifier (`stories/verifiers/<story>.mjs`) then reads the outcome back
 * through the same CLI. A verifier failure fails the story; a verifier that
 * cannot judge, or crashes, blocks it.
 *
 * @typedef {import("../measure.mjs").Options} Options
 * @typedef {import("../measure.mjs").Measured} Measured
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ ms: number; settings: ReadonlyArray<string> }>} Sample one run's time and the settings its Node needed
 * @typedef {Readonly<{ act: (ready: Ready) => Promise<Readonly<Record<string, string>> | void>; note: string; prepare?: (fixture: Guarded) => Promise<void>; series: string; story: string }>} VerifiedStory the story, its steps before the verifier (resolving with any environment the verifier needs beyond the fixture's), the series its clock fills, what one run does, and any step on the fixture before its Node first starts
 */

/** A story's verifier. @param {string} story */
export const verifierOf = (story) =>
  join(REPOSITORY_ROOT, `scripts/benchmarks/stories/verifiers/${story}.mjs`);

/** A verifier's last output line, parsed, or nothing when the line holds no JSON. @param {string} stdout @returns {unknown} */
const lastLineOf = (stdout) => {
  try {
    return JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
  } catch {
    return;
  }
};

/**
 * Why a verifier's exit code 0 is no pass, or nothing when its last line
 * is `{ "result": "pass", "story": <story> }`. An empty output, other JSON
 * or another story's line never passes a story.
 * @param {string} story @param {string} stdout @returns {string | undefined}
 */
export const unpassed = (story, stdout) => {
  const parsed = lastLineOf(stdout);
  if (at(parsed, ["result"]) === "pass" && at(parsed, ["story"]) === story)
    return;
  return `the ${story} verifier exited 0 without its pass line: ${stdout.trim().slice(-200)}`;
};

/** The reason a secrets run gives in place of one that held part of a value. */
const HELD_VALUE = "a reason that held part of a secret's value";

/**
 * The verifier's verdict from its exit code and JSON line: its own pass
 * line with exit code 0 resolves, a failure fails the story, anything else
 * blocks it. Given the `values` a secrets run sent, the reason comes from
 * the verifier's own line alone, never its error output, and one that
 * holds part of a value (`partOfValue`) reads `HELD_VALUE`.
 * @param {string} story @param {Readonly<{ code: number | null; stderr: string; stdout: string }>} exit @param {ReadonlyArray<string>} [values]
 */
export const verdictOf = (story, { code, stderr, stdout }, values) => {
  const screened = (/** @type {string} */ text) =>
    values !== undefined && partOfValue(text, values) ? HELD_VALUE : text;
  if (code === 0) {
    const missing = unpassed(story, stdout);
    if (missing === undefined) return;
    throw new StoryFailure(screened(missing));
  }
  const parsed = lastLineOf(stdout);
  const words = values === undefined ? stderr.trim().slice(-300) : "";
  const reason = screened(String(at(parsed, ["reason"]) ?? words));
  if (code === 1 && at(parsed, ["result"]) === "fail")
    throw new StoryFailure(`the ${story} verifier: ${reason}`);
  throw new Error(
    `the ${story} verifier exited ${String(code)}: ${reason}`.slice(0, 600),
  );
};

/** The count of each story's verifier runs in this process. @type {Map<string, number>} */
const verifierRuns = new Map();

/** Counts one run of a story's verifier. @param {string} story */
export const recordVerifierRun = (story) => {
  verifierRuns.set(story, (verifierRuns.get(story) ?? 0) + 1);
};

/** The story each measure that `verifying` made checks. @type {WeakMap<Function, string>} */
const verifyingStories = new WeakMap();

/**
 * A KPI's measure that must run its story's verifier: a run that measured
 * the story, neither blocked nor failed, without running the verifier
 * fails the story.
 * It also names the story it verifies (`verifies`), as the pre-critic
 * check reads.
 * @param {string} story @param {(options: Options) => Promise<Measured>} measure
 * @returns {((options: Options) => Promise<Measured>) & Readonly<{ verifies: string }>}
 */
export const verifying = (story, measure) => {
  const checked = async (/** @type {Options} */ options) => {
    const before = verifierRuns.get(story) ?? 0;
    const measured = await measure(options);
    const judged =
      measured.blocked === undefined && measured.failed === undefined;
    if (judged && (verifierRuns.get(story) ?? 0) === before)
      throw new StoryFailure(`the ${story} verifier never ran`);
    return measured;
  };
  verifyingStories.set(checked, story);
  return Object.assign(checked, { verifies: story });
};

/** The story whose verifier a KPI's measure must run, if `verifying` made it. @param {Function | undefined} measure */
export const verifyingStory = (measure) =>
  measure === undefined ? undefined : verifyingStories.get(measure);

/**
 * The stories whose runs send values an answer could echo in a form no
 * check finds, split or cut short: a failed run of one keeps no recording.
 */
const SENDS_VALUES = new Set(["reach-loopback-only"]);

/**
 * Whether a verifier's run keeps its recording: a pass, or a run that sent
 * no secret value and is not of a story that sends values
 * (`SENDS_VALUES`). A pass of a secrets verifier shows that nothing it
 * read holds a value in any form; a failure may have read one.
 * @param {number | null} code @param {Readonly<Record<string, string>>} own @param {string} story
 */
const keeps = (code, own, story) =>
  code === 0 ||
  (own.MAIA_BENCH_SECRET_VALUES === undefined && !SENDS_VALUES.has(story));

/**
 * Runs a story's verifier against the fixture's Node, with the fixture's
 * environment, so `MAIA_BENCH_CLI` names its CLI, and the story's own. A
 * failure fails the story; a verifier that cannot judge blocks it. When
 * `MAIA_BENCH_RECORDS` names a folder, the run's record and what the
 * verifier read land there (`recorded`), unless the run sent secret
 * values or is of a story that sends values, and its verifier did not
 * pass (`keeps`).
 * @param {Pick<Guarded, "environment" | "repository">} fixture @param {string} story
 * @param {Readonly<Record<string, string>>} [own] @returns {Promise<void>}
 */
export const runVerifier = (fixture, story, own = {}) => {
  recordVerifierRun(story);
  const values =
    own.MAIA_BENCH_SECRET_VALUES === undefined
      ? undefined
      : sentValues(own.MAIA_BENCH_SECRET_VALUES);
  const recording = recorded({
    environment: { ...fixture.environment, ...own },
    story,
  });
  const child = spawn(process.execPath, [verifierOf(story)], {
    cwd: fixture.repository,
    env: recording.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return exitOf(child).then((exit) => {
    recording.save?.(keeps(exit.code, own, story));
    verdictOf(story, exit, values);
  });
};

/**
 * A verifier's exit code and both streams it printed, once it ends.
 * @param {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable>} child
 * @returns {Promise<Readonly<{ code: number | null; stderr: string; stdout: string }>>}
 */
const exitOf = (child) => {
  const [stdout, stderr] = [child.stdout.toArray(), child.stderr.toArray()];
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      Promise.all([stdout, stderr])
        .then(([out, error]) => {
          resolve({
            code,
            stderr: Buffer.concat(error).toString("utf8"),
            stdout: Buffer.concat(out).toString("utf8"),
          });
        })
        .catch(reject);
    });
  });
};

/**
 * A new Project in the set-up Project's container, through `maia project
 * create`; resolves with its ID and revision.
 * @param {Guarded} fixture @param {Readonly<{ commandId: string; name: string }>} project
 */
export const createProject = async (fixture, { commandId, name }) => {
  const container = at(await cli(fixture, ["container", "list"]), [
    "items",
    "0",
  ]);
  const created = await cli(
    fixture,
    ["project", "create", "--input-stdin", "--yes"],
    JSON.stringify({
      commandId,
      containerId: textAt(container, ["id"]),
      expectedContainerRevision: textAt(container, ["revision"]),
      name,
    }),
  );
  return {
    id: textAt(created, ["project", "id"]),
    revision: textAt(created, ["project", "revision"]),
  };
};

/**
 * One run on a fresh, set-up Node: the clock runs from the story's first
 * step to the verifier's pass.
 * @param {VerifiedStory} story @param {Options["product"]} product
 * @returns {Promise<Sample>}
 */
const once = async ({ act, prepare, story }, product) => {
  const ready = await readyNode({ prepare, product });
  try {
    const began = Date.now();
    const own = await act(ready);
    await runVerifier(ready.fixture, story, own ?? {});
    return { ms: Date.now() - began, settings: ready.settings };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * The KPI of a story its verifier judges: `runs` runs in turn, each a
 * `sample` on its own fresh root that runs the story's verifier. It names
 * the story it verifies, so a check can tell which KPIs run their story's
 * own verifier.
 * @param {Readonly<{ note: string; series: string; story: string }>} story the story, what one run does and the series its clock fills
 * @param {(product: Options["product"]) => Promise<Sample>} sample
 * @returns {((options: Options) => Promise<Measured>) & Readonly<{ verifies: string }>}
 */
export const verifiedRuns = (story, sample) =>
  verifying(story.story, async ({ product, runs }) => {
    const loads = /** @type {number[]} */ ([]);
    const samples = await Array.from({ length: runs }).reduce(
      (/** @type {Promise<Sample[]>} */ previous) =>
        previous.then(async (done) => {
          loads.push(load1());
          return [...done, await sample(product)];
        }),
      Promise.resolve([]),
    );
    return {
      executor: "codex-cli (stand-in agent)",
      loads,
      notes: [story.note],
      series: [
        seriesOf(
          story.series,
          "ms",
          samples.map(({ ms }) => ms),
        ),
      ],
      settings: [...new Set(samples.flatMap(({ settings }) => settings))],
    };
  });

/**
 * The KPI of a verified story: each run is a fresh, set-up Node (`once`).
 * @param {VerifiedStory} story
 */
export const verifiedKpi = (story) =>
  verifiedRuns(story, (product) => once(story, product));
