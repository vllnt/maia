import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The roadmap lives in parts, so pull requests that touch different rows
 * touch different files and never conflict (ROADMAP-SPLIT):
 *
 *     ROADMAP.md                                the introduction, then the
 *                                               generated contents list
 *     roadmap/<NNN>-<slug>/README.md            one `## ` section, its tables
 *                                               reduced to header and separator
 *     roadmap/<NNN>-<slug>/table-<k>/<PPPP>-<id>.md
 *                                               one row of the section's k-th
 *                                               table, the row's line alone
 *
 * Sections join in folder order and rows in file order, so a new row takes a
 * free prefix: the next ten after the last, or one between two neighbours.
 * `renderRoadmap` joins the parts into the one document every roadmap check
 * reads; its test splits a document into parts and joins them back.
 */

export const ROADMAP_FILE = "ROADMAP.md";
export const ROADMAP_FOLDER = "roadmap";
export const CONTENTS_MARKER =
  "<!-- roadmap-contents: `pnpm roadmap --write` writes everything below -->";

const sectionFolder = /^\d{3}-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const tableFolder = /^table-[1-9]\d*$/u;
const rowFile = /^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const separator = /^\|(?:\s*:?-+:?\s*\|)+$/u;

/** A file name of lower-case words: `D-228 (D-FLEET)` is `d-228-d-fleet`. @param {string} text */
export const slug = (text) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

/** The first cell of a table row. @param {string} line */
export const rowId = (line) => /^\|([^|]*)\|/u.exec(line)?.[1]?.trim() ?? "";

/** @param {string} root @param {string} path */
const readText = (root, path) => readFileSync(join(root, path), "utf8");

/** The lines of a text whose every line ends in a newline. @param {string} text */
export const linesOf = (text) =>
  (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");

/** @param {string} root @param {string} path @param {RegExp} pattern */
const entries = (root, path, pattern) =>
  existsSync(join(root, path))
    ? readdirSync(join(root, path))
        .filter((name) => pattern.test(name))
        .toSorted()
    : [];

/** The table separator lines of a section, by line index. @param {ReadonlyArray<string>} lines */
export const separators = (lines) =>
  lines.flatMap((line, index) =>
    index > 0 && separator.test(line) && lines[index - 1]?.startsWith("|")
      ? [index]
      : [],
  );

/**
 * The introduction of ROADMAP.md: everything before the contents marker.
 * @param {string} text
 */
const introduction = (text) => {
  const at = text.indexOf(`${CONTENTS_MARKER}\n`);
  return at === -1 ? text : text.slice(0, at);
};

/**
 * @typedef {{ readonly path: string, readonly line: number }} Origin
 * @typedef {{ readonly text: string, readonly locate: (line: number) => string }} Roadmap
 * @typedef {{ readonly lines: Array<string>, readonly origins: Array<Origin> }} Output
 */

/** @param {Output} output @param {string} path @param {ReadonlyArray<string>} lines */
const append = (output, path, lines) => {
  lines.forEach((line, index) => {
    output.lines.push(line);
    output.origins.push({ line: index + 1, path });
  });
};

/** A section's README with each table's rows after its separator. @param {string} root @param {string} section @param {Output} output */
const appendSection = (root, section, output) => {
  const folder = `${ROADMAP_FOLDER}/${section}`;
  const readme = `${folder}/README.md`;
  const own = linesOf(readText(root, readme));
  const tables = separators(own);
  own.forEach((line, index) => {
    output.lines.push(line);
    output.origins.push({ line: index + 1, path: readme });
    const table = tables.indexOf(index) + 1;
    if (table === 0) return;
    const rows = `${folder}/table-${String(table)}`;
    entries(root, rows, rowFile).forEach((name) => {
      append(output, `${rows}/${name}`, [
        readText(root, `${rows}/${name}`).trimEnd(),
      ]);
    });
  });
};

/**
 * The whole roadmap as one document, and where each of its lines comes from.
 * A root without a roadmap folder renders its ROADMAP.md alone.
 * @param {string} root @returns {Roadmap}
 */
export const renderRoadmap = (root) => {
  /** @type {Output} */
  const output = { lines: [], origins: [] };
  const intro = introduction(readText(root, ROADMAP_FILE));
  append(output, ROADMAP_FILE, intro === "" ? [] : linesOf(intro));
  entries(root, ROADMAP_FOLDER, sectionFolder).forEach((section) => {
    appendSection(root, section, output);
  });
  return {
    locate: (line) => {
      const origin = output.origins[line - 1];
      return origin === undefined
        ? `${ROADMAP_FILE}:${String(line)}`
        : `${origin.path}:${String(origin.line)}`;
    },
    text: `${output.lines.join("\n")}\n`,
  };
};

/**
 * The contents list ROADMAP.md ends with: one link per section folder.
 * @param {ReadonlyArray<readonly [string, string]>} sections folder and heading
 */
export const contentsList = (sections) =>
  [
    CONTENTS_MARKER,
    "",
    "Each section below is a folder under `roadmap/`, and each table row a file in it,",
    "so pull requests that touch different rows never conflict. Edit a row in its own",
    "file; a new row is a new file whose number places it. `pnpm roadmap` prints the",
    "whole roadmap as one document, and `pnpm lint:documentation-contract` checks the parts.",
    "",
    ...sections.map(
      ([folder, heading]) =>
        `- [${heading.replace(/^## /u, "")}](./${ROADMAP_FOLDER}/${folder}/README.md)`,
    ),
    "",
  ].join("\n");

/** @param {string} place `file:line` @param {string} rule @param {string} message */
const finding = (place, rule, message) => `${place}: [${rule}] ${message}`;

/** Rows left in a README, which belong in files. @param {string} base @param {ReadonlyArray<string>} lines */
const rowsLeftIn = (base, lines) => {
  const tables = separators(lines);
  return lines.flatMap((line, index) =>
    index > 0 &&
    line.startsWith("|") &&
    lines[index - 1]?.startsWith("|") &&
    !tables.includes(index)
      ? [
          finding(
            `${base}/README.md:${String(index + 1)}`,
            "roadmap-row",
            `a table row belongs in its own file: move it to ${base}/table-${String(tables.filter((at) => at < index).length)}/<PPPP>-${slug(rowId(line))}.md`,
          ),
        ]
      : [],
  );
};

/** Folders beside the README that hold no table's rows. @param {string} root @param {string} base @param {number} tables */
const strayTables = (root, base, tables) =>
  readdirSync(join(root, base))
    .filter((name) => {
      if (name === "README.md") return false;
      const table = tableFolder.test(name) ? Number(name.slice(6)) : 0;
      return table < 1 || table > tables;
    })
    .map((name) =>
      finding(
        `${base}/${name}:1`,
        "roadmap-table",
        `matches none of the ${String(tables)} table(s) in ${base}/README.md; name the folder table-<k> for the k-th table, or add that table's header and separator`,
      ),
    );

/** @param {string} root @param {string} path the row file */
const checkRow = (root, path) => {
  const name = path.split("/").at(-1) ?? "";
  if (!rowFile.test(name))
    return "a row file is named <PPPP>-<id>.md: four digits that place it, then the row's ID in lower-case words";
  const [line = "", ...rest] = readText(root, path).split("\n");
  if (
    rest.join("") !== "" ||
    rest.length !== 1 ||
    !line.startsWith("| ") ||
    !line.endsWith(" |")
  )
    return "holds one table row: a single line `| <ID> | … |` ending in a newline";
  const expected = `${name.slice(0, 5)}${slug(rowId(line))}.md`;
  return name === expected
    ? undefined
    : `the file names another row; rename it to ${expected} for ID ${rowId(line)}`;
};

/** The row files of a section's tables. @param {string} root @param {string} base @param {number} tables */
const rowFindings = (root, base, tables) =>
  Array.from(
    { length: tables },
    (_, index) => `${base}/table-${String(index + 1)}`,
  )
    .filter((folder) => existsSync(join(root, folder)))
    .flatMap((folder) =>
      readdirSync(join(root, folder)).map((name) => `${folder}/${name}`),
    )
    .flatMap((path) => {
      const message = checkRow(root, path);
      return message === undefined
        ? []
        : [finding(`${path}:1`, "roadmap-row", message)];
    });

/** @param {string} root @param {string} section */
const checkSection = (root, section) => {
  const base = `${ROADMAP_FOLDER}/${section}`;
  if (!existsSync(join(root, base, "README.md")))
    return [
      finding(
        `${base}:1`,
        "roadmap-section",
        "has no README.md; add the section's heading and text there",
      ),
    ];
  const lines = readText(root, `${base}/README.md`).split("\n");
  const tables = separators(lines).length;
  return [
    ...(lines[0]?.startsWith("## ") === true
      ? []
      : [
          finding(
            `${base}/README.md:1`,
            "roadmap-section",
            "starts with its `## ` heading; put the heading on the first line",
          ),
        ]),
    ...rowsLeftIn(base, lines),
    ...strayTables(root, base, tables),
    ...rowFindings(root, base, tables),
  ];
};

/**
 * Each section folder in order, with the first line of its README.md.
 * @param {string} root @returns {ReadonlyArray<readonly [string, string]>}
 */
export const sectionHeadings = (root) =>
  entries(root, ROADMAP_FOLDER, sectionFolder).map((folder) => {
    const readme = `${ROADMAP_FOLDER}/${folder}/README.md`;
    return /** @type {const} */ ([
      folder,
      existsSync(join(root, readme))
        ? (linesOf(readText(root, readme))[0] ?? "")
        : "",
    ]);
  });

/** ROADMAP.md with its contents list written from the section folders. @param {string} root */
export const writtenIndex = (root) =>
  `${introduction(readText(root, ROADMAP_FILE))}${contentsList(sectionHeadings(root))}`;

/** Findings about ROADMAP.md and the section folders themselves. @param {string} root @param {ReadonlyArray<readonly [string, string]>} headings */
const indexFindings = (root, headings) => {
  const text = readText(root, ROADMAP_FILE);
  const introLines = introduction(text).split("\n");
  return [
    ...introLines.flatMap((line, index) =>
      line.startsWith("|") || line.startsWith("## ")
        ? [
            finding(
              `${ROADMAP_FILE}:${String(index + 1)}`,
              "roadmap-index",
              `${ROADMAP_FILE} holds the introduction alone; move this section or row into ${ROADMAP_FOLDER}/`,
            ),
          ]
        : [],
    ),
    ...(headings.length === 0 || text === writtenIndex(root)
      ? []
      : [
          finding(
            `${ROADMAP_FILE}:${String(introLines.length)}`,
            "roadmap-contents",
            "the contents list differs from the section folders; run `pnpm roadmap --write`",
          ),
        ]),
  ];
};

/**
 * Findings for the roadmap's parts, each `file:line: [rule] message` with
 * the fix in the message.
 * @param {string} root @returns {ReadonlyArray<string>}
 */
export const checkRoadmapLayout = (root) => {
  const headings = sectionHeadings(root);
  const strays = (
    existsSync(join(root, ROADMAP_FOLDER))
      ? readdirSync(join(root, ROADMAP_FOLDER))
      : []
  )
    .filter((name) => !sectionFolder.test(name))
    .map((name) =>
      finding(
        `${ROADMAP_FOLDER}/${name}:1`,
        "roadmap-section",
        "a section folder is named <NNN>-<slug>: three digits that place it, then lower-case words",
      ),
    );
  return [
    ...strays,
    ...indexFindings(root, headings),
    ...headings.flatMap(([folder]) => checkSection(root, folder)),
  ];
};
