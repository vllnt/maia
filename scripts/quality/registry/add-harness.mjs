import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

/**
 * Add-a-harness check (H7): each registered executor holds every point that
 * adding a harness needs. A finding reads `<where>: [<point>] <executor>:
 * <fix>` and any finding exits 1. The guide: docs/contributing/add-a-harness.mdx.
 *
 * The registered executors: the ids of `EXECUTOR_IDS`
 * (packages/protocol/src/executor/policy.ts) plus the ids an adapter folder
 * registers, so an id that one of them alone names fails its `registry` point.
 * The test executor joins them for its `fixtures` point alone: a test double
 * has no adapter folder and no docs page. The points:
 *
 * - `adapter`: a folder under services/node/src/harness/ registers the id
 *   (`declareCapabilities` and an `id: "<id>"` literal), or the id is an
 *   entry of the ACP registry (`ACP_ENTRIES` in harness/registry/acp.ts, with
 *   `id: EXECUTOR_IDS.<key>` in the entry's folder under executors/ that the
 *   registry imports) and the generic adapter in harness/acp/
 *   registers its entries (H4).
 * - `registry`: the id sits in `EXECUTOR_IDS` and the Node registers it
 *   through an adapter folder or the generic ACP adapter.
 * - `fixtures`: one replay fixture for each scenario in
 *   services/node/src/harness/replay/testing/scenarios.ts (H3).
 * - `docs`: the executor's page, docs/executors/<id>.mdx.
 *
 * An ACP CLI is data, so adding one changes no adapter file (H4): a source of
 * harness/acp/ that spells an executor id or an entry's command fails with
 * an `[acp]` finding.
 *
 * The check reads sources as text, so it runs before any build. A source whose
 * shape it cannot parse fails the check: it never passes on nothing.
 *
 * A point missing today may sit in `add-harness-gaps.json`. Each entry names
 * the executor, the point, the work that closes it and why. An entry
 * that excuses nothing fails, so a point that lands forces its entry out: an
 * entry fails when its point exists, when its executor has no registration,
 * or when it repeats another. A new
 * entry shows in the diff of the data file. Each open gap prints on every run,
 * so a pass never hides one. A `fixtures` entry may name the `scenarios` it
 * excuses: every other scenario then needs its fixture, and a named scenario
 * whose fixture exists fails the entry.
 *
 * Usage: node scripts/quality/registry/add-harness.mjs [root]
 *
 * @typedef {"adapter" | "docs" | "fixtures" | "registry"} Point
 * @typedef {Readonly<{ id: string; points: ReadonlyArray<Point> }>} Executor
 * @typedef {Readonly<{ lacking?: ReadonlyArray<string>; message: string; where: string }>} Absence
 * @typedef {Readonly<{ id: string; point: Point } & Absence>} Missing
 * @typedef {Readonly<{
 *   acp: Readonly<{ commands: ReadonlyArray<string>; ids: ReadonlyArray<string> }> | undefined;
 *   adapters: ReadonlySet<string>;
 *   ids: ReadonlySet<string>;
 *   scenarios: ReadonlyArray<string>;
 *   testExecutor: string | undefined;
 * }>} Facts
 * @typedef {Readonly<{ closedBy: string; executor: string; point: string; reason: string; scenarios?: unknown }>} Gap
 * @typedef {Readonly<{
 *   executors: ReadonlyArray<Executor>;
 *   missing: ReadonlyMap<string, ReadonlyArray<string>>;
 *   scenarios: ReadonlyArray<string>;
 * }>} Judgment
 * @typedef {Readonly<{ executors: number; findings: ReadonlyArray<string>; notices: ReadonlyArray<string>; points: number }>} Result
 */

const POINTS = /** @type {const} */ ([
  "adapter",
  "registry",
  "fixtures",
  "docs",
]);

const POLICY = "packages/protocol/src/executor/policy.ts";
const HARNESS = "services/node/src/harness";
const ACP_REGISTRY = `${HARNESS}/registry/acp.ts`;
const ACP_ADAPTER = `${HARNESS}/acp`;
const EXECUTORS = "services/node/src/executors";
const FIXTURES = `${HARNESS}/replay/fixtures`;
const SCENARIOS = `${HARNESS}/replay/testing/scenarios.ts`;
const TEST_EXECUTOR = "services/node/src/testing/test-echo/echo-executor.ts";
const DOCS = "docs/executors";
export const GAPS = "scripts/quality/registry/add-harness-gaps.json";

/** @param {string} root @param {string} path */
const readText = (root, path) =>
  existsSync(join(root, path))
    ? readFileSync(join(root, path), "utf8")
    : undefined;

/** The `key: "id"` lines of the EXECUTOR_IDS object, by key. @param {string} source @returns {Map<string, string>} */
const executorIdsOf = (source) => {
  const body = /export const EXECUTOR_IDS = \{([^}]*)\}/u.exec(source)?.[1];
  return new Map(
    [...(body ?? "").matchAll(/^\s*(\w+):\s*"([a-z][a-z0-9-]*)",?\s*$/gmu)].map(
      (match) => /** @type {[string, string]} */ ([match[1], match[2]]),
    ),
  );
};

/** The non-test source files of a folder, outside test support and replay. @param {string} root @param {string} folder */
const adapterSources = (root, folder) =>
  existsSync(join(root, folder))
    ? readdirSync(join(root, folder), { recursive: true })
        .map(String)
        .filter(
          (path) =>
            path.endsWith(".ts") &&
            !/\.(?:test|d)\.ts$/u.test(path) &&
            !/(?:^|\/)(?:replay|testing)\//u.test(path),
        )
    : [];

/** The ids an adapter folder registers: a file with `declareCapabilities` and an `id: "<id>"` literal. @param {string} root */
const adaptersOf = (root) =>
  new Set(
    adapterSources(root, HARNESS).flatMap((path) => {
      const text = readText(root, `${HARNESS}/${path}`) ?? "";
      return text.includes("declareCapabilities(")
        ? [...text.matchAll(/\bid:\s*"([a-z][a-z0-9-]*)"/gu)].map(
            (match) => match[1] ?? "",
          )
        : [];
    }),
  );

/**
 * The text of the executor folders the ACP registry imports, which hold
 * the entries it lists; a folder the registry does not import adds nothing. @param {string} root @param {string} registry
 */
const importedExecutorSources = (root, registry) =>
  [
    ...registry.matchAll(
      /from "\.\.\/\.\.\/executors\/([a-z][a-z0-9-]*)\/index\.js"/gu,
    ),
  ]
    .map((match) => `${EXECUTORS}/${match[1] ?? ""}`)
    .flatMap((folder) =>
      adapterSources(root, folder).map(
        (path) => readText(root, `${folder}/${path}`) ?? "",
      ),
    )
    .join("\n");

/**
 * The ACP registry's entries, or undefined when the file declares no
 * `ACP_ENTRIES`: each entry's id (by its `EXECUTOR_IDS` key) and command,
 * wherever in the file, or in an executor folder it imports, the entry sits.
 * @param {string} root @param {ReadonlyMap<string, string>} idsByKey
 */
const acpEntriesOf = (root, idsByKey) => {
  const registry = readText(root, ACP_REGISTRY) ?? "";
  if (!/export const ACP_ENTRIES\b/u.test(registry)) return;
  const entries = `${registry}\n${importedExecutorSources(root, registry)}`;
  return {
    commands: [...entries.matchAll(/\bcommand:\s*"([^"]+)"/gu)].map(
      (match) => match[1] ?? "",
    ),
    ids: [...entries.matchAll(/\bid:\s*EXECUTOR_IDS\.(\w+)/gu)].flatMap(
      (match) => idsByKey.get(match[1] ?? "") ?? [],
    ),
  };
};

/** Whether the generic ACP adapter registers the registry's entries. @param {string} root */
const acpAdapterRegisters = (root) =>
  adapterSources(root, ACP_ADAPTER).some((path) =>
    (readText(root, `${ACP_ADAPTER}/${path}`) ?? "").includes(
      "declareCapabilities(",
    ),
  );

/**
 * One finding for each id or command the generic adapter spells: an ACP CLI
 * lives in its registry entry, so adding one changes no adapter file.
 * @param {string} root @param {Facts} facts @returns {ReadonlyArray<string>}
 */
const acpAdapterNames = (root, { acp, ids }) => {
  const named = [...ids, ...(acp?.commands ?? [])];
  return adapterSources(root, ACP_ADAPTER).flatMap((path) => {
    const text = readText(root, `${ACP_ADAPTER}/${path}`) ?? "";
    return named
      .filter((name) => text.includes(`"${name}"`))
      .map(
        (name) =>
          `${ACP_ADAPTER}/${path}: [acp] ${name}: the generic ACP adapter names it; keep an ACP CLI's facts in its entry, which ${ACP_REGISTRY} lists`,
      );
  });
};

/** @param {string} root @returns {Facts} */
const readFacts = (root) => {
  const idsByKey = executorIdsOf(readText(root, POLICY) ?? "");
  const acp = acpEntriesOf(root, idsByKey);
  return {
    acp,
    adapters: new Set([
      ...adaptersOf(root),
      ...(acpAdapterRegisters(root) ? (acp?.ids ?? []) : []),
    ]),
    ids: new Set(idsByKey.values()),
    scenarios: [
      ...(readText(root, SCENARIOS) ?? "").matchAll(
        /^ {4}name: "([a-z][a-z0-9-]*)",$/gmu,
      ),
    ].map((match) => match[1] ?? ""),
    testExecutor: /export const ECHO_EXECUTOR_ID = "([^"]+)"/u.exec(
      readText(root, TEST_EXECUTOR) ?? "",
    )?.[1],
  };
};

/**
 * One finding for each source whose shape the check could not parse.
 * @param {Facts} facts @returns {ReadonlyArray<string>}
 */
const unreadable = (facts) =>
  /** @type {ReadonlyArray<readonly [string, boolean, string]>} */ ([
    [POLICY, facts.ids.size === 0, "the ids of EXECUTOR_IDS"],
    [SCENARIOS, facts.scenarios.length === 0, "the scenario names"],
    [TEST_EXECUTOR, facts.testExecutor === undefined, "ECHO_EXECUTOR_ID"],
    [ACP_REGISTRY, facts.acp === undefined, "ACP_ENTRIES"],
  ])
    .filter(([, failed]) => failed)
    .map(
      ([file, , what]) =>
        `${file}: [unreadable] cannot read ${what}; the check fails closed, so update scripts/quality/registry/add-harness.mjs to the new shape`,
    );

/** The absence of an executor's fixtures for the `lacking` scenarios. @param {string} id @param {ReadonlyArray<string>} lacking @returns {Absence} */
const lackingFixtures = (id, lacking) => ({
  lacking,
  message: `no fixture for the ${lacking.join(", ")} scenario${lacking.length === 1 ? "" : "s"}; record them with node services/node/scripts/harness/record-harness-fixtures.mjs ${id}`,
  where: `${FIXTURES}/${id}`,
});

/**
 * What each point needs, and the absence when an executor lacks it.
 * @type {Readonly<Record<Point, (id: string, facts: Facts, root: string) => Absence | undefined>>}
 */
const ABSENT = {
  adapter: (id, { adapters }) =>
    adapters.has(id)
      ? undefined
      : {
          message: `no folder under ${HARNESS} registers it; add the adapter folder, whose registration spells the id (an ACP entry joins this point with H4)`,
          where: HARNESS,
        },
  docs: (id, _facts, root) =>
    existsSync(join(root, DOCS, `${id}.mdx`))
      ? undefined
      : {
          message: `it has no docs page; add ${DOCS}/${id}.mdx and list it in docs/nav.json`,
          where: `${DOCS}/${id}.mdx`,
        },
  fixtures: (id, { scenarios }, root) => {
    const lacking = scenarios.filter(
      (name) => !existsSync(join(root, FIXTURES, id, `${name}.jsonl`)),
    );
    return lacking.length === 0 ? undefined : lackingFixtures(id, lacking);
  },
  registry: (id, { adapters, ids }) => {
    if (!ids.has(id))
      return {
        message: "its id is not in EXECUTOR_IDS; add it there",
        where: POLICY,
      };
    return adapters.has(id)
      ? undefined
      : {
          message:
            "the Node registers it nowhere; add the adapter folder whose registration spells the id",
          where: HARNESS,
        };
  },
};

/** The registered executors, each with the points that apply. @param {Facts} facts @returns {ReadonlyArray<Executor>} */
const executorsOf = ({ adapters, ids, testExecutor }) => [
  ...[...new Set([...ids, ...adapters])].map((id) => ({
    id,
    points: POINTS,
  })),
  ...(testExecutor === undefined
    ? []
    : [{ id: testExecutor, points: /** @type {const} */ (["fixtures"]) }]),
];

/** @param {string} root @param {Facts} facts @param {ReadonlyArray<Executor>} executors @returns {ReadonlyArray<Missing>} */
const absentPoints = (root, facts, executors) =>
  executors.flatMap(({ id, points }) =>
    points.flatMap((point) => {
      const absence = ABSENT[point](id, facts, root);
      return absence === undefined ? [] : [{ id, point, ...absence }];
    }),
  );

/**
 * The entries of the data file, or a finding when the file fails to load.
 * @param {string} root
 * @returns {{ entries: ReadonlyArray<unknown>; problem?: string }}
 */
const readGaps = (root) => {
  const text = readText(root, GAPS);
  if (text === undefined)
    return { entries: [], problem: `${GAPS}: [gaps] the file is missing` };
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(text));
    const gaps =
      typeof parsed === "object" && parsed !== null && "gaps" in parsed
        ? parsed.gaps
        : undefined;
    return Array.isArray(gaps)
      ? { entries: /** @type {ReadonlyArray<unknown>} */ (gaps) }
      : { entries: [], problem: `${GAPS}: [gaps] it holds no "gaps" list` };
  } catch {
    return { entries: [], problem: `${GAPS}: [gaps] it holds invalid JSON` };
  }
};

const GAP_FIELDS = /** @type {const} */ ([
  "executor",
  "point",
  "closedBy",
  "reason",
]);

/**
 * Every key an entry may hold. A misspelled `scenarios` would otherwise read
 * as an entry without one, which excuses its whole point.
 * @type {ReadonlyArray<string>}
 */
const GAP_KEYS = [...GAP_FIELDS, "scenarios"];

/** @param {unknown} entry @returns {entry is Gap} */
const isGap = (entry) =>
  typeof entry === "object" &&
  entry !== null &&
  GAP_FIELDS.every((field) => {
    const value = /** @type {unknown} */ (Reflect.get(entry, field));
    return typeof value === "string" && value.trim() !== "";
  });

/** The scenarios a gap entry names, or undefined when it excuses its whole point. @param {Gap} gap @returns {ReadonlyArray<string> | undefined} */
const scenariosOf = ({ scenarios }) =>
  Array.isArray(scenarios)
    ? scenarios.filter((name) => typeof name === "string")
    : undefined;

/**
 * What stops an entry's `scenarios` from narrowing it, or undefined.
 * @param {Gap} gap @param {ReadonlyArray<string>} lacking @param {ReadonlyArray<string>} known
 */
const scenariosProblem = (gap, lacking, known) => {
  if (gap.scenarios === undefined) return;
  const named = scenariosOf(gap) ?? [];
  const unknown = named.filter((name) => !known.includes(name));
  const recorded = named.filter((name) => !lacking.includes(name));
  /** @type {ReadonlyArray<readonly [boolean, string]>} */
  const problems = [
    [gap.point !== "fixtures", "only a fixtures entry names scenarios"],
    [
      !Array.isArray(gap.scenarios) ||
        named.length === 0 ||
        named.length !== gap.scenarios.length,
      "its scenarios must be a list of scenario names",
    ],
    [unknown.length > 0, `no scenario has the name ${unknown.join(", ")}`],
    [
      recorded.length > 0,
      `a fixture exists for ${recorded.join(", ")}, so remove that name from its scenarios; the list only shrinks`,
    ],
  ];
  return problems.find(([failed]) => failed)?.[1];
};

/** What stops a gap entry from excusing a point, or undefined when it excuses it. @param {Gap} gap @param {boolean} repeated @param {Judgment} context */
const gapProblem = (gap, repeated, { executors, missing, scenarios }) => {
  const lacking = missing.get(`${gap.executor} ${gap.point}`);
  /** @type {ReadonlyArray<string>} */
  const points = executors.find(({ id }) => id === gap.executor)?.points ?? [];
  const unknown = Object.keys(gap).filter((key) => !GAP_KEYS.includes(key));
  /** @type {ReadonlyArray<readonly [boolean, string]>} */
  const problems = [
    [
      unknown.length > 0,
      `it holds the unknown key ${unknown.join(", ")}; an entry holds ${GAP_KEYS.join(", ")}`,
    ],
    [points.length === 0, "it is not a registered executor"],
    [
      !points.includes(gap.point),
      `the check holds no ${gap.point} point for it`,
    ],
    [repeated, "it repeats an earlier entry"],
    [
      lacking === undefined,
      "the point exists, so remove this entry; the list only shrinks",
    ],
  ];
  return (
    problems.find(([failed]) => failed)?.[1] ??
    scenariosProblem(gap, lacking ?? [], scenarios)
  );
};

/**
 * Each entry of the data file as an accepted gap or a finding.
 * @param {ReadonlyArray<unknown>} entries @param {Judgment} context @returns {ReadonlyArray<Gap | string>}
 */
const judgeGaps = (entries, context) =>
  entries.map((entry, index) => {
    if (!isGap(entry))
      return `${GAPS}: [gaps] entry ${String(index + 1)}: it needs ${GAP_FIELDS.join(", ")}, each with text`;
    const repeated = entries
      .slice(0, index)
      .some(
        (other) =>
          isGap(other) &&
          other.executor === entry.executor &&
          other.point === entry.point,
      );
    const why = gapProblem(entry, repeated, context);
    return why === undefined
      ? entry
      : `${GAPS}: [gaps] ${entry.executor} ${entry.point}: ${why}`;
  });

/** The finding of each absent point that no accepted gap excuses. @param {ReadonlyArray<Missing>} absent @param {ReadonlyArray<Gap>} accepted */
const unexcused = (absent, accepted) => {
  const excused = new Map(
    accepted.map((gap) => [`${gap.executor} ${gap.point}`, scenariosOf(gap)]),
  );
  return absent
    .flatMap((missing) => {
      const label = `${missing.id} ${missing.point}`;
      const named = excused.get(label);
      if (named === undefined) return excused.has(label) ? [] : [missing];
      /** A narrowed entry excuses the scenarios it names, and no other one. */
      const open = (missing.lacking ?? []).filter(
        (name) => !named.includes(name),
      );
      return open.length === 0
        ? []
        : [{ ...missing, ...lackingFixtures(missing.id, open) }];
    })
    .map(
      ({ id, message, point, where }) =>
        `${where}: [${point}] ${id}: ${message}`,
    );
};

/** The line an accepted gap prints, with the scenarios it names. @param {Gap} gap */
const noticeOf = (gap) => {
  const named = scenariosOf(gap);
  const which = named === undefined ? "" : ` (${named.join(", ")})`;
  return `Known gap: ${gap.executor} ${gap.point}${which}, closed by ${gap.closedBy}: ${gap.reason}.`;
};

/**
 * Checks every registered executor and the known-gaps list, over `root`.
 * @param {Readonly<{ root: string }>} options
 * @returns {Result}
 */
export const checkAddHarness = ({ root }) => {
  const facts = readFacts(root);
  const executors = executorsOf(facts);
  const absent = absentPoints(root, facts, executors);
  const { entries, problem } = readGaps(root);
  const judged = judgeGaps(entries, {
    executors,
    missing: new Map(
      absent.map(({ id, lacking, point }) => [`${id} ${point}`, lacking ?? []]),
    ),
    scenarios: facts.scenarios,
  });
  const accepted = judged.filter((item) => typeof item !== "string");
  return {
    executors: executors.length,
    findings: [
      ...unreadable(facts),
      ...acpAdapterNames(root, facts),
      ...(problem === undefined ? [] : [problem]),
      ...judged.filter((item) => typeof item === "string"),
      ...unexcused(absent, accepted),
    ],
    notices: accepted.map(noticeOf),
    points: executors.reduce((sum, { points }) => sum + points.length, 0),
  };
};

if (isDirectRun(import.meta.url)) {
  const { executors, findings, notices, points } = checkAddHarness({
    root: process.argv[2] ?? repositoryRoot,
  });
  notices.forEach((notice) => {
    console.info(notice);
  });
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
  else
    console.info(
      `Add-a-harness check: ${String(executors)} executors, ${String(points)} points, 0 missing, known gaps: ${String(notices.length)}.`,
    );
}
