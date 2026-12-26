import { existsSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runChecked } from "../../lib/process.mjs";
import { isFormatCheckedPath } from "../../quality/gate/check-changed.mjs";
import {
  applyLintPolicyBaseline,
  checkLintPolicy,
  readLintPolicyBaseline,
} from "../../quality/lint-policy/lint-policy.mjs";
import { runHook, timeStep } from "../hook/hook.mjs";
import {
  isLintedInCi,
  owningPackageDirectory,
  packageLintScripts,
  unbuiltDependencies,
} from "../hook/lint-coverage.mjs";
import { checkStagedSecrets, secretScannerCommand } from "../secret-scan.mjs";

import { readStagedFiles, stagedPaths } from "./staged-files.mjs";
import { checkStagedGuard } from "./staged-guard.mjs";

/**
 * Checks what a commit adds: the staged-content guard, the secret scan, the
 * lint policy, Prettier and ESLint, each on the staged files the matching CI
 * check covers.
 * Prettier reads the index, so it sees a partially staged file as Git will
 * commit it; ESLint lints fully staged files from disk through its cache and
 * partially staged ones from the index.
 */

/** @typedef {import("./staged-files.mjs").StagedEntry} StagedEntry */

const eslintPattern = /\.(?:[cm]?[jt]sx?)$/u;
const configPattern = /(?:^|\/)eslint\.config\.(?:[cm]?[jt]s)$/u;
const configNames = [
  "eslint.config.cjs",
  "eslint.config.cts",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.mts",
  "eslint.config.ts",
];

/** A path as one POSIX shell word. @param {string} path */
export const quote = (path) =>
  /^[\w./@-]+$/u.test(path)
    ? path
    : `'${path.replaceAll("'", String.raw`'\''`)}'`;

/**
 * The given paths whose working copy differs from the index.
 * @param {string} root @param {ReadonlyArray<string>} paths
 * @returns {ReadonlySet<string>}
 */
const unstagedPaths = (root, paths) =>
  paths.length === 0
    ? new Set()
    : new Set(
        runChecked({
          arguments: [
            "--literal-pathspecs",
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            "--",
            ...paths,
          ],
          command: "git",
          cwd: root,
        })
          .split("\0")
          .filter((path) => path.length > 0),
      );

/**
 * Formatting fixes that stage the formatting alone: a partially staged
 * file goes through `git add -p`, so the hunks left out stay unstaged.
 * @param {ReadonlyArray<string>} paths @param {ReadonlySet<string>} partial
 */
export const formatFix = (paths, partial) => {
  const whole = paths.filter((path) => !partial.has(path)).map(quote);
  const split = paths.filter((path) => partial.has(path)).map(quote);
  return [
    ...(whole.length === 0
      ? []
      : [
          `pnpm exec prettier --write ${whole.join(" ")} && git add ${whole.join(" ")}`,
        ]),
    ...(split.length === 0
      ? []
      : [
          `pnpm exec prettier --write ${split.join(" ")} && git add -p ${split.join(" ")}`,
        ]),
  ].join("; ");
};

/**
 * New lint-policy findings in the staged files; the staged read bounds file
 * sizes before any parsing.
 * @param {string} root
 */
export const checkStagedLintPolicy = (root) =>
  applyLintPolicyBaseline(
    checkLintPolicy({ root, staged: true }),
    readLintPolicyBaseline(root),
    { partial: true },
  );

/** @param {string} root */
const lintPolicyStep = (root) =>
  timeStep("Lint policy", () =>
    Promise.resolve({ problems: checkStagedLintPolicy(root) }),
  );

/**
 * @param {string} root @param {ReadonlyArray<StagedEntry>} entries
 * @param {ReadonlySet<string>} partial
 */
const formatStep = (root, entries, partial) =>
  timeStep("Prettier", async () => {
    const prettier = await import("prettier");
    const failures = await Promise.all(
      entries.map(async ({ content, path }) => {
        const filepath = resolve(root, path);
        const file = await prettier.getFileInfo(filepath, {
          ignorePath: resolve(root, ".prettierignore"),
        });
        if (file.ignored || !file.inferredParser) return [];
        const options = (await prettier.resolveConfig(filepath)) ?? {};
        return (await prettier.check(content, { ...options, filepath }))
          ? []
          : [path];
      }),
    );
    const problems = failures.flat();
    return problems.length === 0
      ? { problems }
      : { fix: formatFix(problems, partial), problems };
  });

/** The directory whose ESLint configuration applies. @param {string} root @param {string} path */
const lintRoot = (root, path) => {
  /** @param {string} directory @returns {string} */
  const findConfig = (directory) => {
    if (configNames.some((name) => existsSync(resolve(directory, name)))) {
      return directory;
    }
    const parent = dirname(directory);
    const parentPath = relative(root, parent);
    return parent === directory ||
      parentPath.startsWith("..") ||
      isAbsolute(parentPath)
      ? root
      : findConfig(parent);
  };
  return findConfig(dirname(resolve(root, path)));
};

/**
 * One ESLint per configuration root, caching results by file content under
 * `.cache/eslint/` so an unchanged file is not linted again.
 * @param {string} root @param {string} cwd
 */
const createEslint = async (root, cwd) => {
  const eslintModule = await import("eslint");
  const cacheDirectory = join(root, ".cache", "eslint");
  mkdirSync(cacheDirectory, { recursive: true });
  return new eslintModule.ESLint({
    cache: true,
    cacheLocation: `${cacheDirectory}${sep}`,
    cacheStrategy: "content",
    cwd,
    errorOnUnmatchedPattern: false,
    warnIgnored: false,
  });
};

/**
 * @param {Readonly<{ entries: ReadonlyArray<StagedEntry>; lintRoot: string; partial: ReadonlySet<string>; root: string }>} group
 */
const lintGroup = async ({ entries, lintRoot: cwd, partial, root }) => {
  const eslint = await createEslint(root, cwd);
  const fromDisk = entries
    .filter(({ path }) => !partial.has(path))
    .map(({ path }) => resolve(root, path));
  const fromIndex = await Promise.all(
    entries
      .filter(({ path }) => partial.has(path))
      .map(({ content, path }) =>
        eslint.lintText(content, { filePath: resolve(root, path) }),
      ),
  );
  const results = [
    ...(fromDisk.length > 0 ? await eslint.lintFiles(fromDisk) : []),
    ...fromIndex.flat(),
  ].filter(
    ({ errorCount, fatalErrorCount, warningCount }) =>
      errorCount + fatalErrorCount + warningCount > 0,
  );
  if (results.length === 0) return "";
  const formatter = await eslint.loadFormatter("stylish");
  return formatter.format(results);
};

/**
 * Splits off the files whose package depends on an unbuilt workspace
 * package, with a note for each such package.
 * @param {string} root @param {ReadonlyArray<StagedEntry>} entries
 */
const lintableEntries = (root, entries) => {
  const byPackage = Map.groupBy(entries, ({ path }) =>
    owningPackageDirectory(root, path),
  );
  return [...byPackage].reduce(
    (state, [directory, members]) => {
      const unbuilt = unbuiltDependencies(root, directory);
      return unbuilt.length === 0
        ? { ...state, lintable: [...state.lintable, ...members] }
        : {
            ...state,
            notes: [
              ...state.notes,
              `skipped ${String(members.length)} file(s) in ${directory || "."}: build ${unbuilt.join(", ")} first (pnpm build); CI lints them`,
            ],
          };
    },
    {
      /** @type {ReadonlyArray<StagedEntry>} */ lintable: [],
      /** @type {ReadonlyArray<string>} */ notes: [],
    },
  );
};

/**
 * @param {string} root @param {ReadonlyArray<StagedEntry>} entries
 * @param {ReadonlySet<string>} partial
 */
const lintStep = (root, entries, partial) =>
  timeStep("ESLint", async () => {
    const { lintable, notes } = lintableEntries(root, entries);
    const groups = Map.groupBy(lintable, ({ path }) => lintRoot(root, path));
    const outputs = await Promise.all(
      [...groups].map(([cwd, members]) =>
        lintGroup({ entries: members, lintRoot: cwd, partial, root }),
      ),
    );
    const problems = outputs
      .join("\n")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    return { notes, problems };
  });

/** @param {string} root @param {ReadonlyArray<string>} paths */
const lintCandidates = (root, paths) => {
  const readLintScript = packageLintScripts(root);
  return new Set(
    paths.filter(
      (path) =>
        eslintPattern.test(path) &&
        !configPattern.test(path) &&
        isLintedInCi(root, path, readLintScript),
    ),
  );
};

/**
 * What a commit must not hold: the staged-content guard, then the secret
 * scan by `secretScanner`.
 * @param {string} root @param {ReadonlyArray<string>} paths @param {string} [secretScanner]
 */
const contentSteps = async (
  root,
  paths,
  secretScanner = secretScannerCommand,
) => [
  await timeStep("Staged content guard", () =>
    Promise.resolve(checkStagedGuard({ paths, root })),
  ),
  await timeStep("Secret scan", () =>
    Promise.resolve(checkStagedSecrets({ command: secretScanner, root })),
  ),
];

/**
 * One step at a time, so each time is its own: ESLint's type checking blocks
 * the event loop and would inflate a step running beside it.
 * @param {string} root @param {string} [secretScanner] the secret scanner to run
 */
export const checkStagedFiles = async (root, secretScanner) => {
  const paths = stagedPaths(root);
  if (paths.length === 0) return { steps: [], summary: "nothing staged" };
  const linted = lintCandidates(root, paths);
  const entries = readStagedFiles(root, {
    include: (path) => isFormatCheckedPath(path) || linted.has(path),
  });
  const partial = unstagedPaths(
    root,
    entries.map(({ path }) => path),
  );
  const content = await contentSteps(root, paths, secretScanner);
  const policy = await lintPolicyStep(root);
  const format = await formatStep(
    root,
    entries.filter(({ path }) => isFormatCheckedPath(path)),
    partial,
  );
  const lint = await lintStep(
    root,
    entries.filter(({ path }) => linted.has(path)),
    partial,
  );
  return {
    steps: [...content, policy, format, lint],
    summary: `${String(paths.length)} staged file(s) passed`,
  };
};

/** @type {import("../run.mjs").HookRunner} */
export const runPreCommit = () =>
  runHook("pre-commit", () => checkStagedFiles(repositoryRoot));
