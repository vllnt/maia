import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  checkRoadmapLayout,
  contentsList,
  linesOf,
  renderRoadmap,
  ROADMAP_FILE,
  ROADMAP_FOLDER,
  rowId,
  separators,
  slug,
  writtenIndex,
} from "./roadmap.mjs";
import { makeTemporaryDirectory } from "./temporary-directory.mjs";

/* The inverse of renderRoadmap, which split the repository's ROADMAP.md once. */

/** A section folder's name: its place, then the heading's name before a colon or a bracket. @param {number} position @param {string} heading */
const sectionName = (position, heading) =>
  `${String((position + 1) * 10).padStart(3, "0")}-${slug(heading.replace(/^## /u, "").split(/[:(]/u)[0] ?? "").slice(0, 48)}`;

/**
 * Moves each table row of a section into a file of its own, numbered in steps
 * of ten, and keeps the rest as the section's README.
 * @param {ReadonlyArray<string>} own @param {string} folder @param {Map<string, string>} parts
 */
const splitSection = (own, folder, parts) => {
  const tables = separators(own);
  /** @type {Array<string>} */
  const kept = [];
  let table = 0;
  let row = 0;
  own.forEach((line, index) => {
    if (tables.includes(index)) [table, row] = [table + 1, 1];
    else if (row > 0 && line.startsWith("|")) {
      const name = `${String(row * 10).padStart(4, "0")}-${slug(rowId(line))}.md`;
      parts.set(`${folder}/table-${String(table)}/${name}`, `${line}\n`);
      row += 1;
      return;
    } else row = 0;
    kept.push(line);
  });
  parts.set(`${folder}/README.md`, `${kept.join("\n")}\n`);
};

/**
 * The parts of a whole roadmap document: the inverse of `renderRoadmap`.
 * @param {string} text @returns {ReadonlyMap<string, string>}
 */
const splitRoadmap = (text) => {
  const lines = linesOf(text);
  const starts = lines.flatMap((line, index) =>
    line.startsWith("## ") ? [index] : [],
  );
  /** @type {Map<string, string>} */
  const parts = new Map();
  const sections = starts.map((start, position) => {
    const own = lines.slice(start, starts[position + 1] ?? lines.length);
    const name = sectionName(position, own[0] ?? "");
    splitSection(own, `${ROADMAP_FOLDER}/${name}`, parts);
    return /** @type {const} */ ([name, own[0] ?? ""]);
  });
  const intro = lines.slice(0, starts[0] ?? lines.length);
  parts.set(
    ROADMAP_FILE,
    `${intro.map((line) => `${line}\n`).join("")}${contentsList(sections)}`,
  );
  return parts;
};

const document = [
  "# Roadmap",
  "",
  "Intro text.",
  "",
  "## M0: land the work",
  "",
  "<!-- prettier-ignore -->",
  "| ID | Slice | State |",
  "|---|---|---|",
  "| G1 | Gates | On main |",
  "| D-228 (D-FLEET) | A decision, `a|b` kept as written | Review |",
  "",
  "M0 exits when every row is on main.",
  "",
  "## UXF: two tables",
  "",
  "| ID | Slice | State |",
  "|---|---|---|",
  "| U1 | First | Planned |",
  "",
  "Between the tables.",
  "",
  "| ID | Slice | State |",
  "|---|---|---|",
  "| U2 | Second | Planned |",
  "",
].join("\n");

/** The parts of `text` written under a new root. @param {string} text */
const rootOf = (text) => {
  const root = makeTemporaryDirectory(join(tmpdir(), "maia-roadmap-")).path;
  splitRoadmap(text).forEach((content, path) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  });
  return root;
};

void test("the parts join back into the very document they came from", () => {
  const root = rootOf(document);
  assert.equal(renderRoadmap(root).text, document);
  assert.deepEqual(checkRoadmapLayout(root), []);
  assert.deepEqual([...splitRoadmap(document).keys()].toSorted(), [
    "ROADMAP.md",
    "roadmap/010-m0/README.md",
    "roadmap/010-m0/table-1/0010-g1.md",
    "roadmap/010-m0/table-1/0020-d-228-d-fleet.md",
    "roadmap/020-uxf/README.md",
    "roadmap/020-uxf/table-1/0010-u1.md",
    "roadmap/020-uxf/table-2/0010-u2.md",
  ]);
});

void test("a row added in its own file joins its table in file order", () => {
  const root = rootOf(document);
  writeFileSync(
    join(root, "roadmap/010-m0/table-1/0015-g2.md"),
    "| G2 | Between | Planned |\n",
  );
  assert.match(
    renderRoadmap(root).text,
    /\| G1 \| Gates \| On main \|\n\| G2 \| Between \| Planned \|\n\| D-228/u,
  );
  assert.deepEqual(checkRoadmapLayout(root), []);
});

void test("each line of the whole roadmap names the part and line it comes from", () => {
  const { locate, text } = renderRoadmap(rootOf(document));
  const lines = text.split("\n");
  assert.equal(locate(lines.indexOf("Intro text.") + 1), "ROADMAP.md:3");
  assert.equal(
    locate(lines.indexOf("| G1 | Gates | On main |") + 1),
    "roadmap/010-m0/table-1/0010-g1.md:1",
  );
  assert.equal(
    locate(lines.indexOf("M0 exits when every row is on main.") + 1),
    "roadmap/010-m0/README.md:7",
  );
});

void test("a root without roadmap parts renders its ROADMAP.md alone", () => {
  const root = makeTemporaryDirectory(join(tmpdir(), "maia-roadmap-")).path;
  writeFileSync(join(root, "ROADMAP.md"), document);
  assert.equal(renderRoadmap(root).text, document);
});

void test("each layout finding names the part and the fix", () => {
  const root = rootOf(document);
  writeFileSync(
    join(root, "roadmap/010-m0/README.md"),
    "## M0: land the work\n\n| ID | Slice | State |\n|---|---|---|\n| G9 | Left behind | Planned |\n",
  );
  renameSync(
    join(root, "roadmap/010-m0/table-1/0010-g1.md"),
    join(root, "roadmap/010-m0/table-1/0010-g7.md"),
  );
  writeFileSync(
    join(root, "roadmap/010-m0/table-1/0030-x.md"),
    "| X | a |\n| Y | b |\n",
  );
  mkdirSync(join(root, "roadmap/010-m0/table-3"));
  mkdirSync(join(root, "roadmap/Notes"));
  mkdirSync(join(root, "roadmap/030-new"));
  writeFileSync(join(root, "roadmap/030-new/README.md"), "## New\n");
  assert.deepEqual(checkRoadmapLayout(root), [
    "roadmap/Notes:1: [roadmap-section] a section folder is named <NNN>-<slug>: three digits that place it, then lower-case words",
    "ROADMAP.md:5: [roadmap-contents] the contents list differs from the section folders; run `pnpm roadmap --write`",
    "roadmap/010-m0/README.md:5: [roadmap-row] a table row belongs in its own file: move it to roadmap/010-m0/table-1/<PPPP>-g9.md",
    "roadmap/010-m0/table-3:1: [roadmap-table] matches none of the 1 table(s) in roadmap/010-m0/README.md; name the folder table-<k> for the k-th table, or add that table's header and separator",
    "roadmap/010-m0/table-1/0010-g7.md:1: [roadmap-row] the file names another row; rename it to 0010-g1.md for ID G1",
    "roadmap/010-m0/table-1/0030-x.md:1: [roadmap-row] holds one table row: a single line `| <ID> | … |` ending in a newline",
  ]);
});

void test("pnpm roadmap --write brings the contents list up to the section folders", () => {
  const root = rootOf(document);
  rmSync(join(root, "roadmap/020-uxf"), { recursive: true });
  writeFileSync(join(root, "ROADMAP.md"), writtenIndex(root));
  assert.deepEqual(checkRoadmapLayout(root), []);
  assert.doesNotMatch(renderRoadmap(root).text, /UXF/u);
});

void test("the repository roadmap's parts follow the layout", () => {
  assert.deepEqual(checkRoadmapLayout(repositoryRoot), []);
});
