import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

/**
 * The outcome gate of the native programs: `pnpm native:gate` builds each one
 * with scriptc's default build and passes when the executable stands alone
 * and behaves like Node, whatever Node islands scriptc's report names
 * (docs/contributing/development.mdx#outcome-gate). Every tool it calls goes
 * through one `run` adapter, so the tests drive each outcome with fixtures.
 */

/**
 * @typedef {Readonly<{
 *   milliseconds: number;
 *   missing: boolean;
 *   signal: string | undefined;
 *   status: number;
 *   stderr: string;
 *   stdout: Buffer;
 * }>} RunResult
 * @typedef {Readonly<{
 *   cwd?: string;
 *   environment?: Readonly<Record<string, string>>;
 *   input?: Buffer;
 *   timeoutMilliseconds?: number;
 * }>} RunOptions
 * @typedef {(command: string, arguments_: ReadonlyArray<string>, options?: RunOptions) => RunResult} Run
 * @typedef {Readonly<{ blockers: number; fences: number; islandReasons: number }>} OutcomeCounts
 * @typedef {OutcomeCounts & Readonly<{ version: string }>} MeasuredCounts
 * @typedef {OutcomeCounts & Readonly<{ entry: string; scriptc: string }>} ProgramBaseline
 * @typedef {Readonly<{ arguments: ReadonlyArray<string>; stdin: string }>} FixedRun
 * @typedef {Readonly<{ counts?: MeasuredCounts; findings: ReadonlyArray<string>; measured: ReadonlyArray<string> }>} ProgramOutcome
 * @typedef {Readonly<{
 *   islands: ReadonlyArray<Readonly<{ package: string; reasons: number; version: string }>>;
 *   scriptc: string;
 *   total: number;
 * }>} IslandsReport
 */

/** The counts the ratchet holds, in the order the gate reports them. */
export const countNames = /** @type {const} */ ([
  "blockers",
  "fences",
  "islandReasons",
]);

/**
 * The fixed run of each native program, from its folder: the arguments and
 * the file its standard input reads. Each covers a success and a refusal
 * without a clock or a network peer, so Node and the executable print the
 * same bytes.
 * @type {Readonly<Record<string, FixedRun>>}
 */
export const fixedRuns = {
  "@maiaos/host-prototype": {
    arguments: [],
    stdin: "fixtures/outcome/stdin.bin",
  },
  "@maiaos/model-proxy-prototype": {
    arguments: ["fixtures/outcome/config.json"],
    stdin: "fixtures/outcome/stdin.jsonl",
  },
};

/**
 * The dynamic libraries an executable may load, by platform: the C library
 * and its math library, and the dynamic loader on Linux; on macOS libSystem,
 * which holds both.
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
export const allowedLibraries = {
  darwin: ["/usr/lib/libSystem.B.dylib"],
  linux: [
    "libc.so.6",
    "libm.so.6",
    "ld-linux-x86-64.so.2",
    "ld-linux-aarch64.so.1",
  ],
};

/** A symbol of Node or V8: their C++ namespaces and Node-API, any platform's underscores. */
const nodeSymbol = /^_*(?:ZN2v8|ZN4node|napi_|node_api_)/u;

/** The environment both runs get: an empty PATH proves no command runs. */
const emptyPath = { ["PATH"]: "" };

/** @type {Run} */
export const runTool = (command, arguments_, options = {}) => {
  const started = performance.now();
  const result = spawnSync(command, [...arguments_], {
    cwd: options.cwd,
    env: options.environment ?? process.env,
    input: options.input,
    maxBuffer: 512 * 1024 * 1024,
    timeout: options.timeoutMilliseconds ?? 60_000,
  });
  const error = /** @type {NodeJS.ErrnoException | undefined} */ (result.error);
  return {
    milliseconds: Math.round(performance.now() - started),
    missing: error?.code === "ENOENT",
    signal: result.signal ?? undefined,
    status: result.status ?? 1,
    stderr: result.stderr.toString(),
    stdout: result.stdout,
  };
};

/** @param {string} tool @param {string} install @returns {string} */
const missingTool = (tool, install) =>
  `${tool} is not on PATH, so the gate cannot check the executable; install it (${install}). The gate fails closed without it`;

/** @param {string} directory @returns {ReadonlyArray<string>} */
const ancestors = (directory) =>
  dirname(directory) === directory
    ? [directory]
    : [directory, ...ancestors(dirname(directory))];

/** @param {string} folder @param {string} prefix @returns {ReadonlyArray<string>} */
const entriesStarting = (folder, prefix) =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => name.startsWith(prefix))
        .map((name) => join(folder, name))
    : [];

/**
 * The libnode packs Node could resolve from each folder: in its node_modules
 * or an ancestor's, installed or in pnpm's store.
 * @param {ReadonlyArray<string>} directories @returns {ReadonlyArray<string>}
 */
export const libnodePacks = (directories) => {
  const found = directories
    .flatMap((directory) => ancestors(resolve(directory)))
    .flatMap((directory) => [
      ...entriesStarting(join(directory, "node_modules/@scriptc"), "libnode"),
      ...entriesStarting(
        join(directory, "node_modules/.pnpm"),
        "@scriptc+libnode",
      ),
    ]);
  return [...new Set(found)].sort();
};

/** @param {string} stdout `readelf -d` @returns {ReadonlyArray<string>} */
export const readelfLibraries = (stdout) =>
  [...stdout.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/gu)].map(
    ([, library]) => library ?? "",
  );

/** @param {string} stdout `otool -L`, whose first line names the file @returns {ReadonlyArray<string>} */
export const otoolLibraries = (stdout) =>
  stdout
    .split("\n")
    .slice(1)
    .map((line) => line.trim().replace(/ \(compatibility version.*$/u, ""))
    .filter((line) => line !== "");

/** @param {string} stdout `nm` @returns {ReadonlyArray<string>} */
export const nodeSymbols = (stdout) =>
  stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/u).at(-1) ?? "")
    .filter((name) => nodeSymbol.test(name));

/** How each platform lists an executable's libraries and symbols. */
const platformTools = {
  darwin: {
    install: "the Xcode command line tools: xcode-select --install",
    libraries: { flags: ["-L"], parse: otoolLibraries, tool: "otool" },
    symbols: [[]],
  },
  linux: {
    install: "binutils: apt-get install binutils",
    libraries: { flags: ["-d"], parse: readelfLibraries, tool: "readelf" },
    symbols: [["-D"], []],
  },
};

/**
 * The Node or V8 symbols nm lists, or why it could not.
 * @param {Readonly<{ binary: string; install: string; run: Run; symbols: ReadonlyArray<ReadonlyArray<string>> }>} input
 * @returns {ReadonlyArray<string>}
 */
const symbolFindings = ({ binary, install, run, symbols }) => {
  const listed = symbols.map((flags) => run("nm", [...flags, binary]));
  if (listed.some(({ missing }) => missing))
    return [missingTool("nm", install)];
  return listed.flatMap(({ status, stderr, stdout }) =>
    // A stripped executable has no static symbols: nm says so and lists none.
    status !== 0 && !stderr.includes("no symbols")
      ? [`nm could not read ${binary}: ${stderr}`]
      : nodeSymbols(stdout.toString()).map(
          (name) => `the executable carries the Node or V8 symbol ${name}`,
        ),
  );
};

/**
 * The executable's dynamic libraries and its Node or V8 symbols, read with
 * the platform's own tools; a missing tool or an unsupported platform is a
 * finding, never a pass.
 * @param {Readonly<{ binary: string; platform: string; run: Run }>} input
 * @returns {Readonly<{ findings: ReadonlyArray<string>; libraries: ReadonlyArray<string> }>}
 */
export const inspectBinary = ({ binary, platform, run }) => {
  const tools =
    platform === "linux" || platform === "darwin"
      ? platformTools[platform]
      : undefined;
  const allowed = allowedLibraries[platform] ?? [];
  if (tools === undefined)
    return {
      findings: [
        `the gate reads executables on Linux and macOS only, not ${platform}`,
      ],
      libraries: [],
    };
  const { flags, parse, tool } = tools.libraries;
  const listed = run(tool, [...flags, binary]);
  const failed = listed.missing
    ? missingTool(tool, tools.install)
    : `${tool} could not read ${binary}: ${listed.stderr}`;
  if (listed.missing || listed.status !== 0)
    return { findings: [failed], libraries: [] };
  const libraries = parse(listed.stdout.toString());
  const linked = libraries
    .filter((library) => !allowed.includes(library))
    .map(
      (library) =>
        `the executable links ${library}, which is not on the ${platform} allow-list (${allowed.join(", ")}): a native program loads the system C library alone, never Node or V8`,
    );
  const symbols = symbolFindings({ ...tools, binary, run });
  return { findings: [...linked, ...symbols], libraries };
};

/**
 * Whether clang, which scriptc build links with, answers.
 * @param {Run} run @returns {ReadonlyArray<string>}
 */
export const clangFindings = (run) => {
  const { missing, status } = run("clang", ["--version"]);
  if (missing)
    return [
      "clang is not on PATH, and scriptc build links the executable with it; install it (apt-get install clang, or xcode-select --install on macOS) and run the gate again",
    ];
  return status === 0 ? [] : ["clang --version failed"];
};

/** @param {Buffer} left @param {Buffer} right @returns {number} */
const firstDifference = (left, right) => {
  const length = Math.min(left.length, right.length);
  const index = Array.from({ length }, (_, at) => at).find(
    (at) => left[at] !== right[at],
  );
  return index ?? length;
};

/** @param {Buffer} bytes @param {number} at @returns {string} */
const excerpt = (bytes, at) =>
  JSON.stringify(bytes.subarray(at, at + 40).toString("latin1"));

/** @param {RunResult} result @returns {string} */
const ending = ({ signal, status }) =>
  signal === undefined ? `exit ${String(status)}` : `signal ${signal}`;

/**
 * How two runs differ in standard output or in the way they end; undefined
 * when they do not.
 * @param {RunResult} native @param {RunResult} node @returns {string | undefined}
 */
export const outputDifference = (native, node) => {
  if (ending(native) !== ending(node))
    return `the executable ends with ${ending(native)}, Node with ${ending(node)}`;
  if (native.stdout.equals(node.stdout)) return;
  const at = firstDifference(native.stdout, node.stdout);
  return `standard output differs from byte ${String(at)}: the executable prints ${excerpt(native.stdout, at)}, Node ${excerpt(node.stdout, at)}`;
};

/**
 * Compares the executable, run with an empty PATH, with Node; a difference
 * that goes away once the run has a PATH means the executable runs a
 * command, which a standalone program may not.
 * @param {Readonly<{ native: RunResult; nativeWithPath: () => RunResult; node: RunResult }>} input
 * @returns {ReadonlyArray<string>}
 */
export const outputFindings = ({ native, nativeWithPath, node }) => {
  const difference = outputDifference(native, node);
  if (difference === undefined) return [];
  return outputDifference(nativeWithPath(), node) === undefined
    ? [
        `the executable needs PATH: with PATH="" it does not print what Node prints (${difference}), with the caller's PATH it does. It runs a command, Node perhaps; a native program may not`,
      ]
    : [`the executable's output differs from Node's: ${difference}`];
};

/** @param {unknown} value @returns {Readonly<Record<string, unknown>>} */
const fields = (value) =>
  typeof value === "object" && value !== null
    ? /** @type {Readonly<Record<string, unknown>>} */ (value)
    : {};

/** @param {unknown} value @returns {ReadonlyArray<unknown>} */
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * The reasons scriptc gives for the Node islands it would choose; an island
 * without a reasons list counts as one.
 * @param {unknown} nodeIslands @returns {number}
 */
const islandReasons = (nodeIslands) => {
  const { islands, violations } = fields(nodeIslands);
  return [...list(islands), ...list(violations)]
    .map((island) => fields(island).reasons)
    .reduce(
      (/** @type {number} */ total, reasons) =>
        total + (Array.isArray(reasons) ? reasons.length : 1),
      0,
    );
};

/**
 * One diagnostic's fields the counts read; its file resolves against the
 * program's folder.
 * @param {unknown} value @param {string} directory
 */
const site = (value, directory) => {
  const { code, file, group, scope } = fields(value);
  return {
    code: String(code),
    file: typeof file === "string" ? resolve(directory, file) : "",
    group: String(group),
    scope: String(scope),
  };
};

/**
 * A scriptc coverage report of a compiled program; throws on anything else.
 * @param {string} json
 */
const compiledReport = (json) => {
  const report = fields(/** @type {unknown} */ (JSON.parse(json)));
  const { compilerVersion, diagnostics, nodeIslands, phase, schema } = report;
  if (
    schema !== "scriptc-diagnostics" ||
    typeof compilerVersion !== "string" ||
    !Array.isArray(diagnostics)
  )
    throw new Error("not a scriptc-diagnostics report");
  // A report from an earlier phase, such as preflight on a type error, has
  // no counts to compare.
  if (phase !== "compile" && phase !== "complete")
    throw new Error(`scriptc stopped in phase ${String(phase)}`);
  return {
    diagnostics: /** @type {ReadonlyArray<unknown>} */ (diagnostics),
    nodeIslands,
    version: compilerVersion,
  };
};

/**
 * The counts a scriptc coverage report gives: blockers (any finding but a
 * fence or a dynamic site, SC61xx) anywhere, fences (distinct groups of
 * deferred sites) in the program's own files, and the island reasons.
 * @param {string} json @param {string} directory the program's real folder
 * @returns {MeasuredCounts}
 */
export const reportCounts = (json, directory) => {
  const { diagnostics, nodeIslands, version } = compiledReport(json);
  const sites = diagnostics.map((value) => site(value, directory));
  const own = sites.filter(
    ({ file }) =>
      file.startsWith(`${directory}${sep}`) &&
      !file.includes(`${sep}node_modules${sep}`),
  );
  return {
    blockers: sites.filter(
      ({ code, scope }) => scope !== "deferred" && !code.startsWith("SC61"),
    ).length,
    fences: new Set(
      own.filter(({ scope }) => scope === "deferred").map(({ group }) => group),
    ).size,
    islandReasons: islandReasons(nodeIslands),
    version,
  };
};

/**
 * One island's package, version and reason count; throws when it lacks one.
 * @param {unknown} island
 * @returns {IslandsReport["islands"][number]}
 */
const attributed = (island) => {
  const { package: name, reasons, version } = fields(island);
  if (
    typeof name !== "string" ||
    name === "" ||
    typeof version !== "string" ||
    !Array.isArray(reasons)
  )
    throw new Error(
      `a Node island without a package, a version or a reasons list: ${JSON.stringify(island).slice(0, 200)}`,
    );
  return { package: name, reasons: reasons.length, version };
};

/**
 * The Node island reasons of a `--node-islands=auto` report, by package
 * and version, sorted. Unlike the ratchet's total, it counts nothing it
 * cannot attribute: an island without a package, a version or a reasons
 * list throws.
 * @param {string} json
 * @returns {IslandsReport}
 */
export const islandReasonsByPackage = (json) => {
  const { nodeIslands, version } = compiledReport(json);
  // scriptc leaves nodeIslands out when the program loads no npm package.
  const { islands, violations } = fields(nodeIslands);
  if (
    nodeIslands !== undefined &&
    (!Array.isArray(islands) ||
      (violations !== undefined && !Array.isArray(violations)))
  )
    throw new Error("the report's nodeIslands has no islands list");
  const packages = [...list(islands), ...list(violations)].map(attributed);
  const sorted = packages.toSorted(
    (left, right) =>
      left.package.localeCompare(right.package, "en") ||
      left.version.localeCompare(right.version, "en"),
  );
  return {
    islands: sorted,
    scriptc: version,
    total: sorted.reduce((all, { reasons }) => all + reasons, 0),
  };
};

/** The flags of the islands report: every reason, in scriptc's own report. */
export const islandsReportFlags = [
  "--node-islands=auto",
  "--print",
  "diagnostics",
];

/**
 * Runs `scriptc coverage --node-islands=auto --print diagnostics` on the
 * entry and returns its island reasons by package, or why they are
 * unavailable: a crash, a timeout or a report it cannot read is never a
 * count.
 * @param {Readonly<{ directory: string; entry: string; run?: Run; scriptc: string }>} input
 * @returns {IslandsReport | string}
 */
export const islandsReport = ({ directory, entry, run = runTool, scriptc }) => {
  const covered = run(scriptc, ["coverage", entry, ...islandsReportFlags], {
    cwd: directory,
    timeoutMilliseconds: 30 * 60 * 1000,
  });
  const tail = covered.stderr.trim().slice(-2000);
  const stderr = tail === "" ? "" : `: ${tail}`;
  if (covered.missing) return `scriptc is not at ${scriptc}`;
  if (covered.signal !== undefined || covered.status > 1)
    return `scriptc coverage ended with ${ending(covered)}${stderr}`;
  try {
    return islandReasonsByPackage(covered.stdout.toString());
  } catch (error) {
    return `scriptc coverage ${ending(covered)} with no report the gate reads (${error instanceof Error ? error.message : String(error)})${stderr}`;
  }
};

/**
 * The ratchet: a count above the baseline fails, and so does one below it,
 * until the author lowers the baseline with --write.
 * @param {Readonly<{ baseline: ProgramBaseline | undefined; counts: MeasuredCounts; name: string }>} input
 * @returns {ReadonlyArray<string>}
 */
export const ratchetFindings = ({ baseline, counts, name }) => {
  const write = `pnpm native:gate ${name} --write`;
  if (baseline === undefined)
    return [`${name} has no outcome baseline; seed it with ${write}`];
  if (counts.version !== baseline.scriptc)
    return [
      `the report comes from scriptc ${counts.version}, the baseline from ${baseline.scriptc}; re-seed it with ${write} in the upgrade pull request`,
    ];
  return countNames.flatMap((key) => {
    const [was, now] = [baseline[key], counts[key]];
    if (now > was)
      return [
        `${key} grew from ${String(was)} to ${String(now)}; remove what added them, since the count may not grow`,
      ];
    return now < was
      ? [
          `${key} shrank from ${String(was)} to ${String(now)}; lower the baseline with ${write} and commit it`,
        ]
      : [];
  });
};

/**
 * The baseline --write records, or why it refuses: growth outside a scriptc
 * upgrade.
 * @param {Readonly<{ baseline: ProgramBaseline | undefined; counts: MeasuredCounts; entry: string }>} input
 * @returns {ProgramBaseline | string}
 */
export const nextProgramBaseline = ({ baseline, counts, entry }) => {
  const grew =
    baseline?.scriptc === counts.version &&
    countNames.some((key) => counts[key] > baseline[key]);
  if (grew)
    return "the counts grew; a count may grow only in a scriptc upgrade";
  const { blockers, fences, islandReasons: reasons, version } = counts;
  return {
    blockers,
    entry,
    fences,
    islandReasons: reasons,
    scriptc: version,
  };
};

/** The Node arguments that run a TypeScript entry as written. */
export const nodeReferenceArguments = [
  "--experimental-transform-types",
  "--disable-warning=ExperimentalWarning",
  "--import",
  fileURLToPath(new URL("native-node-reference.mjs", import.meta.url)),
];

/**
 * Runs scriptc coverage for the counts; a report the gate cannot read is a
 * finding.
 * @param {Readonly<{ directory: string; entry: string; run: Run; scriptc: string }>} input
 * @returns {MeasuredCounts | string}
 */
const coverageCounts = ({ directory, entry, run, scriptc }) => {
  // A build's report leaves out the fences and the Node islands.
  const covered = run(scriptc, ["coverage", entry, "--print", "diagnostics"], {
    cwd: directory,
    timeoutMilliseconds: 30 * 60 * 1000,
  });
  try {
    return reportCounts(covered.stdout.toString(), realpathSync(directory));
  } catch (error) {
    return `scriptc coverage ${ending(covered)} with no report the gate reads (${error instanceof Error ? error.message : String(error)}): ${covered.stderr.trim().slice(-2000)}`;
  }
};

/**
 * Runs the built executable and Node on the fixed input and compares them.
 * @param {Readonly<{ binary: string; directory: string; entry: string; fixed: FixedRun; run: Run }>} input
 * @returns {Readonly<{ findings: ReadonlyArray<string>; native: RunResult; node: RunResult }>}
 */
const compareWithNode = ({ binary, directory, entry, fixed, run }) => {
  const input = readFileSync(join(directory, fixed.stdin));
  const options = { cwd: directory, input };
  const node = run(
    process.execPath,
    [...nodeReferenceArguments, entry, ...fixed.arguments],
    { ...options, environment: emptyPath },
  );
  const native = run(binary, fixed.arguments, {
    ...options,
    environment: emptyPath,
  });
  const nativeWithPath = () =>
    run(binary, fixed.arguments, {
      ...options,
      environment: { ["PATH"]: process.env.PATH ?? "" },
    });
  const version = process.versions.node.split(".")[0] === "24";
  return {
    findings: [
      ...(version
        ? []
        : [`the Node reference runs on Node 24, not ${process.version}`]),
      ...outputFindings({ native, nativeWithPath, node }),
    ],
    native,
    node,
  };
};

/**
 * Builds the executable into `output` and checks how it links and what it
 * prints.
 * @param {Readonly<{ directory: string; entry: string; fixed: FixedRun; output: string; platform: string; run: Run; scriptc: string }>} input
 * @returns {Omit<ProgramOutcome, "counts">}
 */
const buildAndRun = (input) => {
  const { directory, entry, output, platform, run, scriptc } = input;
  const binary = join(output, basename(entry, ".ts"));
  const built = run(scriptc, ["build", entry, "-o", binary, "--no-keep-llvm"], {
    cwd: directory,
    timeoutMilliseconds: 30 * 60 * 1000,
  });
  if (built.status !== 0 || !existsSync(binary))
    return {
      findings: [
        `scriptc build ${ending(built)} without an executable: ${built.stderr.trim().slice(-2000)}`,
      ],
      measured: ["no executable, so no link, output or start measure"],
    };
  const link = inspectBinary({ binary, platform, run });
  const { findings, native, node } = compareWithNode({ ...input, binary });
  return {
    findings: [...link.findings, ...findings],
    measured: [
      `${(statSync(binary).size / 1e6).toFixed(1)} MB, links ${link.libraries.join(", ") || "nothing"}; build ${String(built.milliseconds)} ms`,
      `fixed run: ${String(native.milliseconds)} ms native, ${String(node.milliseconds)} ms on Node ${process.versions.node}`,
    ],
  };
};

/**
 * The counts, or that they are unavailable.
 * @param {MeasuredCounts} [counts] @returns {string}
 */
export const countsText = (counts) =>
  counts === undefined
    ? "blockers, own fences and Node island reasons: unavailable, scriptc coverage gave no report of a compiled program"
    : `${String(counts.blockers)} blockers, ${String(counts.fences)} own fences, ${String(counts.islandReasons)} Node island reasons (scriptc ${counts.version})`;

/**
 * Builds one native program with scriptc's default build and checks each
 * outcome; returns the findings, the counts the ratchet reads and what it
 * measured.
 * @param {Readonly<{ directory: string; entry: string; fixed: FixedRun; platform?: string; run?: Run; scriptc: string; toolsDirectory: string }>} input
 * @returns {ProgramOutcome}
 */
export const checkProgram = (input) => {
  const { directory, toolsDirectory } = input;
  const { platform = process.platform, run = runTool } = input;
  const packs = libnodePacks([directory, toolsDirectory]).map(
    (pack) =>
      `the libnode pack ${relative(directory, pack)} is resolvable from the program; the default build must succeed without it`,
  );
  const clang = clangFindings(run);
  if (clang.length > 0) return { findings: [...packs, ...clang], measured: [] };
  // Counts scriptc could not measure stay unknown, never zero; the build
  // runs either way, so a failure shows what it does.
  const covered = coverageCounts({ ...input, run });
  const counts = typeof covered === "string" ? undefined : covered;
  const uncounted = typeof covered === "string" ? [covered] : [];
  const output = mkdtempSync(join(tmpdir(), "maia-native-outcome-"));
  try {
    const built = buildAndRun({ ...input, output, platform, run });
    return {
      ...(counts === undefined ? {} : { counts }),
      findings: [...packs, ...uncounted, ...built.findings],
      measured: [...built.measured, countsText(counts)],
    };
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
};
