import { readdirSync, statSync } from "node:fs";
import { posix } from "node:path";

const fileNamePattern =
  /^(?<stem>.+?)(?<platform>\.(?:android|ios|native|web))?(?<test>\.(?:integration\.)?(?:spec|test))?(?<declaration>\.d)?\.[cm]?[jt]sx?$/u;
const clientRouteEntryPattern =
  /^app\/(?:[^/]+\/)*(?:index|_layout|\+not-found)\.tsx$/u;
const routeWorkspaces = new Set(["apps/client"]);

/**
 * @typedef {Readonly<{
 *   declaration: boolean;
 *   platform?: string;
 *   stem: string;
 *   test: boolean;
 * }>} FileName
 */

/**
 * @typedef {Readonly<{
 *   basename: string;
 *   directories: ReadonlyArray<string>;
 *   directory: string;
 *   file: string;
 *   filename: string;
 *   name: FileName;
 *   root: string;
 *   sourceRoot: string;
 *   workspace: string;
 * }>} SourceFile
 */

/**
 * @typedef {Readonly<{ name: string; type: "directory" | "file" | "other" }>} DirectoryEntry
 * @typedef {"directory" | "file" | undefined} PathType
 * @typedef {Readonly<{
 *   readDirectory: (path: string) => ReadonlyArray<DirectoryEntry>;
 *   stat: (path: string) => PathType;
 * }>} FileSystem
 */

/** @param {string} basename @returns {FileName | undefined} */
export const parseFileName = (basename) => {
  const groups = fileNamePattern.exec(basename)?.groups;
  if (groups?.stem === undefined) return;
  return {
    declaration: groups.declaration !== undefined,
    ...(groups.platform === undefined
      ? {}
      : { platform: groups.platform.slice(1) }),
    stem: groups.stem,
    test: groups.test !== undefined,
  };
};

/** React hook files use `use-<subject>`; naming rules read the subject. @param {string} stem */
export const subjectOf = (stem) =>
  /^use-./u.test(stem) ? stem.slice("use-".length) : stem;

/**
 * Where a file sits among the source roots: a package's `src/` under
 * `apps`, `packages` or `services`, or an extension's own folder,
 * `extensions/<publisher>/<name>/`, in the `extensions` package.
 * @param {string} filename
 */
export const sourceLocation = (filename) => {
  const normalized = filename.replaceAll("\\", "/");
  const match =
    /(?:^|\/)(?:((?:apps|packages|services)\/[^/]+)\/src|(extensions\/[^/]+\/[^/]+))\/(.+)$/u.exec(
      normalized,
    );
  if (!match) return;
  const [, packageWorkspace, extension = "", file = ""] = match;
  return packageWorkspace === undefined
    ? { file, root: extension, workspace: "extensions" }
    : { file, root: `${packageWorkspace}/src`, workspace: packageWorkspace };
};

/** @param {string} filename @returns {SourceFile | undefined} */
export const describeSourceFile = (filename) => {
  const normalized = filename.replaceAll("\\", "/");
  const location = sourceLocation(normalized);
  const basename = posix.basename(normalized);
  const name = parseFileName(basename);
  if (!location || !name) return;
  return {
    basename,
    directories: location.file.split("/").slice(0, -1),
    directory: posix.dirname(normalized),
    file: location.file,
    filename: normalized,
    name,
    root: location.root,
    sourceRoot: normalized.slice(0, -location.file.length - 1),
    workspace: location.workspace,
  };
};

/** @param {SourceFile} source @param {number} [depth] */
export const scopeKey = (source, depth = source.directories.length) =>
  [source.root, ...source.directories.slice(0, depth)].join("/");

/** @param {SourceFile} source */
export const fileKey = (source) => `${source.root}/${source.file}`;

/**
 * A file in an extension's own folder: the lint policy's extension check
 * (scripts/quality/lint-policy/extension-files.mjs) owns its layout and test pairing,
 * since an extension's views are JSON its tests sit beside.
 * @param {SourceFile} source
 */
export const isExtensionSource = ({ workspace }) => workspace === "extensions";

/** @param {SourceFile} source */
export const isFrameworkEntry = ({ file, workspace }) =>
  workspace === "apps/client" && clientRouteEntryPattern.test(file);

/** Route segments are URL paths, not ordinary scope folders. @param {SourceFile} source @param {number} index */
export const isRouteSegment = (source, index) =>
  routeWorkspaces.has(source.workspace) &&
  source.directories[0] === "app" &&
  index > 0;

/** @param {SourceFile} source */
export const isTestSupport = (source) =>
  !source.name.test && source.directories.at(-1) === "testing";

/** @param {SourceFile} source */
export const isBootstrap = (source) =>
  !source.name.test &&
  source.directories.length === 1 &&
  source.directories[0] === "bin";

/** Production modules that count toward folder size and prefix clusters. @param {SourceFile} source */
export const isImplementation = (source) =>
  !source.name.test &&
  !source.name.declaration &&
  source.name.stem !== "index" &&
  !isFrameworkEntry(source) &&
  !isTestSupport(source);

/** @param {import("node:fs").Dirent | import("node:fs").Stats} entry @returns {DirectoryEntry["type"]} */
const entryType = (entry) => {
  if (entry.isFile()) return "file";
  return entry.isDirectory() ? "directory" : "other";
};

/** @type {FileSystem} */
export const diskFileSystem = {
  readDirectory: (path) =>
    readdirSync(path, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      type: entryType(entry),
    })),
  stat: (path) => {
    const metadata = statSync(path, { throwIfNoEntry: false });
    if (!metadata) return;
    const type = entryType(metadata);
    return type === "other" ? undefined : type;
  },
};

/** Memoizes one batch run; never reuse it across edits. @param {FileSystem} fileSystem @returns {FileSystem} */
export const cachedFileSystem = (fileSystem) => {
  /** @type {Map<string, ReadonlyArray<DirectoryEntry>>} */
  const directories = new Map();
  /** @type {Map<string, PathType>} */
  const paths = new Map();
  return {
    readDirectory: (path) => {
      const entries = directories.get(path) ?? fileSystem.readDirectory(path);
      directories.set(path, entries);
      return entries;
    },
    stat: (path) => {
      const type = paths.has(path) ? paths.get(path) : fileSystem.stat(path);
      paths.set(path, type);
      return type;
    },
  };
};

/** @param {SourceFile} source @param {FileSystem} fileSystem @returns {ReadonlyArray<SourceFile>} */
export const siblingSources = (source, fileSystem) =>
  fileSystem
    .readDirectory(source.directory)
    .filter((entry) => entry.type === "file")
    .map((entry) => describeSourceFile(`${source.directory}/${entry.name}`))
    .filter((sibling) => sibling !== undefined);

/** Distinct module stems; platform variants of one module count once. @param {ReadonlyArray<SourceFile>} siblings */
export const implementationStems = (siblings) =>
  new Set(siblings.filter(isImplementation).map(({ name }) => name.stem));
