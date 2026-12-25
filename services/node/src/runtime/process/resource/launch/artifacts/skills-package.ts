import { createHash } from "node:crypto";
import { basename, dirname, join, parse, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, FileSystem, Schema } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";

import {
  addPackage,
  dependencyRoot,
  type Found,
  storeFolder,
  type Trust,
  trustedFolder,
  type Walk,
} from "./skills-package-closure.js";
import {
  dependencyNames,
  fail,
  insideDirectory,
  type Manifest,
  manifestSchema,
  readManifest,
  refused,
} from "./skills-package-inspect.js";

/** The one `skills` release the Node runs (D-193); a reviewed change moves it. */
export const SKILLS_PACKAGE_VERSION = "1.7.0";

/**
 * The execution identity of the bundled CLI: the interpreter, the entry file
 * and every code file of the package and its dependency closure. The manager
 * checks it again before each start.
 */
export type ResolvedSkillsPackage = {
  readonly closureSha256: string;
  readonly entryPath: string;
  /** The code files of the closure, in path order. */
  readonly files: readonly string[];
  /** The Node module that resolved the package. */
  readonly fromUrl: string;
  readonly interpreterPath: string;
  /** The vouch policy's digest of the interpreter; a launch checks it again. */
  readonly interpreterSha256: string;
  readonly packageRoot: string;
  readonly version: string;
};

const NODE_PACKAGE = "@maiaos/node";

/** The nearest folder at or above `folder` that holds this Node's own package. */
const nodePackageRoot = (
  fs: FileSystem.FileSystem,
  folder: string,
): Effect.Effect<string, NodeRuntimeError> =>
  readManifest(fs, folder).pipe(
    Effect.flatMap((manifest) =>
      manifest.name === NODE_PACKAGE ? Effect.succeed(folder) : fail,
    ),
    Effect.catch(() => {
      const parent = dirname(folder);
      return parent === folder ? fail : nodePackageRoot(fs, parent);
    }),
  );

/** A checkout has no install folder: its workspace root bounds the lookup. */
const workspaceRoot = (
  fs: FileSystem.FileSystem,
  folder: string,
): Effect.Effect<string, NodeRuntimeError> =>
  fs.exists(join(folder, "pnpm-workspace.yaml")).pipe(
    Effect.flatMap((found) => {
      const parent = dirname(folder);
      if (found) return Effect.succeed(folder);
      return parent === folder ? fail : workspaceRoot(fs, parent);
    }),
    Effect.mapError(refused),
  );

/**
 * The store's `links` folder when the Node's own package sits in a pnpm 11
 * global virtual store, at `links/@maiaos/node/<version>/<hash>`.
 */
const storeLinks = (fs: FileSystem.FileSystem, own: string, prefix: string) =>
  readManifest(fs, own).pipe(
    Effect.map((manifest) => {
      const links = join(prefix, "..", "..", "..", "..");
      return basename(links) === "links" &&
        storeFolder(links, own, {
          name: NODE_PACKAGE,
          version: manifest.version,
        }) === prefix
        ? links
        : undefined;
    }),
  );

/**
 * The folder of the Node's own install: the part before the first
 * `node_modules` of its own package, or the workspace root of a checkout. The
 * Skills package must sit inside it, or in its own folder of the store that
 * holds the Node; a copy beside or above it never counts.
 */
const installPrefix = (fs: FileSystem.FileSystem, moduleFile: string) =>
  Effect.gen(function* () {
    const own = yield* nodePackageRoot(fs, dirname(moduleFile));
    const index = own.indexOf(`${sep}node_modules${sep}`);
    const prefix =
      index > 0 ? own.slice(0, index) : yield* workspaceRoot(fs, own);
    // The Node's own dependencies: the folder that holds its package (and
    // scope), or the `node_modules` of a checkout's package.
    const modules =
      index > 0 ? dirname(dirname(own)) : join(own, "node_modules");
    const links = index > 0 ? yield* storeLinks(fs, own, prefix) : undefined;
    const trust: Trust = links === undefined ? { prefix } : { links, prefix };
    return { modules, own, trust };
  });

const entryOf = (root: string, manifest: Manifest) => {
  const { bin } = manifest;
  const name =
    typeof bin === "string"
      ? bin
      : (bin as undefined | { skills?: unknown })?.skills;
  const entry = typeof name === "string" ? join(root, name) : "";
  return insideDirectory(root, entry) ? Effect.succeed(entry) : fail;
};

type InspectInput = {
  /** The Node's own module: its package decides where `skills` must sit. */
  readonly fromUrl: string;
  readonly interpreterPath?: string;
};

const closureOf = (walk: Walk, root: string, top: string) =>
  addPackage(walk, root, top).pipe(
    Effect.map((files) => ({ files, sha256: walk.closure.hash.digest("hex") })),
  );

const realLink = (fs: FileSystem.FileSystem, link: string) =>
  fs.realPath(link).pipe(Effect.map((root): Found => ({ link, root })));

/** Where the package sits: its folder, the trusted folders and its real entry file. */
const locate = (fs: FileSystem.FileSystem, input: InspectInput) =>
  Effect.gen(function* () {
    const { modules, own, trust } = yield* installPrefix(
      fs,
      yield* fs.realPath(fileURLToPath(input.fromUrl)),
    );
    // Two places count: the Node package's nested dependency folder, and the
    // folder beside it. A copy above the install never does.
    const found = yield* realLink(fs, join(own, "node_modules", "skills")).pipe(
      Effect.catch(() => realLink(fs, join(modules, "skills"))),
    );
    const { root } = found;
    const manifest = yield* readManifest(fs, root);
    if (
      manifest.name !== "skills" ||
      manifest.version !== SKILLS_PACKAGE_VERSION
    ) {
      return yield* fail;
    }
    const top = yield* trustedFolder({ fs, trust }, found, "skills");
    const entryPath = yield* fs.realPath(yield* entryOf(root, manifest));
    return { entryPath, root, top, trust };
  });

const newWalk = (fs: FileSystem.FileSystem, trust: Trust): Walk => ({
  closure: {
    entries: 0,
    hash: createHash("sha256"),
    seen: new Set(),
    total: 0,
  },
  fs,
  trust,
});

/** Everything the files decide; the interpreter's digest comes after. */
const inspectFiles = (input: InspectInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { entryPath, root, top, trust } = yield* locate(fs, input);
    const walk = newWalk(fs, trust);
    const { files, sha256 } = yield* closureOf(walk, root, top);
    // One at a time, the 254 files of the pinned closure took 0.4 to 0.7 s on a loaded host.
    const realFiles = yield* Effect.forEach(
      files,
      (file) => fs.realPath(file),
      {
        concurrency: 16,
      },
    );
    if (!realFiles.includes(entryPath)) return yield* fail;
    return {
      closureSha256: sha256,
      entryPath,
      files,
      fromUrl: input.fromUrl,
      interpreterPath: yield* fs.realPath(
        input.interpreterPath ?? process.execPath,
      ),
      packageRoot: root,
      version: SKILLS_PACKAGE_VERSION,
    };
  });

/** The package's files and interpreter path; the caller adds the interpreter's digest. */
export type SkillsPackageFiles = Omit<
  ResolvedSkillsPackage,
  "interpreterSha256"
>;

/** The manifest without the owner and mode check, for a fix command alone. */
const looseManifest = (fs: FileSystem.FileSystem, root: string) =>
  fs
    .readFileString(join(root, "package.json"))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(manifestSchema)));

const looseOwnPackage = (
  fs: FileSystem.FileSystem,
  folder: string,
): Effect.Effect<string, unknown> =>
  looseManifest(fs, folder).pipe(
    Effect.filterOrFail((manifest) => manifest.name === NODE_PACKAGE),
    Effect.as(folder),
    Effect.catch(() => {
      const parent = dirname(folder);
      return parent === folder ? fail : looseOwnPackage(fs, parent);
    }),
  );

const looseClosure = (
  fs: FileSystem.FileSystem,
  root: string,
  seen: Set<string>,
): Effect.Effect<void> =>
  seen.has(root)
    ? Effect.void
    : Effect.gen(function* () {
        seen.add(root);
        const manifest = yield* looseManifest(fs, root).pipe(
          Effect.orElseSucceed((): Manifest => ({})),
        );
        yield* Effect.forEach(dependencyNames(manifest), (name) =>
          dependencyRoot(fs, { from: root, top: parse(root).root }, name).pipe(
            Effect.flatMap((found) => looseClosure(fs, found.root, seen)),
            Effect.ignore,
          ),
        );
      });

/**
 * The real folders the Skills check reads: the Node's own package, whose
 * manifest it checks, then the bundled Skills CLI and its dependencies,
 * found as the check finds them but with no safety check. They are the
 * folders a fix command for a group-writable install must name, in a pnpm
 * global store too, where each sits in its own folder behind a symlink.
 * @param moduleFile - the Node's own module
 * @returns the folders, or none when the package does not resolve
 */
export const skillsPackageFolders = (
  moduleFile: string,
): Effect.Effect<readonly string[], never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const own = yield* looseOwnPackage(
      fs,
      dirname(yield* fs.realPath(moduleFile)),
    );
    const modules = own.includes(`${sep}node_modules${sep}`)
      ? dirname(dirname(own))
      : join(own, "node_modules");
    const root = yield* fs
      .realPath(join(own, "node_modules", "skills"))
      .pipe(Effect.catch(() => fs.realPath(join(modules, "skills"))));
    const seen = new Set<string>();
    yield* looseClosure(fs, root, seen);
    return [own, ...seen];
  }).pipe(Effect.orElseSucceed((): readonly string[] => []));

/** Any failure, whatever its cause, reads as one refusal that names no path. */
export const inspectSkillsFiles = (
  input: InspectInput,
): Effect.Effect<SkillsPackageFiles, NodeRuntimeError, FileSystem.FileSystem> =>
  inspectFiles(input).pipe(Effect.mapError(refused));

/**
 * Rebuilds the files' identity from disk and refuses any difference. The
 * interpreter's digest is not read again here: the vouch policy checks it at
 * launch.
 */
export const verifySkillsPackage = (artifact: SkillsPackageFiles) =>
  inspectFiles({
    fromUrl: artifact.fromUrl,
    interpreterPath: artifact.interpreterPath,
  }).pipe(
    Effect.mapError(refused),
    Effect.flatMap((current) =>
      current.closureSha256 === artifact.closureSha256 &&
      current.entryPath === artifact.entryPath &&
      current.interpreterPath === artifact.interpreterPath &&
      current.packageRoot === artifact.packageRoot &&
      current.files.join("\0") === artifact.files.join("\0")
        ? Effect.void
        : fail,
    ),
  );
