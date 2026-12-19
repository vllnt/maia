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

/** ESLint options whose value is the next word. */
const valueOptions = new Set([
  "--cache-location",
  "--cache-strategy",
  "--config",
  "--env",
  "--ext",
  "--format",
  "--global",
  "--ignore-path",
  "--ignore-pattern",
  "--max-warnings",
  "--output-file",
  "--parser",
  "--parser-options",
  "--plugin",
  "--rule",
  "--rulesdir",
  "-c",
  "-f",
  "-o",
]);

/**
 * One ESLint command of a lint script: the targets it lints and the
 * `--ignore-pattern` globs it skips, each relative to the package.
 * @typedef {Readonly<{ ignores: ReadonlyArray<string>; targets: ReadonlyArray<string> }>} EslintRun
 */

/**
 * A target or ignore pattern as ESLint reads it: quotes, a leading `./` and
 * trailing slashes dropped.
 * @param {string} token
 */
const cleanPattern = (token) => {
  const bare = token
    .replaceAll(/^["']|["']$/gu, "")
    .replace(/^\.\//u, "")
    .replace(/\/+$/u, "");
  return bare.length === 0 ? "." : bare;
};

/** @param {ReadonlyArray<string>} options */
const ignorePatterns = (options) =>
  options.flatMap((token, position) => {
    if (token.startsWith("--ignore-pattern=")) {
      return [cleanPattern(token.slice("--ignore-pattern=".length))];
    }
    return options[position - 1] === "--ignore-pattern"
      ? [cleanPattern(token)]
      : [];
  });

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
    const options = tokens.slice(index + 1);
    const targets = options
      .filter(
        (token, position) =>
          !token.startsWith("-") &&
          !valueOptions.has(options[position - 1] ?? ""),
      )
      .map((token) => cleanPattern(token));
    return [
      {
        ignores: ignorePatterns(options),
        targets: targets.length === 0 ? ["."] : targets,
      },
    ];
  });

/**
 * Whether one ESLint pattern names a package-relative path: a glob that
 * matches it, or a directory or file that holds it.
 * @param {string} pattern @param {string} path
 */
const patternNames = (pattern, path) =>
  /[*?[{]/u.test(pattern)
    ? posix.matchesGlob(path, pattern)
    : pattern === "." || path === pattern || path.startsWith(`${pattern}/`);

/**
 * Whether some ESLint command lints a package-relative path: one of its
 * targets names the path and none of its ignore patterns does.
 * @param {ReadonlyArray<EslintRun>} runs @param {string} path
 */
export const lintRunsCover = (runs, path) =>
  runs.some(
    ({ ignores, targets }) =>
      targets.some((target) => patternNames(target, path)) &&
      !ignores.some((pattern) => patternNames(pattern, path)),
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
