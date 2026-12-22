import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  buildGraph,
  checkDependencyGraph,
  compareGraphs,
  graphLedger,
  installedIn,
  isGraphSource,
  packageDirectory,
  prunedGraph,
  readPaths,
  readSpecifiers,
} from "./dependency-graph.mjs";

/** @param {string} json @returns {unknown} */
const exportsOf = (json) => JSON.parse(json);
const workspaces = new Map([
  [
    "@fixture/a",
    {
      directory: "packages/a",
      exports: exportsOf(
        '{".":{"import":"./dist/index.js"},"./feature":{"import":"./dist/feature.js"}}',
      ),
    },
  ],
  [
    "@fixture/b",
    {
      directory: "packages/b",
      exports: exportsOf('{".":{"import":"./dist/index.js"}}'),
    },
  ],
  [
    "@fixture/m",
    {
      directory: "packages/m",
      exports: exportsOf(
        '{"./cjs":"./dist/x.cjs","./mjs":"./dist/x.mjs","./jsx":"./dist/x.jsx","./dts":"./dist/x.d.ts","./idx":"./dist/index.cjs"}',
      ),
    },
  ],
  [
    "@fixture/node",
    {
      directory: "services/node",
      exports: exportsOf("{}"),
      paths: JSON.parse(
        '{"@app/*":["./src/*"],"fs":["./src/alpha/b.ts"],"effect":["./src/alpha/b.ts"]}',
      ),
    },
  ],
]);
const a = "services/node/src/alpha/a.ts";
const b = "services/node/src/alpha/b.ts";
const c = "services/node/src/alpha/c.ts";

/** @param {ReadonlyArray<ReadonlyArray<string>>} entries */
const scan = (entries) => {
  const files = new Map(entries.map(([path = "", text = ""]) => [path, text]));
  return buildGraph([...files.keys()], (path) => files.get(path) ?? "", {
    isExternal: (_importer, name) => name === "effect",
    workspaces,
  });
};

/** @param {ReadonlyArray<ReadonlyArray<string>>} entries */
const graphOf = (entries) => scan(entries).graph;

const loop = (/** @type {string} */ self, /** @type {string} */ other) =>
  `import { x } from "./${other}.js"; export const ${self} = x;`;
const cycle = [
  [a, loop("a", "b")],
  [b, loop("b", "a")],
];
const acyclic = [
  [a, "export const x = 1;"],
  [b, loop("b", "a")],
];
const pa = "packages/a/src";

void test("reads a file's specifiers once per text and again when the text changes", () => {
  const first = readSpecifiers(a, 'import { x } from "./first";');
  assert.equal(readSpecifiers(a, 'import { x } from "./first";'), first);
  assert.deepEqual(
    readSpecifiers(a, 'import { x } from "./second";').map(
      ({ specifier }) => specifier,
    ),
    ["./second"],
  );
  assert.deepEqual(
    readSpecifiers("packages/a/src/other.ts", 'import "./first";').map(
      ({ specifier }) => specifier,
    ),
    ["./first"],
  );
});

void test("classifies static, type-only and lazy specifiers", () => {
  const kinds = readSpecifiers(
    a,
    [
      'import { x } from "./s";',
      'import type { T } from "./t";',
      'import { type U } from "./u";',
      'import { type V, w } from "./v";',
      'export * from "./e";',
      'export type { T } from "./et";',
      'const m = import("./l");',
      'type Q = import("./q").Q;',
    ].join("\n"),
  ).map(({ kind, specifier }) => `${specifier}:${kind}`);
  assert.deepEqual(kinds, [
    "./s:static",
    "./t:type",
    "./u:type",
    "./v:static",
    "./e:static",
    "./et:type",
    "./l:lazy",
    "./q:type",
  ]);
});

void test("reports a cycle at the level of its weakest edge", () => {
  const lazy = graphOf([
    [a, 'export const a = () => import("./b.js");'],
    [b, loop("b", "a")],
  ]);
  assert.equal(lazy.cycles.static.length, 0);
  assert.equal(lazy.cycles.withLazy.length, 1);
  const typed = graphOf([
    [a, 'import type { b } from "./b.js"; export type A = typeof b;'],
    [b, loop("b", "a")],
  ]);
  assert.equal(typed.cycles.withLazy.length, 0);
  assert.equal(typed.cycles.withTypes.length, 1);
});

void test("a cycle through a self-package import is found", () => {
  const { diagnostics, graph } = scan([
    [`${pa}/index.ts`, 'export * from "./feature.js";'],
    [`${pa}/feature.ts`, 'import { x } from "@fixture/a"; export const y = x;'],
  ]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(Object.keys(graph.cycles.static[0] ?? {}), [
    `${pa}/feature.ts`,
    `${pa}/index.ts`,
  ]);
});

void test("a cycle across packages resolves through package exports", () => {
  const { diagnostics, graph } = scan([
    [`${pa}/index.ts`, 'export * from "./feature.js";'],
    [`${pa}/feature.ts`, 'import { y } from "@fixture/b"; export const x = y;'],
    [
      "packages/b/src/index.ts",
      'import { x } from "@fixture/a/feature"; export const y = x;',
    ],
  ]);
  assert.deepEqual(diagnostics, []);
  assert.equal(Object.keys(graph.cycles.static[0] ?? {}).length, 2);
});

void test("a barrel chain closes a cycle", () => {
  const { graph } = scan([
    [`${pa}/index.ts`, 'export * from "./deep/index.js";'],
    [`${pa}/deep/index.ts`, 'export * from "./leaf.js";'],
    [
      `${pa}/deep/leaf.ts`,
      'import { z } from "../index.js"; export const w = z;',
    ],
  ]);
  assert.equal(Object.keys(graph.cycles.static[0] ?? {}).length, 3);
});

void test("an internal import that does not resolve fails the check", () => {
  const { diagnostics } = scan([
    [
      `${pa}/other.ts`,
      [
        'import "./missing.js";',
        'import "@fixture/a/nope";',
        'import "./styles.css";',
        'import "@fixture/a/styles.css";',
        'import "@other/pkg/styles.css";',
        'import "effect";',
      ].join("\n"),
    ],
    [`${pa}/index.ts`, "export const x = 1;"],
  ]);
  assert.equal(diagnostics.length, 3);
  assert.match(diagnostics.join("\n"), /"\.\/missing\.js" does not resolve/u);
  assert.match(diagnostics.join("\n"), /"@fixture\/a\/nope" does not resolve/u);
  assert.match(
    diagnostics.join("\n"),
    /"@other\/pkg\/styles\.css" does not resolve/u,
  );
});

void test("a tsconfig path alias cycle is found", () => {
  const { diagnostics, graph } = scan([
    [a, 'import { x } from "@app/alpha/b"; export const a = x;'],
    [b, 'import { a } from "@app/alpha/a"; export const x = a;'],
  ]);
  assert.deepEqual(diagnostics, []);
  assert.equal(graph.cycles.static.length, 1);
});

void test("an unresolved alias and an unknown package are diagnostics", () => {
  const { diagnostics } = scan([
    [a, 'import "@app/missing"; import "left-pad"; import "node:fs";'],
  ]);
  assert.equal(diagnostics.length, 2);
  assert.match(diagnostics.join("\n"), /"@app\/missing"/u);
  assert.match(diagnostics.join("\n"), /"left-pad"/u);
});

void test("an alias that shadows a builtin or an installed package forms a cycle", () => {
  const files = [
    [a, 'import { x } from "fs"; import "effect"; export const a = x;'],
    [b, 'import { a } from "./a.js"; export const x = a;'],
  ];
  assert.equal(scan(files).graph.cycles.static.length, 1);
});

void test("a dependency its own install root declares resolves before that root is installed, and an undeclared one does not", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-install-root-"));
  mkdirSync(join(root, "services", "native", "src"), { recursive: true });
  mkdirSync(join(root, "services", "member", "src"), { recursive: true });
  const manifest = JSON.stringify({
    dependencies: { effect: "catalog:" },
    devDependencies: { vitest: "catalog:" },
  });
  writeFileSync(join(root, "services", "native", "package.json"), manifest);
  writeFileSync(join(root, "services", "native", "pnpm-lock.yaml"), "");
  // A workspace member has no lockfile of its own: the root installs it.
  writeFileSync(join(root, "services", "member", "package.json"), manifest);
  const isExternal = installedIn(root);
  assert.equal(isExternal("services/native/src/main.ts", "effect"), true);
  assert.equal(isExternal("services/native/src/main.ts", "vitest"), true);
  assert.equal(isExternal("services/native/src/main.ts", "undeclared"), false);
  assert.equal(isExternal("services/member/src/main.ts", "effect"), false);
});

void test("tsconfig paths are read through extends", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-paths-"));
  mkdirSync(join(root, "pkg"));
  writeFileSync(
    join(root, "base.json"),
    '{"compilerOptions":{"paths":{"fs":["./src/b.ts"]}}}',
  );
  writeFileSync(
    join(root, "pkg", "tsconfig.json"),
    '{"extends":"../base.json"}',
  );
  const { paths, pathsBase } = readPaths(root, "pkg");
  assert.deepEqual(paths, { fs: ["./src/b.ts"] });
  assert.equal(pathsBase, "");
});

void test("an alias to an acyclic file passes", () => {
  const { diagnostics, graph } = scan([
    [a, 'import { x } from "@app/alpha/b"; export const a = x;'],
    [b, "export const x = 1;"],
  ]);
  assert.deepEqual(diagnostics, []);
  assert.equal(graph.cycles.withTypes.length, 0);
});

void test("package export targets map to their own source family", () => {
  const files = ["x.cts", "x.mts", "x.tsx"].map((name) => [
    `packages/m/src/${name}`,
    "export const v = 1;",
  ]);
  const importer = ["packages/m/src/use.ts", ""];
  const { diagnostics } = scan([
    ...files,
    [
      importer[0] ?? "",
      [
        'import "@fixture/m/cjs";',
        'import "@fixture/m/mjs";',
        'import "@fixture/m/jsx";',
        'import "@fixture/m/dts";',
      ].join("\n"),
    ],
  ]);
  assert.deepEqual(diagnostics, []);
});

void test("a cts export never falls back to a sibling ts file", () => {
  const { diagnostics, graph } = scan([
    ["packages/m/src/index.ts", 'import "@fixture/m/idx";'],
    ["packages/m/src/index.cts", 'import "./index.js";'],
  ]);
  assert.deepEqual(diagnostics, []);
  assert.equal(Object.keys(graph.cycles.static[0] ?? {}).length, 2);
});

void test("a new cycle fails and an unchanged one passes", () => {
  const findings = compareGraphs(graphOf(cycle), graphOf(acyclic));
  assert.match(findings.join("\n"), /New static import cycle/u);
  assert.deepEqual(compareGraphs(graphOf(cycle), graphOf(cycle)), []);
});

void test("acyclic edges are free", () => {
  const more = [...acyclic, [c, loop("c", "a")]];
  assert.deepEqual(compareGraphs(graphOf(more), graphOf(acyclic)), []);
});

void test("an equal-sized swap of a cycle member fails", () => {
  const swapped = [
    [a, loop("a", "c")],
    [c, loop("c", "a")],
  ];
  assert.match(
    compareGraphs(graphOf(swapped), graphOf(cycle)).join("\n"),
    /New static import cycle/u,
  );
});

void test("reversing every edge of a cycle fails", () => {
  const forward = [
    [a, loop("a", "b")],
    [b, loop("b", "c")],
    [c, loop("c", "a")],
  ];
  const reversed = [
    [a, loop("a", "c")],
    [b, loop("b", "a")],
    [c, loop("c", "b")],
  ];
  assert.match(
    compareGraphs(graphOf(reversed), graphOf(forward)).join("\n"),
    /New static import cycle/u,
  );
});

void test("a new type edge inside a recorded cycle fails", () => {
  const typed = [
    [a, `${loop("a", "b")}\nimport type { Y } from "./c.js";`],
    [b, loop("b", "a")],
    [c, 'import type { Z } from "./a.js"; export type Y = Z;'],
  ];
  const findings = compareGraphs(graphOf(typed), graphOf(cycle));
  assert.match(findings.join("\n"), /New withTypes import cycle/u);
});

void test("an import that becomes type-only keeps its cycle recorded", () => {
  const lighter = [
    [a, 'import type { x } from "./b.js"; export type A = typeof x;'],
    [b, loop("b", "a")],
  ];
  const findings = compareGraphs(graphOf(lighter), graphOf(cycle));
  assert.doesNotMatch(findings.join("\n"), /^New /mu);
});

void test("a removed cycle edge forces the baseline to shrink", () => {
  const findings = compareGraphs(graphOf(acyclic), graphOf(cycle));
  assert.equal(findings.length, 3);
  assert.ok(findings.every((finding) => finding.endsWith("run --prune.")));
});

void test("a cycle that loses a member shrinks but cannot grow", () => {
  const three = [
    [a, loop("a", "b")],
    [
      b,
      'import { x } from "./c.js"; import { y } from "./a.js"; export const b = [x, y];',
    ],
    [c, loop("c", "b")],
  ];
  const findings = compareGraphs(graphOf(cycle), graphOf(three));
  assert.ok(findings.length > 0);
  assert.ok(findings.every((finding) => finding.endsWith("run --prune.")));
  assert.match(
    compareGraphs(graphOf(three), graphOf(cycle)).join("\n"),
    /New static import cycle/u,
  );
});

const d = "services/node/src/beta/d.ts";
const partIndex = "services/node/src/alpha/a/index.ts";
const part = "services/node/src/alpha/a/part.ts";
const until = "2027-01-31";
const today = "2026-12-22";
const after = "2027-02-01";
/**
 * A recorded graph with the pure-split allowance and its recorded parts.
 * @param {ReadonlyArray<ReadonlyArray<string>>} entries
 * @param {Readonly<Record<string, string>>} [splitParts]
 */
const allowing = (entries, splitParts = {}) => ({
  ...graphOf(entries),
  pureSplitsJoinCyclesUntil: until,
  splitParts,
});
/** `a` split into a subfolder named after it, behind that subfolder's index. */
const split = [
  [a, 'export * from "./a/index.js";'],
  [partIndex, 'export * from "./part.js";'],
  [part, 'import { x } from "../b.js"; export const a = x;'],
  [b, loop("b", "a")],
];
const splitRecorded = { [part]: a, [partIndex]: a };
const triangle = [
  [a, loop("a", "b")],
  [b, loop("b", "c")],
  [c, loop("c", "a")],
];

void test("before the date a recorded pure split joins its cycle, and an unrecorded one asks for --prune", () => {
  const recorded = allowing(cycle, splitRecorded);
  assert.deepEqual(compareGraphs(graphOf(split), recorded, today), []);
  assert.deepEqual(compareGraphs(graphOf(split), recorded, until), []);
  const unrecorded = compareGraphs(graphOf(split), allowing(cycle), today);
  assert.equal(unrecorded.length, 2);
  assert.ok(unrecorded.every((finding) => finding.endsWith("run --prune.")));
  assert.match(unrecorded.join("\n"), /is not recorded in splitParts/u);
  assert.match(
    compareGraphs(graphOf(split), graphOf(cycle), today).join("\n"),
    /New withTypes import cycle/u,
  );
});

void test("after the date a new pure split fails, and so does any split under a bad date", () => {
  const expired = compareGraphs(graphOf(split), allowing(cycle), after);
  assert.match(expired.join("\n"), /New static import cycle/u);
  const malformed = { ...graphOf(cycle), pureSplitsJoinCyclesUntil: "soon" };
  assert.match(
    compareGraphs(graphOf(split), malformed, today).join("\n"),
    /New static import cycle/u,
  );
});

void test("after the date the parts recorded before it pass with a warning that counts them", () => {
  const recorded = allowing(cycle, splitRecorded);
  const ledger = graphLedger(
    { diagnostics: [], graph: graphOf(split) },
    recorded,
    after,
  );
  assert.deepEqual(ledger.findings, []);
  assert.match(
    ledger.summary.join("\n"),
    /^::warning::Dependency graph: 2 split part\(s\) joined a recorded cycle before 2027-01-31/mu,
  );
  assert.doesNotMatch(
    graphLedger(
      { diagnostics: [], graph: graphOf(split) },
      recorded,
      today,
    ).summary.join("\n"),
    /::warning::/u,
  );
});

void test("a recorded part that no longer joins its cycle forces a prune", () => {
  const findings = compareGraphs(
    graphOf(cycle),
    allowing(cycle, splitRecorded),
    after,
  );
  assert.equal(findings.length, 2);
  assert.ok(findings.every((finding) => finding.endsWith("run --prune.")));
});

void test("a split part that gains an edge still fails", () => {
  const planted = [
    [a, 'export * from "./a/part.js";'],
    [
      part,
      'import { x } from "../b.js"; import { z } from "../c.js"; export const a = [x, z];',
    ],
    [b, loop("b", "c")],
    [c, loop("c", "a")],
  ];
  const parts = { [part]: a };
  [today, after].forEach((day) => {
    assert.match(
      compareGraphs(graphOf(planted), allowing(triangle, parts), day).join(
        "\n",
      ),
      /New static import cycle/u,
    );
  });
});

void test("a new edge between existing members still fails beside a recorded split", () => {
  const parts = { [part]: a };
  const between = [
    [a, 'export * from "./a/part.js";'],
    [part, 'import { x } from "../b.js"; export const a = x;'],
    [b, loop("b", "c")],
    [
      c,
      'import { a } from "./a.js"; import { b } from "./b.js"; export const c = [a, b];',
    ],
  ];
  [today, after].forEach((day) => {
    assert.match(
      compareGraphs(graphOf(between), allowing(triangle, parts), day).join(
        "\n",
      ),
      /New static import cycle/u,
    );
  });
});

void test("a new member that is no part of the original still fails", () => {
  const unrelated = [
    [a, 'export * from "./a/part.js";'],
    [part, 'import { x } from "../../beta/d.js"; export const a = x;'],
    [d, 'import { x } from "../alpha/b.js"; export { x };'],
    [b, loop("b", "a")],
  ];
  const parts = { [d]: a, [part]: a };
  assert.match(
    compareGraphs(graphOf(unrelated), allowing(cycle, parts), today).join("\n"),
    /New static import cycle/u,
  );
  const unreached = [
    [a, loop("a", "b")],
    [b, 'import { x } from "./a/part.js"; export const b = x;'],
    [part, 'import { a } from "../a.js"; export const x = a;'],
  ];
  assert.match(
    compareGraphs(
      graphOf(unreached),
      allowing(cycle, { [part]: a }),
      today,
    ).join("\n"),
    /New static import cycle/u,
  );
});

void test("a new cycle still fails while the allowance runs", () => {
  const extra = [
    ...cycle,
    [c, 'import { x } from "../beta/d.js"; export const c = x;'],
    [d, 'import { c } from "../alpha/c.js"; export const x = c;'],
  ];
  assert.match(
    compareGraphs(graphOf(extra), allowing(cycle), today).join("\n"),
    /New static import cycle/u,
  );
});

void test("a prune after a pure split records its parts and only the original members in the cycle", () => {
  assert.deepEqual(
    prunedGraph(graphOf(split), allowing(cycle), today),
    allowing(cycle, splitRecorded),
  );
  assert.deepEqual(
    prunedGraph(graphOf(split), allowing(cycle, splitRecorded), after),
    allowing(cycle, splitRecorded),
  );
  assert.deepEqual(
    prunedGraph(graphOf(cycle), allowing(cycle, splitRecorded), after),
    allowing(cycle),
  );
});

void test("the current tree matches the committed baseline", () => {
  assert.deepEqual(checkDependencyGraph({ root: repositoryRoot }).findings, []);
});

void test("an extension's own files are graph sources; its tests and the package's configs are not", () => {
  assert.deepEqual(
    [
      "extensions/maia/board/views/board.ts",
      "extensions/maia/board/views/board.test.ts",
      "extensions/vitest.config.mjs",
      "extensions/maia/board.ts",
    ].map((path) => isGraphSource(path)),
    [true, false, false, false],
  );
});

void test("an extension's file belongs to the extensions package: its installs and its tsconfig", () => {
  assert.deepEqual(
    ["extensions/maia/board/views/board.ts", "packages/sdk/src/index.ts"].map(
      (path) => packageDirectory(path),
    ),
    ["extensions", "packages/sdk"],
  );
  const root = mkdtempSync(join(tmpdir(), "graph-extensions-"));
  mkdirSync(join(root, "extensions", "node_modules", "some-dependency"), {
    recursive: true,
  });
  assert.equal(
    installedIn(root)(
      "extensions/maia/board/views/board.ts",
      "some-dependency",
    ),
    true,
  );
});
