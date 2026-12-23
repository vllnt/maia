import { join } from "node:path";

import { installableChannelOf } from "@maiaos/protocol";
import { Effect, FileSystem, Option } from "effect";

import { layoutOf, quoted, refuse, type ReleaseLayout } from "../base/index.js";
import {
  failedTo,
  INSTALL_RECORD_FILE,
  isSymlink,
  readSelection,
} from "../store/index.js";

const installable = Option.liftThrowable(installableChannelOf);

export type ManagedInstall = {
  readonly root: string;
  readonly version: string;
};

/**
 * Every `versions/<v>` directory a canonical path sits in, innermost first. A
 * directory counts when its name is a version the installer writes and
 * something lies below it. More than one can qualify: a home may sit under a
 * directory that is itself called `versions`.
 */
export const managedInstallsOf = (path: string): readonly ManagedInstall[] => {
  const segments = path.split("/");
  return segments
    .flatMap((segment, index) => {
      const version = segments[index + 1];
      return segment === "versions" &&
        version !== undefined &&
        index + 2 < segments.length &&
        Option.isSome(installable(version))
        ? [{ root: segments.slice(0, index).join("/") || "/", version }]
        : [];
    })
    .toReversed();
};

const present = (path: string, what: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.exists(path)).pipe(
    Effect.mapError(failedTo(`inspect ${what}`)),
  );

/** True when the entry itself is there. A link counts even when it leads nowhere, which `exists` would miss. */
const occupied = (path: string, what: string) =>
  Effect.flatMap(isSymlink(path), (link) =>
    link ? Effect.succeed(true) : present(path, what),
  );

/**
 * The home and version of the installed tree a module sits in, or nothing for
 * a Node outside one. The resolved location decides, not the path that
 * started the Node and not the environment: a relative path, a link, or a cleared
 * variable cannot dodge the guard. When more than one directory looks like a
 * version, the innermost one holding the installer's record is the real tree.
 * A nearer directory whose home has a selection but no record is a damaged
 * home, not a lookalike, so an outer record never takes over from it.
 */
const managedInstallOf = (modulePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const candidates = managedInstallsOf(
      yield* fileSystem
        .realPath(modulePath)
        .pipe(Effect.mapError(failedTo("resolve the location of this Node"))),
    );
    const recorded = yield* Effect.filter(candidates, ({ root, version }) =>
      present(
        join(root, "versions", version, INSTALL_RECORD_FILE),
        "an install record",
      ),
    );
    const chosen = recorded[0] ?? candidates[0];
    if (chosen === undefined) return;
    const [damaged] = yield* Effect.filter(
      candidates.slice(0, candidates.indexOf(chosen)),
      ({ root }) => occupied(layoutOf(root).pointer, "a selected-version file"),
    );
    if (damaged !== undefined) {
      return yield* Effect.fail(
        refuse(
          `${damaged.root} has a selected-version file but no install record for ${damaged.version}, so this Node cannot tell which home it belongs to. Nothing was changed.`,
        ),
      );
    }
    return chosen;
  });

/** PATH with `bin` first and nowhere else. */
const binFirst = (path: string | undefined, bin: string): string =>
  [
    bin,
    ...(path ?? "").split(":").filter((entry) => entry !== "" && entry !== bin),
  ].join(":");

/**
 * The environment a Node gives the executors it launches. A Node in a managed
 * home puts that home's `bin/` first on PATH, as its service definition does,
 * so every Session and its worker MCP resolve this Node's own `maia` before
 * any other on the caller's PATH. A Node outside a managed home, with no known
 * module path, or whose home `guardManagedStart` will refuse, keeps the
 * environment it started with.
 */
export const executorEnvironmentOf = (
  modulePath: string | undefined,
  environment: Readonly<NodeJS.ProcessEnv>,
): Effect.Effect<Readonly<NodeJS.ProcessEnv>, never, FileSystem.FileSystem> =>
  (modulePath === undefined
    ? Effect.undefined
    : managedInstallOf(modulePath)
  ).pipe(
    Effect.map((managed) =>
      managed === undefined
        ? environment
        : {
            ...environment,
            ["PATH"]: binFirst(
              environment.PATH,
              layoutOf(managed.root).binDirectory,
            ),
          },
    ),
    Effect.orElseSucceed(() => environment),
  );

/**
 * Run by every Node after it holds the profile's instance lock. A Node that
 * runs from a managed `versions/<v>` tree must be the version `current` names,
 * for the one profile that home serves; otherwise it stops before it serves
 * anything. `release use` takes the same lock, so it either finds this Node
 * running or this check finds its switch. A Node outside a managed tree
 * passes: nothing selects it.
 */
export const guardManagedStart = (input: {
  readonly modulePath: string;
  readonly profile: string;
  readonly running: string;
}) =>
  Effect.gen(function* () {
    const managed = yield* managedInstallOf(input.modulePath);
    if (managed === undefined) return;
    const selection = yield* readSelection(layoutOf(managed.root));
    if (
      selection?.current !== managed.version ||
      managed.version !== input.running
    ) {
      return yield* Effect.fail(
        refuse(
          `This Node is ${input.running} (installed as ${managed.version}), but ${selection?.current ?? "no version"} is selected now. Start it again through the launcher.`,
          true,
        ),
      );
    }
    if (selection.profile !== input.profile) {
      return yield* Effect.fail(
        refuse(
          `This Maia home serves profile ${quoted(selection.profile)}; it does not start profile ${quoted(input.profile)}. Nothing was changed.`,
        ),
      );
    }
  });

/**
 * The updates that selected the version this module runs as, for one profile.
 * An `applying` record counts: a crash between the selection and the record leaves it so.
 * A Node outside a managed tree, or one whose version no update selected,
 * has none.
 */
export const updatesSelectingThisNode = (input: {
  /** The update-record reader, passed in so this module keeps out of the record's import cycle. */
  readonly list: (layout: ReleaseLayout) => Effect.Effect<
    readonly {
      readonly id: string;
      readonly phase: string;
      readonly profile: string;
      readonly selectionAfter: { readonly current: string };
      readonly to: string;
    }[],
    unknown,
    FileSystem.FileSystem
  >;
  readonly modulePath: string;
  readonly profile: string;
}) =>
  Effect.gen(function* () {
    const managed = yield* managedInstallOf(input.modulePath);
    if (managed === undefined) return [];
    const records = yield* input.list(layoutOf(managed.root));
    return records
      .filter(
        (record) =>
          (record.phase === "selected" || record.phase === "applying") &&
          record.profile === input.profile &&
          record.selectionAfter.current === managed.version,
      )
      .map(({ id, to }) => ({ id, to }));
  });
