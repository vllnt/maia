import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  baselinePath,
  findings,
  gatePackage,
  nextBaseline,
  parseReport,
} from "./native-gate.mjs";

const fence = "SC2020-a732e190";

/**
 * @typedef {Partial<Readonly<{
 *   dynamic: number;
 *   failed: number;
 *   fences: ReadonlyArray<string>;
 *   island: boolean;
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
  }));

/**
 * A dependency's fence, blocker and dynamic site, which never count.
 * @param {string} directory
 */
const dependencySites = (directory) => {
  const file = join(directory, "node_modules/effect/dist/Hash.js");
  return [
    ...["deferred", "reached"].map((scope) => ({
      category: "unsupported",
      code: "SC1090",
      file,
      group: "SC1090-087ae45f",
      scope,
    })),
    {
      category: "performance",
      code: "SC6107",
      file,
      group: "SC6107-1",
      scope: "reached",
    },
  ];
};

/** A fence in the package's src/index.ts. @param {string} directory @param {string} group */
const fenceSite = (directory, group) => ({
  category: "unsupported",
  code: "SC2020",
  file: join(directory, "src/index.ts"),
  group,
  scope: "deferred",
});

/**
 * A scriptc coverage report for a package in `directory`.
 * @param {string} directory @param {Fields} [fields]
 */
const report = (directory, fields = {}) =>
  JSON.stringify({
    compilerVersion: fields.version ?? "0.5.0",
    diagnostics: [
      ...(fields.fences ?? []).map((group) => fenceSite(directory, group)),
      ...sites(directory, fields.dynamic ?? 10, {
        category: "performance",
        code: "SC6104",
        scope: "reached",
      }),
      ...sites(directory, fields.failed ?? 0, {
        category: "unsupported",
        code: "SC2002",
        scope: "reached",
      }),
      ...dependencySites(directory),
    ],
    nodeIslands: {
      islands: [],
      violations: fields.island
        ? [{ code: "SC8002", message: "npm package 'effect' is outside" }]
        : [],
    },
    schema: "scriptc-diagnostics",
    schemaVersion: 1,
  });

const baseline = { dynamic: 10, entry: "src/index.ts", fences: [fence] };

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
    version: "0.5.0",
  });

void test("a report that matches the baseline passes, and a shrink passes", () => {
  assert.deepEqual(check({ fences: [fence] }), []);
  assert.deepEqual(check({ dynamic: 9 }), []);
});

void test("counts cover the package's own files, never a dependency's", () => {
  const { blockers, dynamic, fences } = measure({
    dynamic: 3,
    failed: 2,
    fences: [fence],
  });
  assert.deepEqual(
    { blockers, dynamic, fences },
    { blockers: 2, dynamic: 3, fences: [fence] },
  );
});

void test("fails closed on growth: more dynamic sites or a new fence", () => {
  assert.match(check({ dynamic: 11 }).join("\n"), /dynamic sites grew/u);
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
    /sites cannot compile \(blockers\)/u,
  );
});

void test("fails when no test file names a fence", () => {
  assert.match(
    check({ fences: [fence] }, "", { "src/index.ts": `// ${fence}` }).join(
      "\n",
    ),
    /fence SC2020-a732e190 is named by no test file/u,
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
    version: "0.5.0",
  });
  assert.match(
    found.join("\n"),
    /no baseline .* pnpm native:gate @maiaos\/demo --write/u,
  );
});

void test("fails when the report comes from another scriptc version", () => {
  assert.match(
    check({ version: "0.6.0" }).join("\n"),
    /re-seed them with --write/u,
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
  });
  assert.deepEqual(next({ dynamic: 9 }), {
    dynamic: 9,
    entry: "src/index.ts",
    fences: [],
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
 * Runs the gate in a scratch repository with one package and a fake scriptc
 * running `body`.
 * @param {string} body shell script body
 * @param {Readonly<{ packages?: Readonly<Record<string, unknown>>; write?: boolean }>} [options]
 */
const gateScratch = (body, { packages, write = false } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "native-gate-"));
  try {
    const directory = join(root, "packages/demo");
    mkdirSync(join(directory, "src"), { recursive: true });
    mkdirSync(join(root, "scripts/quality"), { recursive: true });
    writeFileSync(join(directory, "package.json"), '{"name":"@maiaos/demo"}');
    writeFileSync(join(directory, "src/index.test.ts"), `// ${fence}`);
    const baselines = { packages: packages ?? { "@maiaos/demo": baseline } };
    writeFileSync(
      join(root, baselinePath),
      JSON.stringify({ ...baselines, scriptc: "0.5.0" }),
    );
    const scriptc = join(root, "scriptc");
    writeFileSync(scriptc, `#!/bin/sh\n${body}\n`);
    chmodSync(scriptc, 0o755);
    return {
      found: gatePackage({ name: "demo", root, scriptc, write }),
      written: /** @type {{ packages: Record<string, unknown> }} */ (
        JSON.parse(readFileSync(join(root, baselinePath), "utf8"))
      ),
    };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/**
 * A fake scriptc that checks its arguments, then prints a report for the
 * folder it runs in and exits 1, as --strict does.
 * @param {Fields} [fields]
 */
const printing = (fields) =>
  `[ "$*" = "coverage src/index.ts --strict --node-islands=off --fail-on=blockers --print diagnostics" ] || exit 9\nsed "s#PWD_HERE#$PWD#g" <<'EOF'\n${report("PWD_HERE", fields)}\nEOF\nexit 1`;

void test("runs scriptc in the package folder with the strict flags and passes on a matching report", () => {
  assert.deepEqual(gateScratch(printing({ fences: [fence] })).found, []);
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
    /exited 1 without a readable report/u,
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
  });
});

void test("pnpm native:gate --help prints the usage and exits 0", () => {
  const result = runCommand({
    arguments: ["scripts/quality/native-gate.mjs", "--help"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Usage: pnpm native:gate <package>/u);
});
