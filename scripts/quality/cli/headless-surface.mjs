import console from "node:console";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { listTreeSourcePaths } from "../registry/registry-parity.mjs";

import { commandOf, optionsOf, parseTreeUsages } from "./cli-grammar.mjs";

/**
 * Headless surface check (HLS-0): an agent can run Maia's setup,
 * configuration and migration through the CLI alone, with no person at a
 * screen and no file to edit. `ACTIONS` lists those actions. For each one the
 * check reads the command tree and measures:
 *
 * - `leaf`: a leaf of the tree does the action. An action names one leaf, or
 *   one group as `<group> *` with the leaves under it as `matches`, so the
 *   check fails when the tree loses a leaf it measured. When the leaf exists
 *   for another purpose, the action names the `options` it needs for this one.
 * - `--json`: the leaf takes the global `--json`. The tree marks a leaf that
 *   refuses it with `json: false`.
 * - `--dry-run`, `--yes` and a digest confirmation, on a leaf whose action
 *   mutates: the confirmation contract of CLI-1b. The digest confirmation is
 *   `--confirm-stdin`, or the option the action names as `confirmation` when
 *   its leaf applies a plan by another option.
 *
 * The check also carries each leaf's status in the tree, as `maia help --json`
 * states it: `implemented` when one of its usages is, and `candidate` for a
 * release-disabled leaf. A candidate counts as present, as
 * the measure is of the surface the source has and not of a release; the
 * table's Status column and the summary line say which leaves are candidates.
 *
 * A measure that fails is a gap. A gap of today sits in
 * `headless-surface-gaps.json`, and that list never grows: the check fails on
 * a gap the list lacks, naming the leaf, the flag and the fix, and it fails on
 * an entry that is no longer a gap, so the row that closes a gap removes its
 * entry. `GAP_COUNT` is the length of the list, so an added entry needs that
 * line edited too and the review sees it.
 *
 * The check reads the tree's feature fragments as source, as `cli-grammar.mjs`
 * does, so it runs before any build; the CLI's `tree.test.ts` proves that the
 * leaves it reads are the ones of the typed tree. It covers the `maia` binary.
 * It reads what the tree states: that a leaf prints JSON under `--json`, and
 * that it never prompts, are for the CLI's own tests (CLI-1c, CLI-1f).
 *
 * Usage: node scripts/quality/cli/headless-surface.mjs [--table | --leaves]
 * `--table` prints the measure as a Markdown table; `--leaves` prints the
 * leaves as JSON.
 *
 * @typedef {Readonly<{
 *   action: string;
 *   confirmation?: string;
 *   leaf: string;
 *   matches?: ReadonlyArray<string>;
 *   mutates: boolean;
 *   options?: ReadonlyArray<string>;
 * }>} Action
 * @typedef {"candidate" | "implemented"} Status
 * @typedef {Readonly<{ json: boolean; status: Status; usage: string; where: string }>} SurfaceRow
 * @typedef {Readonly<{ json: boolean; leaf: string; options: ReadonlyArray<string>; status: Status; where: string }>} Leaf
 * @typedef {Readonly<{ action: string; lacks: string; leaf?: string }>} Gap
 * @typedef {Readonly<{
 *   action: Action;
 *   gone?: string;
 *   lacks: ReadonlyArray<string>;
 *   leaf: Leaf | undefined;
 *   near: ReadonlyArray<Leaf>;
 * }>} Measure
 * @typedef {Readonly<{
 *   findings: ReadonlyArray<string>;
 *   gaps: number;
 *   measures: ReadonlyArray<Measure>;
 * }>} Result
 */

export const GAPS = "scripts/quality/cli/headless-surface-gaps.json";
const SCRIPT = "scripts/quality/cli/headless-surface.mjs";

/** The length of the list today. The change that closes a gap lowers it; one that raises it says why. */
export const GAP_COUNT = 52;

const DRY_RUN = "--dry-run";
const YES = "--yes";
const CONFIRM = "--confirm-stdin";

/** The confirmation flags of a two-phase leaf, which the CLI's tree test compares with its own list. */
export const CONFIRMATION_FLAGS = [CONFIRM, DRY_RUN, YES];

/**
 * The setup, configuration and migration actions (D-424). An action that no
 * leaf does yet names the leaf expected to do it; the row that adds another
 * leaf for it corrects the entry. The check measures these actions alone: a
 * setup leaf that no action names is not measured until an action names it.
 *
 * An action names one leaf, so the tree cannot lose a leaf while another one
 * keeps the action present. A group's `matches` are the leaves under it: the
 * check fails on one the tree lost, and on a leaf under the group that the
 * list lacks.
 *
 * `updater enable` starts the updater on a machine, which today is copying its
 * unit files and enabling its timer by hand. No leaf does that:
 * `node update policy set` chooses what a running updater does with a release
 * and `node update resume` lifts a pause, so the first is an action of its own
 * and the second is not setup.
 * @type {ReadonlyArray<Action>}
 */
export const ACTIONS = [
  { action: "config get", leaf: "config get", mutates: false },
  { action: "config set", leaf: "config set", mutates: true },
  { action: "config unset", leaf: "config unset", mutates: true },
  { action: "config list", leaf: "config list", mutates: false },
  { action: "config validate", leaf: "config validate", mutates: false },
  { action: "config path", leaf: "config path", mutates: false },
  { action: "secret create", leaf: "secret set", mutates: true },
  { action: "secret rotate", leaf: "secret rotate", mutates: true },
  { action: "secret list", leaf: "secret list", mutates: false },
  { action: "secret delete", leaf: "secret delete", mutates: true },
  {
    action: "integration plan",
    leaf: "integration plan *",
    matches: [
      "integration plan codex",
      "integration plan claude-code",
      "integration plan maia-agent",
      "integration plan pi",
      "integration plan antigravity",
      "integration plan grok-cli",
    ],
    mutates: false,
  },
  {
    action: "integration apply",
    confirmation: "--plan",
    leaf: "integration apply *",
    matches: [
      "integration apply codex",
      "integration apply claude-code",
      "integration apply maia-agent",
      "integration apply pi",
      "integration apply antigravity",
      "integration apply grok-cli",
    ],
    mutates: true,
  },
  {
    action: "integration remove",
    leaf: "integration remove *",
    matches: [
      "integration remove codex",
      "integration remove claude-code",
      "integration remove maia-agent",
      "integration remove pi",
      "integration remove antigravity",
      "integration remove grok-cli",
    ],
    mutates: true,
  },
  {
    action: "project add or register",
    leaf: "project register",
    mutates: true,
  },
  { action: "Node add", leaf: "node register", mutates: true },
  { action: "host add or install", leaf: "node install", mutates: true },
  { action: "routine create", leaf: "routine create", mutates: true },
  { action: "routine update", leaf: "routine update", mutates: true },
  { action: "routine import", leaf: "routine import", mutates: true },
  {
    action: "skills install from a folder",
    leaf: "skills install",
    mutates: true,
  },
  { action: "updater enable", leaf: "node update enable", mutates: true },
  {
    action: "updater policy set",
    leaf: "node update policy set",
    mutates: true,
  },
  { action: "panel origin set", leaf: "panel origin set", mutates: true },
  { action: "panel origin read", leaf: "panel origin show", mutates: false },
  { action: "pairing mint", leaf: "node pair", mutates: true },
  { action: "pairing redeem", leaf: "node pair redeem", mutates: true },
  {
    action: "setup from a declarative file",
    leaf: "setup",
    mutates: true,
    options: ["--config"],
  },
  { action: "migrate plan", leaf: "migrate plan", mutates: false },
  { action: "migrate apply", leaf: "migrate apply", mutates: true },
  { action: "migrate verify", leaf: "migrate verify", mutates: false },
];

/** A leaf row of a fragment: `["<usage>", 0 | 1, ...]`. @param {ts.Node} node @returns {node is ts.ArrayLiteralExpression} */
const isLeafRow = (node) => {
  if (!ts.isArrayLiteralExpression(node)) return false;
  const [usage, availability] = node.elements;
  return (
    usage !== undefined &&
    (ts.isStringLiteralLike(usage) || ts.isTemplateExpression(usage)) &&
    availability !== undefined &&
    ts.isNumericLiteral(availability) &&
    ["0", "1"].includes(availability.text)
  );
};

/** Every leaf row under a node, in source order. @param {ts.Node} node @returns {ReadonlyArray<ts.ArrayLiteralExpression>} */
const leafRowsUnder = (node) => {
  if (isLeafRow(node)) return [node];
  /** @type {Array<ts.ArrayLiteralExpression>} */
  const found = [];
  ts.forEachChild(node, (child) => {
    found.push(...leafRowsUnder(child));
  });
  return found;
};

/** The status a row states: `0` implemented, `1` a release-disabled candidate. @param {ts.ArrayLiteralExpression} row @returns {Status} */
const statusOf = (row) =>
  row.elements[1]?.getText() === "0" ? "implemented" : "candidate";

/**
 * Whether a row takes the global `--json`, from the `json: false` mark of its
 * last element. Undefined when the element is not an object the check can
 * read, which is a finding: a spread or a computed value could hide the mark.
 * @param {ts.ArrayLiteralExpression} row
 * @returns {boolean | undefined}
 */
const jsonOf = (row) => {
  const extra = row.elements.at(-1);
  if (extra === undefined || !ts.isObjectLiteralExpression(extra)) return;
  /** A property's name, or undefined for a spread or a computed name. @param {ts.ObjectLiteralElementLike} property */
  const nameOf = ({ name }) =>
    name !== undefined &&
    (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
      ? name.text
      : undefined;
  /** The check reads the mark from a plain `json: value`; any other property must have another name. */
  const readable = extra.properties.every((property) => {
    const name = nameOf(property);
    return (
      name !== undefined &&
      (ts.isPropertyAssignment(property) || name !== "json")
    );
  });
  if (!readable) return;
  const [json] = extra.properties.flatMap((property) =>
    ts.isPropertyAssignment(property) && nameOf(property) === "json"
      ? [property.initializer]
      : [],
  );
  if (json !== undefined && json.kind !== ts.SyntaxKind.FalseKeyword) return;
  return json === undefined;
};

/**
 * The leaf rows of one fragment: each usage as `cli-grammar.mjs` reads it,
 * with the status and the `json` mark its row declares. A row the check
 * cannot read is a finding.
 * @param {string} path @param {string} source
 * @returns {Readonly<{ findings: ReadonlyArray<string>; rows: ReadonlyArray<SurfaceRow> }>}
 */
export const parseSurfaceRows = (path, source) => {
  const usages = parseTreeUsages(path, source);
  const rows = leafRowsUnder(
    ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true),
  );
  if (rows.length !== usages.length)
    return {
      findings: [
        `${path}: [unreadable] the check reads ${String(rows.length)} leaf rows where the grammar lint reads ${String(usages.length)}; write each row as ["<usage>", 0 | 1, <operations>, "<summary>", { ... }]`,
      ],
      rows: [],
    };
  const read = usages.map((entry, index) => {
    const row = rows[index];
    const json = row === undefined ? undefined : jsonOf(row);
    return row === undefined || json === undefined
      ? `${entry.where}: [unreadable] ${commandOf(entry.usage)}: the row's last element is not an object of plain properties with a literal "json: false"; write it so`
      : { json, status: statusOf(row), ...entry };
  });
  return {
    findings: read.filter((item) => typeof item === "string"),
    rows: read.filter((item) => typeof item !== "string"),
  };
};

/**
 * The leaves of the tree: one per command path. The first row of a path
 * declares its `json` mark, as the tree builds a node; its options are those
 * of every usage, and one implemented usage makes the leaf implemented, as in
 * `maia help --json`.
 * @param {ReadonlyArray<SurfaceRow>} rows
 * @returns {ReadonlyArray<Leaf>}
 */
export const leavesOf = (rows) => {
  /** @type {Map<string, ReadonlyArray<SurfaceRow>>} */
  const byPath = new Map();
  rows.forEach((row) => {
    const leaf = commandOf(row.usage).slice("maia ".length);
    byPath.set(leaf, [...(byPath.get(leaf) ?? []), row]);
  });
  return [...byPath].flatMap(([leaf, forms]) => {
    const [first] = forms;
    return first === undefined
      ? []
      : [
          {
            json: first.json,
            leaf,
            options: [
              ...new Set(
                forms.flatMap(({ usage }) =>
                  optionsOf(usage).filter((option) => option.startsWith("--")),
                ),
              ),
            ].toSorted(),
            status: forms.some(({ status }) => status === "implemented")
              ? "implemented"
              : "candidate",
            where: first.where,
          },
        ];
  });
};

/**
 * Every leaf of the command tree, from its feature fragments.
 * @param {string} root
 * @returns {Readonly<{ findings: ReadonlyArray<string>; leaves: ReadonlyArray<Leaf> }>}
 */
export const readSurfaceLeaves = (root) => {
  const parsed = listTreeSourcePaths(root).map((path) =>
    parseSurfaceRows(path, readFileSync(join(root, path), "utf8")),
  );
  return {
    findings: parsed.flatMap(({ findings }) => findings),
    leaves: leavesOf(parsed.flatMap(({ rows }) => rows)),
  };
};

/** Whether an action names a group, `<group> *`, and not one leaf. @param {Action} action */
const isGroup = ({ leaf }) => leaf.endsWith(" *");

/** The leaf an action names, or every leaf under its group, in the order of the tree. @param {Action} action @param {ReadonlyArray<Leaf>} leaves */
const namedLeaves = (action, leaves) =>
  leaves.filter(({ leaf }) =>
    isGroup(action)
      ? leaf.startsWith(action.leaf.slice(0, -1))
      : leaf === action.leaf,
  );

/** The confirmation contract a mutating action's leaf lacks. @param {Action} action @param {Leaf} leaf */
const lackingOf = (action, leaf) =>
  [
    ...(leaf.json ? [] : ["--json"]),
    ...(action.mutates
      ? CONFIRMATION_FLAGS.map((flag) =>
          flag === CONFIRM ? (action.confirmation ?? flag) : flag,
        ).filter((option) => !leaf.options.includes(option))
      : []),
  ].toSorted();

/**
 * One measure per leaf that does the action and one per leaf of its `matches`
 * that the tree lost (`gone`), or one that names no leaf.
 * @param {Action} action @param {ReadonlyArray<Leaf>} leaves
 * @returns {ReadonlyArray<Measure>}
 */
const measuresOf = (action, leaves) => {
  const near = namedLeaves(action, leaves);
  const doing = near.filter((leaf) =>
    (action.options ?? []).every((option) => leaf.options.includes(option)),
  );
  const missing = { action, lacks: ["leaf"], leaf: undefined, near };
  const gone = (action.matches ?? []).filter(
    (name) => !near.some(({ leaf }) => leaf === name),
  );
  return doing.length + gone.length === 0
    ? [missing]
    : [
        ...doing.map((leaf) => ({
          action,
          lacks: lackingOf(action, leaf),
          leaf,
          near,
        })),
        ...gone.map((name) => ({ ...missing, gone: name })),
      ];
};

/**
 * The finding of each leaf under an action's group that its `matches` lack: a
 * leaf the list does not hold could leave the tree with the check still green.
 * @param {Action} action @param {ReadonlyArray<Leaf>} leaves
 * @returns {ReadonlyArray<string>}
 */
const unlistedOf = (action, leaves) =>
  isGroup(action)
    ? namedLeaves(action, leaves)
        .filter(({ leaf }) => !(action.matches ?? []).includes(leaf))
        .map(
          ({ leaf, where }) =>
            `${where}: [matches] maia ${leaf} (${action.action}): the action measures every leaf under maia ${action.leaf.slice(0, -2)} and its "matches" in ACTIONS lack this one; add it there, so the check fails if the tree loses it`,
        )
    : [];

/**
 * Pure: one measure per leaf that does an action, one `gone` measure per leaf
 * of a group's `matches` that the tree lost, and one for an action that no
 * leaf does, in the order of the actions.
 * @param {ReadonlyArray<Action>} actions @param {ReadonlyArray<Leaf>} leaves
 * @returns {ReadonlyArray<Measure>}
 */
export const measureSurface = (actions, leaves) =>
  actions.flatMap((action) => measuresOf(action, leaves));

/** @param {Gap} gap */
const keyOf = ({ action, lacks, leaf }) =>
  JSON.stringify([action, leaf ?? "", lacks]);

/** @param {Gap} gap */
const labelOf = ({ action, lacks, leaf }) =>
  `${action}${leaf === undefined ? "" : ` (maia ${leaf})`} ${lacks}`;

/** @param {Measure} measure @returns {ReadonlyArray<Gap>} */
const gapsOf = ({ action, gone, lacks, leaf }) => {
  const name = leaf?.leaf ?? gone;
  return lacks.map((lack) => ({
    action: action.action,
    lacks: lack,
    ...(name === undefined ? {} : { leaf: name }),
  }));
};

/** The fix a missing flag names. @param {Action} action @param {string} flag */
const fixOf = (action, flag) => {
  if (flag === "--json")
    return 'the tree marks the leaf "json: false", so an agent cannot read its output; print one JSON result under --json and remove the mark';
  if (flag === DRY_RUN)
    return "a leaf that mutates previews first; add --dry-run to its usage and read it with readTwoPhaseMode, so it prints the plan and writes nothing";
  if (flag === YES)
    return "a leaf that mutates runs without a person; add --yes to its usage and read it with readTwoPhaseMode, so it previews then confirms with that preview's digest";
  return `a leaf that mutates applies a preview by its digest; add ${flag} to its usage${
    action.confirmation === undefined
      ? " and read it with readTwoPhaseMode"
      : ""
  }, so an agent shows a person the preview first`;
};

/** The line a gap the list lacks prints. @param {Measure} measure @param {string} lack */
const newGap = ({ action, gone, leaf, near }, lack) => {
  if (leaf !== undefined)
    return `${leaf.where}: [${lack}] maia ${leaf.leaf} (${action.action}): ${fixOf(action, lack)}`;
  if (gone !== undefined)
    return `${SCRIPT}: [leaf] ${action.action}: maia ${gone} is no longer a leaf of the command tree, so the action needs a screen or a file edit there; restore the leaf, or remove it from the action's "matches" in ACTIONS`;
  const named = `maia ${action.leaf}`;
  const needs = (action.options ?? []).join(", ");
  return near.length === 0
    ? `${SCRIPT}: [leaf] ${action.action}: no leaf of the command tree does it, so it needs a screen or a file edit; add ${named}, or name the leaf that does it in ACTIONS`
    : `${near[0]?.where ?? SCRIPT}: [leaf] ${action.action}: ${named} does not take ${needs}; add it to the leaf's usage, or name the leaf that does it in ACTIONS`;
};

const GAP_KEYS = new Set(["action", "lacks", "leaf"]);

/** @param {unknown} entry @returns {entry is Gap} */
const isGap = (entry) =>
  typeof entry === "object" &&
  entry !== null &&
  Object.entries(entry).every(
    ([key, value]) =>
      GAP_KEYS.has(key) && typeof value === "string" && value !== "",
  ) &&
  "action" in entry &&
  "lacks" in entry;

/**
 * The entries of the list, or a finding when the check cannot read it.
 * @param {string} text
 * @returns {Readonly<{ entries: ReadonlyArray<unknown>; problem?: string }>}
 */
export const parseGaps = (text) => {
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

/**
 * Each entry of the list as an accepted gap or a finding: an entry excuses
 * one open gap, once.
 * @param {ReadonlyArray<unknown>} entries @param {ReadonlySet<string>} open
 * @returns {ReadonlyArray<Gap | string>}
 */
const judgeGaps = (entries, open) =>
  entries.map((entry, index) => {
    if (!isGap(entry))
      return `${GAPS}: [gaps] entry ${String(index + 1)}: it holds "action" and "lacks", and "leaf" when a leaf does the action, each with text`;
    const repeated = entries
      .slice(0, index)
      .some((other) => isGap(other) && keyOf(other) === keyOf(entry));
    if (repeated)
      return `${GAPS}: [gaps] ${labelOf(entry)}: it repeats an earlier entry`;
    return open.has(keyOf(entry))
      ? entry
      : `${GAPS}: [stale] ${labelOf(entry)}: this is not a gap of the command tree, so remove the entry and lower GAP_COUNT in ${SCRIPT}; the list only shrinks`;
  });

/** The finding of a list whose length is not the recorded one. @param {number} count @param {number} recorded */
const countFinding = (count, recorded) => {
  if (count === recorded) return [];
  return [
    count > recorded
      ? `${GAPS}: [count] the list holds ${String(count)} gaps, more than the ${String(recorded)} it did; close the gap instead, or raise GAP_COUNT in ${SCRIPT} and say why`
      : `${GAPS}: [count] the list holds ${String(count)} gaps, fewer than the ${String(recorded)} it did; lower GAP_COUNT in ${SCRIPT} to ${String(count)}, so the list cannot grow back`,
  ];
};

/**
 * Pure: the measure of the actions over the leaves, judged against the list.
 * @param {Readonly<{
 *   actions: ReadonlyArray<Action>;
 *   count: number;
 *   entries: ReadonlyArray<unknown>;
 *   leaves: ReadonlyArray<Leaf>;
 * }>} input
 * @returns {Result}
 */
export const checkSurface = ({ actions, count, entries, leaves }) => {
  const measures = measureSurface(actions, leaves);
  const open = new Set(measures.flatMap(gapsOf).map(keyOf));
  const judged = judgeGaps(entries, open);
  const accepted = new Set(
    judged.flatMap((item) => (typeof item === "string" ? [] : [keyOf(item)])),
  );
  return {
    findings: [
      ...judged.filter((item) => typeof item === "string"),
      ...countFinding(entries.length, count),
      ...actions.flatMap((action) => unlistedOf(action, leaves)),
      ...measures.flatMap((measure) =>
        gapsOf(measure)
          .filter((gap) => !accepted.has(keyOf(gap)))
          .map((gap) => newGap(measure, gap.lacks)),
      ),
    ],
    gaps: accepted.size,
    measures,
  };
};

/**
 * Checks the command tree and the list under `root`.
 * @param {string} root
 * @returns {Result & Readonly<{ leaves: ReadonlyArray<Leaf> }>}
 */
export const checkHeadlessSurface = (root) => {
  const { findings, leaves } = readSurfaceLeaves(root);
  /** @returns {Readonly<{ entries: ReadonlyArray<unknown>; problem?: string }>} */
  const readGaps = () => {
    try {
      return parseGaps(readFileSync(join(root, GAPS), "utf8"));
    } catch {
      return { entries: [], problem: `${GAPS}: [gaps] the file is missing` };
    }
  };
  const { entries, problem } = readGaps();
  const result = checkSurface({
    actions: ACTIONS,
    count: GAP_COUNT,
    entries,
    leaves,
  });
  return {
    ...result,
    findings: [
      ...(leaves.length === 0
        ? ["headless-surface: no command tree leaf found under apps/cli/src"]
        : []),
      ...findings,
      ...(problem === undefined ? [] : [problem]),
      ...result.findings,
    ],
    leaves,
  };
};

const NOT_APPLICABLE = "n/a";

/** @param {Measure} measure @param {string} option */
const cellOf = ({ action, leaf }, option) => {
  if (leaf === undefined || (option !== "--json" && !action.mutates))
    return NOT_APPLICABLE;
  if (option === "--json") return leaf.json ? "yes" : "no";
  return leaf.options.includes(option) ? "yes" : "no";
};

/** How a leaf applies a preview by digest. @param {Measure} measure */
const digestCell = (measure) => {
  const option = measure.action.confirmation ?? CONFIRM;
  const cell = cellOf(measure, option);
  return cell === "yes" ? `\`${option}\`` : cell;
};

/** The measures whose leaf is a release-disabled candidate. @param {ReadonlyArray<Measure>} measures */
const candidatesOf = (measures) =>
  measures.filter(({ leaf }) => leaf?.status === "candidate").length;

/** The measures that a leaf does. @param {ReadonlyArray<Measure>} measures */
const measuredOf = (measures) =>
  measures.filter(({ leaf }) => leaf !== undefined).length;

/** @param {Measure} measure */
const leafCell = ({ action, gone, leaf, near }) => {
  if (leaf !== undefined) return `\`maia ${leaf.leaf}\``;
  if (gone !== undefined) return `missing (\`maia ${gone}\`)`;
  return near.length === 0
    ? "missing"
    : `missing (${near.map((each) => `\`maia ${each.leaf}\``).join(", ")} without ${(action.options ?? []).map((option) => `\`${option}\``).join(", ")})`;
};

/**
 * The measure as a Markdown table, with the count of gaps and of candidates.
 * @param {ReadonlyArray<Measure>} measures
 * @returns {ReadonlyArray<string>}
 */
export const formatTable = (measures) => [
  "| Action | Leaf today | Status | `--json` | `--dry-run` | `--yes` | Digest apply |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...measures.map(
    (measure) =>
      `| ${[
        measure.action.action,
        leafCell(measure),
        measure.leaf?.status ?? NOT_APPLICABLE,
        cellOf(measure, "--json"),
        cellOf(measure, DRY_RUN),
        cellOf(measure, YES),
        digestCell(measure),
      ].join(" | ")} |`,
  ),
  "",
  `Gaps: ${String(measures.reduce((sum, { lacks }) => sum + lacks.length, 0))}. Release-disabled candidates: ${String(candidatesOf(measures))} of ${String(measuredOf(measures))} leaves measured.`,
];

if (isDirectRun(import.meta.url)) {
  const { findings, gaps, leaves, measures } =
    checkHeadlessSurface(repositoryRoot);
  const [mode] = process.argv.slice(2);
  if (mode === "--leaves") {
    console.info(
      JSON.stringify({
        flags: CONFIRMATION_FLAGS,
        leaves: leaves
          .map(({ json, leaf, options, status }) => ({
            json,
            leaf,
            options,
            status,
          }))
          .toSorted((left, right) => (left.leaf < right.leaf ? -1 : 1)),
      }),
    );
  } else if (mode === "--table") {
    formatTable(measures).forEach((line) => {
      console.info(line);
    });
  }
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
  else if (mode === undefined)
    console.info(
      `Headless surface check: ${String(ACTIONS.length)} actions, ${String(measuredOf(measures))} leaves measured (${String(candidatesOf(measures))} release-disabled candidates), 0 new gaps, known gaps: ${String(gaps)}.`,
    );
}
