import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  checkRoadmapLayout,
  renderRoadmap,
  splitRoadmap,
  writtenIndex,
} from "./roadmap.mjs";
import { makeTemporaryDirectory } from "./temporary-directory.mjs";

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
