import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";

import {
  baselinePath,
  findings,
  gatePackage,
  gateRunsLocally,
  islandProbes,
  islandsJson,
  nextBaseline,
  parseReport,
  readBaselines,
} from "./native-gate.mjs";

const fence = "SC2020-a732e190";
const version = "0.5.2";

/**
 * @typedef {Partial<Readonly<{
 *   dependencyBlocker: boolean;
 *   dynamic: number;
 *   failed: number;
 *   fences: ReadonlyArray<string>;
 *   island: boolean;
 *   statementsFailed: number;
 *   unattributed: number;
 *   version: string;
 * }>>} Fields
 */

/**
 * `count` diagnostics with one code in the package's src/index.ts.
 * @param {string} directory @param {number} count
 * @param {Readonly<{ category: string; code: string; scope: string }>} kind
 */
const sites = (directory, count, kind) =>
  Array.from({ length: count }, () => ({
    ...kind,
    file: join(directory, "src/index.ts"),
    group: `${kind.code}-1`,
    line: 3,
    message: "not supported",
    severity: "error",
  }));

/**
 * A dependency's fence and dynamic site, which never count, and with
 * `blocker` a statement of it that cannot compile, which always does.
 * @param {string} directory @param {boolean} blocker
 */
const dependencySites = (directory, blocker) => {
  const at = {
    file: join(directory, "node_modules/effect/dist/Hash.js"),
    line: 3,
    message: "not supported",
    severity: "error",
  };
  return [
    ...(blocker ? ["deferred", "reached"] : ["deferred"]).map((scope) => ({
      ...at,
      category: "unsupported",
      code: "SC1090",
      group: "SC1090-087ae45f",
      scope,
    })),
    { ...at, category: "performance", code: "SC6107", group: "SC6107-1" },
  ].map((value) => ({ scope: "reached", ...value }));
};

/** A fence in the package's src/index.ts. @param {string} directory @param {string} group */
const fenceSite = (directory, group) => ({
  category: "unsupported",
  code: "SC2020",
  file: join(directory, "src/index.ts"),
  group,
  scope: "deferred",
  severity: "error",
});

/**
 * The diagnostics of a report for a package in `directory`.
 * @param {string} directory @param {Fields} fields
 */
const diagnostics = (directory, fields) => [
  ...(fields.fences ?? []).map((group) => fenceSite(directory, group)),
  // scriptc rolls a package's dynamic statements into one summary.
  ...sites(directory, (fields.dynamic ?? 10) > 0 ? 1 : 0, {
    category: "performance",
    code: "SC6107",
    scope: "reached",
  }),
  ...sites(directory, fields.failed ?? 0, {
    category: "unsupported",
    code: "SC2002",
    scope: "reached",
  }),
  ...dependencySites(directory, fields.dependencyBlocker ?? false),
];

/**
 * What --explain-dynamic lists: the package's dynamic function, a helper
 * scriptc adds for an untyped property (outside the total) and a
 * dependency's dynamic function.
 * @param {string} directory @param {number} dynamic
 */
const dynamicFunctions = (directory, dynamic) => [
  {
    column: 1,
    file: join(directory, "src/index.ts"),
    line: 1,
    name: "%fn.1",
    statements: dynamic,
  },
  {
    column: 1,
    file: join(directory, "src/index.ts"),
    line: 2,
    name: "%dyn.class.property.1",
    statements: 1,
  },
  {
    column: 1,
    file: join(directory, "node_modules/effect/dist/Hash.js"),
    line: 3,
    name: "%fn.2",
    statements: 4,
  },
];

/**
 * A scriptc coverage report for a package in `directory`.
 * @param {string} directory @param {Fields} [fields]
 */
const report = (directory, fields = {}) =>
  JSON.stringify({
    command: "coverage",
    compilerVersion: fields.version ?? version,
    diagnostics: diagnostics(directory, fields),
    entry: join(directory, "src/index.ts"),
    nodeIslands: {
      islands: [],
      violations: fields.island
        ? [{ code: "SC8002", message: "npm package 'effect' is outside" }]
        : [],
    },
    phase: "compile",
    schema: "scriptc-diagnostics",
    schemaVersion: 1,
    stats: {
      statementsDynamic:
        (fields.dynamic ?? 10) + 4 + (fields.unattributed ?? 0),
      statementsFailed: fields.statementsFailed ?? fields.failed ?? 0,
    },
    tiers: {
      dynamicFunctions: dynamicFunctions(directory, fields.dynamic ?? 10),
    },
  });

/** What scriptc reports when the source does not typecheck. @param {string} directory */
const preflight = (directory) => {
  const { stats, ...rest } = /** @type {Record<string, unknown>} */ (
    JSON.parse(report(directory))
  );
  assert.ok(stats);
  return JSON.stringify({
    ...rest,
    diagnostics: [
      {
        category: "invalid-source",
        code: "SC0001",
        file: join(directory, "src/index.ts"),
        group: "SC0001-15985ceb",
        line: 1,
        message: "Type expected.",
        scope: "preflight",
        severity: "error",
      },
    ],
    phase: "preflight",
  });
};

const baseline = {
  dynamic: 10,
  entry: "src/index.ts",
  fences: [fence],
  scriptc: version,
};

/** @param {Fields} fields */
const measure = (fields) => parseReport(report("/p", fields), "/p");

/**
 * @param {Fields} fields
 * @param {string} [tests] the text of the package's one test file
 * @param {Readonly<Record<string, string>>} [other] more source files
 */
const check = (fields, tests = `// scriptc fence ${fence}`, other = {}) =>
  findings({
    baseline,
    measure: measure(fields),
    name: "@maiaos/demo",
    sources: new Map([["src/index.test.ts", tests], ...Object.entries(other)]),
  });

void test("a report that matches the baseline passes, and a shrink passes", () => {
  assert.deepEqual(check({ fences: [fence] }), []);
  assert.deepEqual(check({ dynamic: 9 }), []);
});

void test("dynamic statements and fences count in the package's own files only", () => {
  const { blockers, dynamic, fences } = measure({
    dynamic: 3,
    fences: [fence],
  });
  assert.deepEqual(
    { blockers, dynamic, fences },
    {
      blockers: [],
      dynamic: 3,
      fences: [fence],
    },
  );
});

void test("dynamic statements come from --explain-dynamic, whether scriptc rolls them into one diagnostic or reports none", () => {
  assert.equal(measure({ dynamic: 3 }).dynamic, 3);
  const value = /** @type {{ diagnostics: Array<{ code: string }> }} */ (
    JSON.parse(report("/p", { dynamic: 3 }))
  );
  const silent = value.diagnostics.filter(
    ({ code }) => !code.startsWith("SC61"),
  );
  assert.equal(
    parseReport(JSON.stringify({ ...value, diagnostics: silent }), "/p")
      .dynamic,
    3,
  );
});

/**
 * Parses a report whose --explain-dynamic list is `functions`, in
 * /p/src/index.ts at 1:1 unless they say otherwise, and whose dynamic total
 * is `total`.
 * @param {ReadonlyArray<Readonly<Record<string, unknown>>>} functions
 * @param {number} total
 */
const listing = (functions, total) => {
  const value = /** @type {{ stats: Record<string, unknown> }} */ (
    JSON.parse(report("/p", { dynamic: 0 }))
  );
  return parseReport(
    JSON.stringify({
      ...value,
      stats: { ...value.stats, statementsDynamic: total },
      tiers: {
        dynamicFunctions: functions.map((entry) => ({
          column: 1,
          file: "/p/src/index.ts",
          line: 1,
          ...entry,
        })),
      },
    }),
    "/p",
  );
};

/** @param {number} dynamic @param {number} before the baseline's count */
const growth = (dynamic, before) =>
  findings({
    baseline: { ...baseline, dynamic: before, fences: [] },
    measure: { ...measure({ dynamic: 0 }), dynamic },
    name: "@maiaos/demo",
    sources: new Map(),
  });

void test("a function at 1:1 and the module's top-level code in the same file both count", () => {
  const counted = listing(
    [
      { name: "%init.0", statements: 1 },
      { name: "sum", statements: 2 },
    ],
    3,
  );
  assert.equal(counted.dynamic, 3);
});

void test("scriptc's helpers (%dyn.*, %spread.*) are outside the count", () => {
  const counted = listing(
    [
      { name: "%init.0", statements: 1 },
      { line: 5, name: "%spread.iterable", statements: 1 },
      { line: 6, name: "%dyn.class.property.1", statements: 1 },
    ],
    1,
  );
  assert.equal(counted.dynamic, 1);
});

void test("every specialized copy counts, and copies dynamic on different statements do not throw", () => {
  const copies = [
    { name: "%init.0", statements: 2 },
    { line: 3, name: "work%982468156ad4", statements: 3 },
    { line: 3, name: "work%439cba0fd021", statements: 1 },
  ];
  assert.equal(listing(copies, 6).dynamic, 6);
});

/**
 * A file that starts with a function at 1:1 and has `top` dynamic statements
 * in its top-level code, beside the entry's own top-level code.
 * @param {number} top
 */
const helperFile = (top) => [
  { file: "/p/src/helper.ts", name: "heavy", statements: 5 },
  { file: "/p/src/helper.ts", name: "%init.1", statements: top },
  { name: "%init.0", statements: 1 },
];

/**
 * Two specialized copies of one function, the smaller with `smaller` dynamic
 * statements.
 * @param {number} smaller
 */
const twoCopies = (smaller) => [
  { name: "%init.0", statements: 2 },
  { line: 3, name: "work%982468156ad4", statements: 3 },
  { line: 3, name: "work%439cba0fd021", statements: smaller },
];

void test("growth in top-level code of a file that starts with a function, or in a smaller copy, fails the gate", () => {
  assert.match(
    growth(
      listing(helperFile(4), 10).dynamic,
      listing(helperFile(2), 8).dynamic,
    ).join("\n"),
    /dynamic statements grew from 8 to 10/u,
  );
  assert.match(
    growth(
      listing(twoCopies(2), 7).dynamic,
      listing(twoCopies(1), 6).dynamic,
    ).join("\n"),
    /dynamic statements grew from 6 to 7/u,
  );
});

void test("a dynamic function without a file or a statement count throws", () => {
  assert.throws(
    () => listing([{ file: "", name: "%fn.1", statements: 2 }], 2),
    /%fn\.1 has 2 dynamic statements and no file/u,
  );
  assert.throws(
    () => listing([{ name: "%fn.1", statements: "2" }], 2),
    /%fn\.1 has no statement count/u,
  );
});

void test("dynamic statements no function accounts for throw, as does a report without --explain-dynamic", () => {
  assert.throws(
    () => measure({ unattributed: 1 }),
    /scriptc reports 15 dynamic statements; its dynamic functions account for 14/u,
  );
  const value = /** @type {Record<string, unknown>} */ (
    JSON.parse(report("/p"))
  );
  assert.throws(
    () => parseReport(JSON.stringify({ ...value, tiers: undefined }), "/p"),
    /no tiers\.dynamicFunctions; run scriptc coverage with --explain-dynamic/u,
  );
});

void test("a blocker anywhere the program reaches fails, a dependency's too, and names its file", () => {
  assert.match(
    check({ dependencyBlocker: true }).join("\n"),
    /blocker: SC1090 node_modules\/effect\/dist\/Hash\.js:3 not supported/u,
  );
  assert.match(
    check({ statementsFailed: 2 }).join("\n"),
    /2 statements failed to compile/u,
  );
});

const dependencyBlocker = "SC1090-087ae45f";

void test("a dependency's blocker passes only when acceptedBlockers names it, and only a dependency's", () => {
  const blocked = measure({ dependencyBlocker: true });
  assert.deepEqual(blocked.blockers, []);
  assert.deepEqual(
    blocked.dependencyBlockers.map(({ id }) => id),
    [dependencyBlocker],
  );
  /** @param {ReadonlyArray<string>} ids @param {Fields} fields */
  const accepting = (ids, fields) =>
    findings({
      accepted: new Set(ids),
      baseline,
      measure: measure(fields),
      name: "@maiaos/demo",
      sources: new Map([["src/index.test.ts", `// ${fence}`]]),
    });
  assert.deepEqual(
    accepting([dependencyBlocker], { dependencyBlocker: true }),
    [],
  );
  assert.match(
    accepting(["SC1090-other"], { dependencyBlocker: true }).join("\n"),
    /blocker: .*Hash\.js:3 .*\(SC1090-087ae45f\); it passes only once a reviewed pull request lists SC1090-087ae45f/u,
  );
  assert.match(
    accepting(["SC2002-1"], { failed: 1 }).join("\n"),
    /blocker: SC2002 src\/index\.ts:3/u,
  );
});

void test("an accepted dependency blocker never hides statements that failed to compile", () => {
  const fields = { dependencyBlocker: true, statementsFailed: 35 };
  assert.deepEqual(measure(fields).blockers, [
    "35 statements failed to compile",
  ]);
  assert.match(
    findings({
      accepted: new Set([dependencyBlocker]),
      baseline,
      measure: measure(fields),
      name: "@maiaos/demo",
      sources: new Map([["src/index.test.ts", `// ${fence}`]]),
    }).join("\n"),
    /blocker: 35 statements failed to compile/u,
  );
  assert.match(
    gateScratch(printing(fields), {
      accepted: { [dependencyBlocker]: "reviewed: Effect's own site" },
      packages: {},
      write: true,
    }).found.join("\n"),
    /35 statements failed to compile/u,
  );
});

void test("a dependency's blocker without a group id is named by its package path and line", () => {
  const value = /** @type {{ diagnostics: Array<Record<string, unknown>> }} */ (
    JSON.parse(report("/p"))
  );
  value.diagnostics.push({
    category: "divergence",
    code: "SC6014",
    file: "/p/node_modules/.pnpm/effect@4.2.1/node_modules/effect/dist/Utils.js",
    group: "",
    line: 58,
    message: "key order",
    scope: "reached",
    severity: "error",
  });
  assert.deepEqual(
    parseReport(JSON.stringify(value), "/p").dependencyBlockers.map(
      ({ id }) => id,
    ),
    ["SC6014 effect/dist/Utils.js:58"],
  );
});

void test("a workspace dependency's blocker without a group id is named from the package folder", () => {
  const value = /** @type {{ diagnostics: Array<Record<string, unknown>> }} */ (
    JSON.parse(report("/repo/services/demo"))
  );
  value.diagnostics.push({
    category: "divergence",
    code: "SC6014",
    file: "/repo/packages/shared/src/keys.ts",
    group: "",
    line: 7,
    message: "key order",
    scope: "reached",
    severity: "error",
  });
  assert.deepEqual(
    parseReport(
      JSON.stringify(value),
      "/repo/services/demo",
    ).dependencyBlockers.map(({ id }) => id),
    ["SC6014 ../../packages/shared/src/keys.ts:7"],
  );
});

void test("--write seeds a package whose only blocker is accepted and keeps acceptedBlockers", () => {
  const accepted = { [dependencyBlocker]: "reviewed: Effect's own site" };
  const body = printing({ dependencyBlocker: true, dynamic: 7 });
  assert.match(
    gateScratch(body, { packages: {}, write: true }).found.join("\n"),
    /blocker: .*SC1090-087ae45f/u,
  );
  const seeded = gateScratch(body, { accepted, packages: {}, write: true });
  assert.deepEqual(seeded.found, []);
  assert.deepEqual(seeded.written.acceptedBlockers, accepted);
  assert.equal(
    /** @type {{ dynamic: number }} */ (seeded.written.packages["@maiaos/demo"])
      .dynamic,
    7,
  );
  assert.throws(
    () => gateScratch("exit 9", { accepted: { [dependencyBlocker]: "" } }),
    /acceptedBlockers must be/u,
  );
});

void test("fails closed on growth: more dynamic statements or a new fence", () => {
  assert.match(check({ dynamic: 11 }).join("\n"), /dynamic statements grew/u);
  assert.match(
    check(
      { fences: [fence, "SC2004-1d6621b3"] },
      `${fence} SC2004-1d6621b3`,
    ).join("\n"),
    /new fence SC2004-1d6621b3/u,
  );
});

void test("fails closed on any Node island and on any blocker", () => {
  assert.match(check({ island: true }).join("\n"), /^Node island: SC8002/u);
  assert.match(
    check({ failed: 1 }).join("\n"),
    /blocker: SC2002 src\/index\.ts:3/u,
  );
});

void test("a divergence, where native code behaves unlike Node, is a blocker too", () => {
  const value = /** @type {{ diagnostics: Array<unknown> }} */ (
    JSON.parse(report("/p"))
  );
  value.diagnostics.push({
    category: "divergence",
    code: "SC6001",
    file: "/p/src/index.ts",
    group: "SC6001-1",
    line: 2,
    message: "converting this copies it",
    scope: "reached",
    severity: "error",
  });
  assert.deepEqual(parseReport(JSON.stringify(value), "/p").blockers, [
    "SC6001 src/index.ts:2 converting this copies it [divergence]",
  ]);
});

void test("fails when no test file names a fence; a .spec file is a test file", () => {
  assert.match(
    check({ fences: [fence] }, "", { "src/index.ts": `// ${fence}` }).join(
      "\n",
    ),
    /fence SC2020-a732e190 is named by no test file/u,
  );
  assert.deepEqual(
    check({ fences: [fence] }, "", { "src/index.spec.ts": `// ${fence}` }),
    [],
  );
});

void test("fails on a scriptc-allow comment, which would hide a finding", () => {
  assert.match(
    check({}, undefined, {
      "src/index.ts": "const x: any = 1; // scriptc-allow SC6107",
    }).join("\n"),
    /^src\/index\.ts has a scriptc-allow comment/mu,
  );
});

void test("fails on a missing baseline and says how to add one", () => {
  const found = findings({
    baseline: undefined,
    measure: measure({}),
    name: "@maiaos/demo",
    sources: new Map(),
  });
  assert.match(
    found.join("\n"),
    /no baseline .* pnpm native:gate @maiaos\/demo --write/u,
  );
});

void test("fails when the report comes from another scriptc version than the package's baseline", () => {
  assert.match(
    check({ version: "0.6.0" }).join("\n"),
    /re-seed it with --write/u,
  );
});

void test("a report without nodeIslands has no island; a malformed one throws", () => {
  const { nodeIslands, ...rest } = /** @type {Record<string, unknown>} */ (
    JSON.parse(report("/p"))
  );
  assert.deepEqual(parseReport(JSON.stringify(rest), "/p").islands, []);
  assert.throws(
    () =>
      parseReport(
        JSON.stringify({ ...rest, nodeIslands: { islands: 1 } }),
        "/p",
      ),
    /not a scriptc-diagnostics v1/u,
  );
  assert.ok(nodeIslands);
});

void test("an unparseable or foreign report throws", () => {
  assert.throws(() => parseReport("scriptc: out of memory", "/p"), SyntaxError);
  assert.throws(
    () => parseReport(JSON.stringify({ schema: "other" }), "/p"),
    /not a scriptc-diagnostics v1/u,
  );
  const { stats, ...rest } = /** @type {Record<string, unknown>} */ (
    JSON.parse(report("/p"))
  );
  assert.ok(stats);
  assert.throws(
    () =>
      parseReport(JSON.stringify({ ...rest, command: "build", stats }), "/p"),
    /not a scriptc-diagnostics v1 coverage report/u,
  );
  assert.throws(() => parseReport(JSON.stringify(rest), "/p"), /no stats/u);
});

void test("a report that stopped before compiling throws, naming the phase and the first diagnostic", () => {
  assert.throws(
    () => parseReport(preflight("/p"), "/p"),
    /stopped in phase preflight: SC0001 src\/index\.ts:1 Type expected\./u,
  );
});

void test("paths resolve against the package folder; an entry outside it throws", () => {
  const value =
    /** @type {{ diagnostics: Array<Record<string, unknown>>; tiers: { dynamicFunctions: Array<Record<string, unknown>> } }} */ (
      JSON.parse(report("/p", { dynamic: 2, fences: [fence] }))
    );
  const relative = {
    ...value,
    diagnostics: value.diagnostics.map((item) =>
      item.code === "SC2020" ? { ...item, file: "src/index.ts" } : item,
    ),
    tiers: {
      dynamicFunctions: value.tiers.dynamicFunctions.map((item, index) =>
        index === 0 ? { ...item, file: "src/index.ts" } : item,
      ),
    },
  };
  const { dynamic, fences } = parseReport(JSON.stringify(relative), "/p");
  assert.deepEqual({ dynamic, fences }, { dynamic: 2, fences: [fence] });
  assert.throws(
    () =>
      parseReport(JSON.stringify({ ...value, entry: "/q/src/index.ts" }), "/p"),
    /entry \/q\/src\/index\.ts is outside the package/u,
  );
});

void test("a fence without a group id throws", () => {
  const value = /** @type {{ diagnostics: Array<Record<string, unknown>> }} */ (
    JSON.parse(report("/p", { fences: [""] }))
  );
  assert.throws(
    () => parseReport(JSON.stringify(value), "/p"),
    /deferred site without a group id/u,
  );
});

/** @param {Fields} fields @param {Readonly<{ seeded?: boolean; upgrade?: boolean }>} [options] */
const next = (fields, { seeded = true, upgrade = false } = {}) =>
  nextBaseline({
    baseline: seeded ? baseline : undefined,
    entry: "src/index.ts",
    measure: measure(fields),
    upgrade,
  });

void test("--write seeds a package, locks in a shrink and re-seeds on a scriptc upgrade", () => {
  assert.deepEqual(next({}, { seeded: false }), {
    dynamic: 10,
    entry: "src/index.ts",
    fences: [],
    scriptc: version,
  });
  assert.deepEqual(next({ dynamic: 9 }), {
    dynamic: 9,
    entry: "src/index.ts",
    fences: [],
    scriptc: version,
  });
  assert.equal(typeof next({ dynamic: 11 }, { upgrade: true }), "object");
});

void test("--write refuses growth, a Node island and a blocker", () => {
  assert.match(String(next({ dynamic: 11 })), /only shrink/u);
  assert.match(
    String(next({ island: true }, { seeded: false })),
    /Node island or a blocker/u,
  );
  assert.match(
    String(next({ failed: 2 }, { seeded: false })),
    /Node island or a blocker/u,
  );
});

/**
 * @typedef {Readonly<{
 *   accepted?: Readonly<Record<string, string>>;
 *   files?: Readonly<Record<string, string>>;
 *   gate?: ReadonlyArray<string>;
 *   link?: boolean;
 *   packages?: Readonly<Record<string, unknown>>;
 *   programs?: Readonly<Record<string, unknown>>;
 *   write?: boolean;
 * }>} ScratchOptions `files` adds files to packages/demo (a path ending in
 * "/" is a folder); `gate` names the packages to check, in order; `link`
 * reaches the repository through a symbolic link; `accepted` is the
 * baseline file's acceptedBlockers.
 */

/**
 * Writes the baseline file: the packages demo and other unless `packages`
 * names others, and `programs` when given.
 * @param {string} root @param {ScratchOptions} options
 */
const writeBaselines = (root, { accepted, packages, programs }) => {
  mkdirSync(join(root, "scripts/quality"), { recursive: true });
  const seeded = { "@maiaos/demo": baseline, "@maiaos/other": baseline };
  writeFileSync(
    join(root, baselinePath),
    JSON.stringify({
      ...(accepted === undefined ? {} : { acceptedBlockers: accepted }),
      packages: packages ?? seeded,
      ...(programs === undefined ? {} : { programs }),
    }),
  );
};

/**
 * A scratch repository with the packages demo and other and a fake scriptc
 * running `body`.
 * @param {string} root @param {string} body shell script body @param {ScratchOptions} options
 * @returns {string} the scriptc path
 */
const writeScratch = (root, body, options) => {
  const { files = {} } = options;
  ["demo", "other"].forEach((name) => {
    const directory = join(root, "packages", name);
    mkdirSync(join(directory, "src"), { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      `{"name":"@maiaos/${name}"}`,
    );
    writeFileSync(join(directory, "src/index.test.ts"), `// ${fence}`);
  });
  Object.entries(files).forEach(([path, body]) => {
    const file = join(root, "packages/demo", path);
    mkdirSync(path.endsWith("/") ? file : dirname(file), { recursive: true });
    if (!path.endsWith("/")) writeFileSync(file, body);
  });
  writeBaselines(root, options);
  writeFileSync(join(root, "scriptc"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(root, "scriptc"), 0o755);
  return join(root, "scriptc");
};

/**
 * Runs the gate in a scratch repository.
 * @param {string} body shell script body of the fake scriptc
 * @param {ScratchOptions} [options]
 */
const gateScratch = (body, options = {}) => {
  const made = mkdtempSync(join(tmpdir(), "native-gate-"));
  try {
    const root = options.link ? join(made, "link") : made;
    if (options.link) {
      mkdirSync(join(made, "real"));
      symlinkSync(join(made, "real"), root);
    }
    const scriptc = writeScratch(root, body, options);
    const write = options.write ?? false;
    return {
      found: (options.gate ?? ["demo"]).flatMap((name) =>
        gatePackage({ name, root, scriptc, write }),
      ),
      written:
        /** @type {{ acceptedBlockers?: unknown; packages: Record<string, unknown> }} */ (
          JSON.parse(readFileSync(join(root, baselinePath), "utf8"))
        ),
    };
  } finally {
    rmSync(made, { force: true, recursive: true });
  }
};

/**
 * A fake scriptc that checks its arguments, then prints `json` with its
 * physical folder in place of PWD_HERE and exits 1, as --strict does.
 * @param {string} json
 */
const printingJson = (json) =>
  `[ "$*" = "coverage src/index.ts --strict --node-islands=off --fail-on=blockers --print diagnostics --explain-dynamic" ] || exit 9\nsed "s#PWD_HERE#$(pwd -P)#g" <<'EOF'\n${json}\nEOF\nexit 1`;

/** @param {Fields} [fields] */
const printing = (fields) => printingJson(report("PWD_HERE", fields));

void test("runs scriptc in the package folder with the strict flags and passes on a matching report", () => {
  assert.deepEqual(gateScratch(printing({ fences: [fence] })).found, []);
});

void test("a repository reached through a symbolic link still counts the package's findings", () => {
  const linked = { link: true };
  assert.deepEqual(
    gateScratch(printing({ fences: [fence] }), linked).found,
    [],
  );
  assert.match(
    gateScratch(printing({ failed: 1 }), linked).found.join("\n"),
    /blocker: SC2002 src\/index\.ts:3/u,
  );
  assert.match(
    gateScratch(printing({ dynamic: 11 }), linked).found.join("\n"),
    /dynamic statements grew/u,
  );
});

void test("fails closed on a scriptc crash, an unexpected exit code and an unreadable report", () => {
  assert.match(
    gateScratch("kill -SEGV $$").found.join("\n"),
    /scriptc was killed by SIGSEGV/u,
  );
  assert.match(
    gateScratch("echo boom >&2; exit 3").found.join("\n"),
    /scriptc exited 3: boom/u,
  );
  assert.match(
    gateScratch("echo not json; exit 1").found.join("\n"),
    /scriptc exited 1 with a report the gate rejects/u,
  );
});

void test("a package without a baseline fails; --write seeds it", () => {
  const body = printing({ dynamic: 7 });
  assert.match(
    gateScratch(body, { packages: {} }).found.join("\n"),
    /has no baseline/u,
  );
  const seeded = gateScratch(body, { packages: {}, write: true });
  assert.deepEqual(seeded.found, []);
  assert.deepEqual(seeded.written.packages["@maiaos/demo"], {
    dynamic: 7,
    entry: "src/index.ts",
    fences: [],
    scriptc: version,
  });
});

void test("--write records nothing from a failed run or a strict finding", () => {
  const stopped = gateScratch(printingJson(preflight("PWD_HERE")), {
    packages: {},
    write: true,
  });
  assert.match(stopped.found.join("\n"), /stopped in phase preflight/u);
  assert.deepEqual(stopped.written.packages, {});
  const allowed = gateScratch(printing({}), {
    files: { "src/index.ts": "// scriptc-allow SC6107" },
    packages: {},
    write: true,
  });
  assert.match(allowed.found.join("\n"), /scriptc-allow/u);
  assert.deepEqual(allowed.written.packages, {});
});

void test("--write re-seeds each package of a scriptc upgrade, one after another", () => {
  const upgraded = gateScratch(printing({ dynamic: 12, version: "0.6.0" }), {
    gate: ["demo", "other"],
    write: true,
  });
  assert.deepEqual(upgraded.found, []);
  const counts = { dynamic: 12, entry: "src/index.ts", fences: [] };
  assert.deepEqual(upgraded.written.packages, {
    "@maiaos/demo": { ...counts, scriptc: "0.6.0" },
    "@maiaos/other": { ...counts, scriptc: "0.6.0" },
  });
});

void test("source scanning skips build output and folders named like files", () => {
  const found = gateScratch(printing({ fences: [fence] }), {
    files: {
      "coverage/index.test.js": `// ${fence}`,
      "src/folder.ts/": "",
      "src/index.test.ts": "",
    },
  }).found;
  assert.match(
    found.join("\n"),
    /fence SC2020-a732e190 is named by no test file/u,
  );
});

void test("a malformed baseline file throws before scriptc runs", () => {
  assert.throws(
    () =>
      gateScratch("exit 9", {
        packages: { "@maiaos/demo": { entry: "src/index.ts", fences: [] } },
      }),
    /@maiaos\/demo must be .*reset it to \{"packages": \{\}\} and re-seed/u,
  );
});

void test("the baseline file holds the native programs' outcome counts, and refuses a malformed one", () => {
  const root = mkdtempSync(join(tmpdir(), "native-gate-programs-"));
  const program = {
    blockers: 33,
    entry: "src/bin/main.ts",
    fences: 0,
    islandReasons: 58,
    scriptc: version,
  };
  /** @param {unknown} programs */
  const read = (programs) => {
    mkdirSync(join(root, "scripts/quality"), { recursive: true });
    writeFileSync(
      join(root, baselinePath),
      JSON.stringify({ packages: {}, programs }),
    );
    return readBaselines(root);
  };
  try {
    assert.deepEqual(read({ "@maiaos/host-prototype": program }).programs, {
      "@maiaos/host-prototype": program,
    });
    assert.throws(
      () => read({ "@maiaos/host-prototype": { ...program, fences: -1 } }),
      /@maiaos\/host-prototype must be .*"programs": \{name: \{blockers, entry, fences, islandReasons, scriptc\}\}/u,
    );
    assert.throws(() => read([]), /programs must be/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * @typedef {Readonly<{
 *   compiler?: boolean;
 *   installFails?: boolean;
 *   launcher?: "fails" | "writes";
 *   manifest?: string;
 *   packages?: Readonly<Record<string, unknown>>;
 *   programs?: Readonly<Record<string, unknown>>;
 * }>} CliOptions `compiler` writes an installed compiler that exits 9,
 * `installFails` makes the fake pnpm install exit 1,
 * `launcher` a package launcher that, on its first run, either writes
 * that compiler and its pinned manifest, as scriptc 0.6 does, or exits 1
 * without writing them,
 * `manifest` the text of its install manifest, and `packages` and
 * `programs` the baselines
 */

/**
 * Runs the gate's command in a scratch copy of the repository whose pnpm
 * records that it ran and does nothing else.
 * @param {ReadonlyArray<string>} options command-line arguments
 * @param {CliOptions} [setup]
 */
const cliScratch = (options, setup = {}) => {
  const root = mkdtempSync(join(tmpdir(), "native-gate-cli-"));
  try {
    writeScratch(root, "exit 9", {
      packages: setup.packages ?? {},
      programs: setup.programs,
    });
    [
      "scripts/quality/native-gate/native-gate.mjs",
      "scripts/quality/native-gate/native-outcome.mjs",
      "scripts/dev/environment.mjs",
      "scripts/lib/process.mjs",
      "scripts/lib/testing/git-fixture-environment.mjs",
    ].forEach((path) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      copyFileSync(join(repositoryRoot, path), join(root, path));
    });
    mkdirSync(join(root, "scripts/quality/native"), { recursive: true });
    writeFileSync(
      join(root, "scripts/quality/native/package.json"),
      JSON.stringify({ devDependencies: { scriptc: version } }),
    );
    writeCompiler(root, setup);
    return runFakeInstall(root, options, setup.installFails === true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {CliOptions} setup */
const writeCompiler = (root, { compiler = true, launcher, manifest }) => {
  const scriptc = join(root, "scripts/quality/native/node_modules/scriptc");
  if (launcher === "fails") {
    mkdirSync(scriptc, { recursive: true });
    writeFileSync(join(scriptc, "launcher.mjs"), "process.exit(1);\n");
  }
  if (launcher === "writes") {
    mkdirSync(scriptc, { recursive: true });
    writeFileSync(
      join(scriptc, "launcher.mjs"),
      [
        'import { chmodSync, mkdirSync, writeFileSync } from "node:fs";',
        'const bin = new URL("bin/", import.meta.url);',
        "mkdirSync(bin, { recursive: true });",
        'writeFileSync(new URL("scriptc.exe", bin), "#!/bin/sh\\nexit 9\\n");',
        'chmodSync(new URL("scriptc.exe", bin), 0o755);',
        `writeFileSync(new URL("scriptc.exe.json", bin), ${JSON.stringify(manifestOf(version))});`,
        "",
      ].join("\n"),
    );
  }
  if (manifest === undefined) return;
  const bin = join(scriptc, "bin");
  mkdirSync(bin, { recursive: true });
  if (compiler) {
    writeFileSync(join(bin, "scriptc.exe"), "#!/bin/sh\nexit 9\n");
    chmodSync(join(bin, "scriptc.exe"), 0o755);
  }
  writeFileSync(join(bin, "scriptc.exe.json"), manifest);
};

/** @param {string} version_ @returns {string} an install manifest */
const manifestOf = (version_) => `{"compiler_version":"${version_}"}`;

/**
 * @param {string} root @param {ReadonlyArray<string>} options
 * @param {boolean} [fails] whether the fake install exits 1
 */
const runFakeInstall = (root, options, fails = false) => {
  mkdirSync(join(root, "bin"));
  writeFileSync(
    join(root, "bin/pnpm"),
    `#!/bin/sh\ntouch "${root}/ran"\nexit ${fails ? "1" : "0"}\n`,
  );
  chmodSync(join(root, "bin/pnpm"), 0o755);
  const result = runCommand({
    arguments: [
      join(root, "scripts/quality/native-gate/native-gate.mjs"),
      ...options,
    ],
    command: process.execPath,
    cwd: root,
    environment: {
      ...process.env,
      ...Object.fromEntries([
        ["PATH", `${join(root, "bin")}:${process.env.PATH ?? ""}`],
      ]),
    },
  });
  return {
    installed: existsSync(join(root, "ran")),
    output: `${result.stdout}${result.stderr}`,
    status: result.status,
  };
};

void test("an unknown package fails before the first-use install", () => {
  const run = cliScratch(["nope"]);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /nope is not a workspace package/u);
  assert.equal(run.installed, false);
});

void test("--all takes no package name", () => {
  assert.equal(cliScratch(["--all", "demo"]).status, 2);
});

/** A native program's baseline with no count. */
const programBaseline = {
  blockers: 0,
  entry: "src/bin/main.ts",
  fences: 0,
  islandReasons: 0,
  scriptc: version,
};

/**
 * Whether check:architecture would run the gate in a scratch repository with
 * these baselines and this install manifest (none when undefined).
 * @param {ScratchOptions} baselines @param {string} [manifest]
 */
const runsLocally = (baselines, manifest) => {
  const root = mkdtempSync(join(tmpdir(), "native-gate-local-"));
  try {
    writeBaselines(root, baselines);
    mkdirSync(join(root, "scripts/quality/native"), { recursive: true });
    writeFileSync(
      join(root, "scripts/quality/native/package.json"),
      JSON.stringify({ devDependencies: { scriptc: version } }),
    );
    writeCompiler(root, { manifest });
    return gateRunsLocally(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("--all gates each native program that has a baseline, not the packages alone", () => {
  const run = cliScratch(["--all"], {
    manifest: manifestOf(version),
    programs: { "@maiaos/host-prototype": programBaseline },
  });
  assert.equal(run.status, 1, run.output);
  assert.match(
    run.output,
    /@maiaos\/host-prototype is not a workspace package/u,
  );
});

void test("check:architecture runs the gate only with a baseline and the pinned scriptc installed", () => {
  const program = { "@maiaos/host-prototype": programBaseline };
  const pinned = manifestOf(version);
  assert.deepEqual(
    [
      runsLocally({}),
      runsLocally({ programs: program }),
      runsLocally({ packages: {} }, pinned),
      runsLocally({ packages: {}, programs: program }, pinned),
      runsLocally({}, manifestOf("0.5.0")),
      runsLocally({}, pinned),
    ],
    [false, false, false, true, false, true],
  );
});

void test("--all fails when nothing has a baseline: it would gate nothing", () => {
  const run = cliScratch(["--all"], { manifest: manifestOf(version) });
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /nothing has a baseline/u);
  assert.equal(run.installed, false);
});

void test("a compiler other than the pinned one is installed again before it runs", () => {
  const stale = cliScratch(["demo"], { manifest: manifestOf("0.5.0") });
  assert.equal(stale.installed, true);
  assert.match(stale.output, /left no scriptc 0\.5\.2/u);
  assert.equal(stale.status, 1);
});

void test("a package that writes its compiler on first launch gets that launch after install", () => {
  const run = cliScratch(["demo"], { launcher: "writes" });
  assert.equal(run.installed, true, run.output);
  assert.doesNotMatch(run.output, /left no scriptc/u);
  // The gate then runs the compiler the launch wrote, which exits 9.
  assert.match(run.output, /scriptc exited 9/u);
});

void test("a failed install never runs the launcher it may have left behind", () => {
  const run = cliScratch(["demo"], { installFails: true, launcher: "writes" });
  assert.equal(run.installed, true, run.output);
  assert.match(run.output, /left no scriptc 0\.5\.2/u);
  assert.equal(run.status, 1);
});

void test("a launcher that writes no compiler fails the gate after install", () => {
  const run = cliScratch(["demo"], { launcher: "fails" });
  assert.equal(run.installed, true, run.output);
  assert.match(run.output, /left no scriptc 0\.5\.2/u);
  assert.equal(run.status, 1);
});

void test("an unreadable install manifest or a missing compiler is installed again", () => {
  [
    { manifest: "{not json" },
    { compiler: false, manifest: manifestOf(version) },
  ].forEach((setup) => {
    const run = cliScratch(["demo"], setup);
    assert.equal(run.installed, true, run.output);
    assert.equal(run.status, 1);
  });
});

void test("--help and a usage error come before the baseline file is read", () => {
  const malformed = { packages: { "@maiaos/demo": {} } };
  const help = cliScratch(["--all", "--help"], malformed);
  assert.equal(help.status, 0, help.output);
  assert.match(help.output, /^Usage: pnpm native:gate/u);
  assert.equal(
    cliScratch(["--all", "--entry", "src/main.ts"], malformed).status,
    2,
  );
  assert.equal(cliScratch(["--all", "--entry", "src/main.ts"]).status, 2);
});

void test("pnpm native:gate --help prints the usage and exits 0", () => {
  const result = runCommand({
    arguments: ["scripts/quality/native-gate/native-gate.mjs", "--help"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Usage: pnpm native:gate <package>/u);
});

/**
 * A fake scriptc run that records where it ran and prints `stdout`.
 * @param {Array<string>} ran @param {string} stdout
 * @returns {import("./native-outcome.mjs").Run}
 */
const coverageRun = (ran, stdout) => (_command, arguments_, options) => {
  ran.push(`${options?.cwd ?? ""} ${arguments_.join(" ")}`);
  return {
    milliseconds: 1,
    missing: false,
    signal: undefined,
    status: 0,
    stderr: "",
    stdout: Buffer.from(stdout),
  };
};

const islandsReportJson = JSON.stringify({
  command: "coverage",
  compilerVersion: version,
  diagnostics: [],
  nodeIslands: {
    islands: [
      { package: "ws", reasons: [{}, {}], version: "8.23.1" },
      { package: "effect", reasons: [{}, {}, {}], version: "4.2.1" },
    ],
  },
  phase: "complete",
  schema: "scriptc-diagnostics",
  schemaVersion: 1,
});

/**
 * Runs `check` against a scratch repository, then removes it.
 * @param {(root: string) => void} check
 */
const inIslandsScratch = (check) => {
  const root = mkdtempSync(join(tmpdir(), "native-gate-islands-"));
  try {
    writeScratch(root, "exit 9", {});
    check(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const demoIslands = JSON.stringify(
  {
    entry: "src/index.ts",
    islands: [
      { package: "effect", reasons: 3, version: "4.2.1" },
      { package: "ws", reasons: 2, version: "8.23.1" },
    ],
    package: "@maiaos/demo",
    scriptc: version,
    total: 5,
  },
  undefined,
  2,
);

void test("--islands-report prints the reasons by package as JSON from the baseline's entry", () => {
  inIslandsScratch((root) => {
    /** @type {string[]} */
    const ran = [];
    const run = coverageRun(ran, islandsReportJson);
    assert.deepEqual(islandsJson({ name: "demo", root, run, scriptc: "s" }), {
      json: demoIslands,
    });
    assert.deepEqual(ran, [
      `${join(root, "packages/demo")} coverage src/index.ts --node-islands=auto --print diagnostics`,
    ]);
  });
});

void test("--islands-report runs the Effect probe from its folder and refuses an unknown name", () => {
  inIslandsScratch((root) => {
    /** @type {string[]} */
    const ran = [];
    const run = coverageRun(ran, islandsReportJson);
    const probe = islandProbes["effect-probe"] ?? "";
    const input = { root, run, scriptc: "s" };
    assert.ok("json" in islandsJson({ ...input, name: "effect-probe" }));
    assert.deepEqual(ran, [
      `${join(root, dirname(probe))} coverage effect-probe.ts --node-islands=auto --print diagnostics`,
    ]);
    assert.ok(existsSync(join(repositoryRoot, probe)), probe);
    assert.deepEqual(islandsJson({ ...input, name: "nope" }), {
      error:
        "nope is not a workspace package or an islands probe (effect-probe)",
    });
    assert.equal(ran.length, 1);
  });
});

void test("--islands-report prints no counts when scriptc gives no report", () => {
  const unreadable = cliScratch(["demo", "--islands-report"], {
    manifest: manifestOf(version),
  });
  assert.equal(unreadable.status, 1, unreadable.output);
  assert.match(
    unreadable.output,
    /^FAIL demo: Node island reasons unavailable: scriptc coverage ended with exit 9/mu,
  );
  assert.doesNotMatch(unreadable.output, /"total"/u);
  const unknown = cliScratch(["nope", "--islands-report"]);
  assert.equal(unknown.status, 1, unknown.output);
  assert.equal(unknown.installed, false);
  [
    ["demo", "--islands-report", "--write"],
    ["--all", "--islands-report"],
  ].forEach((options) => {
    assert.equal(cliScratch(options).status, 2, options.join(" "));
  });
});

void test("--islands-report runs the CLI's executable entry and gives no counts when scriptc is stopped", () => {
  /** @type {string[]} */
  const ran = [];
  /** @type {import("./native-outcome.mjs").Run} */
  const stopped = (command, arguments_, options) => {
    ran.push(`${options?.cwd ?? ""} ${command} ${arguments_.join(" ")}`);
    return {
      milliseconds: 1_150_000,
      missing: false,
      signal: "SIGTERM",
      status: 1,
      stderr: "",
      stdout: Buffer.from(""),
    };
  };
  assert.deepEqual(
    islandsJson({
      entry: "src/bin/maia.ts",
      name: "cli",
      root: repositoryRoot,
      run: stopped,
      scriptc: "/scriptc",
    }),
    {
      error:
        "Node island reasons unavailable: scriptc coverage ended with signal SIGTERM",
    },
  );
  assert.deepEqual(ran, [
    `${join(repositoryRoot, "apps/cli")} /scriptc coverage src/bin/maia.ts --node-islands=auto --print diagnostics`,
  ]);
});
