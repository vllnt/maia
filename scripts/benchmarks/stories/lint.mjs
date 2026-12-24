import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { parseDocument } from "yaml";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

/**
 * `pnpm bench:lint`: checks every `<id>.yaml` beside this file against the
 * `maia.bench.story/v1` format and prints `file: field: problem` for each
 * finding. A story has `id` (its file name), `title`, `intent` (the outcome a
 * user wants, naming no tool), `setup` (ordered `{kind: text}` steps),
 * `verifier` (`verifiers/<id>.mjs`, which must exist), `budgets` and `tags`;
 * `faults` is optional.
 */
export const FAULTS = [
  "kill-mid-turn",
  "memory-cap",
  "network-loss",
  "service-restart",
  "update-while-running",
];
const SETUP_KINDS = new Set(["fixture", "host", "login", "node"]);
const REQUIRED_BUDGETS = ["interventions", "wallSeconds"];
const BUDGETS = [
  ...REQUIRED_BUDGETS,
  "commands",
  "recoverySeconds",
  "rssMiB",
  "tokens",
];
const KEYS = [
  "budgets",
  "faults",
  "id",
  "intent",
  "setup",
  "tags",
  "title",
  "verifier",
];

/** @typedef {ReadonlyArray<string>} Problems the findings, each `field: problem` */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const isText = (value) => typeof value === "string" && value.trim() !== "";

/** Fields that need a valid value: [field, test, what it needs]. */
const SIMPLE = /** @type {const} */ ([
  ["title", isText, "text"],
  [
    "intent",
    (/** @type {unknown} */ value) =>
      isText(value) && !/`|\bmaia\b/iu.test(String(value)),
    "text that names no tool or command",
  ],
  [
    "tags",
    (/** @type {unknown} */ value) =>
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((tag) => /^[a-z][a-z\d-]*$/u.test(String(tag))),
    "a list of kebab-case words",
  ],
]);

/** @param {Record<string, unknown>} value @param {ReadonlyArray<string>} allowed @param {string} prefix @returns {Problems} */
const unknownKeys = (value, allowed, prefix) =>
  Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${prefix}${key}: unknown key`);

/** @param {unknown} setup @returns {Problems} */
const checkSetup = (setup) => {
  if (!Array.isArray(setup) || setup.length === 0) {
    return ["setup: needs at least one step"];
  }
  return setup.flatMap((step, index) => {
    const field = `setup[${String(index)}]`;
    const entries = isRecord(step) ? Object.entries(step) : [];
    const [[kind, text] = ["", ""]] = entries;
    if (entries.length !== 1)
      return [`${field}: must be one {kind: text} step`];
    if (!SETUP_KINDS.has(kind)) return [`${field}.${kind}: unknown key`];
    return isText(text) ? [] : [`${field}.${kind}: needs text`];
  });
};

/** @param {unknown} budgets @returns {Problems} */
const checkBudgets = (budgets) => {
  if (!isRecord(budgets)) return ["budgets: missing"];
  const bad = Object.entries(budgets).filter(
    ([key, value]) =>
      BUDGETS.includes(key) && !(Number.isFinite(value) && Number(value) >= 0),
  );
  return [
    ...unknownKeys(budgets, BUDGETS, "budgets."),
    ...REQUIRED_BUDGETS.filter((key) => !(key in budgets)).map(
      (key) => `budgets.${key}: missing`,
    ),
    ...bad.map(([key]) => `budgets.${key}: needs a number, 0 or more`),
  ];
};

/** @param {unknown} verifier @param {string} id @param {string} directory @returns {Problems} */
const checkVerifier = (verifier, id, directory) => {
  const expected = `verifiers/${id}.mjs`;
  if (verifier === undefined) return ["verifier: missing"];
  if (verifier !== expected) return [`verifier: must be ${expected}`];
  return existsSync(join(directory, expected))
    ? []
    : [`verifier: ${expected} does not exist`];
};

/** @param {Record<string, unknown>} story @param {string} id @param {string} directory @returns {Problems} */
const checkStory = (story, id, directory) => [
  ...unknownKeys(story, KEYS, ""),
  ...(story.id === id ? [] : [`id: must equal the file name ${id}`]),
  ...SIMPLE.filter(([field, valid]) => !valid(story[field])).map(
    ([field, , needs]) => `${field}: needs ${needs}`,
  ),
  ...checkSetup(story.setup),
  ...checkVerifier(story.verifier, id, directory),
  ...checkBudgets(story.budgets),
  ...[story.faults ?? []]
    .flat()
    .filter((fault) => !FAULTS.includes(String(fault)))
    .map((fault) => `faults: unknown fault ${String(fault)}`),
];

/**
 * The findings for the stories' own KPI modules (`kpis/<folder>/<id>.mjs`):
 * each needs its story's YAML, and none imports `measure.mjs`, which loads
 * them and would wait on itself.
 * @param {string} directory @param {string} root
 * @returns {Problems}
 */
const checkKpiModules = (directory, root) => {
  const kpis = join(directory, "kpis");
  if (!existsSync(kpis)) return [];
  return readdirSync(kpis, { encoding: "utf8", recursive: true })
    .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
    .toSorted()
    .flatMap((file) => {
      const path = relative(root, join(kpis, file));
      const id = basename(file, ".mjs");
      const source = readFileSync(join(kpis, file), "utf8");
      return [
        ...(existsSync(join(directory, `${id}.yaml`))
          ? []
          : [`${path}: kpi: no story ${id}.yaml`]),
        ...(/["'][^"']*measure\.mjs["']/u.test(source)
          ? [`${path}: kpi: imports measure.mjs, which loads this module`]
          : []),
      ];
    });
};

/** Whether a file name is a cases module or one of its parts. @param {string} name */
const isCaseSource = (name) =>
  name.endsWith(".mjs") && !name.endsWith(".test.mjs");

/**
 * Each story's cases in `cases`: a `<id>.mjs` file, or a `<id>/` folder
 * whose `index.mjs` is the module and whose other files are its parts.
 * @param {string} cases
 * @returns {Array<{ entry: string; files: string[]; id: string }>}
 */
const caseModules = (cases) =>
  readdirSync(cases, { withFileTypes: true })
    .flatMap((dirent) => {
      if (dirent.isDirectory())
        return [
          {
            entry: join(dirent.name, "index.mjs"),
            files: readdirSync(join(cases, dirent.name))
              .filter(isCaseSource)
              .map((file) => join(dirent.name, file)),
            id: dirent.name,
          },
        ];
      return isCaseSource(dirent.name)
        ? [
            {
              entry: dirent.name,
              files: [dirent.name],
              id: dirent.name.slice(0, -".mjs".length),
            },
          ]
        : [];
    })
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));

/**
 * The findings for the stories' own verifier cases (`cases/<id>.mjs`, or
 * `cases/<id>/index.mjs` with its parts beside it): each needs its
 * story's YAML and verifier, and none imports `verifiers.test.mjs`, which
 * loads them.
 * @param {string} directory @param {string} root
 * @returns {Problems}
 */
const checkCaseModules = (directory, root) => {
  const cases = join(directory, "cases");
  if (!existsSync(cases)) return [];
  return caseModules(cases).flatMap(({ entry, files, id }) => {
    const path = relative(root, join(cases, entry));
    return [
      ...(existsSync(join(cases, entry))
        ? []
        : [`${path}: cases: the folder has no index.mjs`]),
      ...(existsSync(join(directory, `${id}.yaml`))
        ? []
        : [`${path}: cases: no story ${id}.yaml`]),
      ...(existsSync(join(directory, "verifiers", `${id}.mjs`))
        ? []
        : [`${path}: cases: no verifier verifiers/${id}.mjs`]),
      ...files
        .filter((file) =>
          /["'][^"']*verifiers\.test\.mjs["']/u.test(
            readFileSync(join(cases, file), "utf8"),
          ),
        )
        .map(
          (file) =>
            `${relative(root, join(cases, file))}: cases: imports verifiers.test.mjs, which loads this module`,
        ),
    ];
  });
};

/** The findings for the stories' own KPI and cases modules. @param {string} directory @param {string} root */
const checkModules = (directory, root) => [
  ...checkKpiModules(directory, root),
  ...checkCaseModules(directory, root),
];

/**
 * The count of stories in `directory` and the findings for them and for
 * their KPI and cases modules.
 * @param {string} directory @param {string} [root] findings name files relative to it
 */
export const lintStories = (directory, root = repositoryRoot) => {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".yaml"))
    .sort();
  /** @type {Map<unknown, string>} */
  const owners = new Map();
  const findings = files.flatMap((file) => {
    const path = relative(root, join(directory, file));
    const document = parseDocument(readFileSync(join(directory, file), "utf8"));
    const story = document.toJS();
    const id = isRecord(story) ? story.id : undefined;
    const owner = id === undefined ? undefined : owners.get(id);
    if (id !== undefined) owners.set(id, owner ?? path);
    return [
      ...document.errors.map(({ message }) => `yaml: ${message}`),
      ...(isRecord(story)
        ? checkStory(story, file.slice(0, -".yaml".length), directory)
        : ["story: must be a map"]),
      ...(owner === undefined ? [] : [`id: duplicate of ${owner}`]),
    ].map((finding) => `${path}: ${finding}`);
  });
  return {
    count: files.length,
    findings:
      files.length === 0
        ? [`${directory}: no stories`]
        : [...findings, ...checkModules(directory, root)],
  };
};

if (isDirectRun(import.meta.url)) {
  const { count, findings } = lintStories(
    dirname(fileURLToPath(import.meta.url)),
  );
  if (findings.length === 0)
    console.info(`${String(count)} stories, each with a verifier.`);
  else {
    console.error(findings.join("\n"));
    process.exitCode = 1;
  }
}
