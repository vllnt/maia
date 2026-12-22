import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { relative, resolve } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { listSourcePaths } from "../eslint/source-organization/index.mjs";

/**
 * The dependency graph ratchet: the import cycles of production source under
 * each workspace `src/`, recorded as an exact baseline that can shrink and
 * never grow. Every import resolves to a source file (relative paths with the
 * TypeScript resolver, workspace packages through their `exports`), and one
 * that does not resolve fails the check. An edge is `static` (a value import
 * or re-export), `lazy` (`import()`) or `type` (a type import, gone after the
 * build). A cycle is a strongly connected component of the file graph, taken
 * over static edges, over static and lazy edges (`withLazy`), and over all
 * edges (`withTypes`). The baseline holds each cycle's members and the exact
 * edges between them, by kind. New edges that close no cycle are free; package
 * dependency rules belong to the package ownership check.
 *
 * Until the baseline's `pureSplitsJoinCyclesUntil` date (UTC, inclusive), a
 * file split out of a recorded member may join that member's cycle: a file
 * under `<folder>/<stem>/` of a recorded `<folder>/<stem>.<ext>`, in no
 * recorded cycle, that the original (still in the cycle) reaches through
 * files of that subfolder alone, and no other original reaches, is part of
 * that member. The comparison and `--prune` fold each part's outgoing edges
 * into its original, so the cycle may gain no member or edge besides the
 * parts, and `--prune` records each part in `splitParts`. After the date, or
 * under a missing, malformed or impossible one, recorded parts still fold and
 * a warning counts them; any other part is a new member.
 * @typedef {"static" | "withLazy" | "withTypes"} Level
 * @typedef {"lazy" | "static" | "type"} Kind
 * @typedef {Readonly<{ kind: Kind; line?: number; specifier: string }>} Load A module specifier; an empty one with a line marks a dynamic import with a non-literal target.
 * @typedef {Readonly<{ kind: Kind; to: string }>} FileEdge
 * @typedef {Readonly<Record<string, ReadonlyArray<string>>>} Component A member file -> its sorted `<kind> <target>` edges inside the cycle.
 * @typedef {Readonly<{ cycles: Readonly<Record<Level, ReadonlyArray<Component>>>; pureSplitsJoinCyclesUntil?: string; splitParts?: Readonly<Record<string, string>> }>} Graph
 * @typedef {Readonly<{ directory: string; exports: unknown; paths?: Readonly<Record<string, Array<string>>>; pathsBase?: string }>} Workspace
 * @typedef {Readonly<{ isExternal: (importer: string, name: string) => boolean; workspaces: ReadonlyMap<string, Workspace> }>} Environment
 * @typedef {Readonly<{ diagnostics: ReadonlyArray<string>; graph: Graph }>} Scan
 */

export const baselinePath = "scripts/quality/dependency-graph-baseline.json";
export const levels = /** @type {const} */ ([
  "static",
  "withLazy",
  "withTypes",
]);
/** @type {Readonly<Record<Level, ReadonlyArray<Kind>>>} */
const levelKinds = {
  static: ["static"],
  withLazy: ["static", "lazy"],
  withTypes: ["static", "lazy", "type"],
};
const virtualRoot = "/repo/";
const compilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};
/** The source extensions TypeScript maps an emitted extension to, never across families. */
const sourceExtensions = new Map([
  [".cjs", [".cts"]],
  [".d.cts", [".cts"]],
  [".d.mts", [".mts"]],
  [".d.ts", [".ts", ".tsx"]],
  [".js", [".ts", ".tsx"]],
  [".jsx", [".tsx"]],
  [".mjs", [".mts"]],
]);

/** Dynamic imports with a computed target that a reviewer accepted: path, line, reason. */
/** @type {ReadonlyArray<readonly [string, number, string]>} */
export const computedImportAllowances = [];

/** The diagnostic for a computed dynamic import, none when allowed. @param {string} path @param {number | undefined} line @returns {Array<string>} */
export const computedImportProblems = (path, line) =>
  computedImportAllowances.some(
    ([allowedPath, allowedLine]) =>
      allowedPath === path && allowedLine === line,
  )
    ? []
    : [
        `${path}:${String(line)}: a dynamic import has a computed target the graph cannot follow; import a literal or list the line in computedImportAllowances with a reason.`,
      ];

const sourcePattern =
  /^(?:(?:apps|packages|services)\/[^/]+\/src|extensions\/[^/]+\/[^/]+)\/.+\.[cm]?[jt]sx?$/u;
const excludedPattern = /\.(?:spec|test)\.|\/testing\/|\.d\.ts$/u;

/** @param {string} path */
export const isGraphSource = (path) =>
  sourcePattern.test(path) && !excludedPattern.test(path);

/**
 * Whether every brace entry is a type, so the build drops the import.
 * @param {ts.NamedImportBindings | ts.NamedExportBindings | undefined} bindings
 * @param {boolean} hasDefault
 */
const namesOnlyTypes = (bindings, hasDefault) =>
  !hasDefault &&
  bindings !== undefined &&
  (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
  bindings.elements.length > 0 &&
  bindings.elements.every((element) => element.isTypeOnly);

/** @param {ts.ImportDeclaration} node @returns {Kind} */
const importKind = ({ importClause: clause }) =>
  clause !== undefined &&
  (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
    namesOnlyTypes(clause.namedBindings, clause.name !== undefined))
    ? "type"
    : "static";

/** @param {ts.ExportDeclaration} node @returns {Kind} */
const exportKind = (node) =>
  node.isTypeOnly || namesOnlyTypes(node.exportClause, false)
    ? "type"
    : "static";

/** @param {ts.CallExpression} node @returns {Load} */
const dynamicLoad = (node) => {
  const [argument] = node.arguments;
  if (argument !== undefined && ts.isStringLiteralLike(argument))
    return { kind: "lazy", specifier: argument.text };
  const { line } = ts.getLineAndCharacterOfPosition(
    node.getSourceFile(),
    node.getStart(),
  );
  return { kind: "lazy", line: line + 1, specifier: "" };
};

/**
 * The module specifier a node loads, with its kind.
 * @param {ts.Node} node
 * @returns {Array<Load>}
 */
const loadOf = (node) => {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier))
    return [{ kind: importKind(node), specifier: node.moduleSpecifier.text }];
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier)
  )
    return [{ kind: exportKind(node), specifier: node.moduleSpecifier.text }];
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  )
    return [dynamicLoad(node)];
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal)
  )
    return [{ kind: "type", specifier: node.argument.literal.text }];
  return [];
};

/**
 * The specifiers of each file read so far, with the text they came from. The
 * dependency graph, package ownership and reachable files each read every
 * source file; parsing is most of that cost, and the list is small.
 * @type {Map<string, Readonly<{ loads: ReadonlyArray<Load>; text: string }>>}
 */
const specifiersRead = new Map();

/**
 * Every module specifier of a source file with its edge kind, parsed once per
 * path and text.
 * @param {string} path @param {string} text
 * @returns {ReadonlyArray<Load>}
 */
export const readSpecifiers = (path, text) => {
  const known = specifiersRead.get(path);
  if (known?.text === text) return known.loads;
  const loads = parseSpecifiers(path, text);
  specifiersRead.set(path, { loads, text });
  return loads;
};

/** @param {string} path @param {string} text @returns {Array<Load>} */
const parseSpecifiers = (path, text) => {
  /** @type {Array<Load>} */
  const found = [];
  /** @param {ts.Node} node */
  const walk = (node) => {
    found.push(...loadOf(node));
    ts.forEachChild(node, walk);
  };
  walk(
    ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
      path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    ),
  );
  return found;
};

/**
 * Tarjan's strongly connected components with more than one file or a self
 * edge, each sorted, in sorted order.
 * @param {ReadonlyMap<string, ReadonlyArray<string>>} graph
 * @returns {Array<Array<string>>}
 */
export const cyclicComponents = (graph) => {
  /** @type {Map<string, number>} */
  const order = new Map();
  /** @type {Map<string, number>} */
  const low = new Map();
  /** @type {Array<string>} */
  const stack = [];
  /** @type {Array<Array<string>>} */
  const found = [];
  /** @param {string} node */
  const lowOf = (node) => low.get(node) ?? 0;
  /** @param {string} node */
  const close = (node) => {
    const members = stack.splice(stack.lastIndexOf(node)).sort(compare);
    if (members.length > 1 || (graph.get(node) ?? []).includes(node))
      found.push(members);
  };
  /** @param {string} node */
  const visit = (node) => {
    order.set(node, order.size);
    low.set(node, order.size - 1);
    stack.push(node);
    (graph.get(node) ?? [])
      .filter((target) => graph.has(target))
      .forEach((target) => {
        if (!order.has(target)) visit(target);
        if (stack.includes(target))
          low.set(node, Math.min(lowOf(node), lowOf(target)));
      });
    if (lowOf(node) === order.get(node)) close(node);
  };
  [...graph.keys()].sort(compare).forEach((node) => {
    if (!order.has(node)) visit(node);
  });
  return found.sort((a, b) => compare(a[0] ?? "", b[0] ?? ""));
};

/** Locale-independent order. @param {string} left @param {string} right */
function compare(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** @param {unknown} value @returns {value is Readonly<Record<string, unknown>>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The target a package export condition names, or "" for none. @param {unknown} value @returns {string} */
const exportTarget = (value) => {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return "";
  const key = ["import", "default", "types"].find((name) => name in value);
  return key === undefined ? "" : exportTarget(value[key]);
};

/**
 * The target a package `exports` field gives a subpath, with Node's rules:
 * conditions alone name ".", a key that starts with "." is a subpath map, and
 * the longest `*` pattern that matches serves a subpath with no exact key.
 * "" when nothing serves it or the target is null.
 * @param {unknown} exports @param {string} subpath @returns {string}
 */
export const exportEntry = (exports, subpath) => {
  if (typeof exports === "string") return subpath === "." ? exports : "";
  if (!isRecord(exports)) return "";
  const keys = Object.keys(exports);
  if (!keys.some((key) => key.startsWith("."))) {
    return subpath === "." ? exportTarget(exports) : "";
  }
  if (Object.hasOwn(exports, subpath)) return exportTarget(exports[subpath]);
  const [pattern] = keys
    .filter((key) => key.includes("*") && matchesAlias(key, subpath))
    .sort((left, right) => right.indexOf("*") - left.indexOf("*"));
  if (pattern === undefined) return "";
  const [head = "", tail = ""] = pattern.split("*");
  const captured = subpath.slice(head.length, subpath.length - tail.length);
  return exportTarget(exports[pattern]).replaceAll("*", captured);
};

/**
 * The source file a workspace package export names: `./dist/x.js` is
 * `<directory>/src/x.ts` or `.tsx`; "" when the export names no source file.
 * @param {Workspace} workspace @param {string} subpath @param {ReadonlySet<string>} files
 */
const packageSource = ({ directory, exports }, subpath, files) => {
  const target = exportEntry(exports, subpath);
  const [extension, candidates] =
    [...sourceExtensions].find(([suffix]) => target.endsWith(suffix)) ?? [];
  if (!target.startsWith("./dist/") || extension === undefined) return "";
  const stem = `${directory}/src/${target.slice("./dist/".length, -extension.length)}`;
  return (
    (candidates ?? []).map((suffix) => stem + suffix).find(files.has, files) ??
    ""
  );
};

/** @typedef {Readonly<{ files: ReadonlySet<string>; host: ts.ModuleResolutionHost; isExternal: Environment["isExternal"]; sources: ReadonlySet<string>; workspaces: ReadonlyMap<string, Workspace> }>} Scope */

/** @param {ReadonlySet<string>} files @returns {ts.ModuleResolutionHost} */
const makeHost = (files) => {
  const directories = new Set(
    [...files].flatMap((file) =>
      file
        .split("/")
        .slice(0, -1)
        .map(
          (_, at, parts) => `${virtualRoot}${parts.slice(0, at + 1).join("/")}`,
        ),
    ),
  );
  return {
    directoryExists: (path) =>
      path === virtualRoot.slice(0, -1) || directories.has(path),
    fileExists: (path) =>
      path.startsWith(virtualRoot) && files.has(path.slice(virtualRoot.length)),
    readFile: () => "",
  };
};

/** @param {Scope} scope @param {string} path @param {Readonly<{ options?: ts.CompilerOptions; specifier: string }>} request */
const resolveRelative = ({ host }, path, { options, specifier }) => {
  const found = ts.resolveModuleName(
    specifier,
    `${virtualRoot}${path}`,
    options ?? compilerOptions,
    host,
  ).resolvedModule?.resolvedFileName;
  return found?.startsWith(virtualRoot) === true
    ? found.slice(virtualRoot.length)
    : "";
};

/** Whether a specifier names code, not an asset such as `.css` or `.json`. @param {string} specifier */
const namesCode = (specifier) =>
  /(?:^|\/)[^./]+$|\.(?:[cm]?[jt]sx?)$/u.test(specifier);

/** @param {string} pattern @param {string} specifier */
export const matchesAlias = (pattern, specifier) => {
  const [head = "", tail] = pattern.split("*");
  return tail === undefined
    ? specifier === pattern
    : specifier.startsWith(head) &&
        specifier.length >= head.length + tail.length &&
        specifier.endsWith(tail);
};

/** The package a bare specifier names. @param {string} specifier */
export const packageParts = (specifier) =>
  /^(@[^/]+\/[^/]+|[^/@.][^/]*)(\/.*)?$/u.exec(specifier);

/**
 * Whether an unresolved specifier names an asset, such as `.css`, beside the
 * importer or in a workspace package. An asset of any other package still
 * fails: that package is missing or not installed.
 * @param {Scope} scope @param {string} specifier
 */
const namesAsset = (scope, specifier) =>
  !namesCode(specifier) &&
  (specifier.startsWith(".") ||
    scope.workspaces.has(packageParts(specifier)?.[1] ?? ""));

/**
 * The source a bare specifier resolves to: through a workspace package's
 * `exports`, or through the importer's tsconfig `paths`. "" when it names
 * none, and undefined when an installed external or builtin module owns it.
 * @param {Scope} scope @param {string} path @param {string} specifier
 */
const resolveBare = (scope, path, specifier) => {
  const parts = packageParts(specifier);
  const owner = [...scope.workspaces.values()].find((candidate) =>
    path.startsWith(`${candidate.directory}/`),
  );
  const paths = owner?.paths ?? {};
  if (
    owner !== undefined &&
    Object.keys(paths).some((pattern) => matchesAlias(pattern, specifier))
  )
    return resolveRelative(scope, path, {
      options: {
        ...compilerOptions,
        baseUrl: `${virtualRoot}${owner.pathsBase ?? owner.directory}`,
        paths,
      },
      specifier,
    });
  const workspace = scope.workspaces.get(parts?.[1] ?? "");
  if (workspace !== undefined)
    return packageSource(workspace, `.${parts?.[2] ?? ""}`, scope.files);
  const name = parts?.[1] ?? specifier;
  return specifier.startsWith("node:") ||
    builtinModules.includes(name) ||
    scope.isExternal(path, name)
    ? undefined
    : "";
};

/**
 * The file edge a load adds, or a diagnostic when an internal import does not
 * resolve. An external module or an asset adds neither.
 * @param {Scope} scope @param {string} path
 * @param {Load} load
 * @returns {Readonly<{ diagnostic?: string; edge?: FileEdge }>}
 */
const resolveLoad = (scope, path, { kind, line, specifier }) => {
  if (specifier === "") {
    const [diagnostic] = computedImportProblems(path, line);
    return diagnostic === undefined ? {} : { diagnostic };
  }
  const relative = specifier.startsWith(".");
  const to = relative
    ? resolveRelative(scope, path, { specifier })
    : resolveBare(scope, path, specifier);
  if (to === undefined) return {};
  if (to === "")
    return namesAsset(scope, specifier)
      ? {}
      : {
          diagnostic: `${path}: the import "${specifier}" does not resolve to a source file, a workspace package or an installed module.`,
        };
  return scope.sources.has(to) ? { edge: { kind, to } } : {};
};

/** @param {ReadonlyMap<string, ReadonlyArray<FileEdge>>} edges @param {Level} level */
const project = (edges, level) =>
  new Map(
    [...edges].map(([path, out]) => [
      path,
      out
        .filter(({ kind }) => levelKinds[level].includes(kind))
        .map(({ to }) => to),
    ]),
  );

/** @param {ReadonlyMap<string, ReadonlyArray<FileEdge>>} edges @param {Level} level @param {ReadonlyArray<string>} members @returns {Component} */
const componentOf = (edges, level, members) =>
  Object.fromEntries(
    members.map((member) => [
      member,
      [
        ...new Set(
          (edges.get(member) ?? [])
            .filter(
              ({ kind, to }) =>
                levelKinds[level].includes(kind) && members.includes(to),
            )
            .map(({ kind, to }) => `${kind} ${to}`),
        ),
      ].sort(compare),
    ]),
  );

/** @param {ReadonlyMap<string, ReadonlyArray<FileEdge>>} edges @returns {Graph["cycles"]} */
const cyclesOf = (edges) => {
  const at = (/** @type {Level} */ level) =>
    cyclicComponents(project(edges, level)).map((members) =>
      componentOf(edges, level, members),
    );
  return {
    static: at("static"),
    withLazy: at("withLazy"),
    withTypes: at("withTypes"),
  };
};

/**
 * The cycles of a set of source files, and the imports that did not resolve.
 * @param {ReadonlyArray<string>} paths every file under a workspace `src/`
 * @param {(path: string) => string} read a file's text
 * @param {Environment} environment workspaces by package name, and the installed-module check
 * @returns {Scan}
 */
export const buildGraph = (paths, read, environment) => {
  const files = new Set(paths);
  const sources = new Set(paths.filter(isGraphSource));
  const scope = { ...environment, files, host: makeHost(files), sources };
  const resolved = [...sources].sort(compare).map((path) => ({
    loads: readSpecifiers(path, read(path)).map((load) =>
      resolveLoad(scope, path, load),
    ),
    path,
  }));
  const edges = new Map(
    resolved.map(({ loads, path }) => [
      path,
      loads.flatMap(({ edge }) => (edge === undefined ? [] : [edge])),
    ]),
  );
  return {
    diagnostics: resolved.flatMap(({ loads }) =>
      loads.flatMap(({ diagnostic }) =>
        diagnostic === undefined ? [] : [diagnostic],
      ),
    ),
    graph: { cycles: cyclesOf(edges) },
  };
};

/**
 * One key per file pair: an import that becomes a type import of the same
 * file adds no dependency, so its kind never makes an edge new.
 * @param {Component} component @returns {Array<string>}
 */
const edgeKeys = (component) =>
  Object.entries(component).flatMap(([from, out]) =>
    out.map((edge) => `${from} ${edge.slice(edge.indexOf(" ") + 1)}`),
  );

/** @param {Component} wide @param {Component} narrow Whether `wide` holds every member and edge of `narrow`. */
const covers = (wide, narrow) => {
  const known = new Set(edgeKeys(wide));
  return (
    Object.keys(narrow).every((member) => member in wide) &&
    edgeKeys(narrow).every((edge) => known.has(edge))
  );
};

/** @param {Component} left @param {Component} right */
const sameComponent = (left, right) =>
  covers(left, right) && covers(right, left);

const hint = `Remove the dependency that closes the cycle; after a shrink run "node scripts/quality/dependency-graph.mjs --prune" and commit ${baselinePath}.`;

/** @param {string} edge a `<kind> <target>` entry */
const targetOf = (edge) => edge.slice(edge.indexOf(" ") + 1);

/** `<folder>/<stem>/`, the subfolder a member's split parts live in. @param {string} path */
const partsFolder = (path) => `${path.replace(/\.[^./]+$/u, "")}/`;

/**
 * Whether a split part may fold into `original`.
 * @typedef {(part: string, original: string) => boolean} Accepts
 * @typedef {Readonly<{ accepts: Accepts; recorded: ReadonlySet<string> }>} SplitRules `recorded` holds every member of every recorded cycle, at any level: none of them is ever a part.
 */

/**
 * The members of `now` an original reaches inside its own `partsFolder`,
 * through no recorded member: the candidates for its parts.
 * @param {Component} now @param {ReadonlySet<string>} recorded
 * @param {string} original @returns {Set<string>}
 */
const reachedParts = (now, recorded, original) => {
  const folder = partsFolder(original);
  /** @param {Set<string>} seen @param {string} at @returns {Set<string>} */
  const visit = (seen, at) =>
    (now[at] ?? [])
      .map(targetOf)
      .filter(
        (to) => to.startsWith(folder) && !recorded.has(to) && !seen.has(to),
      )
      .reduce((found, to) => visit(found.add(to), to), seen);
  return visit(new Set(), original);
};

/**
 * Each member of `now` that is a split part of one member of `was` and no
 * other, mapped to that member, when `accepts` lets it fold.
 * @param {Component} now @param {Component} was @param {SplitRules} rules
 * @returns {ReadonlyMap<string, string>}
 */
const splitOrigins = (now, was, { accepts, recorded }) => {
  const claims = Object.keys(was)
    .filter((original) => original in now)
    .flatMap((original) =>
      [...reachedParts(now, recorded, original)].map(
        (part) => /** @type {const} */ ([part, original]),
      ),
    );
  const claimed = (/** @type {string} */ part) =>
    claims.filter(([candidate]) => candidate === part).length;
  return new Map(
    claims.filter(
      ([part, original]) => claimed(part) === 1 && accepts(part, original),
    ),
  );
};

/**
 * The `<kind> <target>` edges of one folded member. A member that absorbed
 * parts keeps, for each target, the kinds `was` records for it when any of
 * them remain, so a part's weaker import adds no entry.
 * @param {ReadonlyArray<string>} edges @param {ReadonlyArray<string>} known `was`'s edges of the member
 * @returns {Array<string>}
 */
const keptKinds = (edges, known) => {
  const kept = edges.filter(
    (edge) =>
      known.includes(edge) ||
      !known.some((recorded) => targetOf(recorded) === targetOf(edge)) ||
      !edges.some(
        (other) => targetOf(other) === targetOf(edge) && known.includes(other),
      ),
  );
  return [...new Set(kept)].sort(compare);
};

/**
 * `now` with each split part folded into its original: the part's edges
 * become the original's, and edges between an original and its own parts
 * disappear. Targets never fold: an edge into another original's part stays
 * an edge to that part.
 * @param {Component} now @param {ReadonlyMap<string, string>} origins
 * @param {Component} was @returns {Component}
 */
const foldSplits = (now, origins, was) => {
  const at = (/** @type {string} */ path) => origins.get(path) ?? path;
  const absorbing = new Set(origins.values());
  /** @type {Map<string, Array<string>>} */
  const folded = new Map();
  Object.entries(now).forEach(([from, out]) => {
    folded.set(at(from), [
      ...(folded.get(at(from)) ?? []),
      ...out.filter((edge) => {
        const to = targetOf(edge);
        return at(to) !== at(from) || to === from;
      }),
    ]);
  });
  return Object.fromEntries(
    [...folded]
      .sort(([left], [right]) => compare(left, right))
      .map(([member, edges]) => [
        member,
        absorbing.has(member)
          ? keptKinds(edges, was[member] ?? [])
          : [...new Set(edges)].sort(compare),
      ]),
  );
};

/** Whether a component is still a cycle: two members, or one that imports itself. @param {Component} component */
const isCycle = (component) => {
  const members = Object.entries(component);
  return (
    members.length > 1 ||
    members.some(([member, out]) => out.map(targetOf).includes(member))
  );
};

/**
 * Whether a text is a real calendar date written `YYYY-MM-DD`.
 * @param {unknown} text @returns {text is string}
 */
export const isCalendarDate = (text) => {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(text))
    return false;
  const [year = 0, month = 0, day = 0] = text.split("-").map(Number);
  return (
    new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === text
  );
};

/**
 * Whether the baseline lets new split parts join their cycle on `today`
 * (`YYYY-MM-DD`): its `pureSplitsJoinCyclesUntil` is a date on or after it.
 * @param {Graph} baseline @param {string} today
 */
export const allowsSplits = ({ pureSplitsJoinCyclesUntil: until }, today) =>
  isCalendarDate(until) && isCalendarDate(today) && today <= until;

/**
 * The rules for split parts on `today`: any part may fold while the
 * allowance holds, else the parts `splitParts` records with the same
 * original; no member of a recorded cycle is ever a part.
 * @param {Graph} baseline @param {string} today @returns {SplitRules}
 */
const splitRules = (baseline, today) => {
  const recorded = new Set(
    levels.flatMap((level) =>
      baseline.cycles[level].flatMap((was) => Object.keys(was)),
    ),
  );
  if (allowsSplits(baseline, today)) return { accepts: () => true, recorded };
  const parts = baseline.splitParts ?? {};
  return {
    accepts: (part, original) =>
      Object.hasOwn(parts, part) && parts[part] === original,
    recorded,
  };
};

/**
 * The recorded cycle that covers `now` once its parts fold, with the folded
 * view and the parts that folded; undefined when none covers it. A fold
 * that leaves no cycle is never covered.
 * @param {Component} now @param {ReadonlyArray<Component>} recorded
 * @param {SplitRules} rules
 */
const judge = (now, recorded, rules) =>
  recorded
    .map((was) => {
      const origins = splitOrigins(now, was, rules);
      return { folded: foldSplits(now, origins, was), origins, was };
    })
    .find(({ folded, was }) => isCycle(folded) && covers(was, folded));

/**
 * Cycles that are new or larger, or that changed or no longer exist, against the
 * baseline.
 * @param {Level} level
 * @param {Readonly<{ baseline: Graph; current: Graph; rules: SplitRules }>} graphs
 */
const compareLevel = (level, { baseline, current, rules }) => [
  ...current.cycles[level]
    .filter((now) => judge(now, baseline.cycles[level], rules) === undefined)
    .map(
      (now) =>
        `New ${level} import cycle, or new edges inside one, of ${String(Object.keys(now).length)} file(s) starting at ${String(Object.keys(now)[0])}. ${hint}`,
    ),
  ...baseline.cycles[level]
    .filter(
      (was) =>
        !current.cycles[level].some((now) =>
          sameComponent(
            foldSplits(now, splitOrigins(now, was, rules), was),
            was,
          ),
        ),
    )
    .map(
      (was) =>
        `${baselinePath}: the ${level} cycle of ${String(Object.keys(was).length)} file(s) starting at ${String(Object.keys(was)[0])} changed or is gone; run --prune.`,
    ),
];

/**
 * Every split part that folded into a recorded cycle, at any level, mapped
 * to its original, in path order.
 * @param {Graph} current @param {Graph} baseline @param {SplitRules} rules
 * @returns {ReadonlyMap<string, string>}
 */
const joinedParts = (current, baseline, rules) =>
  new Map(
    levels
      .flatMap((level) =>
        current.cycles[level].flatMap((now) => [
          ...(judge(now, baseline.cycles[level], rules)?.origins ?? []),
        ]),
      )
      .sort(([left], [right]) => compare(left, right)),
  );

/**
 * Findings for `splitParts`: a part that joined but is not recorded, and a
 * recorded part that no longer joins.
 * @param {ReadonlyMap<string, string>} joined @param {Graph} baseline
 */
const recordFindings = (joined, { splitParts: recorded = {} }) => [
  ...[...joined]
    .filter(([part, original]) => recorded[part] !== original)
    .map(
      ([part, original]) =>
        `${baselinePath}: ${part} joined the cycle of ${original} as a split part and is not recorded in splitParts; run node scripts/quality/dependency-graph.mjs --prune.`,
    ),
  ...Object.entries(recorded)
    .filter(([part, original]) => joined.get(part) !== original)
    .map(
      ([part, original]) =>
        `${baselinePath}: the split part ${part} recorded in splitParts no longer joins the cycle of ${original}; run node scripts/quality/dependency-graph.mjs --prune.`,
    ),
];

/**
 * Findings for the current graph against the baseline on `today`
 * (`YYYY-MM-DD`, UTC); without a date, recorded parts alone may join.
 * @param {Graph} current @param {Graph} baseline @param {string} [today]
 * @returns {Array<string>}
 */
export const compareGraphs = (current, baseline, today = "") => {
  const rules = splitRules(baseline, today);
  return [
    ...levels.flatMap((level) =>
      compareLevel(level, { baseline, current, rules }),
    ),
    ...recordFindings(joinedParts(current, baseline, rules), baseline),
  ];
};

/**
 * The baseline `--prune` writes: each current cycle folds the parts that may
 * join into the recorded cycle that covers it, so a split adds no member
 * entry, and `splitParts` records those parts; the date stays.
 * @param {Graph} current @param {Graph} baseline @param {string} today
 * @returns {Graph}
 */
export const prunedGraph = (current, baseline, today) => {
  const rules = splitRules(baseline, today);
  const at = (/** @type {Level} */ level) =>
    current.cycles[level].map(
      (now) => judge(now, baseline.cycles[level], rules)?.folded ?? now,
    );
  const { pureSplitsJoinCyclesUntil: until } = baseline;
  const splitParts = Object.fromEntries(joinedParts(current, baseline, rules));
  const header =
    until === undefined
      ? { splitParts }
      : { pureSplitsJoinCyclesUntil: until, splitParts };
  return {
    ...header,
    cycles: {
      static: at("static"),
      withLazy: at("withLazy"),
      withTypes: at("withTypes"),
    },
  };
};

/** Today's UTC date, `YYYY-MM-DD`. */
const utcToday = () => new Date().toISOString().slice(0, 10);

/**
 * The tsconfig `paths` of a workspace, with the repository-relative directory
 * they resolve from. TypeScript follows the whole `extends` chain.
 * @param {string} root @param {string} directory
 * @returns {Readonly<{ paths: Readonly<Record<string, Array<string>>>; pathsBase: string }>}
 */
export const readPaths = (root, directory) => {
  const file = resolve(root, directory, "tsconfig.json");
  const raw = existsSync(file) ? ts.readConfigFile(file, ts.sys.readFile) : {};
  const { options } = ts.parseJsonConfigFileContent(
    { ...raw.config, files: [], include: undefined },
    ts.sys,
    resolve(root, directory),
    undefined,
    file,
  );
  /** @type {unknown} */
  const baseUrl = Reflect.get(options, "baseUrl");
  const base = typeof baseUrl === "string" ? baseUrl : options.pathsBasePath;
  return {
    paths: options.paths ?? {},
    pathsBase: relative(
      root,
      typeof base === "string" ? base : resolve(root, directory),
    ),
  };
};

/**
 * Whether a package directory with its own lockfile, an install root outside
 * the workspace, declares the module in its manifest. CI installs such a root
 * in a step of its own, so its modules may be absent when this check runs.
 * @param {string} root @param {string} directory @param {string} name
 */
const declaredByOwnInstallRoot = (root, directory, name) => {
  if (!existsSync(resolve(root, directory, "pnpm-lock.yaml"))) return false;
  /** @type {Partial<Record<string, Record<string, string>>>} */
  const manifest = JSON.parse(
    readFileSync(resolve(root, directory, "package.json"), "utf8"),
  );
  return [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ].some((section) => Object.hasOwn(manifest[section] ?? {}, name));
};

/**
 * The folder of the package a source path belongs to: `extensions` for an
 * extension's file, else its workspace folder (`packages/sdk`).
 * @param {string} path @returns {string}
 */
export const packageDirectory = (path) =>
  path.startsWith("extensions/")
    ? "extensions"
    : path.split("/").slice(0, 2).join("/");

/**
 * Whether an installed module of that name serves the importer's package, or
 * the package's own install root declares it.
 * @param {string} root @returns {Environment["isExternal"]}
 */
export const installedIn = (root) => (importer, name) => {
  const directory = packageDirectory(importer);
  return (
    [directory, "."].some((candidate) =>
      existsSync(resolve(root, candidate, "node_modules", name)),
    ) || declaredByOwnInstallRoot(root, directory, name)
  );
};

/** @param {string} root @returns {ReadonlyMap<string, Workspace>} */
const readWorkspaces = (root) => {
  const directories = [
    ...new Set(listSourcePaths(root).map((path) => packageDirectory(path))),
  ].filter((directory) => existsSync(resolve(root, directory, "package.json")));
  return new Map(
    directories.flatMap((directory) => {
      /** @type {{ exports?: unknown; name?: unknown }} */
      const manifest = JSON.parse(
        readFileSync(resolve(root, directory, "package.json"), "utf8"),
      );
      return typeof manifest.name === "string"
        ? [
            /** @type {[string, Workspace]} */ ([
              manifest.name,
              {
                directory,
                exports: manifest.exports,
                ...readPaths(root, directory),
              },
            ]),
          ]
        : [];
    }),
  );
};

/** @param {string} root @returns {Scan} */
export const scanGraph = (root) =>
  buildGraph(
    listSourcePaths(root),
    (path) => readFileSync(resolve(root, path), "utf8"),
    { isExternal: installedIn(root), workspaces: readWorkspaces(root) },
  );

/** @param {string} root @returns {Graph} */
export const readGraphBaseline = (root) => {
  /** @type {Graph} */
  const baseline = JSON.parse(
    readFileSync(resolve(root, baselinePath), "utf8"),
  );
  return baseline;
};

/** @param {Graph} graph @param {string} today */
const describe = (graph, today) =>
  `${levels
    .map(
      (level) =>
        `${level} ${String(graph.cycles[level].length)} cycle(s) over ${String(graph.cycles[level].reduce((total, c) => total + Object.keys(c).length, 0))} file(s)`,
    )
    .join(", ")}${
    allowsSplits(graph, today)
      ? `; pure splits may join a recorded cycle until ${String(graph.pureSplitsJoinCyclesUntil)} (${String(Object.keys(graph.splitParts ?? {}).length)} part(s) recorded)`
      : ""
  }`;

/**
 * A CI warning, once the allowance has ended, that counts the parts that
 * joined a cycle before it; none while it holds or when no part joined.
 * @param {Graph} baseline @param {string} today @returns {Array<string>}
 */
const splitWarnings = (baseline, today) => {
  const count = Object.keys(baseline.splitParts ?? {}).length;
  return allowsSplits(baseline, today) || count === 0
    ? []
    : [
        `::warning::Dependency graph: ${String(count)} split part(s) joined a recorded cycle before ${baseline.pureSplitsJoinCyclesUntil ?? "the allowance ended"}; give each such cycle its own fix (splitParts in ${baselinePath}).`,
      ];
};

/**
 * The graph ledger of a scan against the baseline on `today`: findings fail
 * the check, summary lines (a warning among them) do not.
 * @param {Scan} scan @param {Graph} baseline @param {string} today
 */
export const graphLedger = ({ diagnostics, graph }, baseline, today) => ({
  findings: [...diagnostics, ...compareGraphs(graph, baseline, today)],
  summary: [
    `Dependency graph baseline: ${describe(baseline, today)}.`,
    ...splitWarnings(baseline, today),
  ],
});

/**
 * The graph ledger, in the shape the other ledgers report.
 * @param {Readonly<{ root: string; today?: string }>} options
 */
export const checkDependencyGraph = ({ root, today = utcToday() }) =>
  graphLedger(scanGraph(root), readGraphBaseline(root), today);

/** Rewrites the baseline from the tree when nothing is new. @param {string} root */
export const pruneDependencyGraph = (root) => {
  const today = utcToday();
  const baseline = readGraphBaseline(root);
  const { diagnostics, graph } = scanGraph(root);
  const added = [
    ...diagnostics,
    ...compareGraphs(graph, baseline, today).filter((finding) =>
      finding.startsWith("New "),
    ),
  ];
  if (added.length > 0)
    throw new Error(`Refusing to prune:\n${added.join("\n")}`);
  writeFileSync(
    resolve(root, baselinePath),
    `${JSON.stringify({ schemaVersion: 2, ...prunedGraph(graph, baseline, today) }, undefined, 2)}\n`,
  );
};

const run = () => {
  const [flag, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (flag !== undefined && flag !== "--prune"))
    throw new Error("Usage: dependency-graph.mjs [--prune]");
  if (flag === "--prune") {
    pruneDependencyGraph(repositoryRoot);
    return;
  }
  const { findings, summary } = checkDependencyGraph({ root: repositoryRoot });
  summary.forEach((line) => {
    console.info(line);
  });
  findings.forEach((line) => {
    console.error(line);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
