import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";
import process from "node:process";
import { stripVTControlCharacters } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { makeTemporaryDirectory } from "../../lib/temporary-directory.mjs";
import {
  localChangedPaths,
  ownChangedPaths,
  runGit,
} from "../change-scope.mjs";
import {
  KNOWN_FAILURES_FILE,
  readKnownFailures,
} from "../test-policy/known-test-failures.mjs";

/** @typedef {import("../test-policy/known-test-failures.mjs").KnownFailure} KnownFailure */

/**
 * The tests a change can fail, run by the quick checks (the pre-push hook)
 * so a failing test shows before CI. A test relates to a change when it, a
 * module it imports, or a file one of those names in a string literal (a
 * path, a folder, a glob's folder) changed; the fewest such steps come
 * first. The tooling suites (`node --test`) and the Vitest packages run
 * from source in a clean environment, and nothing builds here: a Vitest
 * package whose workspace dependencies' `dist` is older than their source
 * runs none of its tests and names the build, and a test that runs built
 * code (an integration test, a test that imports a module naming
 * `../dist/`) runs in CI. Each
 * runner takes at most its cap of the nearest files and
 * prints the command that runs the rest. The packages that compile their
 * tests first (agent, client-core, sdk, cli) run in CI; the CLI's script
 * tests (the command tree's `--check`) run here. A failure that
 * known-test-failures.json lists for this host prints and does not block.
 * CI runs every test and is the gate.
 */

/**
 * The caps per runner (measured in docs/contributing/development.mdx#git-hooks):
 * on a loaded 12-core host a tooling test file took 0.5 to 2 seconds, a
 * Node Vitest file 1.5 to 4.
 */
export const maximumToolingFiles = 40;
export const maximumVitestFiles = 30;

/** A runner that takes longer, a hung test, stops and blocks: 10 minutes. */
const runTimeout = 10 * 60 * 1000;

const codePattern = /\.(?:[cm]?[jt]sx?)$/u;
const testPattern = /\.test\.(?:[cm]?[jt]sx?)$/u;
/** `pnpm test:tooling` and the CLI, client and desktop `node --test` scripts. */
const toolingTestPattern =
  /^(?:scripts\/.+|apps\/(?:cli|client|desktop)\/scripts\/[^/]+)\.test\.mjs$/u;
const builtOutputPattern = /["'`](?:\.\.\/)+dist\//u;
const manifestPattern =
  /^(?:(?:apps|packages|services)\/[^/]+|extensions)\/package\.json$/u;
const importPattern =
  /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.{1,2}\/[^"'\n]+)["']/gu;
const literalPattern =
  /["'`]((?:\.{1,2}\/)*\.?[\w@-][\w@.*{},-]*(?:\/[\w@.*{},-]*)*)["'`]/gu;
const globCharacter = /[*{]/u;

/**
 * `builtCode`: the test, or a module it imports, runs built output (an
 * integration test, a `../dist/` path), which the quick checks do not build.
 * @typedef {Readonly<{ builtCode: boolean; distance: number; path: string }>} RelatedTest
 */
/** @typedef {Readonly<{ directory: string; roots: ReadonlyArray<string> }>} VitestPackage */
/** @typedef {Map<string, Set<string>>} Edges a path and the modules that import or name it */
/** @typedef {Readonly<{ path: string; spreads: boolean }>} Reached */
/** @typedef {Readonly<{ built: Array<string>; importers: Edges; readers: Edges }>} Graph */
/**
 * Exact changed paths and their directory prefixes of two segments or more,
 * indexed once so each string literal does at most three lookups.
 * @typedef {ReadonlyMap<string, Readonly<{ exact: boolean; under: ReadonlyArray<string> }>>} ChangedIndex
 */

const emptyPaths = /** @type {ReadonlyArray<string>} */ ([]);

/** A module's own imports, as tracked paths. @param {string} from @param {string} specifier @param {ReadonlySet<string>} tracked */
const resolveImport = (from, specifier, tracked) => {
  const path = posix.join(posix.dirname(from), specifier);
  const typed = path.replace(/\.([cm]?)js(x?)$/u, ".$1ts$2");
  return [
    path,
    typed,
    typed.replace(/\.ts$/u, ".tsx"),
    `${path}.ts`,
    `${path}.tsx`,
    `${path}/index.ts`,
    `${path}/index.tsx`,
  ].find((candidate) => tracked.has(candidate));
};

/**
 * Every directory prefix of `path` with two segments or more.
 * @param {string} path @returns {ReadonlyArray<string>}
 */
const directoryPrefixes = (path) => {
  const segments = path.split("/");
  return segments.length < 3
    ? emptyPaths
    : segments
        .slice(2)
        .map((_, index) => segments.slice(0, index + 2).join("/"));
};

/** @param {ReadonlyArray<string>} changed @returns {ChangedIndex} */
const indexChangedPaths = (changed) => {
  /** @type {Map<string, { exact: boolean; under: Array<string> }>} */
  const index = new Map();
  /** @param {string} key */
  const entry = (key) => {
    const existing = index.get(key) ?? { exact: false, under: [] };
    index.set(key, existing);
    return existing;
  };
  changed.forEach((path) => {
    entry(path).exact = true;
    directoryPrefixes(path).forEach((prefix) => {
      entry(prefix).under.push(path);
    });
  });
  return index;
};

/**
 * The changed paths a string literal of a module names: the path from the
 * repository root, the module's folder or its package's folder, or every
 * changed path below a named folder of two segments or more (a glob names
 * the folder before its first wildcard). Folders count in a module, not in
 * a test: a test names folders to build its fixtures.
 * @param {Readonly<{ folder: string; folders: boolean; packageRoot: string }>} source
 * @param {string} literal
 * @param {ChangedIndex} changedIndex
 */
const namedPaths = (
  { folder, folders, packageRoot },
  literal,
  changedIndex,
) => {
  const glob = literal.search(globCharacter);
  const text =
    glob === -1 ? literal : literal.slice(0, literal.lastIndexOf("/", glob));
  const candidates = /^\.{1,2}\//u.test(literal)
    ? [posix.join(folder, text)]
    : [text, posix.join(packageRoot, text), posix.join(folder, text)];
  return candidates.flatMap((candidate) => {
    const hit = changedIndex.get(candidate);
    if (hit === undefined) return emptyPaths;
    return [
      ...(hit.exact ? [candidate] : emptyPaths),
      ...(folders ? hit.under : emptyPaths),
    ];
  });
};

/** The nearest folder of `path` with a package.json. @param {string} path @param {ReadonlySet<string>} tracked @returns {string} */
const packageRootOf = (path, tracked) => {
  const folder = posix.dirname(path);
  if (folder === ".") return "";
  return tracked.has(`${folder}/package.json`)
    ? folder
    : packageRootOf(folder, tracked);
};

/** @param {Edges} edges @param {string} target @param {string} module */
const link = (edges, target, module) => {
  edges.set(target, (edges.get(target) ?? new Set()).add(module));
};

/** @param {string} module @param {ReadonlySet<string>} tracked */
const moduleSource = (module, tracked) => ({
  folder: posix.dirname(module),
  folders: !testPattern.test(module),
  packageRoot: packageRootOf(module, tracked),
});

/**
 * Who imports each module, and which modules name each changed path.
 * @param {Readonly<{ changed: ReadonlyArray<string>; read: (path: string) => string; trackedPaths: ReadonlyArray<string> }>} input
 * @returns {Graph}
 */
const dependencyGraph = ({ changed, read, trackedPaths }) => {
  const tracked = new Set(trackedPaths);
  const changedIndex = indexChangedPaths(changed);
  /** @type {Graph} */
  const graph = { built: [], importers: new Map(), readers: new Map() };
  trackedPaths
    .filter((path) => codePattern.test(path))
    .forEach((module) => {
      const text = read(module);
      if (builtOutputPattern.test(text)) graph.built.push(module);
      [...text.matchAll(importPattern)].forEach(([, specifier = ""]) => {
        const target = resolveImport(module, specifier, tracked);
        if (target !== undefined && target !== module)
          link(graph.importers, target, module);
      });
      if (changedIndex.size === 0) return;
      const source = moduleSource(module, tracked);
      [...text.matchAll(literalPattern)]
        .map(([, literal = ""]) => literal)
        .filter((literal) => literal.includes("/") || /\.\w+$/u.test(literal))
        .flatMap((literal) => namedPaths(source, literal, changedIndex))
        .filter((path) => path !== module)
        .forEach((path) => {
          link(graph.readers, path, module);
        });
    });
  return graph;
};

/**
 * Walks out from the changed paths one step at a time and records each
 * path's first distance. A changed module, and whatever imports it, reaches
 * every importer. A module that names a changed file reaches the tests that
 * import it and stops there: its importers use its code, which did not change.
 * @param {ReadonlyArray<Reached>} frontier @param {number} steps
 * @param {Readonly<{ distance: Map<string, number>; graph: Graph; seen: Set<string> }>} state
 * @returns {Map<string, number>}
 */
const walk = (frontier, steps, state) => {
  const { distance, graph, seen } = state;
  const fresh = frontier.filter(
    ({ path, spreads }) =>
      !seen.has(`true:${path}`) && !seen.has(`${String(spreads)}:${path}`),
  );
  if (fresh.length === 0) return distance;
  fresh.forEach(({ path, spreads }) => {
    seen.add(`${String(spreads)}:${path}`);
    if (!distance.has(path)) distance.set(path, steps);
  });
  const next = fresh.flatMap(({ path, spreads }) => [
    ...[...(graph.importers.get(path) ?? [])]
      .filter((module) => spreads || testPattern.test(module))
      .map((module) => ({ path: module, spreads: true })),
    ...[...(graph.readers.get(path) ?? [])].map((module) => ({
      path: module,
      spreads: false,
    })),
  ]);
  return walk(next, steps + 1, state);
};

/**
 * Every test related to the changed paths, nearest first: distance 0 is a
 * changed test, 1 a test that imports or names a changed file, and so on.
 * @param {Readonly<{ changedPaths: ReadonlyArray<string>; read: (path: string) => string; trackedPaths: ReadonlyArray<string> }>} input
 * @returns {ReadonlyArray<RelatedTest>}
 */
export const relatedTests = ({ changedPaths, read, trackedPaths }) => {
  const paths = [...new Set([...trackedPaths, ...changedPaths])];
  const changed = [...new Set(changedPaths)];
  const graph = dependencyGraph({ changed, read, trackedPaths: paths });
  const distance = walk(
    changed.map((path) => ({ path, spreads: true })),
    0,
    { distance: new Map(), graph, seen: new Set() },
  );
  const builtUsers = walk(
    graph.built.map((path) => ({ path, spreads: true })),
    0,
    {
      distance: new Map(),
      graph: { ...graph, readers: new Map() },
      seen: new Set(),
    },
  );
  return [...distance]
    .filter(([path]) => testPattern.test(path))
    .map(([path, steps]) => ({
      builtCode: builtUsers.has(path) || path.includes(".integration.test."),
      distance: steps,
      path,
    }))
    .toSorted(
      (left, right) =>
        left.distance - right.distance || left.path.localeCompare(right.path),
    );
};

/** @typedef {{ dependencies?: object; devDependencies?: object; name?: string; scripts?: Record<string, string> }} Manifest */

/** @param {string} root @param {string} path @returns {Manifest} */
const readManifest = (root, path) => {
  /** @type {Manifest} */
  const manifest = JSON.parse(readFileSync(join(root, path), "utf8"));
  return manifest;
};

/**
 * The packages whose `test` script is `vitest run <roots>`.
 * @param {string} root @param {ReadonlyArray<string>} trackedPaths
 * @returns {ReadonlyArray<VitestPackage>}
 */
export const vitestPackages = (root, trackedPaths) =>
  trackedPaths
    .filter((path) => manifestPattern.test(path))
    .flatMap((path) => {
      const words = (readManifest(root, path).scripts?.test ?? "").split(" ");
      if (words[0] !== "vitest" || words[1] !== "run") return [];
      const roots = words.slice(2).filter((word) => !word.startsWith("-"));
      return [{ directory: posix.dirname(path), roots }];
    });

/** The tests in a Vitest package's roots. @param {VitestPackage} vitest @param {ReadonlyArray<RelatedTest>} tests */
export const testsOf = ({ directory, roots }, tests) =>
  tests.filter(({ path }) =>
    roots.some((testRoot) => {
      const full = `${directory}/${testRoot}`;
      return path === full || path.startsWith(`${full}/`);
    }),
  );

/** @typedef {ReadonlyMap<string, Readonly<{ builds: boolean; directory: string; needs: ReadonlyArray<string> }>>} Manifests */

/** The workspace packages `names` reach, `names` included. @param {Manifests} manifests @param {ReadonlyArray<string>} names @param {ReadonlySet<string>} seen @returns {ReadonlySet<string>} */
const closure = (manifests, names, seen) => {
  const fresh = names.filter((name) => manifests.has(name) && !seen.has(name));
  if (fresh.length === 0) return seen;
  return closure(
    manifests,
    fresh.flatMap((name) => manifests.get(name)?.needs ?? []),
    new Set([...seen, ...fresh]),
  );
};

/** Each workspace package by name: its folder and what it depends on. @param {string} root @param {ReadonlyArray<string>} trackedPaths @returns {Manifests} */
const workspaceManifests = (root, trackedPaths) =>
  new Map(
    trackedPaths
      .filter((path) => manifestPattern.test(path))
      .map((path) => {
        const manifest = readManifest(root, path);
        const needs = Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
        });
        return [
          manifest.name ?? path,
          {
            builds: typeof manifest.scripts?.build === "string",
            directory: posix.dirname(path),
            needs,
          },
        ];
      }),
  );

/**
 * The workspace packages a package depends on, directly or not, that build
 * and whose `dist` is missing or older than a file in their `src` or their
 * manifest. Its consumers read a package without a build script directly.
 * @param {string} root @param {string} directory @param {ReadonlyArray<string>} trackedPaths
 * @returns {ReadonlyArray<string>} their names
 */
export const staleDependencies = (root, directory, trackedPaths) => {
  const manifests = workspaceManifests(root, trackedPaths);
  const own = [...manifests.values()].find(
    (entry) => entry.directory === directory,
  );
  const modified = (/** @type {string} */ path) =>
    statSync(join(root, path)).mtimeMs;
  return [...closure(manifests, own?.needs ?? [], new Set())].filter((name) => {
    const entry = manifests.get(name);
    if (entry?.builds === false) return false;
    const folder = entry?.directory ?? "";
    const output = join(root, folder, "dist");
    if (!existsSync(output)) return true;
    const built = statSync(output).mtimeMs;
    return trackedPaths.some(
      (path) =>
        (path.startsWith(`${folder}/src/`) ||
          path === `${folder}/package.json`) &&
        existsSync(join(root, path)) &&
        modified(path) > built,
    );
  });
};

/**
 * The variables the tests see: a clean environment, as on a CI runner, so a
 * variable of the shell or agent that pushes never decides a test.
 */
const keptVariables = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "USER",
];

/** @param {string} home @returns {NodeJS.ProcessEnv} */
const cleanEnvironment = (home) => ({
  ...Object.fromEntries(
    keptVariables.flatMap((name) =>
      process.env[name] === undefined ? [] : [[name, process.env[name]]],
    ),
  ),
  ["MAIA_HOME"]: home,
});

/**
 * `unexplained`: the run failed, and its report does not name every cause
 * (no failed test, or an error outside any test).
 * @typedef {Readonly<{ failed: ReadonlyArray<string>; unexplained: boolean }>} RunResult
 */
/** @typedef {Readonly<{ blocking: ReadonlyArray<string>; known: ReadonlyArray<string>; unnamed: boolean }>} Verdict */

/**
 * Splits the runs' failures into the ones listed for this host and the
 * rest. A run that failed for a cause its report does not name fails as a
 * whole, so a listed failure never hides it.
 * @param {ReadonlyArray<RunResult>} results @param {ReadonlyArray<KnownFailure>} known @param {string} host
 * @returns {Verdict}
 */
export const judgeRuns = (results, known, host) => {
  const listed = new Set(
    known.filter((entry) => entry.host === host).map(({ test }) => test),
  );
  const failed = results.flatMap((result) => result.failed);
  return {
    blocking: failed.filter((test) => !listed.has(test)),
    known: failed.filter((test) => listed.has(test)),
    unnamed: results.some((result) => result.unexplained),
  };
};

/**
 * One runner's run: its nearest tests, with the rest printed and the command
 * that runs them.
 * `unhandled` reads, from the run's output, whether an error escaped every test.
 * @typedef {Readonly<{ arguments: (files: ReadonlyArray<string>, report: string) => ReadonlyArray<string>; cap: number; cwd: string; failures: (report: string) => ReadonlyArray<string>; label: string; rest: string; tests: ReadonlyArray<string>; unhandled: (output: string) => boolean }>} Suite
 */

/** Prints the count of files a suite runs, and the command for the rest. @param {Suite} suite */
const announce = (suite) => {
  const { length } = suite.tests;
  const skipped = suite.tests.slice(suite.cap);
  console.info(
    `${suite.label}: ${String(length)} related test file(s), running the nearest ${String(Math.min(length, suite.cap))}.`,
  );
  if (skipped.length > 0) {
    console.info(
      `Not run here (CI runs them), ${String(skipped.length)} file(s):\n  ${suite.rest} ${skipped.join(" ")}`,
    );
  }
};

/** @param {Suite} suite @param {NodeJS.ProcessEnv} environment @param {string} report @returns {RunResult} */
const runSuite = (suite, environment, report) => {
  announce(suite);
  const files = suite.tests.slice(0, suite.cap);
  const run = spawnSync(process.execPath, suite.arguments(files, report), {
    cwd: suite.cwd,
    encoding: "utf8",
    env: environment,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: runTimeout,
  });
  if (run.error !== undefined)
    console.error(`${suite.label}: ${run.error.message}`);
  const output = `${run.stdout}${run.stderr}`;
  process.stdout.write(output);
  const failed = existsSync(report) ? suite.failures(report) : [];
  return {
    failed,
    unexplained:
      run.status !== 0 && (failed.length === 0 || suite.unhandled(output)),
  };
};

const toolingOptions = [
  "--import",
  "./scripts/lib/test-environment.mjs",
  "--test",
  "--test-concurrency=2",
];

/** The tooling suites; a failure is `<file> > <name>`. @param {string} root @param {ReadonlyArray<RelatedTest>} tests @returns {Suite} */
const toolingSuite = (root, tests) => ({
  arguments: (files, report) => [
    ...toolingOptions,
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=./scripts/quality/gate-checks/related-tests-reporter.mjs",
    `--test-reporter-destination=${report}`,
    ...files,
  ],
  cap: maximumToolingFiles,
  cwd: root,
  failures: (report) =>
    readFileSync(report, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const { file, name } = /** @type {{ file: string; name: string }} */ (
          JSON.parse(line)
        );
        const path = relative(root, file) || file;
        return name === "" ? path : `${path} > ${name}`;
      }),
  label: "Tooling tests",
  rest: `node ${toolingOptions.join(" ")}`,
  tests: tests.map(({ path }) => path),
  // node --test fails the file, by its path, when an error escapes a test.
  unhandled: () => false,
});

/**
 * Whether Vitest's output names a failure its JSON report leaves out: an
 * error outside any test ("Vitest caught 1 unhandled error"), or a failed
 * `beforeAll` or `afterAll` hook ("Failed Suites 1"; a suite whose test
 * failed is not counted there).
 * @param {string} output
 */
export const vitestLeftUnnamed = (output) =>
  /Vitest caught \d+ unhandled error|Failed Suites \d+/u.test(
    stripVTControlCharacters(output),
  );

/** @typedef {{ testResults: ReadonlyArray<{ assertionResults: ReadonlyArray<{ ancestorTitles: ReadonlyArray<string>; status: string; title: string }>; name: string; status: string }> }} VitestReport */

/** One Vitest package's suite; a failure is `<file> > <name>`. @param {string} root @param {string} directory @param {ReadonlyArray<RelatedTest>} tests @returns {Suite} */
const vitestSuite = (root, directory, tests) => ({
  arguments: (files, report) => [
    join(root, directory, "node_modules/vitest/vitest.mjs"),
    "run",
    "--maxWorkers=2",
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${report}`,
    ...files,
  ],
  cap: maximumVitestFiles,
  cwd: join(root, directory),
  failures: (report) => {
    /** @type {VitestReport} */
    const parsed = JSON.parse(readFileSync(report, "utf8"));
    return parsed.testResults.flatMap(({ assertionResults, name, status }) => {
      const file = relative(root, name);
      const failed = assertionResults.filter(
        (result) => result.status === "failed",
      );
      if (failed.length === 0 && status === "failed") return [file];
      return failed.map(({ ancestorTitles, title }) =>
        [file, ...ancestorTitles, title].join(" > "),
      );
    });
  },
  label: directory,
  rest: `pnpm --dir ${directory} exec vitest run`,
  tests: tests.map(({ path }) => path.slice(directory.length + 1)),
  unhandled: vitestLeftUnnamed,
});

/**
 * The Vitest suites whose workspace dependencies are current.
 * @param {Readonly<{ note: (line: string) => void; root: string; tests: ReadonlyArray<RelatedTest>; trackedPaths: ReadonlyArray<string> }>} input
 */
const vitestSuites = ({ note, root, tests, trackedPaths }) =>
  vitestPackages(root, trackedPaths).flatMap(({ directory, roots }) => {
    const unit = testsOf({ directory, roots }, tests);
    if (unit.length === 0) return [];
    const stale = staleDependencies(root, directory, trackedPaths);
    if (stale.length === 0) return [vitestSuite(root, directory, unit)];
    note(
      `${directory}: ${String(unit.length)} related test file(s) not run: ${stale.join(", ")} need a build first (pnpm --filter "${stale.join('" --filter "')}" build); CI runs them.`,
    );
    return [];
  });

/** The remote host scripts render the shell an install runs, which no source test executes: the built integration tests do. */
const remoteHostScripts = "services/node/src/remote/host/";
const remoteTests = "services/node/src/remote/";
const nodePackage = "services/node/";

/**
 * The command that builds the Node and runs the related built tests under
 * `services/node/src/remote/` of a change to a remote host script, nearest
 * first and within the Vitest cap, for the author to run before pushing;
 * nothing for any other change. It names the command and builds nothing.
 * @param {ReadonlyArray<string>} changedPaths @param {ReadonlyArray<RelatedTest>} related
 */
const remoteHostCommand = (changedPaths, related) => {
  if (!changedPaths.some((path) => path.startsWith(remoteHostScripts))) return;
  const built = related
    .filter(({ builtCode, path }) => builtCode && path.startsWith(remoteTests))
    .slice(0, maximumVitestFiles)
    .map(({ path }) => path.slice(nodePackage.length));
  if (built.length === 0) return;
  return `pnpm --filter @maiaos/node... build && pnpm --dir services/node exec vitest run --maxWorkers=2 ${built.join(" ")}`;
};

/**
 * The suites to run: the tooling tests, and each Vitest package's unit
 * tests when its dependencies' `dist` is current. Says what it leaves out.
 * @param {Readonly<{ changedPaths?: ReadonlyArray<string>; quiet?: boolean; root: string; tests: ReadonlyArray<RelatedTest>; trackedPaths: ReadonlyArray<string> }>} input
 * @returns {ReadonlyArray<Suite>}
 */
const plannedSuites = ({
  changedPaths = emptyPaths,
  quiet = false,
  root,
  tests: related,
  trackedPaths,
}) => {
  const note = (/** @type {string} */ line) => {
    if (!quiet) console.info(line);
  };
  const tests = related.filter(({ builtCode }) => !builtCode);
  if (tests.length < related.length) {
    note(
      `${String(related.length - tests.length)} related test file(s) run built code (integration tests, or tests that reach ../dist/); CI runs them.`,
    );
    const command = remoteHostCommand(changedPaths, related);
    if (command !== undefined)
      note(
        `Before pushing, run the built tests of this remote host script change: ${command}`,
      );
  }
  const tooling = tests.filter(({ path }) => toolingTestPattern.test(path));
  return [
    ...(tooling.length === 0 ? [] : [toolingSuite(root, tooling)]),
    ...vitestSuites({ note, root, tests, trackedPaths }),
  ];
};

/** Prints the verdict and returns the exit code. @param {Verdict} verdict */
const report = (verdict) => {
  verdict.known.forEach((test) => {
    console.info(
      `Known ${process.platform} failure, not blocking (${KNOWN_FAILURES_FILE}): ${test}`,
    );
  });
  verdict.blocking.forEach((test) => {
    console.error(`FAIL ${test}`);
  });
  if (verdict.unnamed)
    console.error(
      "A test run failed for a cause that no failed test names (an error outside any test or in a hook, a crash, or the time limit); its output is above.",
    );
  return verdict.blocking.length > 0 || verdict.unnamed ? 1 : 0;
};

/** The tracked files, a reader and the related tests of `changedPaths`. @param {string} root @param {ReadonlyArray<string>} changedPaths */
const repositoryState = (root, changedPaths) => {
  const trackedPaths = runGit(root, ["ls-files", "-z"])
    .stdout.split("\0")
    .filter(Boolean);
  const read = (/** @type {string} */ path) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";
  const tests = relatedTests({ changedPaths, read, trackedPaths });
  return { changedPaths, root, tests, trackedPaths };
};

/**
 * The exact repository-relative test files `runRelatedTests` executes within
 * each runner's cap, or undefined when changed paths cannot resolve.
 * @param {Readonly<{ base: string; root: string; since?: string }>} input
 * @returns {ReadonlyArray<string> | undefined}
 */
export const plannedRelatedTestFiles = ({ base, root, since }) => {
  const changes = localChangedPaths(root, since ?? base);
  if ("error" in changes) return;
  const paths =
    since === undefined
      ? changes.paths
      : ownChangedPaths(root, base, changes.paths);
  return plannedSuites({ ...repositoryState(root, paths), quiet: true })
    .flatMap((suite) =>
      suite.tests
        .slice(0, suite.cap)
        .map((file) => (suite.cwd === root ? file : `${suite.label}/${file}`)),
    )
    .toSorted();
};

/**
 * Selects and runs the related tests of the change since `since`, or since
 * `base` without it, and returns the exit code. With `since`, a path that
 * equals the base's (a merge of the base brought it) is the base's change,
 * which its own run tested. Every runner runs even when an earlier one fails.
 * @param {Readonly<{ base: string; root: string; since?: string }>} input
 */
export const runRelatedTests = ({ base, root, since }) => {
  const changes = localChangedPaths(root, since ?? base);
  if ("error" in changes) {
    console.info(`Related tests: ${changes.error}; CI runs every test.`);
    return 0;
  }
  const paths =
    since === undefined
      ? changes.paths
      : ownChangedPaths(root, base, changes.paths);
  const suites = plannedSuites(repositoryState(root, paths));
  const { path: work, remove } = makeTemporaryDirectory(
    join(tmpdir(), "maia-related-tests-"),
  );
  try {
    const environment = cleanEnvironment(join(work, "home"));
    const results = suites.map((suite, index) =>
      runSuite(suite, environment, join(work, `report-${String(index)}`)),
    );
    return report(
      judgeRuns(results, readKnownFailures(root), process.platform),
    );
  } finally {
    remove();
  }
};

if (isDirectRun(import.meta.url)) {
  const [option, base, sinceOption, since] = process.argv.slice(2);
  const usable =
    option === "--base" &&
    base !== undefined &&
    (sinceOption === undefined ||
      (sinceOption === "--since" && since !== undefined));
  if (usable) {
    process.exitCode = runRelatedTests({
      base,
      root: repositoryRoot,
      ...(since === undefined ? {} : { since }),
    });
  } else {
    console.error(
      "Usage: node scripts/quality/gate-checks/related-tests.mjs --base <ref> [--since <ref>]",
    );
    process.exitCode = 1;
  }
}
