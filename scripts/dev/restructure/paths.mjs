import { isScanned } from "../../quality/path-references.mjs";

/**
 * Rewrites the paths a text file names as plain strings after a move: CI
 * path filters, turbo inputs, baselines keyed by path, lint globs, package
 * scripts and export maps, documentation. A repository path
 * (`services/node/src/x`) changes in any text file. A path relative to its
 * workspace (`src/x`, `./src/x`) changes in that workspace's configuration
 * and tooling files, the ones the path-references check reads. A path
 * matches a move by whole segments: `src/session` does not match
 * `src/session-guard`.
 *
 * Every workspace compiles `src` into `dist` (and its tests into
 * `.test-dist`) with the same layout, so a source move also moves the
 * compiled paths an export map or script names: `src/a/b.ts` to `src/c/d.ts`
 * rewrites `dist/a/b.js` and `dist/a/b.d.ts` to `dist/c/d.js` and
 * `dist/c/d.d.ts`.
 */

/** @typedef {import("./plan.mjs").MoveEntry} MoveEntry */
/** A path to rewrite, its new path and what may follow it. @typedef {Readonly<{ end: string; from: string; to: string }>} Rewrite */
/** @typedef {Readonly<{ pattern: RegExp; targets: ReadonlyMap<string, string> }>} Compiled */

/** @param {string} text */
const escape = (text) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

const segmentEnd = String.raw`(?![\w.-])`;
const compiledEnd = String.raw`(?=(?:\.d)?\.[cm]?[jt]s(?:\.map)?(?![\w.-]))`;
const sourceExtension = /\.[cm]?tsx?$/u;
const outputFolders = ["dist", ".test-dist"];
// Not inside a longer path; `$TURBO_ROOT$/` may come first.
const repositoryStart = String.raw`(?<![\w.-])(?<![^$]/)`;
const workspaceStart = String.raw`(?<![\w./-])(?:\./)?`;

/**
 * A source move and the compiled paths it moves, for paths that start at
 * `prefix` (a workspace with its slash, or nothing).
 * @param {MoveEntry} entry @param {string} prefix @returns {ReadonlyArray<Rewrite>}
 */
const rewritesOf = ({ from, to }, prefix) => {
  const source = { end: segmentEnd, from, to };
  if (!from.startsWith(`${prefix}src/`) || !to.startsWith(`${prefix}src/`))
    return [source];
  const isFile = sourceExtension.test(from) && !from.endsWith(".d.ts");
  return [
    source,
    ...outputFolders.map((folder) => {
      /** @param {string} path */
      const compiled = (path) =>
        `${prefix}${folder}/${(isFile ? path.replace(sourceExtension, "") : path).slice(prefix.length + 4)}`;
      return {
        end: isFile ? compiledEnd : segmentEnd,
        from: compiled(from),
        to: compiled(to),
      };
    }),
  ];
};

/**
 * One pattern for a set of rewrites, longest path first, so a renamed file
 * inside a moved folder takes its own new name.
 * @param {ReadonlyArray<Rewrite>} rewrites @param {string} start
 * @returns {Compiled | undefined}
 */
const patternFor = (rewrites, start) =>
  rewrites.length === 0
    ? undefined
    : {
        pattern: new RegExp(
          `${start}(?:${rewrites
            .toSorted((left, right) => right.from.length - left.from.length)
            .map(({ end, from }) => `${escape(from)}${end}`)
            .join("|")})`,
          "gu",
        ),
        targets: new Map(rewrites.map(({ from, to }) => [from, to])),
      };

/**
 * Rewrites every path a compiled pattern matches, keeping a leading `./`.
 * @param {Compiled | undefined} compiled @param {string} text
 */
const apply = (compiled, text) =>
  compiled === undefined
    ? text
    : text.replaceAll(compiled.pattern, (match) => {
        const dot = match.startsWith("./") ? "./" : "";
        const from = match.slice(dot.length);
        return `${dot}${compiled.targets.get(from) ?? from}`;
      });

const workspaceOf = /^(?:apps|packages|services)\/[\w.-]+\//u;

/**
 * The pattern for paths relative to one workspace.
 * @param {ReadonlyArray<MoveEntry>} entries @param {string} prefix the workspace with its slash
 */
const workspacePattern = (entries, prefix) =>
  patternFor(
    entries
      .filter(
        ({ from, to }) =>
          from.startsWith(`${prefix}src/`) && to.startsWith(`${prefix}src/`),
      )
      .flatMap(({ from, to }) =>
        rewritesOf(
          { from: from.slice(prefix.length), to: to.slice(prefix.length) },
          "",
        ),
      ),
    workspaceStart,
  );

/**
 * A rewriter for every text file, built once for a plan.
 * @param {ReadonlyArray<MoveEntry>} entries
 * @returns {(file: string, text: string) => string}
 */
export const pathRewriter = (entries) => {
  const repository = patternFor(
    entries.flatMap((entry) => {
      const workspace = workspaceOf.exec(entry.from)?.[0];
      return workspace === undefined
        ? [{ ...entry, end: segmentEnd }]
        : rewritesOf(entry, workspace);
    }),
    repositoryStart,
  );
  /** @type {Map<string, Compiled | undefined>} */
  const workspaces = new Map();
  return (file, text) => {
    const rooted = apply(repository, text);
    const workspace = workspaceOf.exec(file)?.[0];
    if (workspace === undefined || !isScanned(file)) return rooted;
    if (!workspaces.has(workspace))
      workspaces.set(workspace, workspacePattern(entries, workspace));
    return apply(workspaces.get(workspace), rooted);
  };
};
