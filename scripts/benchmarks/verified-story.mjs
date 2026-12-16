import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

import { load1, seriesOf } from "./kpi-result.mjs";
import { cli, readyNode, tearDown, textAt } from "./measure-node.mjs";
import { at, REPOSITORY_ROOT, StoryFailure } from "./onboarding-drive.mjs";

/**
 * A KPI whose story its own verifier judges: each run is a fresh, set-up
 * Node, where the story's steps run through the public CLI and the story's
 * verifier (`stories/verifiers/<story>.mjs`) then reads the outcome back
 * through the same CLI. A verifier failure fails the story; a verifier that
 * cannot judge, or crashes, blocks it.
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure.mjs").Measured} Measured
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ ms: number; settings: ReadonlyArray<string> }>} Sample one run's time and the settings its Node needed
 * @typedef {Readonly<{ act: (ready: Ready) => Promise<Readonly<Record<string, string>> | void>; note: string; prepare?: (fixture: Guarded) => Promise<void>; series: string; story: string }>} VerifiedStory the story, its steps before the verifier (resolving with any environment the verifier needs beyond the fixture's), the series its clock fills, what one run does, and any step on the fixture before its Node first starts
 */

/** A story's verifier. @param {string} story */
export const verifierOf = (story) =>
  join(REPOSITORY_ROOT, `scripts/benchmarks/stories/verifiers/${story}.mjs`);

/**
 * The verifier's verdict from its exit code and JSON line: a pass resolves,
 * a failure fails the story, anything else blocks it.
 * @param {string} story @param {Readonly<{ code: number | null; stderr: string; stdout: string }>} exit
 */
export const verdictOf = (story, { code, stderr, stdout }) => {
  if (code === 0) return;
  const line = stdout.trim().split("\n").at(-1) ?? "";
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    parsed = undefined;
  }
  const reason = String(at(parsed, ["reason"]) ?? stderr.trim().slice(-300));
  if (code === 1 && at(parsed, ["result"]) === "fail")
    throw new StoryFailure(`the ${story} verifier: ${reason}`);
  throw new Error(
    `the ${story} verifier exited ${String(code)}: ${reason}`.slice(0, 600),
  );
};

/**
 * Runs a story's verifier against the fixture's Node, with the fixture's
 * environment, so `MAIA_BENCH_CLI` names its CLI, and the story's own.
 * @param {Guarded} fixture @param {string} story
 * @param {Readonly<Record<string, string>>} own @returns {Promise<void>}
 */
const verified = (fixture, story, own) => {
  const child = spawn(process.execPath, [verifierOf(story)], {
    cwd: fixture.repository,
    env: { ...fixture.environment, ...own },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr] = [child.stdout.toArray(), child.stderr.toArray()];
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      Promise.all([stdout, stderr])
        .then(([out, error]) => {
          verdictOf(story, {
            code,
            stderr: Buffer.concat(error).toString("utf8"),
            stdout: Buffer.concat(out).toString("utf8"),
          });
          resolve();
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
    await verified(ready.fixture, story, own ?? {});
    return { ms: Date.now() - began, settings: ready.settings };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * The KPI of a verified story: `runs` runs, each on its own fresh root. It
 * names the story it verifies, so a check can tell which KPIs run their
 * story's own verifier.
 * @param {VerifiedStory} story
 * @returns {((options: Options) => Promise<Measured>) & Readonly<{ verifies: string }>}
 */
export const verifiedKpi = (story) =>
  Object.assign(
    async (/** @type {Options} */ { product, runs }) => {
      const loads = /** @type {number[]} */ ([]);
      const samples = await Array.from({ length: runs }).reduce(
        (/** @type {Promise<Sample[]>} */ previous) =>
          previous.then(async (done) => {
            loads.push(load1());
            return [...done, await once(story, product)];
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
    },
    { verifies: story.story },
  );
