import { dirname, isAbsolute, join } from "node:path";

import { Effect, FileSystem, Option, type PlatformError } from "effect";

/**
 * A directory entry the walk passed through: a link, a directory or the final
 * file. `owner` is the entry's own user ID, unknown for a link because stat
 * follows it.
 */
export type Hop = {
  readonly owner: Option.Option<number>;
  readonly path: string;
};

/**
 * Where a path lands, with every entry passed on the way: its canonical file,
 * the existing directory in which someone would have to create the missing
 * rest, or the directory where Maia could not continue (no search permission
 * or a link loop). A blocked path cannot supply a binary to the Node either.
 */
export type Location = { readonly via: readonly Hop[] } & (
  | { readonly parent: string; readonly state: "absent" | "blocked" }
  | { readonly path: string; readonly state: "found" }
);

/** More links than this ends the walk the way the operating system would. */
const MAX_LINKS = 40;

type Walk = {
  readonly current: string;
  readonly links: number;
  readonly pending: readonly string[];
  readonly via: readonly Hop[];
};

const end = (walk: Walk, state: "absent" | "blocked"): Location => ({
  parent: walk.current,
  state,
  via: walk.via,
});

/** A link's text, or none when the entry exists and is no link. */
const linkText = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return yield* files.readLink(path).pipe(
      Effect.map(Option.some<string>),
      Effect.catchIf(
        (error: PlatformError.PlatformError) =>
          error.reason._tag !== "NotFound" &&
          error.reason._tag !== "PermissionDenied",
        () => Effect.succeed(Option.none<string>()),
      ),
    );
  });

/** Follows one link hop, so the next steps see the target's own directories. */
const follow = (
  walk: Walk,
  link: { readonly path: string; readonly target: string },
  rest: readonly string[],
): Location | Walk => {
  const { path, target } = link;
  const via = [...walk.via, { owner: Option.none<number>(), path }];
  if (walk.links >= MAX_LINKS) return end({ ...walk, via }, "blocked");
  return {
    current: isAbsolute(target) ? "/" : walk.current,
    links: walk.links + 1,
    pending: [...target.split("/"), ...rest],
    via,
  };
};

/** Enters an existing entry that is no link, recording its owner. */
const enter = (walk: Walk, path: string, rest: readonly string[]) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const { uid } = yield* files.stat(path);
    return {
      ...walk,
      current: path,
      pending: rest,
      via: [...walk.via, { owner: uid, path }],
    };
  });

/**
 * One step from the canonical directory `current`. Maia follows links one
 * hop at a time, as exec would, so every hop's directory is visible; it
 * reads link text and never executes through it.
 */
const step = (
  walk: Walk,
  name: string,
  rest: readonly string[],
): Effect.Effect<
  Location | Walk,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const candidate = join(walk.current, name);
    const link = yield* Effect.result(linkText(candidate));
    if (link._tag === "Failure")
      return end(
        walk,
        link.failure.reason._tag === "NotFound" ? "absent" : "blocked",
      );
    if (Option.isSome(link.success))
      return follow(
        walk,
        { path: candidate, target: link.success.value },
        rest,
      );
    return yield* enter(walk, candidate, rest);
  });

const advance = (
  walk: Walk,
): Effect.Effect<
  Location,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> => {
  const [name, ...rest] = walk.pending;
  if (name === undefined)
    return Effect.succeed({
      path: walk.current,
      state: "found",
      via: walk.via,
    });
  if (name === "" || name === ".") return advance({ ...walk, pending: rest });
  if (name === "..")
    return advance({ ...walk, current: dirname(walk.current), pending: rest });
  return Effect.flatMap(step(walk, name, rest), (next) =>
    "state" in next ? Effect.succeed(next) : advance(next),
  );
};

/**
 * Resolves an absolute path component by component, as exec would. Unlike a
 * plain real-path lookup, it reports every entry passed, including each link
 * hop, and where a missing file or dangling link would appear, so a caller can
 * ask who could replace or create any of them.
 */
export const locate = (
  path: string,
): Effect.Effect<
  Location,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> => advance({ current: "/", links: 0, pending: path.split("/"), via: [] });
