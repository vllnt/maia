import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve } from "node:path";

import { parse } from "yaml";

import { listSourcePaths } from "../eslint/source-organization/index.mjs";

import {
  computedImportProblems,
  exportEntry,
  isGraphSource,
  matchesAlias,
  packageParts,
  readPaths,
  readSpecifiers,
} from "./dependency-graph.mjs";

/**
 * Package ownership: every package that production source imports is a
 * declared dependency of its workspace, every workspace subpath exists in the
 * target exports, and workspaces import each other along the delivery order.
 * Type imports count like value imports, because published declarations leak
 * them. A relative import never leaves its workspace, and a tsconfig alias is
 * a package-shaped name that tsc emits unchanged, so no workspace may use one.
 * @typedef {Readonly<{ dependencies?: Record<string, string>; devDependencies?: Record<string, string>; exports?: unknown; name?: string; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> }>} Manifest
 * @typedef {Readonly<{ manifest: Manifest; paths: Readonly<Record<string, ReadonlyArray<string>>>; pathsBase: string }>} Member
 * @typedef {ReadonlyMap<string, Member>} Members directory -> member
 */

/** @type {ReadonlyArray<readonly [string, string, string]>} */
export const bundledDevelopmentDependencies = [
  [
    "services/node",
    "@maiaos/sdk",
    "esbuild bundles it into dist/bin/maia-node-main.mjs",
  ],
];

/** The workspaces each layer may import, in delivery order: protocol, sdk, then the rest. */
export const layerRules = new Map([
  ["packages/protocol", /** @type {Array<string>} */ ([])],
  ["packages/sdk", ["packages/protocol"]],
]);

const hostLayers = /^(?:apps|services)\//u;

/** @param {Manifest} manifest @param {string} name */
const declares = (manifest, name) =>
  [
    manifest.dependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ].some((section) => section !== undefined && Object.hasOwn(section, name));

/** @param {string} directory @param {string} name */
const isBundled = (directory, name) =>
  bundledDevelopmentDependencies.some(
    ([bundledDirectory, bundledName]) =>
      bundledDirectory === directory && bundledName === name,
  );

/** Whether the delivery order forbids the import. @param {string} from @param {string} to */
const forbidden = (from, to) => {
  if (from.startsWith("packages/") && hostLayers.test(to)) return true;
  const allowed = layerRules.get(from);
  return allowed !== undefined && !allowed.includes(to);
};

/** The workspace directory that holds a repository path. @param {Members} members @param {string} path */
const workspaceOf = (members, path) =>
  [...members.keys()].find((directory) => path.startsWith(`${directory}/`));

/**
 * @param {Members} members
 * @param {Readonly<{ directory: string; name: string; subpath: string }>} request
 */
const inspectPackage = (members, { directory, name, subpath }) => {
  const own = members.get(directory);
  const target = [...members].find(
    ([, { manifest }]) => manifest.name === name,
  );
  if (own === undefined) return [];
  return [
    ...(declares(own.manifest, name) || isBundled(directory, name)
      ? []
      : [`imports "${name}", which package.json does not declare`]),
    ...(target === undefined ||
    exportEntry(target[1].manifest.exports, subpath) !== ""
      ? []
      : [
          `imports "${name}${subpath.slice(1)}", which ${name} does not export`,
        ]),
    ...(target !== undefined && forbidden(directory, target[0])
      ? [`imports ${target[0]}, which ${directory} may not depend on`]
      : []),
  ];
};

/**
 * The problems of an import that leaves the workspace by path, or by alias.
 * @param {Members} members @param {string} path @param {string} specifier
 */
const inspectReach = (members, path, specifier) => {
  const directory = workspaceOf(members, path) ?? "";
  if (specifier.startsWith("."))
    return workspaceOf(members, posix.join(posix.dirname(path), specifier)) ===
      directory
      ? []
      : [
          "imports another workspace by relative path; import it by package name",
        ];
  const aliased = Object.keys(members.get(directory)?.paths ?? {}).some(
    (pattern) => matchesAlias(pattern, specifier),
  );
  return aliased
    ? [
        "imports a tsconfig alias, which tsc emits unchanged; import a real package or relative path",
      ]
    : [];
};

/** Whether a specifier needs no package check: builtin, self, alias or relative. @param {Members} members @param {string} directory @param {string} specifier */
const isLocal = (members, directory, specifier) => {
  const name = packageParts(specifier)?.[1] ?? "";
  return (
    name === "" ||
    name === members.get(directory)?.manifest.name ||
    specifier.startsWith("node:") ||
    builtinModules.includes(name) ||
    Object.keys(members.get(directory)?.paths ?? {}).some((pattern) =>
      matchesAlias(pattern, specifier),
    )
  );
};

/**
 * @param {Readonly<{ members: Members; path: string; used: Set<string> }>} context used: the packages source imports, by workspace
 * @param {import("./dependency-graph.mjs").Load} load
 */
const inspectLoad = ({ members, path, used }, { line, specifier }) => {
  if (specifier === "") return computedImportProblems(path, line);
  const directory = workspaceOf(members, path) ?? "";
  const parts = packageParts(specifier);
  const name = parts?.[1] ?? "";
  used.add(`${directory} ${name}`);
  return [
    ...inspectReach(members, path, specifier),
    ...(isLocal(members, directory, specifier)
      ? []
      : inspectPackage(members, {
          directory,
          name,
          subpath: `.${parts?.[2] ?? ""}`,
        })),
  ].map((problem) => `${path}: ${problem}.`);
};

/**
 * Findings for the production source of each workspace.
 * @param {ReadonlyMap<string, string>} files path -> text
 * @param {Members} members
 * @returns {Array<string>}
 */
export const inspectOwnership = (files, members) => {
  /** @type {Set<string>} */
  const used = new Set();
  const findings = [...files]
    .filter(([path]) => isGraphSource(path))
    .flatMap(([path, text]) =>
      readSpecifiers(path, text).flatMap((load) =>
        inspectLoad({ members, path, used }, load),
      ),
    );
  return [...findings, ...staleBundles(used, members)];
};

/** A bundled entry must be a devDependency that source imports. @param {ReadonlySet<string>} used @param {Members} members */
const staleBundles = (used, members) =>
  bundledDevelopmentDependencies
    .filter(
      ([directory, name]) =>
        !used.has(`${directory} ${name}`) ||
        members.get(directory)?.manifest.devDependencies?.[name] === undefined,
    )
    .map(
      ([directory, name]) =>
        `${directory}/package.json: the bundled entry for ${name} is stale; it must be a devDependency that production source imports.`,
    );

/**
 * A workspace pattern is an exact directory, `dir/*`, or `!dir` to leave one
 * directory out; anything else is an error.
 * @param {string} pattern
 */
const checkWorkspacePattern = (pattern) => {
  if (!/^(?:![^!*{}?[\]]+|[^!*{}?[\]]+(?:\/\*)?)$/u.test(pattern))
    throw new Error(`Unsupported workspace pattern "${pattern}".`);
};

/** @param {string} root @param {string} pattern @returns {ReadonlyArray<string>} */
const expandPattern = (root, pattern) =>
  pattern.endsWith("/*")
    ? readdirSync(resolve(root, pattern.slice(0, -2)), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${pattern.slice(0, -2)}/${entry.name}`)
    : [pattern];

/**
 * The package directories pnpm-workspace.yaml names, each with a package.json:
 * the workspace's members, and the directories a `!dir` pattern leaves out.
 * @param {string} root
 */
const readWorkspace = (root) => {
  /** @type {{ packages?: Array<string> }} */
  const config = parse(
    readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8"),
  );
  const patterns = config.packages ?? [];
  patterns.forEach(checkWorkspacePattern);
  /** @param {string} directory */
  const isPackage = (directory) =>
    existsSync(resolve(root, directory, "package.json"));
  const excluded = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  const members = patterns
    .filter((pattern) => !pattern.startsWith("!"))
    .flatMap((pattern) => expandPattern(root, pattern))
    .filter(
      (directory) => !excluded.includes(directory) && isPackage(directory),
    );
  return { excluded: excluded.filter(isPackage), members };
};

/** The workspace directories pnpm-workspace.yaml lists, each with a package.json. @param {string} root */
export const workspaceDirectories = (root) =>
  [...readWorkspace(root).members].sort();

/**
 * Every package directory whose source the ownership rules hold: the
 * workspace's members, and each directory the workspace leaves out, which is
 * its own install root with its own manifest.
 * @param {string} root
 */
const packageDirectories = (root) => {
  const { excluded, members } = readWorkspace(root);
  return [...members, ...excluded].sort();
};

/** @param {string} root @returns {Members} */
const readMembers = (root) =>
  new Map(
    packageDirectories(root).map((directory) => [
      directory,
      {
        manifest: /** @type {Manifest} */ (
          JSON.parse(
            readFileSync(resolve(root, directory, "package.json"), "utf8"),
          )
        ),
        ...readPaths(root, directory),
      },
    ]),
  );

/** The package ownership ledger, in the shape the other ledgers report. @param {{ root: string }} input */
export const checkPackageOwnership = ({ root }) => {
  const files = new Map(
    listSourcePaths(root).map((path) => [
      path,
      readFileSync(resolve(root, path), "utf8"),
    ]),
  );
  return {
    findings: inspectOwnership(files, readMembers(root)),
    summary: ["Package ownership: declared imports, exports and layers hold."],
  };
};
