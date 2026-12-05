import { join, relative, sep } from "node:path";

import {
  hasControlCharacter,
  type ProjectDiscoverParameters,
  type ProjectDiscoverResult,
  projectDiscoverResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, FileSystem, Option, Ref } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { repositoryPathKey } from "../repository/index.js";

import type { DiscoveredRepository } from "./git-metadata.js";
import {
  DEFAULT_SCAN_LIMITS,
  makeScanState,
  type ScanLimits,
  scanRoot,
  type ScanState,
} from "./scan.js";

/**
 * The code folders the Node looks in by default, under its user's home
 * folder; the answer reports a missing one, and the scan moves on.
 */
export const DEFAULT_DISCOVERY_FOLDERS = [
  "Github",
  "Projects",
  "code",
  "src",
  "Developer",
] as const;

type Root = ProjectDiscoverResult["roots"][number];

/** What a discovery needs from the Node: its user's home folder and the repositories already registered. */
export type ProjectDiscoveryInput = {
  readonly home: string;
  readonly limits?: ScanLimits;
  readonly registeredRootKeys: Effect.Effect<
    ReadonlySet<string>,
    NodeRuntimeError
  >;
};

/** A root's real path when the scan may walk it; the reason otherwise. */
type ResolvedRoot =
  | { readonly real: string; readonly state: "scanned" }
  | { readonly state: "missing" | "refused" };

/** The Node user's real home folder and the disk it lies on. */
type HomeFolder = { readonly device: number; readonly real: string };

const homeFolderOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const real = yield* fs.realPath(home);
    const info = yield* fs.stat(real);
    return { device: Number(info.dev), real } satisfies HomeFolder;
  }).pipe(Effect.option);

/**
 * Whether the scan may walk a root's real folder: inside the home folder,
 * on the home folder's disk (no mounted disk), and under no folder whose
 * name starts with a dot, which the scan never enters below a root either.
 */
const walkable = (
  real: string,
  info: FileSystem.File.Info,
  home: HomeFolder,
): boolean =>
  info.type === "Directory" &&
  Number(info.dev) === home.device &&
  (real === home.real || real.startsWith(`${home.real}${sep}`)) &&
  !relative(home.real, real)
    .split(sep)
    .some((segment) => segment.startsWith("."));

const resolveRoot = (
  path: string,
  home: Option.Option<HomeFolder>,
): Effect.Effect<ResolvedRoot, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const real = yield* fs.realPath(path).pipe(Effect.option);
    if (Option.isNone(real)) return { state: "missing" };
    const info = yield* fs.stat(real.value).pipe(Effect.option);
    const allowed = Option.exists(info, (stat) =>
      Option.exists(home, (folder) => walkable(real.value, stat, folder)),
    );
    return allowed
      ? { real: real.value, state: "scanned" }
      : { state: "refused" };
  });

type Walked = {
  readonly real: ReadonlySet<string>;
  readonly roots: readonly Root[];
};

const NOTHING_WALKED: Walked = { real: new Set(), roots: [] };

/** Walks each root in turn; a root another one already reached adds nothing. */
const walkRoots = (
  paths: readonly string[],
  home: Option.Option<HomeFolder>,
  scan: { readonly limits: ScanLimits; readonly state: ScanState },
) =>
  Effect.reduce(
    paths,
    () => NOTHING_WALKED,
    (walked, path) =>
      Effect.gen(function* () {
        const root = yield* resolveRoot(path, home);
        if (!("real" in root))
          return {
            ...walked,
            roots: [...walked.roots, { path, state: root.state }],
          };
        if (walked.real.has(root.real)) return walked;
        const whole = yield* scanRoot(root.real, scan.state, scan.limits);
        const state = whole ? "scanned" : "partial";
        return {
          real: new Set([...walked.real, root.real]),
          roots: [...walked.roots, { path, state }],
        };
      }),
  );

const utf8 = new TextEncoder();

/** A repository the protocol can carry: bounded names, no control characters. */
const carried = (repository: DiscoveredRepository): boolean =>
  [repository.name, repository.path, repository.branch ?? "x"].every(
    (text) => !hasControlCharacter(text),
  ) &&
  utf8.encode(repository.name).byteLength <= 255 &&
  repository.path.length <= 4096 &&
  utf8.encode(repository.branch ?? "").byteLength <= 1024;

/** The latest activity first; a repository with no time last; then by path. */
const byActivity = (
  left: DiscoveredRepository,
  right: DiscoveredRepository,
): number =>
  (right.lastActivityAt ?? "").localeCompare(left.lastActivityAt ?? "") ||
  left.path.localeCompare(right.path);

/** The repositories that are no Project yet, cut to the bound, and whether the cut dropped any. */
const unregistered = (
  found: readonly DiscoveredRepository[],
  registered: ReadonlySet<string>,
  maximum: number,
) => {
  const unique = new Map(found.map((entry) => [entry.path, entry]));
  const candidates = [...unique.values()]
    .filter(
      (entry) =>
        carried(entry) && !registered.has(repositoryPathKey(entry.path)),
    )
    .toSorted(byActivity);
  return {
    cut: candidates.length > maximum,
    repositories: candidates.slice(0, maximum),
  };
};

/**
 * Looks for Git repositories in the default code folders under `home` and
 * in the requested roots, and answers the ones that are no Project yet.
 * The scan resolves each root to its real path first. It refuses one
 * outside the real home folder, a link that leads out of it, no folder,
 * one under a folder whose name starts with a dot and one on another disk,
 * and walks a root it already reached once. A folder it cannot read never
 * fails the discovery; the scan skips it.
 */
export const discoverProjects = Effect.fn("ProjectDiscovery.discover")(
  function* (
    input: ProjectDiscoveryInput,
    parameters: ProjectDiscoverParameters,
  ) {
    const limits = input.limits ?? DEFAULT_SCAN_LIMITS;
    const home = yield* homeFolderOf(input.home);
    const paths = [
      ...DEFAULT_DISCOVERY_FOLDERS.map((name) => join(input.home, name)),
      ...(parameters.roots ?? []),
    ];
    const state = yield* makeScanState;
    const { roots } = yield* walkRoots(paths, home, { limits, state });
    const registered = yield* input.registeredRootKeys;
    const found = yield* Ref.get(state.found);
    const { cut, repositories } = unregistered(
      found,
      registered,
      limits.maximumRepositories,
    );
    const now = yield* Clock.currentTimeMillis;
    return projectDiscoverResultSchema.parse({
      elapsedMilliseconds: Math.max(0, Math.round(now - state.startedAt)),
      limited: (yield* Ref.get(state.limited)) || cut,
      method: "project.discover",
      repositories,
      roots,
    });
  },
);
