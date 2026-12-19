import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";

/**
 * The pre-commit hook lints the staged files CI lints: those inside a
 * target that the `lint` script of the file's package passes to ESLint and
 * outside its ignore patterns.
 * A file CI never lints (a Vitest config outside `src`, for example) would
 * otherwise fail on rules CI does not apply to it.
 */

/** @typedef {(directory: string) => string | undefined} LintScriptReader */

/**
 * The closed grammar of an ESLint command in a lint script, so the coverage
 * check knows what ESLint lints, word for word. Anything else is unreadable and
 * fails lint:policy: exclusions belong in eslint.config ignores.
 */
const flagOptions = new Set(["--cache"]);
const valueOptions = new Set([
  "--cache-location",
  "--cache-strategy",
  "--ignore-pattern",
  "--max-warnings",
]);
/** A file or directory path: no glob, quote, `./`, `..` or trailing slash. */
const plainPath = /^(?:\.|[\w@-][\w.@-]*(?:\/(?!\.\.?(?:\/|$))[\w.@-]+)*)$/u;
/** The one target glob: a plain directory's test files, single-quoted. */
const testFilesTarget =
  /^'((?:[\w@-][\w.@-]*\/)*[\w@-][\w.@-]*\/\*\*\/\*\.test\.\*)'$/u;
/** The one ignore pattern: test files, single-quoted. */
const testFilesIgnore = "'**/*.test.*'";

/**
 * One ESLint command of a lint script: the targets it lints, the test-file
 * globs it skips, and each word outside the grammar.
 * @typedef {Readonly<{ ignores: ReadonlyArray<string>; targets: ReadonlyArray<string>; unreadable: ReadonlyArray<string> }>} EslintRun
 */

/**
 * @typedef {Readonly<{ ignores: ReadonlyArray<string>; skip: boolean; targets: ReadonlyArray<string>; unreadable: ReadonlyArray<string> }>} RunParse
 */

/**
 * Reads one word of an ESLint command into the run so far.
 * @param {RunParse} run @param {string} word @param {string | undefined} next
 * @returns {RunParse}
 */
const readWord = (run, word, next) => {
  if (run.skip) return { ...run, skip: false };
  if (flagOptions.has(word)) return run;
  if (word === "--ignore-pattern") {
    return next === testFilesIgnore
      ? { ...run, ignores: [...run.ignores, "**/*.test.*"], skip: true }
      : {
          ...run,
          skip: true,
          unreadable: [...run.unreadable, `${word} ${next ?? ""}`],
        };
  }
  if (valueOptions.has(word)) {
    return next === undefined
      ? { ...run, unreadable: [...run.unreadable, word] }
      : { ...run, skip: true };
  }
  if (plainPath.test(word)) return { ...run, targets: [...run.targets, word] };
  const glob = testFilesTarget.exec(word)?.[1];
  return glob === undefined
    ? { ...run, unreadable: [...run.unreadable, word] }
    : { ...run, targets: [...run.targets, glob] };
};

/**
 * The ESLint commands of an npm script; a bare `eslint` lints `.`.
 * @param {string} script
 * @returns {ReadonlyArray<EslintRun>}
 */
export const eslintRuns = (script) =>
  script.split(/&&|\|\||[;|]/u).flatMap((command) => {
    const tokens = command.trim().split(/\s+/u);
    const index = tokens.findIndex(
      (token) => token === "eslint" || token.endsWith("/eslint"),
    );
    if (index === -1) return [];
    const words = tokens.slice(index + 1);
    /** @type {RunParse} */
    const empty = { ignores: [], skip: false, targets: [], unreadable: [] };
    const { ignores, targets, unreadable } = words.reduce(
      (run, word, position) => readWord(run, word, words[position + 1]),
      empty,
    );
    return [
      { ignores, targets: targets.length === 0 ? ["."] : targets, unreadable },
    ];
  });

/** The words of a lint script outside the grammar the coverage check reads. @param {string} script */
export const unreadableLintWords = (script) =>
  eslintRuns(script).flatMap(({ unreadable }) => unreadable);

const leadingDot = /(^|\/)\./gu;
/**
 * Stands in for a name's leading dot, which ESLint's `*` and `**` reach:
 * U+E000, a private-use character no path holds.
 */
const dotStandIn = `$1${String.fromCodePoint(57_344)}`;

/**
 * Whether a glob matches a path as ESLint 9 matches it: `*` and `**` reach
 * names that start with a dot.
 * @param {string} path @param {string} glob
 */
const globMatches = (path, glob) =>
  posix.matchesGlob(
    path.replaceAll(leadingDot, dotStandIn),
    glob.replaceAll(leadingDot, dotStandIn),
  );

/**
 * Whether a target names a package-relative path: the test-file glob, or
 * a directory or file that holds it.
 * @param {string} target @param {string} path
 */
const targetNames = (target, path) =>
  target.includes("*")
    ? globMatches(path, target)
    : target === "." || path === target || path.startsWith(`${target}/`);

/**
 * Whether the test-file ignore skips a package-relative path: ESLint skips
 * a matching file and everything under a matching directory.
 * @param {string} glob @param {string} path
 */
const ignoreNames = (glob, path) => {
  const segments = path.split("/");
  return segments.some((_, index) =>
    globMatches(segments.slice(0, index + 1).join("/"), glob),
  );
};

/**
 * Whether some ESLint command lints a package-relative path: a command the
 * grammar reads whole, one of whose targets names the path and whose
 * ignore pattern does not skip it.
 * @param {ReadonlyArray<EslintRun>} runs @param {string} path
 */
export const lintRunsCover = (runs, path) =>
  runs.some(
    ({ ignores, targets, unreadable }) =>
      unreadable.length === 0 &&
      targets.some((target) => targetNames(target, path)) &&
      !ignores.some((glob) => ignoreNames(glob, path)),
  );

/**
 * The repository-relative directory of the nearest package.json above a
 * path; "" is the repository root.
 * @param {string} root @param {string} path
 */
export const owningPackageDirectory = (root, path) => {
  /** @param {string} directory @returns {string} */
  const search = (directory) => {
    if (directory === "." || directory === "") return "";
    return existsSync(join(root, directory, "package.json"))
      ? directory
      : search(dirname(directory));
  };
  return search(dirname(path));
};

/** @param {string} root @returns {LintScriptReader} */
export const packageLintScripts = (root) => {
  /** @type {Map<string, string | undefined>} */
  const scripts = new Map();
  return (directory) => {
    if (!scripts.has(directory)) {
      const manifest = /** @type {{ scripts?: Record<string, string> }} */ (
        JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"))
      );
      scripts.set(directory, manifest.scripts?.lint);
    }
    return scripts.get(directory);
  };
};

/**
 * @param {string} root @param {string} path @param {LintScriptReader} readLintScript
 */
export const isLintedInCi = (root, path, readLintScript) => {
  const directory = owningPackageDirectory(root, path);
  const script = readLintScript(directory);
  if (script === undefined) return false;
  return lintRunsCover(
    eslintRuns(script),
    directory === "" ? path : posix.relative(directory, path),
  );
};

/** @param {string} root @param {string} directory @returns {ReadonlyArray<string>} */
const workspaceDependencies = (root, directory) => {
  const manifest =
    /** @type {{ dependencies?: Record<string, string>; devDependencies?: Record<string, string> }} */ (
      JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"))
    );
  return Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  }).flatMap(([name, version]) =>
    version.startsWith("workspace:") ? [name] : [],
  );
};

/** @param {string} root @param {string} directory @param {string} name */
const installedDirectory = (root, directory, name) => {
  const link = join(root, directory, "node_modules", name);
  return existsSync(link) ? relative(root, realpathSync(link)) : undefined;
};

/**
 * @typedef {Readonly<{ seen: ReadonlySet<string>; unbuilt: ReadonlyArray<string> }>} DependencyWalk
 */

/**
 * Workspace packages, direct or transitive, that a package depends on and
 * that have no `dist/` yet. Typed lint rules read their declarations, so
 * linting before a build reports errors CI never sees: CI builds
 * dependencies before it lints.
 * @param {string} root @param {string} directory
 * @returns {ReadonlyArray<string>}
 */
export const unbuiltDependencies = (root, directory) => {
  /** @param {string} current @param {ReadonlySet<string>} seen @returns {DependencyWalk} */
  const visit = (current, seen) =>
    workspaceDependencies(root, current).reduce(
      /** @param {DependencyWalk} state @returns {DependencyWalk} */
      (state, name) => {
        const target = installedDirectory(root, current, name);
        if (target === undefined) {
          return { ...state, unbuilt: [...state.unbuilt, name] };
        }
        if (state.seen.has(target)) return state;
        const nested = visit(target, new Set([...state.seen, target]));
        const built = existsSync(join(root, target, "dist"));
        return {
          seen: nested.seen,
          unbuilt: [
            ...state.unbuilt,
            ...(built ? [] : [name]),
            ...nested.unbuilt,
          ],
        };
      },
      { seen, unbuilt: [] },
    );
  return [
    ...new Set(visit(directory, new Set([directory])).unbuilt),
  ].toSorted();
};
