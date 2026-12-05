import console from "node:console";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { renderRoadmap } from "../lib/roadmap.mjs";

/**
 * Every slice row of the roadmap is a definition of done: this check fails on
 * a row that misses its check, KPI target, failure path, dependencies,
 * mutation class, lane or state. It reads the whole roadmap that
 * `renderRoadmap` joins from its parts, and names each finding by the part
 * and line it comes from. `documentation-policy.mjs` runs it with the other
 * documentation checks.
 */

export const sliceColumns = /** @type {const} */ ([
  "ID",
  "Slice",
  "Check",
  "KPI target",
  "Failure path",
  "Depends",
  "Mutation",
  "Lane",
  "State",
]);
const sliceHeader = `| ${sliceColumns.join(" | ")} |`;
const mutationClasses = new Set(["consequential", "mutation", "none", "read"]);
const lanes = new Set(["agents", "clients", "runtime", "ui"]);
const states = ["On main", "Review", "Planned", "Blocked"];
const idPattern = /^[A-Z][A-Za-z0-9.-]*$/u;
/** Decision and owner-question references: D-123, D-FLEET, Q4. */
const gatePattern = /^(?:D-\d{3}|D-[A-Z][A-Z0-9]*|Q\d+)$/u;
const noDependency = "—";

/** @param {string} line */
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((cell) => cell.trim());

/** @typedef {Readonly<{ cells: ReadonlyArray<string>; line: number }>} SliceRow */
/** @typedef {(line: number) => string} Locate */

/** @type {Locate} */
const inRoadmapFile = (line) => `ROADMAP.md:${String(line)}`;

/**
 * Slice rows and the findings about table shape, in document order.
 * @param {string} content @param {Locate} locate
 */
const readSliceRows = (content, locate) => {
  const lines = content.split(/\r?\n/u);
  /** @type {Array<SliceRow>} */
  const rows = [];
  /** @type {Array<string>} */
  const findings = [];
  let inSliceTable = false;
  lines.forEach((text, index) => {
    const line = index + 1;
    if (!text.trimStart().startsWith("|")) {
      inSliceTable = false;
      return;
    }
    if (text.trim() === sliceHeader) {
      inSliceTable = true;
      return;
    }
    if (text.trim().startsWith("| ID | Slice |")) {
      findings.push(
        `${locate(line)}: a slice table needs the columns ${sliceHeader}`,
      );
      return;
    }
    if (!inSliceTable || /^\|[\s|:-]+\|$/u.test(text.trim())) return;
    rows.push({ cells: cellsOf(text), line });
  });
  return { findings, rows };
};

/** @param {ReadonlyArray<string>} cells @param {string} column */
const cell = (cells, column) =>
  cells[sliceColumns.indexOf(/** @type {never} */ (column))] ?? "";

/** @param {string} depends @param {ReadonlySet<string>} ids */
const unknownDependencies = (depends, ids) =>
  depends === noDependency
    ? []
    : depends
        .split(",")
        .map((token) => token.trim())
        .filter((token) => !ids.has(token) && !gatePattern.test(token));

/** @param {ReadonlyArray<string>} cells @param {string} at @param {string} id */
const inspectClasses = (cells, at, id) => {
  const state = cell(cells, "State");
  const stateName = states.find((name) => state.startsWith(name));
  return [
    ...(mutationClasses.has(cell(cells, "Mutation"))
      ? []
      : [
          `${at}: ${id} Mutation must be one of ${[...mutationClasses].join(", ")}`,
        ]),
    ...(lanes.has(cell(cells, "Lane"))
      ? []
      : [`${at}: ${id} Lane must be one of ${[...lanes].join(", ")}`]),
    ...(stateName === undefined
      ? [`${at}: ${id} State must start with one of ${states.join(", ")}`]
      : []),
    ...(stateName === "Blocked" && !state.includes("(")
      ? [`${at}: ${id} is Blocked; name the blocker in parentheses`]
      : []),
  ];
};

/** @param {SliceRow} row @param {ReadonlySet<string>} ids @param {Locate} locate */
const inspectRow = ({ cells, line }, ids, locate) => {
  const at = locate(line);
  if (cells.length !== sliceColumns.length) {
    return [
      `${at}: has ${String(cells.length)} cells; a slice row needs ${String(sliceColumns.length)}`,
    ];
  }
  const id = cell(cells, "ID");
  return [
    ...sliceColumns.flatMap((column) =>
      cell(cells, column) === ""
        ? [`${at}: ${id || "row"} has an empty ${column}`]
        : [],
    ),
    ...(idPattern.test(id) ? [] : [`${at}: "${id}" is not a slice ID`]),
    ...(/\d/u.test(cell(cells, "KPI target"))
      ? []
      : [`${at}: ${id} needs a measurable KPI target (a number)`]),
    ...unknownDependencies(cell(cells, "Depends"), ids).map(
      (token) =>
        `${at}: ${id} depends on "${token}", which is no slice ID, decision (D-…) or owner question (Q…)`,
    ),
    ...inspectClasses(cells, at, id),
  ];
};

/**
 * The state of each slice row by its ID, for a file that points at a row.
 * @param {string} content @returns {ReadonlyMap<string, string>}
 */
export const sliceStates = (content) =>
  new Map(
    readSliceRows(content, inRoadmapFile).rows.map(({ cells }) => [
      cells[0] ?? "",
      cell(cells, "State"),
    ]),
  );

/**
 * @param {string} content the whole roadmap
 * @param {Locate} [locate] the part and line a line of `content` comes from
 * @returns {ReadonlyArray<string>}
 */
export const checkRoadmap = (content, locate = inRoadmapFile) => {
  const { findings, rows } = readSliceRows(content, locate);
  /** @type {Map<string, number>} */
  const seen = new Map();
  const duplicates = rows.flatMap(({ cells: [id = ""], line }) => {
    const first = seen.get(id);
    if (first === undefined) {
      seen.set(id, line);
      return [];
    }
    return [`${locate(line)}: ${id} repeats the slice of ${locate(first)}`];
  });
  const ids = new Set(seen.keys());
  return [
    ...(rows.length === 0 ? ["roadmap: no slice table found"] : []),
    ...findings,
    ...duplicates,
    ...rows.flatMap((row) => inspectRow(row, ids, locate)),
  ];
};

if (isDirectRun(import.meta.url)) {
  const roadmap = renderRoadmap(repositoryRoot);
  const findings = checkRoadmap(roadmap.text, roadmap.locate);
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
}
