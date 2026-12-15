import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { writeKpiResult } from "./kpi-result.mjs";
import {
  installProduct,
  KPIS,
  measureParsed,
  parseArguments,
  redact,
  SPEC,
} from "./measure.mjs";
import { messageOf } from "./measure-node.mjs";
import { at, REPOSITORY_ROOT } from "./onboarding-drive.mjs";
import { changedConfig, providerConfigDigest } from "./sandbox.mjs";

/**
 * Proves a published build against the user stories, as a user gets it:
 * `--from` (the `canary` dist-tag by default) installs `@maiaos/cli` and
 * `@maiaos/node` from the registry into a sandbox once, and each story's KPI
 * (`measure.mjs`) then runs that exact version against the stand-in agent,
 * each on its own fresh root. A story passes when it finished and every
 * budget that judges it holds; a missed budget fails it, and a step that
 * did not finish blocks it. Each story keeps its tags, so the summary
 * lists the capabilities every story of that tag proved.
 *
 * The run reads the real home's coding-agent configuration
 * (`providerConfigDigest`) before it starts and after each story: a change
 * fails that story and ends the run.
 *
 *   pnpm canary:verify [--from <dist-tag or version>] [--stories a,b] [--runs <n>] [--out <folder>]
 *
 * With `--out`, it writes each KPI result, `coverage.json` and `summary.md`
 * (Markdown, for a CI job summary). It exits 1 unless every story passed.
 *
 * @typedef {import("./kpi-result.mjs").KpiResult} KpiResult
 * @typedef {import("./kpi-result.mjs").Verdict} Verdict
 * @typedef {"blocked" | "fail" | "pass"} Outcome
 * @typedef {import("./kpi-result.mjs").Product} Product
 * @typedef {import("./measure.mjs").Installed} Installed
 * @typedef {Readonly<{ budgets: ReadonlyArray<Verdict>; changed: ReadonlyArray<string>; id: string; reason?: string; result?: KpiResult; seconds: number; tags: ReadonlyArray<string>; title: string; verdict: Outcome }>} StoryRun one story's outcome, its evidence, and the provider files that changed during it
 * @typedef {Readonly<{ from: string; out: string | undefined; runs?: string; stories: ReadonlyArray<string> }>} VerifyOptions
 * @typedef {Readonly<{ before: ReadonlyMap<string, string>; installed: Installed; runs?: string | undefined }>} StoryContext the provider digest before the run, the installed build and the `--runs` override
 * @typedef {Readonly<{ product: Product; runs: ReadonlyArray<StoryRun>; startedAt: string }>} Verified
 * @typedef {Readonly<{ budgets: ReadonlyArray<Verdict>; id: string; reason?: string; result?: string; seconds: number; tags: ReadonlyArray<string>; title: string; verdict: Outcome }>} CoveredStory
 * @typedef {Readonly<{ busyHost: boolean; capabilities: Readonly<{ proven: ReadonlyArray<string>; unproven: ReadonlyArray<string> }>; passed: number; product: Product; providerConfig: "changed" | "unchanged"; schema: "maia.bench.coverage/v1"; startedAt: string; stories: ReadonlyArray<CoveredStory>; total: number }>} Coverage
 */

export const COVERAGE_SCHEMA = /** @type {const} */ ("maia.bench.coverage/v1");

/**
 * The stories a canary run proves by default, each with the KPI arguments
 * that keep the whole run under a CI job's half hour. A story with a KPI
 * joins with `--stories` and the KPI's own defaults.
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
export const CANARY_PLAN = {
  ["first-run"]: ["--runs", "1"],
  ["resume-after-kill"]: ["--runs", "3"],
  ["resume-after-restart"]: ["--runs", "3"],
  ["start-and-send"]: ["--runs", "5", "--warmup", "1"],
  steer: ["--runs", "5", "--warmup", "1"],
};

/** The value after `flag`, undefined when absent. @param {ReadonlyArray<string>} argv @param {string} flag */
const valueAt = (argv, flag) => {
  const index = argv.indexOf(flag);
  if (index === -1) return;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--"))
    throw new Error(`${flag} needs a value`);
  return value;
};

const FLAGS = new Set(["--from", "--out", "--runs", "--stories"]);

/**
 * The stories `--stories` names, every story of the plan by default; one
 * without a KPI, or `install`, throws.
 * @param {ReadonlyArray<string>} argv
 */
const storiesOf = (argv) => {
  const stories = (
    valueAt(argv, "--stories") ?? Object.keys(CANARY_PLAN).join(",")
  ).split(",");
  const refused = stories.filter(
    (id) => KPIS[id] === undefined || id === "install",
  );
  if (refused.length > 0)
    throw new Error(
      `no canary story '${String(refused[0])}'; one of ${Object.keys(KPIS)
        .filter((id) => id !== "install")
        .join(", ")}`,
    );
  return stories;
};

/**
 * The run's options. Every story must have a KPI, and `install` needs a
 * person's own signed-in agent, so it never runs here.
 * @param {ReadonlyArray<string>} argv @returns {VerifyOptions}
 */
export const parseVerifyArguments = (argv) => {
  const unknown = argv.filter(
    (value, index) => !FLAGS.has(value) && !FLAGS.has(argv[index - 1] ?? ""),
  );
  if (unknown.length > 0)
    throw new Error(
      `unknown argument '${String(unknown[0])}'; it takes --from, --stories, --runs and --out`,
    );
  const stories = storiesOf(argv);
  const runs = valueAt(argv, "--runs");
  const from = valueAt(argv, "--from") ?? "canary";
  if (!SPEC.test(from))
    throw new Error(
      `--from takes an npm dist-tag or version, such as canary, not '${from}'`,
    );
  return {
    from,
    out: valueAt(argv, "--out"),
    ...(runs === undefined ? {} : { runs }),
    stories,
  };
};

/**
 * A story's KPI arguments against one version: its plan, with `--runs`
 * replaced when the run sets it.
 * @param {string} id @param {string} version @param {string} [runs]
 */
export const storyArguments = (id, version, runs) => {
  const plan = CANARY_PLAN[id] ?? [];
  const kept = plan.filter(
    (value, index) =>
      runs === undefined ||
      (value !== "--runs" && plan[index - 1] !== "--runs"),
  );
  return [
    id,
    ...kept,
    ...(runs === undefined ? [] : ["--runs", runs]),
    "--from",
    version,
  ];
};

/**
 * A finished KPI's outcome: blocked when a step did not finish or no budget
 * applied, failed when the KPI missed a budget.
 * @param {KpiResult} result @returns {Readonly<{ reason?: string; verdict: Outcome }>}
 */
export const outcomeOf = (result) => {
  if (result.blocked !== undefined)
    return { reason: result.blocked, verdict: "blocked" };
  if (result.budgets.length === 0)
    return { reason: "no budget applied", verdict: "blocked" };
  const missed = result.budgets.filter(({ within }) => !within);
  return missed.length === 0
    ? { verdict: "pass" }
    : {
        reason: `over budget: ${missed.map(({ name }) => name).join(", ")}`,
        verdict: "fail",
      };
};

/**
 * A story's outcome once it ran: a change to the real provider
 * configuration fails it, a KPI that threw blocks it, and otherwise its
 * result decides.
 * @param {ReadonlyArray<string>} changed @param {KpiResult | undefined} result @param {string} failure
 * @returns {Readonly<{ reason?: string; verdict: Outcome }>}
 */
export const storyOutcome = (changed, result, failure) => {
  if (changed.length > 0)
    return {
      reason: `a coding agent's configuration changed under the real home: ${changed.join(", ")}`,
      verdict: "fail",
    };
  return result === undefined
    ? { reason: failure, verdict: "blocked" }
    : outcomeOf(result);
};

/** A story's title and tags. @param {string} id */
const storyOf = (id) => {
  /** @type {unknown} */
  const story = parse(
    readFileSync(
      join(REPOSITORY_ROOT, "scripts/benchmarks/stories", `${id}.yaml`),
      "utf8",
    ),
  );
  const tags = at(story, ["tags"]);
  return {
    tags: Array.isArray(tags) ? tags.map(String) : [],
    title: String(at(story, ["title"])),
  };
};

/**
 * The capabilities, by tag: proven when every story with that tag passed.
 * @param {ReadonlyArray<Pick<StoryRun, "tags" | "verdict">>} runs
 */
export const capabilitiesOf = (runs) => {
  const tags = [...new Set(runs.flatMap((run) => run.tags))].toSorted();
  const proven = tags.filter((tag) =>
    runs
      .filter((run) => run.tags.includes(tag))
      .every(({ verdict }) => verdict === "pass"),
  );
  return { proven, unproven: tags.filter((tag) => !proven.includes(tag)) };
};

/**
 * The run's coverage: the build, each story with its outcome and evidence
 * (its budget verdicts and result file), stories passed over total, and the
 * capabilities proven.
 * @param {Readonly<{ files: ReadonlyMap<string, string>; product: Product; runs: ReadonlyArray<StoryRun>; startedAt: string }>} run
 * @returns {Coverage}
 */
export const coverageOf = ({ files, product, runs, startedAt }) => ({
  busyHost: runs.some(({ result }) => result?.busyHost === true),
  capabilities: capabilitiesOf(runs),
  passed: runs.filter(({ verdict }) => verdict === "pass").length,
  product,
  providerConfig: runs.some(({ changed }) => changed.length > 0)
    ? "changed"
    : "unchanged",
  schema: COVERAGE_SCHEMA,
  startedAt,
  stories: runs.map(
    ({ budgets, id, reason, seconds, tags, title, verdict }) => ({
      budgets,
      id,
      ...(reason === undefined ? {} : { reason }),
      ...(files.has(id) ? { result: files.get(id) } : {}),
      seconds,
      tags,
      title,
      verdict,
    }),
  ),
  total: runs.length,
});

/**
 * A measured or budget value in the series' unit, for a person.
 * @param {number} value @param {string} unit
 */
const shown = (value, unit) => {
  if (unit === "ms") return `${(value / 1000).toFixed(1)} s`;
  if (unit === "bytes") return `${(value / 1024 / 1024).toFixed(0)} MiB`;
  return `${value.toFixed(1)} s`;
};

/** One budget verdict for the table. @param {Verdict} verdict @param {KpiResult | undefined} result */
const budgetCell = (verdict, result) => {
  const unit =
    result?.series.find(({ name }) => name === verdict.series)?.unit ?? "s";
  return `${verdict.name} ${verdict.statistic} ${shown(verdict.value, unit)} of ${shown(verdict.limit, unit)}`;
};

/** One story's table row. @param {StoryRun} run */
const rowOf = ({ budgets, id, reason, result, seconds, verdict }) => {
  const budget =
    budgets.length === 0
      ? (reason ?? "")
      : budgets.map((item) => budgetCell(item, result)).join("; ");
  return `| ${id} | ${verdict} | ${budget.replaceAll("|", "/")} | ${seconds.toFixed(0)} s |`;
};

/** @param {ReadonlyArray<string>} tags */
const listOf = (tags) => (tags.length === 0 ? "none" : tags.join(", "));

/**
 * The run as Markdown: the build, a table of story, verdict against budget
 * and time, and the capabilities.
 * @param {Coverage} coverage @param {ReadonlyArray<StoryRun>} runs
 */
export const summaryOf = (
  { busyHost, capabilities, passed, product, providerConfig, total },
  runs,
) =>
  [
    `## Canary verification: ${product.versions.cli}`,
    "",
    `\`@maiaos/cli\` ${product.versions.cli} and \`@maiaos/node\` ${product.versions.node} from \`${product.from}\`, commit \`${product.commit.slice(0, 12)}\`. ${String(passed)} of ${String(total)} stories passed${busyHost ? "; the host was busy" : ""}.`,
    "",
    "| Story | Verdict | Budget | Time |",
    "| --- | --- | --- | --- |",
    ...runs.map(rowOf),
    "",
    `Capabilities proven: ${listOf(capabilities.proven)}. Not proven: ${listOf(capabilities.unproven)}.`,
    ...(providerConfig === "changed"
      ? [
          "",
          "A coding agent's configuration under the real home changed during the run, so the run stopped.",
        ]
      : []),
    "",
  ].join("\n");

/** @param {string} text */
const clean = (text) => redact(text, process.env.HOME);

/**
 * Runs one story against the installed build, then reads the provider
 * configuration again.
 * @param {string} id @param {StoryContext} context
 * @returns {Promise<StoryRun>}
 */
const runStory = async (id, { before, installed, runs }) => {
  const argv = storyArguments(id, installed.record.versions.cli, runs);
  const began = Date.now();
  const measured = await measureParsed(
    argv,
    parseArguments(argv),
    installed,
  ).then(
    (result) => ({ failure: "", result }),
    (/** @type {unknown} */ error) => ({
      failure: clean(messageOf(error)).slice(0, 300),
      result: undefined,
    }),
  );
  const changed = changedConfig(before, providerConfigDigest());
  const { failure, result } = measured;
  return {
    ...storyOf(id),
    budgets: result?.budgets ?? [],
    changed,
    id,
    ...(result === undefined ? {} : { result }),
    seconds: (Date.now() - began) / 1000,
    ...storyOutcome(changed, result, failure),
  };
};

/**
 * Runs each story in order; a change to the real provider configuration
 * ends the run.
 * @param {ReadonlyArray<string>} stories @param {StoryContext} context
 * @returns {Promise<StoryRun[]>}
 */
const runAll = (stories, context) =>
  stories.reduce(
    (/** @type {Promise<StoryRun[]>} */ previous, id) =>
      previous.then(async (done) =>
        done.some(({ changed }) => changed.length > 0)
          ? done
          : [...done, await runStory(id, context)],
      ),
    Promise.resolve(/** @type {StoryRun[]} */ ([])),
  );

/**
 * Installs the build once, then runs the stories. Resolves with the story
 * runs and the install's record.
 * @param {VerifyOptions} options @returns {Promise<Verified>}
 */
export const verifyCanary = async ({ from, runs, stories }) => {
  const startedAt = new Date().toISOString();
  const before = providerConfigDigest();
  const installed = await installProduct(from);
  try {
    const done = await runAll(stories, { before, installed, runs });
    return { product: installed.record, runs: done, startedAt };
  } finally {
    await installed.remove();
  }
};

/**
 * Writes each KPI result, `coverage.json` and `summary.md` into `out`;
 * resolves with the coverage.
 * @param {Verified} verified @param {string | undefined} out
 */
const written = ({ product, runs, startedAt }, out) => {
  /** @type {Map<string, string>} */
  const files = new Map();
  if (out !== undefined) {
    mkdirSync(out, { mode: 0o700, recursive: true });
    runs.forEach(({ id, result }) => {
      if (result !== undefined)
        files.set(id, basename(writeKpiResult(out, result)));
    });
  }
  const coverage = coverageOf({ files, product, runs, startedAt });
  const summary = summaryOf(coverage, runs);
  if (out !== undefined) {
    const json = `${JSON.stringify(coverage, undefined, 2)}\n`;
    const options = { flag: "wx", mode: 0o600 };
    writeFileSync(join(out, "coverage.json"), json, options);
    writeFileSync(join(out, "summary.md"), summary, options);
  }
  return { coverage, summary };
};

/** Runs the stories, prints the summary, writes the files with `--out`, and exits 1 unless every story passed. */
const main = async () => {
  const options = parseVerifyArguments(process.argv.slice(2));
  const { coverage, summary } = written(
    await verifyCanary(options),
    options.out,
  );
  process.stdout.write(summary);
  if (coverage.passed !== coverage.total) process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
