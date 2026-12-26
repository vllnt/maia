import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { messageOf } from "./harness/measure-node.mjs";
import {
  commitOf,
  installProduct,
  KPIS,
  measureParsed,
  parseArguments,
  redact,
  SPEC,
  STORY_KPIS,
  valueAt,
  withStories,
} from "./measure.mjs";
import { at, REPOSITORY_ROOT } from "./onboarding/drive.mjs";
import { writeKpiResult } from "./runs/kpi-result.mjs";
import { changedConfig, providerConfigDigest } from "./security/sandbox.mjs";

/**
 * Proves a published build against the user stories, as a user gets it:
 * `--from` (the `canary` dist-tag by default) installs `@maiaos/cli` and
 * `@maiaos/node` from the registry into a sandbox once, and each story's KPI
 * (`measure.mjs`) then runs that exact version against the stand-in agent,
 * each on its own fresh root, through its own steps. A story passes when
 * every step did what the story expects and every budget that judges it
 * holds; a step that went wrong or a missed budget fails it, and a step
 * that could not run blocks it. Each story keeps the Node settings it
 * needed beyond a user's default. A pass on a default Node proves the
 * story; a pass with such a setting does not, and coverage counts it apart,
 * out of the whole story catalogue, and by tag.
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
 * @typedef {import("./runs/kpi-result.mjs").KpiResult} KpiResult
 * @typedef {import("./runs/kpi-result.mjs").Verdict} Verdict
 * @typedef {"blocked" | "fail" | "pass"} Outcome
 * @typedef {import("./runs/kpi-result.mjs").Product} Product
 * @typedef {import("./measure.mjs").Installed} Installed
 * @typedef {Readonly<{ budgets: ReadonlyArray<Verdict>; changed: ReadonlyArray<string>; id: string; reason?: string; result?: KpiResult; seconds: number; settings: ReadonlyArray<string>; tags: ReadonlyArray<string>; title: string; verdict: Outcome }>} StoryRun one story's outcome, its evidence, the Node settings it needed beyond a user's default, and the provider files that changed during it
 * @typedef {Readonly<{ from: string; out: string | undefined; runs?: string; stories: ReadonlyArray<string> }>} VerifyOptions
 * @typedef {Readonly<{ before: ReadonlyMap<string, string>; installed: Installed; runs?: string | undefined }>} StoryContext the provider digest before the run, the installed build and the `--runs` override
 * @typedef {Readonly<{ product: Product; runs: ReadonlyArray<StoryRun>; startedAt: string }>} Verified
 * @typedef {Readonly<{ budgets: ReadonlyArray<Verdict>; id: string; reason?: string; result?: string; seconds: number; settings: ReadonlyArray<string>; tags: ReadonlyArray<string>; title: string; verdict: Outcome }>} CoveredStory
 * @typedef {Readonly<{ id: string; tags: ReadonlyArray<string> }>} CatalogueStory
 * @typedef {Readonly<{ measurable: number; passed: number; proven: number; run: number; total: number }>} Counts `total` the catalogue's stories, `measurable` those with a KPI, `run` those this run ran, `proven` those that passed with no setting beyond a user's default
 * @typedef {Readonly<{ busyHost: boolean; capabilities: ReadonlyArray<Counts & Readonly<{ tag: string }>>; counts: Counts; product: Product; providerConfig: "changed" | "unchanged"; schema: "maia.bench.coverage/v1"; scripts: string; startedAt: string; stories: ReadonlyArray<CoveredStory> }>} Coverage `scripts` the commit whose stories and runner ran, which may differ from the build's
 */

export const COVERAGE_SCHEMA = /** @type {const} */ ("maia.bench.coverage/v1");

/**
 * The stories a canary run proves by default, each with the KPI arguments
 * that keep the whole run under a CI job's half hour: these, and each
 * story whose KPI module exports `canary`. A story with a KPI joins with
 * `--stories` and the KPI's own defaults.
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
export const CANARY_PLAN = withStories(
  {
    ["audit-trail"]: ["--runs", "1"],
    ["backup-and-restore"]: ["--runs", "1"],
    ["client-gone"]: ["--runs", "3"],
    ["confirm-before-change"]: ["--runs", "1"],
    ["first-run"]: ["--runs", "1"],
    fork: ["--runs", "1"],
    ["node-reach"]: ["--runs", "1"],
    ["node-settings"]: ["--runs", "1"],
    ["parallel-sessions"]: ["--runs", "1"],
    ["provider-connect"]: ["--runs", "2"],
    ["release-channels"]: ["--runs", "1"],
    ["remote-node"]: ["--runs", "1"],
    ["restore-source-stopped"]: ["--runs", "1"],
    ["resume-after-kill"]: ["--runs", "5"],
    ["resume-after-restart"]: ["--runs", "5"],
    sandbox: ["--runs", "1"],
    secrets: ["--runs", "1"],
    ["self-setup"]: ["--runs", "2"],
    ["session-worktrees"]: ["--runs", "1"],
    ["start-and-send"]: ["--runs", "5", "--warmup", "1"],
    steer: ["--runs", "5", "--warmup", "1"],
  },
  STORY_KPIS.flatMap(({ canary, id }) =>
    canary === undefined ? [] : [/** @type {const} */ ([id, canary])],
  ),
);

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
 * A finished KPI's outcome: failed when a step went wrong, blocked when a
 * step could not run or no budget applied, failed when the KPI missed a
 * budget.
 * @param {KpiResult} result @returns {Readonly<{ reason?: string; verdict: Outcome }>}
 */
export const outcomeOf = (result) => {
  if (result.failed !== undefined)
    return { reason: result.failed, verdict: "fail" };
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

const STORIES = join(REPOSITORY_ROOT, "scripts/benchmarks/stories");

/** A story's YAML. @param {string} id @returns {unknown} */
const storyYaml = (id) =>
  parse(readFileSync(join(STORIES, `${id}.yaml`), "utf8"));

/** A story's tags. @param {unknown} story */
const tagsOf = (story) => {
  const tags = at(story, ["tags"]);
  return Array.isArray(tags) ? tags.map(String) : [];
};

/** A story's title and tags. @param {string} id */
const storyOf = (id) => {
  const story = storyYaml(id);
  return { tags: tagsOf(story), title: String(at(story, ["title"])) };
};

/** Every story of the catalogue, with its tags. @returns {CatalogueStory[]} */
export const catalogue = () =>
  readdirSync(STORIES)
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => name.slice(0, -".yaml".length))
    .toSorted()
    .map((id) => ({ id, tags: tagsOf(storyYaml(id)) }));

/**
 * The counts of a set of catalogue stories: those with a KPI, those that
 * ran, passed, and passed on a user's default Node.
 * @param {ReadonlyArray<CatalogueStory>} stories @param {ReadonlyArray<StoryRun>} runs
 * @returns {Counts}
 */
export const countsOf = (stories, runs) => {
  const ids = new Set(stories.map(({ id }) => id));
  const ran = runs.filter(({ id }) => ids.has(id));
  const passed = ran.filter(({ verdict }) => verdict === "pass");
  return {
    measurable: stories.filter(({ id }) => KPIS[id] !== undefined).length,
    passed: passed.length,
    proven: passed.filter(({ settings }) => settings.length === 0).length,
    run: ran.length,
    total: stories.length,
  };
};

/**
 * The counts of each tag of the catalogue.
 * @param {ReadonlyArray<CatalogueStory>} stories @param {ReadonlyArray<StoryRun>} runs
 */
export const capabilitiesOf = (stories, runs) =>
  [...new Set(stories.flatMap(({ tags }) => tags))].toSorted().map((tag) => ({
    tag,
    ...countsOf(
      stories.filter(({ tags }) => tags.includes(tag)),
      runs,
    ),
  }));

/**
 * One story of the coverage: its run without the result itself, which
 * `files` names.
 * @param {StoryRun} run @param {ReadonlyMap<string, string>} files
 * @returns {CoveredStory}
 */
const coveredStory = (
  { budgets, id, reason, seconds, settings, tags, title, verdict },
  files,
) => ({
  budgets,
  id,
  ...(reason === undefined ? {} : { reason }),
  ...(files.has(id) ? { result: files.get(id) } : {}),
  seconds,
  settings,
  tags,
  title,
  verdict,
});

/**
 * The run's coverage: the build and the scripts' commit, each story with
 * its outcome, evidence (its budget verdicts and result file) and settings,
 * and the counts out of the whole catalogue, in all and by tag.
 * @param {Readonly<{ files: ReadonlyMap<string, string>; product: Product; runs: ReadonlyArray<StoryRun>; scripts: string; startedAt: string; stories: ReadonlyArray<CatalogueStory> }>} run
 * @returns {Coverage}
 */
export const coverageOf = ({
  files,
  product,
  runs,
  scripts,
  startedAt,
  stories,
}) => ({
  busyHost: runs.some(({ result }) => result?.busyHost === true),
  capabilities: capabilitiesOf(stories, runs),
  counts: countsOf(stories, runs),
  product,
  providerConfig: runs.some(({ changed }) => changed.length > 0)
    ? "changed"
    : "unchanged",
  schema: COVERAGE_SCHEMA,
  scripts,
  startedAt,
  stories: runs.map((run) => coveredStory(run, files)),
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
const rowOf = ({ budgets, id, reason, result, seconds, settings, verdict }) => {
  const budget =
    budgets.length === 0
      ? (reason ?? "")
      : budgets.map((item) => budgetCell(item, result)).join("; ");
  const node = settings.length === 0 ? "default" : String(settings.length);
  return `| ${id} | ${verdict} | ${budget.replaceAll("|", "/")} | ${node} | ${seconds.toFixed(0)} s |`;
};

/** The counts as a sentence. @param {Counts} counts */
const countLine = ({ measurable, passed, proven, run, total }) =>
  `${String(run)} of ${String(total)} catalogue stories ran (${String(measurable)} have a KPI); ${String(proven)} proven on a default Node, ${String(passed - proven)} more passed only with a setting beyond a user's default.`;

/** The settings beyond a user's default, each once. @param {ReadonlyArray<StoryRun>} runs */
const settingLines = (runs) => {
  const settings = [...new Set(runs.flatMap((run) => run.settings))];
  return settings.length === 0
    ? ["Every story ran on a default Node."]
    : [
        "Node settings beyond a user's default (the Node column counts them):",
        "",
        ...settings.map(
          (setting) =>
            `- ${setting} (${runs
              .filter((run) => run.settings.includes(setting))
              .map(({ id }) => id)
              .join(", ")})`,
        ),
      ];
};

/** The tags with a story that ran, as a table. @param {Coverage["capabilities"]} capabilities */
const tagLines = (capabilities) => [
  "| Tag | Stories | Ran | Proven | Passed with settings |",
  "| --- | --- | --- | --- | --- |",
  ...capabilities
    .filter(({ run }) => run > 0)
    .map(
      ({ passed, proven, run, tag, total }) =>
        `| ${tag} | ${String(total)} | ${String(run)} | ${String(proven)} | ${String(passed - proven)} |`,
    ),
  "",
  `No story ran for: ${capabilities
    .filter(({ run }) => run === 0)
    .map(({ tag }) => tag)
    .join(", ")}.`,
];

/** The build and the scripts' commit. @param {Product} product @param {string} scripts */
const buildLine = (product, scripts) =>
  `\`@maiaos/cli\` ${product.versions.cli} and \`@maiaos/node\` ${product.versions.node} from \`${product.from}\`, built from commit \`${product.commit.slice(0, 12)}\`; the stories and runner ran from commit \`${scripts.slice(0, 12)}\`${scripts.endsWith("-dirty") ? " with uncommitted changes" : ""}.`;

/**
 * The run as Markdown: the build and the scripts' commit, the counts, a
 * table of story, verdict against budget, settings and time, the settings
 * themselves, and the counts by tag.
 * @param {Coverage} coverage @param {ReadonlyArray<StoryRun>} runs
 */
export const summaryOf = (
  { busyHost, capabilities, counts, product, providerConfig, scripts },
  runs,
) =>
  [
    `## Canary verification: ${product.versions.cli}`,
    "",
    buildLine(product, scripts),
    "",
    `${countLine(counts)}${busyHost ? " The host was busy." : ""}`,
    "",
    "| Story | Verdict | Budget or reason | Node | Time |",
    "| --- | --- | --- | --- | --- |",
    ...runs.map(rowOf),
    "",
    ...settingLines(runs),
    "",
    ...tagLines(capabilities),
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
    settings: result?.settings ?? [],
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
  const coverage = coverageOf({
    files,
    product,
    runs,
    scripts: commitOf(),
    startedAt,
    stories: catalogue(),
  });
  const summary = summaryOf(coverage, runs);
  if (out !== undefined) {
    const json = `${JSON.stringify(coverage, undefined, 2)}\n`;
    const options = { flag: "wx", mode: 0o600 };
    writeFileSync(join(out, "coverage.json"), json, options);
    writeFileSync(join(out, "summary.md"), summary, options);
  }
  return { coverage, summary };
};

/** Runs the stories, prints the summary, writes the files with `--out`, and exits 1 unless every story it ran passed. */
const main = async () => {
  const options = parseVerifyArguments(process.argv.slice(2));
  const { coverage, summary } = written(
    await verifyCanary(options),
    options.out,
  );
  process.stdout.write(summary);
  if (coverage.counts.passed !== coverage.counts.run) process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
