import { dirname, isAbsolute, join } from "node:path";

import { Effect, FileSystem, type PlatformError } from "effect";

/**
 * Where a path lands: its canonical file, or the existing directory in which
 * someone would have to create the missing rest.
 */
export type Location =
  | { readonly exists: false; readonly parent: string }
  | { readonly exists: true; readonly path: string };

/** More links than this ends the walk the way the operating system would. */
const MAX_LINKS = 40;

export type LocationError =
  | PlatformError.PlatformError
  | { readonly _tag: "TooManyLinks"; readonly path: string };

const unlessNotFound = <TValue, TRequirements>(
  effect: Effect.Effect<TValue, PlatformError.PlatformError, TRequirements>,
) =>
  effect.pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.void,
    ),
  );

type Walk = {
  readonly current: string;
  readonly links: number;
  readonly pending: readonly string[];
};

/** One step from the canonical directory `current`: a real entry, a dangling link or the end. */
const step = (
  walk: Walk,
  name: string,
  rest: readonly string[],
): Effect.Effect<Location | Walk, LocationError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const candidate = join(walk.current, name);
    const real = yield* unlessNotFound(files.realPath(candidate));
    if (real !== undefined) return { ...walk, current: real, pending: rest };
    // A dangling link: Maia reads its text and never executes through it.
    const target = yield* unlessNotFound(files.readLink(candidate));
    if (target === undefined)
      return { exists: false, parent: walk.current } as const;
    if (walk.links >= MAX_LINKS)
      return yield* Effect.fail({
        _tag: "TooManyLinks",
        path: candidate,
      } as const);
    return {
      current: isAbsolute(target) ? "/" : walk.current,
      links: walk.links + 1,
      pending: [...target.split("/"), ...rest],
    };
  });

const advance = (
  walk: Walk,
): Effect.Effect<Location, LocationError, FileSystem.FileSystem> => {
  const [name, ...rest] = walk.pending;
  if (name === undefined)
    return Effect.succeed({ exists: true, path: walk.current });
  if (name === "" || name === ".") return advance({ ...walk, pending: rest });
  if (name === "..")
    return advance({ ...walk, current: dirname(walk.current), pending: rest });
  return Effect.flatMap(step(walk, name, rest), (next) =>
    "exists" in next ? Effect.succeed(next) : advance(next),
  );
};

/**
 * Resolves an absolute path component by component, as exec would. Unlike a
 * plain real-path lookup, a missing file or a dangling link reports where it
 * would appear, so a caller can ask who could create it there.
 */
export const locate = (
  path: string,
): Effect.Effect<Location, LocationError, FileSystem.FileSystem> =>
  advance({ current: "/", links: 0, pending: path.split("/") });
