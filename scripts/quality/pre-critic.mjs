import console from "node:console";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";

import { CANARY_PLAN } from "../benchmarks/canary-verify.mjs";
import { KPIS } from "../benchmarks/measure.mjs";
import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { descriptionTrailerValues } from "../lib/commit-message.mjs";
import { runCommand, runRepositoryGit } from "../lib/process.mjs";
import { metricsDirectory } from "../metrics/history/history.mjs";
import {
  acceptanceTrailer,
  parseAcceptances,
} from "../metrics/verdict/acceptance.mjs";

import {
  describeScope,
  localChangedPaths,
  resolveChangeScope,
  runGit,
} from "./change-scope.mjs";
import { defaultBase } from "./check-changed.mjs";
import {
  acceptanceKeys,
  commitLog,
  missingTrailers,
} from "./description-trailers.mjs";
import { coveringStamp } from "./gate-stamp.mjs";
import { changeGrowth, failLines } from "./growth.mjs";

/**
 * The hygiene a critic would send back, checked before a builder asks for a
 * review and reported all at once: `node scripts/quality/pre-critic.mjs
 * <description-file> [--base <ref>]`, with the pull request description
 * the merge queue squashes with. It checks that the description
 * - names its row (`Row <id>`, or a `No row: <reason>` line) and its proof,
 *   a test file or a story;
 * - keeps every acceptance trailer in its last paragraph, which must read
 *   the same to `git interpret-trailers --parse`;
 * - holds every acceptance the squash needs: each one its commits carry
 *   (description-trailers.mjs), `Growth-Accepted` past the growth budget
 *   (growth.mjs), and a `Metrics-Accepted` line for each metric that fails
 *   in the comparison of HEAD that `pnpm check:changed` stored when the
 *   change reaches a package.
 * It runs the generated-file checks (the CLI command tree, llms.txt, the
 * replay fixtures) and requires a full `pnpm check:changed` pass on HEAD's
 * tree (its stamp, gate-stamp.mjs), which linted, typechecked, built and
 * tested every package the change affects. It builds and measures nothing.
 */

/** @typedef {Readonly<{ key: string; verdict: string }>} Row */

const rowPattern =
  /\bRow `?(?:[a-z][\da-z-]*\.[\da-z.-]*[\da-z]|[A-Z][\dA-Z]*-[\dA-Z.-]*[\dA-Z])\b|^No row: \S/mu;
const proofPatterns = [
  /[\w./-]+\.test\.[cm]?[jt]sx?\b/u,
  /`[\w.-]+` stor(?:y|ies)\b/u,
  /\bstor(?:y|ies) `?(?:[\w.-]+`|[A-Z][\dA-Z]*-[\dA-Z-]+)/u,
];
const keyLine = new RegExp(`^(${acceptanceKeys.join("|")})[\\t ]*:`, "gimu");

/** @param {string} value */
const collapse = (value) => value.trim().replaceAll(/\s+/gu, " ");

/** @param {string} text */
const paragraphs = (text) =>
  text
    .replaceAll("\r\n", "\n")
    .trim()
    .split(/\n[\t ]*\n/u);

/**
 * The values of a key in `git interpret-trailers --parse` output.
 * @param {string} parsed @param {string} key
 */
const parsedValues = (parsed, key) =>
  parsed
    .split("\n")
    .flatMap((line) => {
      const separator = line.indexOf(":");
      return line.slice(0, separator).toLowerCase() === key.toLowerCase()
        ? [collapse(line.slice(separator + 1))]
        : [];
    })
    .toSorted();

/**
 * What the description lacks: its row, its proof, and acceptance trailers
 * the squash keeps the way Git reads them.
 * @param {string} description
 * @param {string} parsed `git interpret-trailers --parse` of the description
 * @returns {ReadonlyArray<string>}
 */
export const descriptionFindings = (description, parsed) => [
  ...(rowPattern.test(description)
    ? []
    : [
        "Name the row: `Row <id>` (`Row sess.fork`), or a `No row: <reason>` line.",
      ]),
  ...(proofPatterns.some((pattern) => pattern.test(description))
    ? []
    : [
        "Name the proof: a test file (`name.test.ts`) or a story (the `fork` story).",
      ]),
  ...paragraphs(description)
    .slice(0, -1)
    .flatMap((paragraph) => [...paragraph.matchAll(keyLine)])
    .map(
      ([, key]) =>
        `A ${String(key)} line sits outside the last paragraph, where the squash drops it: move it there.`,
    ),
  ...acceptanceKeys.flatMap((key) => {
    const queue = descriptionTrailerValues(description, key)
      .map(collapse)
      .toSorted();
    return JSON.stringify(queue) === JSON.stringify(parsedValues(parsed, key))
      ? []
      : [
          `git interpret-trailers reads ${key} differently from the merge queue: keep the last paragraph trailers alone, each wrapped line indented.`,
        ];
  }),
];

/**
 * A `Metrics-Accepted` line for each metric that fails and that the
 * description does not accept.
 * @param {ReadonlyArray<Row>} rows @param {string} description
 * @returns {ReadonlyArray<string>}
 */
export const metricsFindings = (rows, description) => {
  const accepted = parseAcceptances(
    descriptionTrailerValues(description, acceptanceTrailer).join("\n"),
  );
  return rows
    .filter(({ key, verdict }) => verdict === "fail" && !accepted.has(key))
    .map(
      ({ key }) =>
        `Add to the last paragraph: ${acceptanceTrailer}: ${key} <reason>`,
    );
};

/** @typedef {Readonly<{ head?: Readonly<{ dirty?: boolean; revision?: string }>; rows?: ReadonlyArray<Row> }>} StoredComparison */

/** @param {string} path @returns {StoredComparison} */
const readComparison = (path) => {
  /** @type {unknown} */
  const document = JSON.parse(readFileSync(path, "utf8"));
  return /** @type {StoredComparison} */ (document);
};

/**
 * The rows of the newest clean comparison of `head` that `pnpm
 * check:changed` stored, or none.
 * @param {string} root @param {string} head
 * @returns {ReadonlyArray<Row> | undefined}
 */
const storedRows = (root, head) => {
  const directory = join(root, metricsDirectory);
  const suffix = `-${head.slice(0, 12)}.json`;
  return (existsSync(directory) ? readdirSync(directory) : [])
    .filter((name) => name.startsWith("compare-") && name.endsWith(suffix))
    .map((name) => join(directory, name))
    .toSorted((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)
    .map((path) => readComparison(path))
    .find(
      (document) =>
        document.head?.revision === head && document.head.dirty === false,
    )?.rows;
};

/** Each script writes nothing; the note names the file and its writer. */
const generatedChecks = [
  {
    arguments: ["--check"],
    note: "the CLI command tree: `pnpm --filter @maiaos/cli pins:write`",
    script: "apps/cli/scripts/command-tree.mjs",
  },
  {
    arguments: ["--check"],
    note: "llms.txt: `node scripts/quality/llms-files.mjs`",
    script: "scripts/quality/llms-files.mjs",
  },
  {
    arguments: [],
    note: "the replay fixtures: services/node/scripts/record-harness-fixtures.mjs",
    script: "services/node/scripts/harness-fixture-scan.mjs",
  },
];

/** @param {string} root @returns {ReadonlyArray<string>} */
const generatedFindings = (root) =>
  generatedChecks.flatMap(({ arguments: arguments_, note, script }) =>
    runCommand({
      arguments: [join(root, script), ...arguments_],
      command: process.execPath,
      cwd: root,
    }).status === 0
      ? []
      : [`Regenerate ${note}`],
  );

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) => {
  const result = runGit(root, arguments_);
  if (result.status !== 0) {
    throw new Error(`git ${arguments_.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
};

const toLastParagraph = "Add to the last paragraph:";

/**
 * Every acceptance the squash needs and the description lacks.
 * @param {Readonly<{ base: string; description: string; head: string; root: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const acceptanceFindings = ({ base, description, head, root }) => {
  const { net } = changeGrowth(root, base, "");
  const growthAccepted = descriptionTrailerValues(
    description,
    "Growth-Accepted",
  );
  const rows = storedRows(root, head);
  return [
    ...missingTrailers(commitLog(root, base), description).map(
      (line) => `${toLastParagraph} ${line}`,
    ),
    ...(net > failLines && growthAccepted.length === 0
      ? [
          `${toLastParagraph} Growth-Accepted: <reason> (net +${String(net)} source lines, budget +${String(failLines)})`,
        ]
      : []),
    ...metricsFindings(rows ?? [], description),
  ];
};

/**
 * Whether the full gate passed on HEAD's clean tree, which tested every
 * package the change affects.
 * @param {Readonly<{ base: string; head: string; root: string }>} input
 * @returns {Readonly<{ findings: ReadonlyArray<string>; passed: ReadonlyArray<string> }>}
 */
const gateFindings = ({ base, head, root }) => {
  const scope = describeScope(
    resolveChangeScope({ base, environment: process.env, root }),
  );
  // The quick checks leave a stamp too; the full gate alone times its pass.
  const stamp = coveringStamp({ base, root, sha: head });
  const at = stamp?.seconds === undefined ? undefined : stamp.at;
  const dirty = git(root, ["status", "--porcelain"]).trim() !== "";
  return {
    findings: [
      ...(dirty
        ? [
            "Commit or remove the uncommitted changes: the critic reviews commits.",
          ]
        : []),
      ...(at === undefined
        ? [
            `Run \`pnpm check:changed\` on this commit: no full pass on HEAD's tree is recorded, and it lints, typechecks, builds and tests ${scope}.`,
          ]
        : []),
    ],
    passed:
      at === undefined
        ? []
        : [`The full gate passed on HEAD's tree at ${at}: ${scope}.`],
  };
};

const stories = "scripts/benchmarks/stories";
const planFile = "scripts/benchmarks/canary-verify.mjs";

/**
 * The story IDs a version of the canary-verify source plans.
 * @param {string} source @returns {ReadonlyArray<string>}
 */
export const plannedIn = (source) =>
  [
    ...(
      /export const CANARY_PLAN = \{(?<plan>[^}]*)\};/u.exec(source)?.groups
        ?.plan ?? ""
    ).matchAll(/^\s+(?:\["([\w-]+)"\]|([\w-]+)):/gmu),
  ].map(([, quoted, bare]) => quoted ?? bare ?? "");

/**
 * The stories a change touches: a changed benchmark file named for one
 * (its YAML, its verifier, `<id>.mjs` or `<id>-story.mjs`), and a story
 * the change adds to the canary plan.
 * @param {Readonly<{ added: ReadonlyArray<string>; ids: ReadonlyArray<string>; paths: ReadonlyArray<string> }>} input
 * @returns {ReadonlyArray<string>}
 */
export const touchedStories = ({ added, ids, paths }) => {
  const named = new Set(
    paths
      .filter((path) => path.startsWith("scripts/benchmarks/"))
      .map((path) =>
        basename(path).replace(/(?:-story)?(?:\.test)?\.\w+$/u, ""),
      ),
  );
  return ids.filter((id) => named.has(id) || added.includes(id));
};

/** @param {string} id @param {string} source @param {string} tests */
const plantedIn = (id, source, tests) => {
  if (tests.includes(`verify("${id}"`)) return "its own planted-mistake test";
  return tests.includes(`"${id}"`) || source.includes("settledNode();")
    ? "the shared missing-outcome mutation alone"
    : "no planted-mistake test";
};

/**
 * Whether canary verification runs a touched story's own verifier, and
 * whether the verifier tests plant a mistake it must catch: a test of its
 * own, or the shared missing-outcome mutation alone.
 * @param {Readonly<{ id: string; planned: boolean; runsVerifier: boolean; source: string; tests: string }>} story
 */
export const storyNote = ({ id, planned, runsVerifier, source, tests }) => {
  if (!planned)
    return `${id}: not in the canary plan; canary verification never runs it.`;
  return `${id}: canary verification ${runsVerifier ? "runs" : "does not run"} its own verifier; verifier tests: ${plantedIn(id, source, tests)}.`;
};

/** Whether canary verification's KPI for a story runs its verifier. @param {string} id */
const runsOwnVerifier = (id) => {
  const measure = KPIS[id]?.measure;
  return (
    measure !== undefined && "verifies" in measure && measure.verifies === id
  );
};

/** @param {string} root @param {string} base @returns {ReadonlyArray<string>} */
const storyNotes = (root, base) => {
  const changed = localChangedPaths(root, base);
  const paths = "error" in changed ? [] : changed.paths;
  const mergeBase = git(root, ["merge-base", base, "HEAD"]).trim();
  const before = runGit(root, ["show", `${mergeBase}:${planFile}`]);
  const plan = Object.keys(CANARY_PLAN);
  const ids = readdirSync(join(root, stories))
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => name.slice(0, -".yaml".length));
  const tests = readFileSync(join(root, stories, "verifiers.test.mjs"), "utf8");
  return touchedStories({
    added: plan.filter((id) => !plannedIn(before.stdout).includes(id)),
    ids,
    paths,
  }).map((id) => {
    return storyNote({
      id,
      planned: plan.includes(id),
      runsVerifier: runsOwnVerifier(id),
      source: readFileSync(
        join(root, stories, "verifiers", `${id}.mjs`),
        "utf8",
      ),
      tests,
    });
  });
};

/**
 * Every finding for HEAD and the description, and what passed.
 * @param {Readonly<{ base: string; description: string; root: string }>} input
 */
export const preCritic = ({ base, description, root }) => {
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const parsed = runRepositoryGit({
    arguments: ["interpret-trailers", "--parse"],
    cwd: root,
    input: description,
  }).stdout;
  const gate = gateFindings({ base, head, root });
  return {
    findings: [
      ...descriptionFindings(description, parsed),
      ...acceptanceFindings({ base, description, head, root }),
      ...gate.findings,
      ...generatedFindings(root),
    ],
    passed: [...gate.passed, ...storyNotes(root, base)],
  };
};

/** @param {ReadonlyArray<string>} arguments_ */
const parseArguments = (arguments_) => {
  const [file, option, base, ...rest] = arguments_;
  if (
    file !== undefined &&
    !file.startsWith("--") &&
    rest.length === 0 &&
    (option === undefined || (option === "--base" && base !== undefined))
  ) {
    return { base, file };
  }
  throw new Error(
    "Usage: node scripts/quality/pre-critic.mjs <description-file> [--base <ref>]",
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    const { base = defaultBase(repositoryRoot), file } = parseArguments(
      process.argv.slice(2),
    );
    const { findings, passed } = preCritic({
      base,
      description: readFileSync(file, "utf8"),
      root: repositoryRoot,
    });
    passed.forEach((line) => {
      console.info(`ok ${line}`);
    });
    findings.forEach((line) => {
      console.error(`FIX ${line}`);
    });
    console.info(
      findings.length === 0
        ? "Ready for a critic."
        : `${String(findings.length)} finding(s) to fix before asking for a critic.`,
    );
    process.exitCode = findings.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
