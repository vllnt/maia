import { createHash } from "node:crypto";
import { type BigIntStats, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, FileSystem, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

/** The one `skills` release the Node runs (D-193); a reviewed change moves it. */
export const SKILLS_PACKAGE_VERSION = "1.7.0";

export const skillsPackageLimits = Object.freeze({
  maximumEntries: 4096,
  maximumFileBytes: 8 * 1024 * 1024,
  maximumTotalBytes: 16 * 1024 * 1024,
});

/** Code and manifests run or steer the CLI; documentation and type files do not. */
const EXECUTABLE_FILE = /\.(?:c?js|mjs|json)$/u;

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

const manifestSchema = Schema.fromJsonString(
  Schema.Struct({
    bin: Schema.optionalKey(Schema.Unknown),
    dependencies: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Unknown),
    ),
    name: Schema.optionalKey(Schema.Unknown),
    version: Schema.optionalKey(Schema.Unknown),
  }),
);
type Manifest = typeof manifestSchema.Type;

const refused = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The bundled Skills CLI does not match the package this Node was built with.",
  );

const fail = Effect.fail(refused());

/** Owned by this user or root, and writable by nobody else. */
const safeOwner = (metadata: BigIntStats): boolean => {
  const user = process.getuid?.();
  return (
    (user === undefined ||
      Number(metadata.uid) === user ||
      Number(metadata.uid) === 0) &&
    (Number(metadata.mode) & 0o022) === 0
  );
};

type NodeKind = "directory" | "file";

const kindOf = (metadata: BigIntStats): NodeKind | undefined => {
  if (metadata.isFile()) return "file";
  return metadata.isDirectory() ? "directory" : undefined;
};

/** The no-follow kind and size of one path; a link, device or unsafe owner fails. */
const inspectNode = (path: string, expected?: NodeKind) =>
  Effect.try({
    catch: refused,
    try: () => {
      const metadata = lstatSync(path, { bigint: true });
      const kind = kindOf(metadata);
      if (
        kind === undefined ||
        (expected !== undefined && kind !== expected) ||
        !safeOwner(metadata)
      ) {
        throw refused();
      }
      return { kind, size: metadata.size };
    },
  });

export const insideDirectory = (base: string, path: string): boolean => {
  const from = relative(base, path);
  return from !== "" && !from.startsWith("..") && !isAbsolute(from);
};

const MAXIMUM_MANIFEST_BYTES = 1024 * 1024;

const readManifest = (fs: FileSystem.FileSystem, root: string) => {
  const path = join(root, "package.json");
  return inspectNode(path, "file").pipe(
    Effect.filterOrFail(
      ({ size }) => size <= BigInt(MAXIMUM_MANIFEST_BYTES),
      refused,
    ),
    Effect.flatMap(() => fs.readFileString(path)),
    Effect.flatMap(Schema.decodeUnknownEffect(manifestSchema)),
  );
};

/** Regular files and directories; a link inside a package fails the check. */
const listFiles = (
  walk: Walk,
  root: string,
  folder = root,
): Effect.Effect<string[], unknown> =>
  walk.fs.readDirectory(folder).pipe(
    Effect.flatMap((names) => {
      walk.closure.entries += names.length;
      return walk.closure.entries > skillsPackageLimits.maximumEntries
        ? fail
        : Effect.forEach(names, (name) => {
            const path = join(folder, name);
            if (name === "node_modules" && folder === root) {
              return Effect.succeed<string[]>([]);
            }
            return inspectNode(path).pipe(
              Effect.flatMap(({ kind }) =>
                kind === "directory"
                  ? listFiles(walk, root, path)
                  : Effect.succeed([path]),
              ),
            );
          });
    }),
    Effect.map((lists) => lists.flat()),
  );

/** The folder of a declared dependency, found as Node finds it: up the real path. */
const dependencyRoot = (
  fs: FileSystem.FileSystem,
  from: string,
  name: string,
): Effect.Effect<string, NodeRuntimeError> =>
  fs.realPath(join(from, "node_modules", name)).pipe(
    Effect.catch(() => {
      const parent = dirname(from);
      return parent === from ? fail : dependencyRoot(fs, parent, name);
    }),
  );

type Closure = {
  entries: number;
  readonly hash: ReturnType<typeof createHash>;
  readonly seen: Set<string>;
  total: number;
};

type Walk = {
  readonly closure: Closure;
  readonly fs: FileSystem.FileSystem;
  readonly prefix: string;
};

const addFile = (walk: Walk, root: string, path: string) =>
  Effect.gen(function* () {
    const { closure, fs } = walk;
    const { size } = yield* inspectNode(path, "file");
    closure.total += Number(size);
    if (
      size > BigInt(skillsPackageLimits.maximumFileBytes) ||
      closure.total > skillsPackageLimits.maximumTotalBytes
    ) {
      return yield* fail;
    }
    const bytes = yield* fs.readFile(path);
    closure.hash.update(
      `${relative(root, path)}\0${String(bytes.byteLength)}\0`,
    );
    closure.hash.update(createHash("sha256").update(bytes).digest());
    return path;
  });

const dependencyNames = (manifest: Manifest): string[] =>
  Object.keys(manifest.dependencies ?? {}).toSorted();

/** Hashes the code files of one package folder, in path order. */
const addOwnFiles = (walk: Walk, root: string) =>
  listFiles(walk, root).pipe(
    Effect.flatMap((paths) =>
      Effect.forEach(
        paths.toSorted().filter((path) => EXECUTABLE_FILE.test(path)),
        (path) => addFile(walk, root, path),
      ),
    ),
  );

const enterPackage = (walk: Walk, root: string) =>
  Effect.gen(function* () {
    const { closure, fs, prefix } = walk;
    if (!insideDirectory(prefix, root)) return yield* fail;
    closure.seen.add(root);
    yield* inspectNode(root, "directory");
    const manifest = yield* readManifest(fs, root);
    closure.hash.update(
      `${String(manifest.name)}@${String(manifest.version)}\0`,
    );
    return manifest;
  });

const addPackage = (
  walk: Walk,
  root: string,
): Effect.Effect<string[], unknown> =>
  Effect.gen(function* () {
    if (walk.closure.seen.has(root)) return [];
    const manifest = yield* enterPackage(walk, root);
    const own = yield* addOwnFiles(walk, root);
    const dependencies = yield* Effect.forEach(
      dependencyNames(manifest),
      (name) =>
        dependencyRoot(walk.fs, root, name).pipe(
          Effect.flatMap((path) => addPackage(walk, path)),
        ),
    );
    return [...own, ...dependencies.flat()];
  });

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
 * The folder of the Node's own install: the part before the first
 * `node_modules` of its own package, or the workspace root of a checkout. The
 * Skills package must sit inside it; a copy beside or above it never counts.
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
    return { modules, own, prefix };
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

const closureOf = (walk: Walk, root: string) =>
  addPackage(walk, root).pipe(
    Effect.map((files) => ({ files, sha256: walk.closure.hash.digest("hex") })),
  );

/** Where the package sits: its folder, the install prefix and its real entry file. */
const locate = (fs: FileSystem.FileSystem, input: InspectInput) =>
  Effect.gen(function* () {
    const { modules, own, prefix } = yield* installPrefix(
      fs,
      yield* fs.realPath(fileURLToPath(input.fromUrl)),
    );
    // Two places count: the Node package's nested dependency folder, and the
    // folder beside it. A copy above the install never does.
    const root = yield* fs
      .realPath(join(own, "node_modules", "skills"))
      .pipe(Effect.catch(() => fs.realPath(join(modules, "skills"))));
    const manifest = yield* readManifest(fs, root);
    if (
      manifest.name !== "skills" ||
      manifest.version !== SKILLS_PACKAGE_VERSION
    ) {
      return yield* fail;
    }
    if (!insideDirectory(prefix, root)) return yield* fail;
    const entryPath = yield* fs.realPath(yield* entryOf(root, manifest));
    return { entryPath, prefix, root };
  });

const newWalk = (fs: FileSystem.FileSystem, prefix: string): Walk => ({
  closure: {
    entries: 0,
    hash: createHash("sha256"),
    seen: new Set(),
    total: 0,
  },
  fs,
  prefix,
});

/** Everything the files decide; the interpreter's digest comes after. */
const inspectFiles = (input: InspectInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { entryPath, prefix, root } = yield* locate(fs, input);
    const walk = newWalk(fs, prefix);
    const { files, sha256 } = yield* closureOf(walk, root);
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
          dependencyRoot(fs, root, name).pipe(
            Effect.flatMap((folder) => looseClosure(fs, folder, seen)),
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
