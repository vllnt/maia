import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { URL } from "node:url";

import {
  checkProgram,
  inspectBinary,
  islandReasonsByPackage,
  islandsReport,
  libnodePacks,
  nextProgramBaseline,
  ratchetFindings,
  reportCounts,
} from "./native-outcome.mjs";

const version = "0.5.2";
const neededLibc =
  " 0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]\n 0x0000000000000001 (NEEDED)             Shared library: [libm.so.6]\n";

/**
 * @param {Partial<import("./native-outcome.mjs").RunResult>} fields
 * @returns {import("./native-outcome.mjs").RunResult}
 */
const result = (fields = {}) => ({
  milliseconds: 1,
  missing: false,
  signal: undefined,
  status: 0,
  stderr: "",
  stdout: Buffer.from(""),
  ...fields,
});

/** @param {Readonly<{ blockers?: number; fences?: number; islandReasons?: number }>} [counts] */
const report = ({ blockers = 0, fences = 0, islandReasons = 0 } = {}) =>
  JSON.stringify({
    compilerVersion: version,
    diagnostics: [
      ...Array.from({ length: blockers }, (_, at) => ({
        code: "SC6012",
        file: `node_modules/effect/dist/a${String(at)}.js`,
        scope: "",
      })),
      ...Array.from({ length: fences }, (_, at) => ({
        code: "SC2020",
        file: "src/bin/main.ts",
        group: `SC2020-${String(at)}`,
        scope: "deferred",
      })),
      { code: "SC6101", file: "src/bin/main.ts", scope: "" },
    ],
    nodeIslands: {
      islands: [
        {
          package: "effect",
          reasons: Array.from({ length: islandReasons }, () => ({})),
        },
      ],
    },
    phase: "complete",
    schema: "scriptc-diagnostics",
  });

/**
 * A fake host: clang, scriptc, readelf, nm, Node and the executable answer
 * as the overrides say, and as a passing program otherwise.
 * @param {Readonly<Record<string, (arguments_: ReadonlyArray<string>, environment: Readonly<Record<string, string>> | undefined) => import("./native-outcome.mjs").RunResult>>} overrides
 * @returns {import("./native-outcome.mjs").Run}
 */
const fakeHost =
  (overrides = {}) =>
  (command, arguments_, options = {}) => {
    const name = command === process.execPath ? "node" : basename(command);
    const override = overrides[name];
    if (override !== undefined)
      return override(arguments_, options.environment);
    if (name === "scriptc") {
      if (arguments_[0] === "coverage")
        return result({ status: 1, stdout: Buffer.from(report()) });
      writeFileSync(arguments_[3] ?? "", "binary");
      return result();
    }
    if (name === "readelf") return result({ stdout: Buffer.from(neededLibc) });
    if (name === "node" || name === "main")
      return result({ status: 1, stdout: Buffer.from("PREPARED FAILED") });
    return result();
  };

/** @param {import("./native-outcome.mjs").Run} run */
const check = (run) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-native-outcome-test-"));
  try {
    mkdirSync(join(directory, "fixtures"));
    writeFileSync(join(directory, "fixtures/stdin"), "input");
    return checkProgram({
      directory,
      entry: "src/bin/main.ts",
      fixed: { arguments: [], stdin: "fixtures/stdin" },
      platform: "linux",
      run,
      scriptc: "/tools/scriptc",
      toolsDirectory: directory,
    });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("a standalone executable that prints what Node prints passes", () => {
  const { counts, findings, measured } = check(fakeHost());
  assert.deepEqual(findings, []);
  assert.deepEqual(counts, {
    blockers: 0,
    fences: 0,
    islandReasons: 0,
    version,
  });
  assert.match(measured.join("\n"), /links libc\.so\.6, libm\.so\.6/u);
});

void test("fails an executable that links a library off the allow-list", () => {
  const { findings } = check(
    fakeHost({
      readelf: () =>
        result({
          stdout: Buffer.from(
            `${neededLibc} 0x0000000000000001 (NEEDED)             Shared library: [libnode.so.137]\n`,
          ),
        }),
    }),
  );
  assert.equal(findings.length, 1);
  assert.match(
    findings[0] ?? "",
    /links libnode\.so\.137, which is not on the linux allow-list/u,
  );
});

void test("fails an executable that carries a Node or V8 symbol", () => {
  const { findings } = check(
    fakeHost({
      nm: () =>
        result({
          stdout: Buffer.from(
            "0000000000001000 T main\n                 U napi_create_function\n0000000000002000 T _ZN2v87Isolate3NewEv\n",
          ),
        }),
    }),
  );
  assert.ok(findings.some((found) => found.includes("napi_create_function")));
  assert.ok(findings.some((found) => found.includes("_ZN2v87Isolate3NewEv")));
});

const missing = () => result({ missing: true });

/** A host whose otool lists libSystem and the given line. @param {string} library */
const otool = (library) =>
  fakeHost({
    otool: () =>
      result({
        stdout: Buffer.from(
          `main:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1351.0.0)\n${library}`,
        ),
      }),
  });

void test("fails closed when readelf or nm is missing, or the platform is unknown", () => {
  assert.match(
    check(fakeHost({ readelf: missing })).findings.join("\n"),
    /readelf is not on PATH.*fails closed/u,
  );
  assert.match(
    check(fakeHost({ nm: missing })).findings.join("\n"),
    /nm is not on PATH/u,
  );
  assert.match(
    inspectBinary({ binary: "x", platform: "win32", run: fakeHost() })
      .findings[0] ?? "",
    /Linux and macOS only/u,
  );
});

void test("reads a stripped executable: nm's no symbols is no finding", () => {
  const { findings } = check(
    fakeHost({
      nm: (arguments_) =>
        arguments_.includes("-D")
          ? result()
          : result({ status: 1, stderr: "nm: main: no symbols" }),
    }),
  );
  assert.deepEqual(findings, []);
});

void test("reads macOS libraries with otool", () => {
  assert.deepEqual(
    inspectBinary({ binary: "main", platform: "darwin", run: otool("") }),
    { findings: [], libraries: ["/usr/lib/libSystem.B.dylib"] },
  );
  assert.match(
    inspectBinary({
      binary: "main",
      platform: "darwin",
      run: otool("\t@rpath/libnode.137.dylib (compatibility version 0.0.0)\n"),
    }).findings[0] ?? "",
    /links @rpath\/libnode\.137\.dylib/u,
  );
});

void test("fails an executable whose output differs from Node's", () => {
  const printed = check(
    fakeHost({
      main: () => result({ status: 1, stdout: Buffer.from("PREPARED FAILEX") }),
    }),
  ).findings;
  assert.equal(printed.length, 1);
  assert.match(
    printed[0] ?? "",
    /output differs from Node's: standard output differs from byte 14: the executable prints "X", Node "D"/u,
  );
  assert.match(
    check(
      fakeHost({
        main: () => result({ stdout: Buffer.from("PREPARED FAILED") }),
      }),
    ).findings[0] ?? "",
    /the executable ends with exit 0, Node with exit 1/u,
  );
});

void test("fails an executable that needs PATH", () => {
  const { findings } = check(
    fakeHost({
      main: (_, environment) =>
        environment?.PATH === ""
          ? result({ status: 127, stderr: "node: not found" })
          : result({ status: 1, stdout: Buffer.from("PREPARED FAILED") }),
    }),
  );
  assert.equal(findings.length, 1);
  assert.match(
    findings[0] ?? "",
    /the executable needs PATH: with PATH="" it does not print what Node prints/u,
  );
});

void test("fails without clang before building", () => {
  /** @type {string[]} */
  const ran = [];
  const { counts, findings } = check((command, arguments_, options) => {
    ran.push(basename(command));
    return command === "clang"
      ? result({ missing: true })
      : fakeHost()(command, arguments_, options);
  });
  assert.equal(counts, undefined);
  assert.match(
    findings[0] ?? "",
    /clang is not on PATH, and scriptc build links the executable with it/u,
  );
  assert.deepEqual(ran, ["clang"]);
});

void test("fails when scriptc builds no executable", () => {
  const { findings } = check(
    fakeHost({
      scriptc: (arguments_) =>
        arguments_[0] === "coverage"
          ? result({ stdout: Buffer.from(report()) })
          : result({ status: 1, stderr: "SC8005 libnode" }),
    }),
  );
  assert.match(
    findings.join("\n"),
    /scriptc build exit 1 without an executable: SC8005 libnode/u,
  );
});

void test("finds a libnode pack Node could resolve from the program or an ancestor", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-native-libnode-"));
  try {
    const program = join(root, "services/program");
    mkdirSync(program, { recursive: true });
    assert.deepEqual(libnodePacks([program]), []);
    mkdirSync(join(root, "node_modules/@scriptc/libnode-linux-x64"), {
      recursive: true,
    });
    mkdirSync(
      join(program, "node_modules/.pnpm/@scriptc+libnode-linux-x64@0.5.2"),
      {
        recursive: true,
      },
    );
    assert.deepEqual(
      libnodePacks([program]).map((pack) => pack.slice(root.length)),
      [
        "/node_modules/@scriptc/libnode-linux-x64",
        "/services/program/node_modules/.pnpm/@scriptc+libnode-linux-x64@0.5.2",
      ],
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("counts blockers anywhere, fences in the program's own files and island reasons", () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-native-report-"));
  try {
    const json = /** @type {{ diagnostics: Array<unknown> }} */ (
      JSON.parse(report({ blockers: 2, fences: 3, islandReasons: 4 }))
    );
    json.diagnostics.push({
      code: "SC2020",
      file: "node_modules/effect/dist/x.js",
      group: "SC2020-dependency",
      scope: "deferred",
    });
    assert.deepEqual(reportCounts(JSON.stringify(json), directory), {
      blockers: 2,
      fences: 3,
      islandReasons: 4,
      version,
    });
    assert.throws(
      () => reportCounts("{}", directory),
      /not a scriptc-diagnostics report/u,
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

const baseline = {
  blockers: 3,
  entry: "src/bin/main.ts",
  fences: 1,
  islandReasons: 10,
  scriptc: version,
};
const name = "@maiaos/host-prototype";
const counts = { blockers: 3, fences: 1, islandReasons: 10, version };

void test("the ratchet fails growth and asks for a lower baseline on a shrink", () => {
  assert.deepEqual(ratchetFindings({ baseline, counts, name }), []);
  assert.deepEqual(
    ratchetFindings({ baseline, counts: { ...counts, fences: 2 }, name }),
    [
      "fences grew from 1 to 2; remove what added them, since the count may not grow",
    ],
  );
  assert.deepEqual(
    ratchetFindings({
      baseline,
      counts: { ...counts, islandReasons: 9 },
      name,
    }),
    [
      `islandReasons shrank from 10 to 9; lower the baseline with pnpm native:gate ${name} --write and commit it`,
    ],
  );
});

void test("the ratchet asks for a baseline, and a re-seed after a scriptc upgrade", () => {
  assert.match(
    ratchetFindings({ baseline: undefined, counts, name })[0] ?? "",
    /no outcome baseline; seed it/u,
  );
  assert.match(
    ratchetFindings({
      baseline,
      counts: { ...counts, version: "0.6.0" },
      name,
    })[0] ?? "",
    /scriptc 0\.6\.0, the baseline from 0\.5\.2; re-seed/u,
  );
});

void test("--write lowers or re-seeds the counts and refuses growth", () => {
  assert.equal(
    nextProgramBaseline({
      baseline,
      counts: { ...counts, blockers: 4 },
      entry: baseline.entry,
    }),
    "the counts grew; a count may grow only in a scriptc upgrade",
  );
  assert.deepEqual(
    nextProgramBaseline({
      baseline,
      counts: { ...counts, blockers: 2 },
      entry: baseline.entry,
    }),
    { ...baseline, blockers: 2 },
  );
  assert.deepEqual(
    nextProgramBaseline({
      baseline,
      counts: { ...counts, blockers: 9, version: "0.6.0" },
      entry: baseline.entry,
    }),
    { ...baseline, blockers: 9, scriptc: "0.6.0" },
  );
});

void test("refuses a report scriptc wrote before it compiled", () => {
  const json = { ...JSON.parse(report()), phase: "preflight" };
  assert.throws(
    () => reportCounts(JSON.stringify(json), tmpdir()),
    /scriptc stopped in phase preflight/u,
  );
});

void test("a coverage report from before compiling leaves the counts unknown, and the build still runs", () => {
  /** @type {string[]} */
  const ran = [];
  const preflight = JSON.stringify({
    ...JSON.parse(report()),
    phase: "preflight",
  });
  const { counts, findings, measured } = check(
    (command, arguments_, options) => {
      ran.push(`${basename(command)} ${arguments_[0] ?? ""}`);
      return basename(command) === "scriptc" && arguments_[0] === "coverage"
        ? result({ status: 1, stdout: Buffer.from(preflight) })
        : fakeHost()(command, arguments_, options);
    },
  );
  assert.equal(counts, undefined);
  assert.match(findings[0] ?? "", /scriptc stopped in phase preflight/u);
  assert.match(measured.join("\n"), /island reasons: unavailable/u);
  assert.ok(ran.includes("scriptc build"));
});

/**
 * A `--node-islands=auto` report with these islands.
 * @param {ReadonlyArray<Readonly<Record<string, unknown>>>} islands
 * @returns {string}
 */
const islandsJson = (islands) =>
  JSON.stringify({
    ...JSON.parse(report()),
    nodeIslands: { islands, violations: [] },
  });

/** @param {string} name @param {string} release @param {number} reasons */
const island = (name, release, reasons) => ({
  package: name,
  reasons: Array.from({ length: reasons }, () => ({ class: "gap" })),
  version: release,
});

void test("the islands report counts reasons by package and version, sorted", () => {
  assert.deepEqual(
    islandReasonsByPackage(
      islandsJson([
        island("ws", "8.23.1", 3),
        island("effect", "4.2.1", 5),
        island("@effect/platform-node-shared", "4.2.1", 2),
      ]),
    ),
    {
      islands: [
        {
          package: "@effect/platform-node-shared",
          reasons: 2,
          version: "4.2.1",
        },
        { package: "effect", reasons: 5, version: "4.2.1" },
        { package: "ws", reasons: 3, version: "8.23.1" },
      ],
      scriptc: version,
      total: 10,
    },
  );
  const none = { ...JSON.parse(report()), nodeIslands: undefined };
  assert.deepEqual(islandReasonsByPackage(JSON.stringify(none)), {
    islands: [],
    scriptc: version,
    total: 0,
  });
});

void test("the islands report refuses what it cannot attribute instead of guessing a count", () => {
  /** @type {ReadonlyArray<readonly [string, RegExp]>} */
  const cases = [
    ["{}", /not a scriptc-diagnostics report/u],
    [
      JSON.stringify({ ...JSON.parse(report()), phase: "preflight" }),
      /scriptc stopped in phase preflight/u,
    ],
    [
      JSON.stringify({ ...JSON.parse(report()), nodeIslands: { islands: 3 } }),
      /nodeIslands has no islands list/u,
    ],
    [islandsJson([{ package: "effect", version: "4.2.1" }]), /reasons list/u],
    [islandsJson([{ reasons: [], version: "4.2.1" }]), /without a package/u],
    [islandsJson([{ package: "effect", reasons: [] }]), /a version/u],
  ];
  cases.forEach(([json, message]) => {
    assert.throws(() => islandReasonsByPackage(json), message);
  });
});

/** @type {Array<Readonly<{ arguments_: ReadonlyArray<string>; cwd: string | undefined }>>} */
const coverageRuns = [];

/**
 * A fake run that records its arguments and answers `answer`.
 * @param {Partial<import("./native-outcome.mjs").RunResult>} answer
 * @returns {import("./native-outcome.mjs").Run}
 */
const answering = (answer) => (_command, arguments_, options) => {
  coverageRuns.push({ arguments_, cwd: options?.cwd });
  return result(answer);
};

const coverageInput = {
  directory: "/program",
  entry: "src/bin/main.ts",
  scriptc: "/scriptc",
};

void test("the islands report runs scriptc coverage with every reason", () => {
  const json = islandsJson([island("effect", "4.0.0", 4)]);
  assert.deepEqual(
    islandsReport({
      ...coverageInput,
      run: answering({ stdout: Buffer.from(json) }),
    }),
    {
      islands: [{ package: "effect", reasons: 4, version: "4.0.0" }],
      scriptc: version,
      total: 4,
    },
  );
  assert.deepEqual(coverageRuns.at(-1), {
    arguments_: [
      "coverage",
      "src/bin/main.ts",
      "--node-islands=auto",
      "--print",
      "diagnostics",
    ],
    cwd: "/program",
  });
});

void test("the islands report says why scriptc gave no counts", () => {
  /** @type {ReadonlyArray<readonly [Partial<import("./native-outcome.mjs").RunResult>, RegExp]>} */
  const cases = [
    [{ missing: true, status: 1 }, /^scriptc is not at \/scriptc$/u],
    [
      { signal: "SIGKILL", stderr: "out of memory" },
      /^scriptc coverage ended with signal SIGKILL: out of memory$/u,
    ],
    [
      { status: 101, stderr: "panicked" },
      /^scriptc coverage ended with exit 101: panicked$/u,
    ],
    [
      { status: 1, stdout: Buffer.from("not json") },
      /^scriptc coverage exit 1 with no report the gate reads/u,
    ],
  ];
  cases.forEach(([answer, message]) => {
    assert.match(
      String(islandsReport({ ...coverageInput, run: answering(answer) })),
      message,
    );
  });
});

void test("the recorded model-proxy report gives its exact reasons by package, as the ratchet totals them", () => {
  const recorded = readFileSync(
    new URL(
      "../../fixtures/native-islands/model-proxy-prototype.report.json",
      import.meta.url,
    ),
    "utf8",
  );
  assert.deepEqual(islandReasonsByPackage(recorded), {
    islands: [
      { package: "@effect/platform-node-shared", reasons: 3, version: "4.0.0" },
      { package: "effect", reasons: 40, version: "4.0.0" },
    ],
    scriptc: "0.5.2",
    total: 43,
  });
  assert.equal(reportCounts(recorded, tmpdir()).islandReasons, 43);
});
