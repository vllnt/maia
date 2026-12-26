import { posix } from "node:path";

import { isRewritten } from "../../../quality/gate-checks/path-references.mjs";

import { newPath } from "./imports.mjs";

/**
 * Rewrites the paths a text file names as plain strings after a move: CI
 * path filters, turbo inputs, baselines keyed by path, lint globs, package
 * scripts and export maps, documentation. Each path changes to its new path
 * as `newPath` computes it, so a baseline that names a test moved into its
 * `test/` subfolder names its new place, and an export map's `dist/` path
 * follows its source.
 *
 * - A repository path (`services/node/src/x`) changes in any text file,
 *   also after `$TURBO_ROOT$/` and in a GitHub `/blob/<ref>/` or
 *   `/tree/<ref>/` link.
 * - A path relative to its workspace (`src/x`, `./src/x`, or `../src/x`
 *   from a workspace subfolder) changes in that workspace's configuration
 *   and tooling files, the ones the path-references check reads.
 * - A relative Markdown link (`](../apps/web/src/host)`) changes in a
 *   Markdown file.
 *
 * A path matches a move by whole segments: `src/session` does not match
 * `src/session-guard`, nor `src/session\.test` in a regular expression.
 */

/** @typedef {import("./imports.mjs").Move} Move */

/** @param {string} text */
const escape = (text) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

// After a moved path: the rest of it, a sentence's full stop, or nothing.
const segmentEnd = String.raw`(?![\w\\-]|\.[\w.-])`;
const stemEnd = String.raw`(?=(?:\.d)?\.[cm]?[jt]s(?:\.map)?(?![\w.-]))`;
const rest = String.raw`[\w.@*/-]*`;
const sourceExtension = /\.[cm]?tsx?$/u;
// Not inside a longer path, but after `./`, `$TURBO_ROOT$/` or a GitHub link's ref.
const repositoryStart = String.raw`(?<![\w.@-])(?:(?<!/)|(?<=\$/)|(?<=(?<![\w./@-])\./)|(?<=/(?:blob|tree)/[\w.-]+/))`;
const pathStart = String.raw`(?<![\w./@-])`;
const workspaceOf = /^(?:apps|packages|services)\/[\w.-]+(?=\/)/u;

/**
 * The prefixes a path may start with to need a rewrite: every entry's
 * `from`, and its build output mirror for a workspace source, with
 * `strip` (a workspace and its slash) taken off the front.
 * @param {ReadonlyArray<import("../plan.mjs").MoveEntry>} moves @param {string} strip
 * @returns {ReadonlyArray<string>} pattern alternatives
 */
const prefixesOf = (moves, strip) =>
  moves
    .filter(({ from }) => from.startsWith(strip))
    .flatMap(({ from }) => {
      const source = /^((?:apps|packages|services)\/[\w.-]+\/)src\/(.+)$/u.exec(
        from,
      );
      const exact = `${escape(from.slice(strip.length))}${segmentEnd}`;
      if (source === null) return [exact];
      const [, workspace = "", inner = ""] = source;
      const isFile = sourceExtension.test(inner) && !inner.endsWith(".d.ts");
      const stem = isFile ? inner.replace(sourceExtension, "") : inner;
      return [
        exact,
        ...["dist", ".test-dist"].map(
          (output) =>
            escape(`${workspace}${output}/${stem}`.slice(strip.length)) +
            (isFile ? stemEnd : segmentEnd),
        ),
      ];
    });

/**
 * A matched path's new text, with a trailing full stop kept aside.
 * @param {string} path @param {Move} move
 */
const mapped = (path, move) => {
  const core = path.replace(/\.+$/u, "");
  const next = newPath(core, move);
  return "path" in next ? next.path + path.slice(core.length) : path;
};

/** The relative path from a folder to a path. @param {string} folder @param {string} path */
const relativeTo = (folder, path) => {
  const relative = posix.relative(folder, path) || ".";
  return relative.startsWith("../") || relative === ".."
    ? relative
    : `./${relative}`;
};

/**
 * @typedef {Readonly<{ file: string; isSource: boolean; move: Move; workspace: string | undefined }>} Context
 */

/**
 * A workspace-relative path's new text, when it stays in its workspace.
 * @param {string} path @param {Context} context
 */
const workspaceText = (path, { move, workspace }) => {
  if (workspace === undefined) return path;
  const next = mapped(`${workspace}/${path}`, move);
  return next.startsWith(`${workspace}/`)
    ? next.slice(workspace.length + 1)
    : path;
};

/**
 * A `./` or `../` path's new text. Outside sources it names a path from the
 * file's folder, written again from the file's new folder. A `./` path that
 * names nothing there may name a repository or workspace path.
 * @param {string} token @param {Context} context @param {Readonly<{ rooted: RegExp; inner: RegExp | undefined }>} anchors
 */
const relativeText = (token, context, anchors) => {
  const { file, isSource, move } = context;
  const slash = token.endsWith("/") ? "/" : "";
  const body = token.slice(0, token.length - slash.length);
  const tail = /(?<=[^./])\.+$/u.exec(body)?.[0] ?? "";
  const core = posix.normalize(
    posix.join(posix.dirname(file), body.slice(0, body.length - tail.length)),
  );
  const next = mapped(core, move);
  const destination = move.map.get(file) ?? file;
  const known = move.tree.files.has(core) || move.tree.folders.has(core);
  if (!isSource && (next !== core || (known && destination !== file)))
    return relativeTo(posix.dirname(destination), next) + tail + slash;
  if (!token.startsWith("./") || known) return token;
  const inside = token.slice(2);
  if (anchors.rooted.test(inside)) return `./${mapped(inside, move)}`;
  return anchors.inner?.test(inside) === true
    ? `./${workspaceText(inside, context)}`
    : token;
};

/** @typedef {Readonly<{ anchors: Readonly<{ rooted: RegExp; inner: RegExp | undefined }>; pattern: RegExp }>} Compiled */

/**
 * The pattern for the files of one workspace, or of none: relative paths,
 * repository paths, and that workspace's own paths.
 * @param {Move} move @param {string} rooted @param {string | undefined} workspace
 * @returns {Compiled}
 */
const patternFor = (move, rooted, workspace) => {
  const inner =
    workspace === undefined ? [] : prefixesOf(move.plan.moves, `${workspace}/`);
  const innerPath = `(?:${inner.join("|")})${rest}`;
  return {
    anchors: {
      inner: inner.length === 0 ? undefined : new RegExp(`^${innerPath}$`, "u"),
      rooted: new RegExp(`^${rooted}$`, "u"),
    },
    pattern: new RegExp(
      [
        `${pathStart}(?<relative>\\.\\.?/${rest})`,
        `${repositoryStart}(?<rooted>${rooted})`,
        ...(inner.length === 0 ? [] : [`${pathStart}(?<inner>${innerPath})`]),
      ].join("|"),
      "gu",
    ),
  };
};

/**
 * A rewriter for every text file, built once for a move: one pass over each
 * file, so a path a chain of moves names changes once.
 * @param {Move} move
 * @returns {(file: string, text: string) => string}
 */
export const pathRewriter = (move) => {
  const prefixes = prefixesOf(move.plan.moves, "");
  if (prefixes.length === 0) return (_file, text) => text;
  const rooted = `(?:${prefixes.join("|")})${rest}`;
  /** @type {Map<string, Compiled>} */
  const patterns = new Map();
  return (file, text) => {
    const found = workspaceOf.exec(file)?.[0];
    const workspace =
      found !== undefined && isRewritten(file) ? found : undefined;
    const key = workspace ?? "";
    const compiled = patterns.get(key) ?? patternFor(move, rooted, workspace);
    patterns.set(key, compiled);
    /** @type {Context} */
    const context = {
      file,
      isSource: /\.[cm]?[jt]sx?$/u.test(file),
      move,
      workspace,
    };
    return text.replaceAll(compiled.pattern, (...match) => {
      const groups =
        /** @type {Readonly<Record<string, string | undefined>>} */ (
          match.at(-1)
        );
      if (groups.rooted !== undefined) return mapped(groups.rooted, move);
      if (groups.inner !== undefined)
        return workspaceText(groups.inner, context);
      return relativeText(groups.relative ?? "", context, compiled.anchors);
    });
  };
};

/**
 * The secret scan's allow-list keeps every path it names, because a
 * whole-history scan still reads the files at their old paths. For each
 * exact path pattern (`'''^a/b\.ts$'''`) a move changes, it adds the new
 * path beside the old one; it lists every other pattern that matches a
 * moved file, for a person to extend.
 * @param {string} text @param {Move} move
 * @returns {Readonly<{ notices: ReadonlyArray<string>; text: string }>}
 */
export const extendAllowList = (text, move) => {
  /** @type {Array<string>} */
  const notices = [];
  const next = text.replaceAll(
    /'''(\^[^'\n]+)'''/gu,
    (token, /** @type {string} */ pattern, /** @type {number} */ offset) => {
      const exact = /^\^((?:[\w/-]|\\\.)+)\$$/u.exec(pattern)?.[1];
      const moved =
        exact === undefined
          ? undefined
          : move.map.get(exact.replaceAll("\\.", "."));
      if (moved !== undefined) {
        const indent = text.slice(text.lastIndexOf("\n", offset) + 1, offset);
        const added = `'''^${escape(moved)}$'''`;
        if (text.includes(added)) return token;
        return /^[^\S\n]*$/u.test(indent)
          ? `${token},\n${indent}${added}`
          : `${token}, ${added}`;
      }
      if (exact === undefined && matchesMoved(pattern, move))
        notices.push(
          `.gitleaks.toml: '''${pattern}''' matches moved files; add their new paths beside it`,
        );
      return token;
    },
  );
  return { notices, text: next };
};

/**
 * Whether an allow-list pattern matches a moved file. A pattern JavaScript
 * cannot read matches nothing here.
 * @param {string} pattern @param {Move} move
 */
const matchesMoved = (pattern, move) => {
  /** @type {RegExp | undefined} */
  let matcher;
  try {
    matcher = new RegExp(pattern, "u");
  } catch {
    matcher = undefined;
  }
  return (
    matcher !== undefined &&
    [...move.map.keys()].some((file) => matcher.test(file))
  );
};
