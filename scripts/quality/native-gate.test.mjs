import assert from "node:assert/strict";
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
const version = "0.5.2";

/**
 * @typedef {Partial<Readonly<{
 *   dependencyBlocker: boolean;
 *   dynamic: number;
 *   failed: number;
 *   fences: ReadonlyArray<string>;
 *   island: boolean;
 *   statementsFailed: number;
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
  ...dependencySites(directory, fields.dependencyBlocker ?? false),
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
    stats: { statementsFailed: fields.statementsFailed ?? fields.failed ?? 0 },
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

void test("dynamic sites and fences count in the package's own files only", () => {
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
  const value = /** @type {{ diagnostics: Array<Record<string, unknown>> }} */ (
    JSON.parse(report("/p", { dynamic: 2 }))
  );
  const relative = value.diagnostics.map((item) =>
    item.code === "SC6104" ? { ...item, file: "src/index.ts" } : item,
  );
  assert.equal(
    parseReport(JSON.stringify({ ...value, diagnostics: relative }), "/p")
      .dynamic,
    2,
  );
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
 *   files?: Readonly<Record<string, string>>;
 *   gate?: ReadonlyArray<string>;
 *   link?: boolean;
 *   packages?: Readonly<Record<string, unknown>>;
 *   write?: boolean;
 * }>} ScratchOptions `files` adds files to packages/demo (a path ending in
 * "/" is a folder); `gate` names the packages to check, in order; `link`
 * reaches the repository through a symbolic link.
 */

/**
 * A scratch repository with the packages demo and other and a fake scriptc
 * running `body`.
 * @param {string} root @param {string} body shell script body @param {ScratchOptions} options
 * @returns {string} the scriptc path
 */
const writeScratch = (root, body, { files = {}, packages }) => {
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
  mkdirSync(join(root, "scripts/quality"), { recursive: true });
  const seeded = { "@maiaos/demo": baseline, "@maiaos/other": baseline };
  writeFileSync(
    join(root, baselinePath),
    JSON.stringify({ packages: packages ?? seeded }),
  );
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
      written: /** @type {{ packages: Record<string, unknown> }} */ (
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
  `[ "$*" = "coverage src/index.ts --strict --node-islands=off --fail-on=blockers --print diagnostics" ] || exit 9\nsed "s#PWD_HERE#$(pwd -P)#g" <<'EOF'\n${json}\nEOF\nexit 1`;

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
    /dynamic sites grew/u,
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
    /@maiaos\/demo must be/u,
  );
});

/**
 * Runs the gate's command in a scratch copy of the repository whose pnpm records
 * that it ran and does nothing else.
 * @param {ReadonlyArray<string>} options command-line arguments
 * @param {string} [installed] the version of an installed compiler
 */
const cliScratch = (options, installed) => {
  const root = mkdtempSync(join(tmpdir(), "native-gate-cli-"));
  try {
    writeScratch(root, "exit 9", {});
    [
      "scripts/quality/native-gate.mjs",
      "scripts/dev/environment.mjs",
      "scripts/lib/process.mjs",
      "scripts/lib/git-fixture-environment.mjs",
    ].forEach((path) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      copyFileSync(join(repositoryRoot, path), join(root, path));
    });
    mkdirSync(join(root, "tools/native"), { recursive: true });
    writeFileSync(
      join(root, "tools/native/package.json"),
      JSON.stringify({ devDependencies: { scriptc: version } }),
    );
    if (installed !== undefined) writeCompiler(root, installed);
    return runFakeInstall(root, options);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/**
 * An installed compiler that exits 9, with its install manifest.
 * @param {string} root @param {string} installed its version
 */
const writeCompiler = (root, installed) => {
  const bin = join(root, "tools/native/node_modules/scriptc/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "scriptc.exe"), "#!/bin/sh\nexit 9\n");
  chmodSync(join(bin, "scriptc.exe"), 0o755);
  writeFileSync(
    join(bin, "scriptc.exe.json"),
    `{"compiler_version":"${installed}"}`,
  );
};

/** @param {string} root @param {ReadonlyArray<string>} options */
const runFakeInstall = (root, options) => {
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/pnpm"), `#!/bin/sh\ntouch "${root}/ran"\n`);
  chmodSync(join(root, "bin/pnpm"), 0o755);
  const result = runCommand({
    arguments: [join(root, "scripts/quality/native-gate.mjs"), ...options],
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

void test("a compiler other than the pinned one is installed again before it runs", () => {
  const stale = cliScratch(["demo"], "0.5.0");
  assert.equal(stale.installed, true);
  assert.match(stale.output, /left no scriptc 0\.5\.2/u);
  assert.equal(stale.status, 1);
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
