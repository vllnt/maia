import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

/**
 * The pre-commit hook lints the staged files CI lints: those inside a
 * directory that the `lint` script of the file's package passes to ESLint.
 * A file CI never lints (a package script outside `src`, for example) would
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
 * A target as a directory: quotes and trailing slashes dropped, a glob cut
 * back to the directory before its first pattern segment.
 * @param {string} token
 */
const targetDirectory = (token) => {
  const segments = token.replaceAll(/^["']|["']$/gu, "").split("/");
  const firstPattern = segments.findIndex((segment) => /[*?[{]/u.test(segment));
  const kept = (
    firstPattern === -1 ? segments : segments.slice(0, firstPattern)
  )
    .filter((segment) => segment.length > 0)
    .join("/");
  return kept.length === 0 ? "." : kept;
};

/**
 * The directories an npm script passes to ESLint; a bare `eslint` lints `.`.
 * @param {string} script
 * @returns {ReadonlyArray<string>}
 */
export const eslintTargets = (script) =>
  script.split(/&&|\|\||[;|]/u).flatMap((command) => {
    const tokens = command.trim().split(/\s+/u);
    const index = tokens.findIndex(
      (token) => token === "eslint" || token.endsWith("/eslint"),
    );
    if (index === -1) return [];
    const targets = tokens
      .slice(index + 1)
      .filter(
        (token, position, rest) =>
          !token.startsWith("-") && !valueOptions.has(rest[position - 1] ?? ""),
      )
      .map((token) => targetDirectory(token));
    return targets.length === 0 ? ["."] : targets;
  });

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
  return eslintTargets(script)
    .map((target) => normalize(join(directory, target)))
    .some(
      (target) =>
        target === "." || path === target || path.startsWith(`${target}/`),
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

/** Whether a workspace package builds at all: one with no `build` script has no `dist/` to wait for. @param {string} root @param {string} directory */
const builds = (root, directory) => {
  const manifest = /** @type {{ scripts?: Record<string, string> }} */ (
    JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"))
  );
  return manifest.scripts?.build !== undefined;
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
 * that build but have no `dist/` yet. Typed lint rules read their declarations, so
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
        const built =
          !builds(root, target) || existsSync(join(root, target, "dist"));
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
