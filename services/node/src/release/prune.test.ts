import { basename, dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer, PlatformError } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  ChildProcessSpawner,
  type ChildProcessSpawner as Spawner,
} from "effect/process/ChildProcessSpawner";
import { describe, expect, it as plain, vi } from "vitest";

import {
  CANARY_2,
  FAKE_TAGS,
  fakeReleases,
  fakeSource,
  names,
  NIGHTLY_1,
  NIGHTLY_2,
  NIGHTLY_3,
  NIGHTLY_4,
  platformLayer,
  PROFILE,
  type ReleaseWorld,
  seeded,
  selectionOf,
  spawnerLayer,
  spawnerWithoutProcessList,
  stopProcess,
} from "../testing/release-fixture.js";

import { installRelease } from "./install.js";
import {
  encodeSelection,
  layoutOf,
  programPath,
  type ReleaseLayout,
} from "./layout.js";
import { keepersOf, pruneVersions, REMOVING_PREFIX } from "./prune.js";
import { homeFacts } from "./store.js";
import { listUpdates } from "./update-record.js";
import { useRelease } from "./use.js";

// Each test installs and selects up to four releases through real child processes: about 2 s idle, 10 s under gate load.
vi.setConfig({ testTimeout: 40_000 });

const FOUR = [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, NIGHTLY_4];

type Files = Layer.Layer<FileSystem.FileSystem | Spawner>;

type Options = {
  readonly files?: Files;
  readonly interpreter?: string;
  /** The home as the command names it; the world's own path by default. */
  readonly layout?: ReleaseLayout;
};

const installAt = (
  world: ReleaseWorld,
  version: string,
  options: Options = {},
) =>
  installRelease({
    layout: options.layout ?? world.layout,
    listUpdates,
    platform: "darwin-arm64",
    request: version,
  }).pipe(
    Effect.provide(fakeSource(fakeReleases, FAKE_TAGS)),
    Effect.provide(options.files ?? platformLayer),
    Effect.provide(world.configuration),
  );

const useAt = (world: ReleaseWorld, target: string, options: Options = {}) =>
  useRelease({
    confirmation: { kind: "yes" },
    interpreter: options.interpreter ?? process.execPath,
    layout: options.layout ?? world.layout,
    profile: PROFILE,
    runtimeRootOverride: world.runtimeRoot,
    target,
  }).pipe(
    Effect.provide(options.files ?? platformLayer),
    Effect.provide(world.configuration),
  );

/** Installs and selects each of the four versions in turn, as the updater does, and returns the last switch. */
const updateThroughFour = (world: ReleaseWorld, options: Options = {}) =>
  Effect.gen(function* () {
    yield* useAt(world, NIGHTLY_1, options);
    yield* Effect.forEach(
      [NIGHTLY_2, NIGHTLY_3],
      (version) =>
        installAt(world, version, options).pipe(
          Effect.andThen(useAt(world, version, options)),
        ),
      { discard: true },
    );
    yield* installAt(world, NIGHTLY_4, options);
    return yield* useAt(world, NIGHTLY_4, options);
  });

/** A process that runs the Node bundle of `version` in this home, as a started Node does, until its scope closes. */
const runningNodeOf = (layout: ReleaseLayout, version: string) =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make(
        "sh",
        ["-c", "sleep 60; :", "sh", programPath(layout, version, "maia-node")],
        { stderr: "ignore", stdin: "ignore", stdout: "ignore" },
      ),
    ),
  );

/** A process whose command line names this home's tree of `version` with a quoted or `NAME=` path, beside a plain path into another home. */
const runningBeside = (command: string) =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make("sh", ["-c", `sleep 60; : ${command}`], {
        stderr: "ignore",
        stdin: "ignore",
        stdout: "ignore",
      }),
    ),
  );

/** A Node.js inside the tree of `version`, as the Desktop app pins its bundled runtime: a script that runs this test's Node.js. */
const runtimeIn = (world: ReleaseWorld, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = join(
      world.layout.versionsDirectory,
      version,
      "runtime",
      "bin",
    );
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    const node = join(directory, "node");
    yield* fileSystem.writeFileString(
      node,
      `#!/bin/sh\nexec '${process.execPath}' "$@"\n`,
      { mode: 0o755 },
    );
    return node;
  });

/** The real file system, except that moving a version aside fails. */
const removalFails = Layer.mergeAll(
  Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((real) =>
      Effect.succeed<FileSystem.FileSystem>({
        ...real,
        rename: (from, to) =>
          to.includes(`/${REMOVING_PREFIX}`)
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  description: "Operation not permitted",
                  method: "rename",
                  module: "FileSystem",
                  pathOrDescriptor: from,
                }),
              )
            : real.rename(from, to),
      }),
    ),
  ).pipe(Layer.provide(NodeFileSystem.layer)),
  spawnerLayer,
);

/** The home's facts, then `change` on disk, as a swap during the process checks would make. */
const factsThen = (
  world: ReleaseWorld,
  change: Effect.Effect<
    void,
    PlatformError.PlatformError,
    FileSystem.FileSystem
  >,
) =>
  homeFacts(world.layout, listUpdates).pipe(
    Effect.tap(() => Effect.orDie(change)),
  );

/** Moves `path` to `moved` and leaves a link to `target` in its place. */
const swapped = (path: string, moved: string, target: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem
      .rename(path, moved)
      .pipe(Effect.andThen(fileSystem.symlink(target, path))),
  );

/**
 * The real file system, except that once `facts` has read the home's facts
 * every inspection of `versions/` or an entry in it answers `answer`.
 */
const versionsAnswering = (
  world: ReleaseWorld,
  answer: (path: string) => Effect.Effect<never, PlatformError.PlatformError>,
) => {
  const read = { done: false };
  const versions = world.layout.versionsDirectory;
  return {
    facts: homeFacts(world.layout, listUpdates).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          read.done = true;
        }),
      ),
    ),
    layer: Layer.mergeAll(
      Layer.effect(
        FileSystem.FileSystem,
        FileSystem.FileSystem.use((real) =>
          Effect.succeed<FileSystem.FileSystem>({
            ...real,
            lstat: (path) =>
              read.done && path.startsWith(versions)
                ? answer(path)
                : real.lstat(path),
            readLink: (path) =>
              read.done && path.startsWith(versions)
                ? answer(path)
                : real.readLink(path),
            realPath: (path) =>
              read.done && path.startsWith(versions)
                ? answer(path)
                : real.realPath(path),
          }),
        ),
      ).pipe(Layer.provide(NodeFileSystem.layer)),
      spawnerLayer,
    ),
  };
};

/**
 * The home named through a linked parent, as in `linked/<home>`, and a file
 * system that repoints that parent once, at the first lookup of the selected
 * Node.js, which the clean-up makes after reading the facts: to a second
 * parent whose home's `versions/` is a link to `outside`, which holds a link
 * named `entry` back to the original `versions/<entry>`. It logs each rename
 * and removal after the repoint.
 */
const repointedParent = (world: ReleaseWorld, entry: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = basename(world.layout.root);
    const link = join(world.ambientHome, "linked");
    const second = join(world.ambientHome, "second");
    const outside = join(world.ambientHome, "outside");
    yield* fileSystem.symlink(dirname(world.layout.root), link);
    yield* fileSystem.makeDirectory(join(second, home), { recursive: true });
    yield* fileSystem.makeDirectory(outside);
    yield* fileSystem.symlink(outside, join(second, home, "versions"));
    yield* fileSystem.symlink(
      join(world.layout.versionsDirectory, entry),
      join(outside, entry),
    );
    const state = { changes: [] as string[], repointed: false };
    const logged = (path: string) =>
      Effect.sync(() => {
        if (state.repointed) state.changes.push(path);
      });
    const files = Layer.mergeAll(
      Layer.effect(
        FileSystem.FileSystem,
        FileSystem.FileSystem.use((real) =>
          Effect.succeed<FileSystem.FileSystem>({
            ...real,
            realPath: (path) =>
              path === process.execPath && !state.repointed
                ? real.remove(link).pipe(
                    Effect.andThen(real.symlink(second, link)),
                    Effect.andThen(
                      Effect.sync(() => {
                        state.repointed = true;
                      }),
                    ),
                    Effect.andThen(real.realPath(path)),
                  )
                : real.realPath(path),
            remove: (path, options) =>
              logged(path).pipe(Effect.andThen(real.remove(path, options))),
            rename: (from, to) =>
              logged(from).pipe(Effect.andThen(real.rename(from, to))),
          }),
        ),
      ).pipe(Layer.provide(NodeFileSystem.layer)),
      spawnerLayer,
    );
    return { files, layout: layoutOf(join(link, home)), outside, state };
  });

type Call = {
  readonly method:
    "lstat" | "readLink" | "realPath" | "remove" | "rename" | "renamed";
  readonly path: string;
  readonly to?: string;
};

/** The real file system, running `hook` with the real one before each lstat, read of a link or real path, removal and rename, and after each rename. */
const fileHooks = (
  hook: (
    call: Call,
    real: FileSystem.FileSystem,
  ) => Effect.Effect<void, PlatformError.PlatformError>,
) =>
  Layer.mergeAll(
    Layer.effect(
      FileSystem.FileSystem,
      FileSystem.FileSystem.use((real) =>
        Effect.succeed<FileSystem.FileSystem>({
          ...real,
          lstat: (path) =>
            hook({ method: "lstat", path }, real).pipe(
              Effect.andThen(real.lstat(path)),
            ),
          readLink: (path) =>
            hook({ method: "readLink", path }, real).pipe(
              Effect.andThen(real.readLink(path)),
            ),
          realPath: (path) =>
            hook({ method: "realPath", path }, real).pipe(
              Effect.andThen(real.realPath(path)),
            ),
          remove: (path, options) =>
            hook({ method: "remove", path }, real).pipe(
              Effect.andThen(real.remove(path, options)),
            ),
          rename: (from, to) =>
            hook({ method: "rename", path: from, to }, real).pipe(
              Effect.andThen(real.rename(from, to)),
              Effect.andThen(hook({ method: "renamed", path: from, to }, real)),
            ),
        }),
      ),
    ).pipe(Layer.provide(NodeFileSystem.layer)),
    spawnerLayer,
  );

/**
 * Two private homes holding the four versions: X selects NIGHTLY_1 and is
 * named through `linked/home`, a link to its parent; Y selects NIGHTLY_4
 * alone. `repoint` moves the link to the parent of either.
 */
const twoHomes = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const x = yield* seeded(FOUR);
  const y = yield* seeded(FOUR);
  yield* Effect.forEach(
    [
      [x, NIGHTLY_1],
      [y, NIGHTLY_4],
    ] as const,
    ([world, current]) =>
      fileSystem.writeFileString(
        world.layout.pointer,
        encodeSelection({
          current,
          interpreter: process.execPath,
          profile: PROFILE,
        }),
      ),
    { discard: true },
  );
  const link = join(x.ambientHome, "linked");
  yield* fileSystem.symlink(x.ambientHome, link);
  const repoint = (real: FileSystem.FileSystem, to: ReleaseWorld) =>
    real.remove(link).pipe(Effect.andThen(real.symlink(to.ambientHome, link)));
  return { named: layoutOf(join(link, "home")), repoint, x, y };
});

describe("the versions a home keeps", () => {
  plain("names each kept version once, by its strongest reason", () => {
    const keepers = keepersOf({
      command: [NIGHTLY_4],
      current: NIGHTLY_2,
      installed: [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, NIGHTLY_4, CANARY_2],
      interpreter: [NIGHTLY_1],
      previous: NIGHTLY_3,
      restorePoint: [NIGHTLY_3, NIGHTLY_2],
      unfinished: [NIGHTLY_4],
    });

    expect(Object.fromEntries(keepers)).toEqual({
      [CANARY_2]: "the newest installed build",
      [NIGHTLY_1]: "the selected Node.js runs from it",
      [NIGHTLY_2]: "selected",
      [NIGHTLY_3]: "previous",
      [NIGHTLY_4]: "the newest installed build",
    });
  });
});

layer(platformLayer)("the clean-up of installed versions", (it) => {
  it.effect(
    "keeps only the selected and the previous version after each update",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);

        const last = yield* updateThroughFour(world);

        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_3,
          NIGHTLY_4,
        ]);
        expect(last.pruned).toEqual({
          failed: [],
          kept: [
            { reason: "previous", version: NIGHTLY_3 },
            { reason: "selected", version: NIGHTLY_4 },
          ],
          removed: [NIGHTLY_2],
        });
        const back = yield* useAt(world, "previous");
        expect(back.plan.to).toBe(NIGHTLY_3);
        expect(back.pruned?.removed).toEqual([]);
      }),
  );

  it.effect("keeps the older version whose Node.js the selection runs on", () =>
    Effect.gen(function* () {
      const world = yield* seeded([NIGHTLY_1]);
      const interpreter = yield* runtimeIn(world, NIGHTLY_1);

      yield* updateThroughFour(world, { interpreter });

      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_3,
        NIGHTLY_4,
      ]);
    }),
  );

  it.effect(
    "an install keeps the selected and the newest version, so a held update stays",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);
        yield* useAt(world, NIGHTLY_1);

        const installs = yield* Effect.forEach(
          [NIGHTLY_2, NIGHTLY_3, NIGHTLY_4],
          (version) => installAt(world, version),
        );

        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_4,
        ]);
        expect(installs.at(-1)?.pruned?.removed).toEqual([NIGHTLY_3]);
      }),
  );

  it.effect(
    "an install keeps the older version it installed beside a newer one",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);
        yield* useAt(world, NIGHTLY_1);
        yield* installAt(world, NIGHTLY_4);

        const older = yield* installAt(world, NIGHTLY_2);

        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
          NIGHTLY_4,
        ]);
        expect(older.pruned?.kept).toContainEqual({
          reason: "this command installed it",
          version: NIGHTLY_2,
        });
      }),
  );

  it.effect.each([
    {
      name: "a dangling link",
      plant: (world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.symlink(join(world.ambientHome, "missing"), path),
        ),
    },
    {
      name: "a link to a readable restore point",
      plant: (world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) => {
          const outside = join(world.ambientHome, "restore-point");
          return fileSystem
            .writeFileString(
              outside,
              `release=${NIGHTLY_2}\nto=${NIGHTLY_1}\nend\n`,
            )
            .pipe(Effect.andThen(fileSystem.symlink(outside, path)));
        }),
    },
    {
      name: "a folder",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.makeDirectory(path),
        ),
    },
    {
      name: "a file with a key twice",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(
            path,
            `release=${NIGHTLY_2}\nrelease=${NIGHTLY_1}\nto=${NIGHTLY_1}\nend\n`,
          ),
        ),
      reason: "twice",
    },
    {
      name: "a file spelling a key in capitals",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(
            path,
            `release=${NIGHTLY_2}\nRELEASE=${NIGHTLY_1}\nto=${NIGHTLY_1}\nend\n`,
          ),
        ),
      reason: "another way",
    },
    {
      name: "a file cut short",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(path, "databases=1\n"),
        ),
    },
    {
      name: "a file naming its target twice",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(
            path,
            `release=${NIGHTLY_2}\nto=${NIGHTLY_2}\nto=${NIGHTLY_1}\nend\n`,
          ),
        ),
      reason: "twice",
    },
    {
      name: "a file without its target",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(path, `release=${NIGHTLY_2}\nend\n`),
        ),
      reason: "not a version",
    },
    {
      name: "a file naming something that is not a version",
      plant: (_world: ReleaseWorld, path: string) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(
            path,
            `release=../${NIGHTLY_2}\nto=${NIGHTLY_1}\nend\n`,
          ),
        ),
    },
  ])("removes nothing when the restore point is $name", ({ plant, reason }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
      yield* useAt(world, NIGHTLY_1);
      const path = join(world.layout.root, ".restore-point");
      yield* fileSystem.remove(path, { force: true });
      yield* plant(world, path);

      const installed = yield* installAt(world, NIGHTLY_3);

      expect(installed.pruned?.skipped).toContain("restore point");
      expect(installed.pruned?.skipped).toContain(reason ?? "");
      expect(installed.pruned?.removed).toEqual([]);
      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_2,
        NIGHTLY_3,
      ]);
    }),
  );

  it.effect("keeps a version the restore point names", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
      yield* useAt(world, NIGHTLY_1);
      yield* fileSystem.writeFileString(
        join(world.layout.root, ".restore-point"),
        `release=${NIGHTLY_2}\nto=${NIGHTLY_1}\nend\n`,
      );

      yield* installAt(world, NIGHTLY_3);
      yield* installAt(world, NIGHTLY_4);

      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_2,
        NIGHTLY_4,
      ]);
    }),
  );

  it.effect("keeps a version a running process uses", () =>
    Effect.gen(function* () {
      const world = yield* seeded([NIGHTLY_1]);
      const node = yield* runningNodeOf(world.layout, NIGHTLY_1);

      const last = yield* updateThroughFour(world);

      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_3,
        NIGHTLY_4,
      ]);
      expect(last.pruned?.kept).toContainEqual({
        reason: "a running process uses it",
        version: NIGHTLY_1,
      });
      yield* stopProcess(node);
      const again = yield* useAt(world, NIGHTLY_3);
      expect(again.pruned?.removed).toEqual([NIGHTLY_1]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { form: (tree: string) => `'${tree}/a'`, name: "a quoted path" },
    {
      form: (tree: string) => `PATH=${tree}/bin:/usr/bin`,
      name: "a NAME= path",
    },
    {
      form: (tree: string) => `PATH="${tree}":/usr/bin`,
      name: "a quoted PATH entry of the tree itself",
    },
    {
      form: (tree: string) => `PATH=${tree}:/usr/bin`,
      name: "a PATH entry of the tree itself",
    },
    { form: (tree: string) => `'${tree}'`, name: "the tree in single quotes" },
  ])(
    "keeps a version a process names by $name beside another home's path",
    ({ form }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1]);
        const other = join(world.ambientHome, "other");
        yield* fileSystem.makeDirectory(other);
        yield* runningBeside(
          `${form(join(world.layout.versionsDirectory, NIGHTLY_1))} ${join(other, "versions", NIGHTLY_1, "b")}`,
        );

        const last = yield* updateThroughFour(world);

        expect(last.pruned?.kept).toContainEqual({
          reason: "a running process uses it",
          version: NIGHTLY_1,
        });
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_3,
          NIGHTLY_4,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("keeps everything when the process list is unavailable", () =>
    Effect.gen(function* () {
      const world = yield* seeded([NIGHTLY_1]);

      const last = yield* updateThroughFour(world, {
        files: Layer.mergeAll(NodeFileSystem.layer, spawnerWithoutProcessList),
      });

      expect(yield* names(world.layout.versionsDirectory)).toEqual(FOUR);
      expect(last.applied).toBe(true);
      expect(last.pruned?.removed).toEqual([]);
      expect(last.pruned?.kept).toContainEqual({
        reason: expect.stringContaining("the process list is unavailable"),
        version: NIGHTLY_1,
      });
    }),
  );

  it.effect(
    "a version it cannot remove stays and the switch still applies",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);

        const last = yield* updateThroughFour(world, { files: removalFails });

        expect(last.applied).toBe(true);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(FOUR);
        expect(last.pruned?.failed).toContainEqual({
          error: expect.stringContaining("Operation not permitted"),
          version: NIGHTLY_2,
        });
        expect(last.pruned?.removed).toEqual([]);
      }),
  );

  it.effect("keeps everything when the selection cannot be read", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded(FOUR);
      yield* fileSystem.writeFileString(
        world.layout.pointer,
        "maia.release-current/v9\n",
      );

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      });

      expect(report.removed).toEqual([]);
      expect(report.skipped).toContain("Nothing was removed");
      expect(yield* names(world.layout.versionsDirectory)).toEqual(FOUR);
    }),
  );

  it.effect("keeps everything when updates/ is a link", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded(FOUR);
      yield* useAt(world, NIGHTLY_1);
      const outside = join(world.ambientHome, "updates");
      yield* fileSystem.makeDirectory(outside);
      yield* fileSystem.remove(world.layout.updatesDirectory, {
        force: true,
        recursive: true,
      });
      yield* fileSystem.symlink(outside, world.layout.updatesDirectory);

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      });

      expect(report.skipped).toBe(
        "updates/ is a symbolic link; Maia does not follow links in its home. Nothing was removed.",
      );
      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_4,
      ]);
    }),
  );

  it.effect(
    "removes nothing when versions/ becomes a link after the facts are read",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1]);
        yield* updateThroughFour(world, { files: removalFails });
        const leftover = `${REMOVING_PREFIX}${NIGHTLY_1}-1a`;
        const versions = world.layout.versionsDirectory;
        yield* fileSystem.makeDirectory(join(versions, leftover));
        const moved = join(world.ambientHome, "moved-versions");

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: factsThen(world, swapped(versions, moved, moved)),
        });

        expect(report.removed).toEqual([]);
        expect(report.failed.map(({ version }) => version)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
          leftover,
        ]);
        expect(
          report.failed.map(({ error }) =>
            error.includes("changed since its facts were read"),
          ),
        ).toEqual([true, true, true]);
        expect(yield* names(moved)).toEqual([leftover, ...FOUR]);
      }),
  );

  it.effect(
    "removes nothing outside the home when the home becomes a link after the facts are read",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1]);
        yield* updateThroughFour(world, { files: removalFails });
        const elsewhere = join(world.ambientHome, "elsewhere");
        const precious = join(elsewhere, "versions", NIGHTLY_2, "precious");
        yield* fileSystem.makeDirectory(dirname(precious), { recursive: true });
        yield* fileSystem.writeFileString(precious, "kept");
        const moved = join(world.ambientHome, "moved-home");

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: factsThen(world, swapped(world.layout.root, moved, elsewhere)),
        });

        expect(report.removed).toEqual([]);
        expect(report.failed).toContainEqual({
          error: expect.stringContaining("changed since its facts were read"),
          version: NIGHTLY_2,
        });
        expect(yield* fileSystem.readFileString(precious)).toBe("kept");
        expect(yield* names(join(moved, "versions"))).toEqual(FOUR);
      }),
  );

  it.effect(
    "removes no version that became a file after the facts are read",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1]);
        yield* updateThroughFour(world, { files: removalFails });
        const tree = join(world.layout.versionsDirectory, NIGHTLY_2);

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: factsThen(
            world,
            fileSystem
              .remove(tree, { recursive: true })
              .pipe(Effect.andThen(fileSystem.writeFileString(tree, "a file"))),
          ),
        });

        expect(report.failed).toContainEqual({
          error: expect.stringContaining("changed since its facts were read"),
          version: NIGHTLY_2,
        });
        expect(yield* fileSystem.readFileString(tree)).toBe("a file");
      }),
  );

  it.effect(
    "removes nothing when it cannot inspect versions/ after the facts are read",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);
        yield* updateThroughFour(world, { files: removalFails });
        const { facts, layer: denied } = versionsAnswering(world, (path) =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              description: "Permission denied",
              method: "realPath",
              module: "FileSystem",
              pathOrDescriptor: path,
            }),
          ),
        );

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts,
        }).pipe(Effect.provide(denied));

        expect(report.removed).toEqual([]);
        expect(report.failed).toContainEqual({
          error: expect.stringContaining("Could not inspect versions"),
          version: NIGHTLY_2,
        });
        expect(yield* names(world.layout.versionsDirectory)).toEqual(FOUR);
      }),
  );

  it.effect(
    "stops and removes nothing when interrupted while it checks versions/",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);
        yield* updateThroughFour(world, { files: removalFails });
        const { facts, layer: interrupted } = versionsAnswering(
          world,
          () => Effect.interrupt,
        );

        const exit = yield* Effect.exit(
          pruneVersions(world.layout, { command: [], facts }).pipe(
            Effect.provide(interrupted),
          ),
        );

        expect(Exit.hasInterrupts(exit)).toBe(true);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(FOUR);
      }),
  );

  it.effect("finishes a removal an earlier clean-up could not finish", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
      yield* fileSystem.makeDirectory(
        join(
          world.layout.versionsDirectory,
          `${REMOVING_PREFIX}${NIGHTLY_1}-1a`,
        ),
      );

      yield* useAt(world, NIGHTLY_1);

      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_2,
      ]);
    }),
  );
  it.effect(
    "keeps a version a process runs through a linked path to the home",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1]);
        const link = join(world.ambientHome, "linked");
        yield* fileSystem.symlink(dirname(world.layout.root), link);
        const layout = layoutOf(join(link, basename(world.layout.root)));
        yield* runningNodeOf(layout, NIGHTLY_1);

        yield* updateThroughFour(world, { layout });

        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_3,
          NIGHTLY_4,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { leftover: false, name: "a version" },
    { leftover: true, name: "a leftover" },
  ])(
    "removes nothing through a parent link repointed after the facts are read, with $name linked",
    ({ leftover }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_2, NIGHTLY_3, NIGHTLY_4]);
        yield* fileSystem.writeFileString(
          world.layout.pointer,
          encodeSelection({
            current: NIGHTLY_3,
            interpreter: process.execPath,
            profile: PROFILE,
          }),
        );
        const entry = leftover
          ? `${REMOVING_PREFIX}${NIGHTLY_2}-1a`
          : NIGHTLY_2;
        if (leftover) {
          yield* fileSystem.makeDirectory(
            join(world.layout.versionsDirectory, entry),
          );
        }
        const { files, layout, outside, state } = yield* repointedParent(
          world,
          entry,
        );

        const switched = yield* useAt(world, NIGHTLY_4, { files, layout });

        expect(switched.applied).toBe(true);
        expect(switched.pruned?.removed).toEqual([]);
        expect(switched.pruned?.failed.map(({ version }) => version)).toContain(
          entry,
        );
        expect(state.repointed).toBe(true);
        expect(state.changes).toEqual([]);
        expect(yield* names(outside)).toEqual([entry]);
        expect(
          yield* fileSystem.exists(join(world.layout.versionsDirectory, entry)),
        ).toBe(true);
      }),
  );

  it.effect(
    "a switch whose home link moves to another home after the commit removes nothing in either",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { named, repoint, x, y } = yield* twoHomes;
        const state = { moved: false };
        const files = fileHooks((call, real) => {
          if (
            state.moved ||
            call.method !== "renamed" ||
            !(call.to ?? "").endsWith(join("home", "current"))
          ) {
            return Effect.void;
          }
          state.moved = true;
          return repoint(real, y);
        });

        const switched = yield* useAt(x, NIGHTLY_2, { files, layout: named });

        expect(state.moved).toBe(true);
        expect(switched.applied).toBe(true);
        expect(switched.pruned?.removed).toEqual([]);
        expect(yield* names(x.layout.versionsDirectory)).toEqual(FOUR);
        expect(yield* names(y.layout.versionsDirectory)).toEqual(FOUR);
        expect((yield* selectionOf(x))?.current).toBe(NIGHTLY_2);
        expect((yield* selectionOf(y))?.current).toBe(NIGHTLY_4);
        expect(yield* fileSystem.exists(x.layout.installLock)).toBe(false);
        expect(yield* fileSystem.exists(y.layout.installLock)).toBe(false);
      }),
  );

  it.effect(
    "a switch reads what it keeps from the home it locked, whatever its link names meanwhile",
    () =>
      Effect.gen(function* () {
        const { named, repoint, x, y } = yield* twoHomes;
        const state = { away: false, back: false, committed: false };
        const files = fileHooks((call, real) => {
          if (
            call.method === "renamed" &&
            (call.to ?? "").endsWith(join("home", "current"))
          ) {
            state.committed = true;
          }
          if (
            state.committed &&
            !state.away &&
            call.method === "readLink" &&
            (call.path === named.root || call.path === x.layout.root)
          ) {
            state.away = true;
            return repoint(real, y);
          }
          if (
            state.away &&
            !state.back &&
            call.method === "realPath" &&
            call.path === process.execPath
          ) {
            state.back = true;
            return repoint(real, x);
          }
          return Effect.void;
        });

        const switched = yield* useAt(x, NIGHTLY_2, { files, layout: named });

        expect(state.away).toBe(true);
        expect(state.back).toBe(true);
        expect(switched.pruned?.removed).toEqual([NIGHTLY_3]);
        expect(yield* names(x.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
          NIGHTLY_4,
        ]);
        expect(yield* names(y.layout.versionsDirectory)).toEqual(FOUR);
      }),
  );

  it.effect(
    "an install through a home link that moves before a removal removes nothing in either home",
    () =>
      Effect.gen(function* () {
        const { named, repoint, x, y } = yield* twoHomes;
        const state = { armed: false, moved: false };
        const files = fileHooks((call, real) => {
          if (
            call.method === "lstat" &&
            call.path === join(x.layout.versionsDirectory, NIGHTLY_3)
          ) {
            state.armed = true;
          }
          if (
            !state.armed ||
            state.moved ||
            call.method !== "lstat" ||
            call.path !== named.root
          ) {
            return Effect.void;
          }
          state.moved = true;
          return repoint(real, y);
        });

        const installed = yield* installAt(x, NIGHTLY_2, {
          files,
          layout: named,
        });

        expect(state.moved).toBe(true);
        expect(installed.pruned?.removed).toEqual([]);
        expect(installed.pruned?.failed).toContainEqual({
          error: expect.stringContaining("changed since its facts were read"),
          version: NIGHTLY_3,
        });
        expect(yield* names(x.layout.versionsDirectory)).toEqual(FOUR);
        expect(yield* names(y.layout.versionsDirectory)).toEqual(FOUR);
      }),
  );

  it.effect(
    "removes by the home's real path when its link moves right before the rename",
    () =>
      Effect.gen(function* () {
        const { named, repoint, x, y } = yield* twoHomes;
        const state = { moved: false };
        const files = fileHooks((call, real) => {
          if (
            state.moved ||
            call.method !== "rename" ||
            !(call.to ?? "").includes(REMOVING_PREFIX)
          ) {
            return Effect.void;
          }
          state.moved = true;
          return repoint(real, y);
        });

        const switched = yield* useAt(x, NIGHTLY_2, { files, layout: named });

        expect(state.moved).toBe(true);
        expect(switched.pruned?.removed).toEqual([NIGHTLY_3]);
        expect(yield* names(x.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
          NIGHTLY_4,
        ]);
        expect(yield* names(y.layout.versionsDirectory)).toEqual(FOUR);
      }),
  );

  it.effect(
    "sweeps a leftover by the home's real path when its link moves right before the removal",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { named, repoint, x, y } = yield* twoHomes;
        const leftover = `${REMOVING_PREFIX}${NIGHTLY_3}-1b`;
        yield* Effect.forEach(
          [x, y],
          (world) => {
            const folder = join(world.layout.versionsDirectory, leftover);
            return fileSystem
              .makeDirectory(folder)
              .pipe(
                Effect.andThen(
                  fileSystem.writeFileString(join(folder, "sentinel"), "kept"),
                ),
              );
          },
          { discard: true },
        );
        const state = { moved: false };
        const files = fileHooks((call, real) => {
          if (
            state.moved ||
            call.method !== "remove" ||
            !call.path.endsWith(leftover)
          ) {
            return Effect.void;
          }
          state.moved = true;
          return repoint(real, y);
        });

        yield* useAt(x, NIGHTLY_2, { files, layout: named });

        expect(state.moved).toBe(true);
        expect(
          yield* fileSystem.exists(join(x.layout.versionsDirectory, leftover)),
        ).toBe(false);
        expect(
          yield* fileSystem.readFileString(
            join(y.layout.versionsDirectory, leftover, "sentinel"),
          ),
        ).toBe("kept");
      }),
  );

  it.effect.each([
    { answer: "resolves" as const },
    { answer: "is denied" as const },
    { answer: "is interrupted" as const },
  ])(
    "keeps the runtime of a selected Node.js named by an alias when its lookup $answer",
    ({ answer }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded(FOUR);
        const node = yield* runtimeIn(world, NIGHTLY_1);
        const alias = join(world.ambientHome, "node-alias");
        yield* fileSystem.symlink(node, alias);
        yield* fileSystem.writeFileString(
          world.layout.pointer,
          encodeSelection({
            current: NIGHTLY_3,
            interpreter: alias,
            previous: NIGHTLY_2,
            profile: PROFILE,
          }),
        );
        const files = fileHooks((call) => {
          if (call.method !== "realPath" || call.path !== alias) {
            return Effect.void;
          }
          if (answer === "is interrupted") return Effect.interrupt;
          return answer === "is denied"
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  description: "Permission denied",
                  method: "realPath",
                  module: "FileSystem",
                  pathOrDescriptor: alias,
                }),
              )
            : Effect.void;
        });

        const exit = yield* Effect.exit(installAt(world, NIGHTLY_4, { files }));

        expect(Exit.hasInterrupts(exit)).toBe(answer === "is interrupted");
        if (answer === "is denied") {
          expect(Exit.isSuccess(exit) && exit.value.pruned?.skipped).toContain(
            "Could not resolve the selected Node.js",
          );
        }
        expect(yield* names(world.layout.versionsDirectory)).toEqual(
          answer === "resolves"
            ? [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, NIGHTLY_4]
            : FOUR,
        );
        expect(yield* fileSystem.exists(node)).toBe(true);
      }),
  );

  it.effect(
    "removes no folder put in a version's place after the facts are read",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded(FOUR);
        yield* fileSystem.writeFileString(
          world.layout.pointer,
          encodeSelection({
            current: NIGHTLY_3,
            interpreter: process.execPath,
            previous: NIGHTLY_2,
            profile: PROFILE,
          }),
        );
        const tree = join(world.layout.versionsDirectory, NIGHTLY_1);
        const saved = join(world.ambientHome, "saved");

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: factsThen(
            world,
            fileSystem
              .rename(tree, saved)
              .pipe(
                Effect.andThen(fileSystem.makeDirectory(tree)),
                Effect.andThen(
                  fileSystem.writeFileString(join(tree, "sentinel"), "new"),
                ),
              ),
          ),
        });

        expect(report.removed).toEqual([]);
        expect(report.failed).toContainEqual({
          error: expect.stringContaining("changed since its facts were read"),
          version: NIGHTLY_1,
        });
        expect(yield* fileSystem.readFileString(join(tree, "sentinel"))).toBe(
          "new",
        );
        expect(yield* fileSystem.exists(saved)).toBe(true);
      }),
  );

  it.effect.each([
    {
      name: "a link to its runtime folder, whose node is missing",
      plant: (world: ReleaseWorld) =>
        FileSystem.FileSystem.use((fileSystem) => {
          const alias = join(world.ambientHome, "runtime-alias");
          return fileSystem
            .symlink(
              join(world.layout.versionsDirectory, NIGHTLY_1, "runtime"),
              alias,
            )
            .pipe(Effect.as(join(alias, "bin", "node")));
        }),
    },
    {
      name: "a dangling link into a version",
      plant: (world: ReleaseWorld) =>
        FileSystem.FileSystem.use((fileSystem) => {
          const alias = join(world.ambientHome, "node-alias");
          return fileSystem
            .symlink(
              join(
                world.layout.versionsDirectory,
                NIGHTLY_1,
                "runtime",
                "bin",
                "node",
              ),
              alias,
            )
            .pipe(Effect.as(alias));
        }),
    },
    {
      name: "a missing path through another version's parent",
      plant: (world: ReleaseWorld) =>
        Effect.succeed(
          [
            world.layout.versionsDirectory,
            NIGHTLY_2,
            "..",
            NIGHTLY_1,
            "runtime",
            "bin",
            "node",
          ].join("/"),
        ),
    },
  ])("removes nothing when the selected Node.js is $name", ({ plant }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded(FOUR);
      const runtime = join(
        world.layout.versionsDirectory,
        NIGHTLY_1,
        "runtime",
      );
      yield* fileSystem.makeDirectory(join(runtime, "bin"), {
        recursive: true,
      });
      yield* fileSystem.writeFileString(join(runtime, "sentinel"), "kept");
      yield* fileSystem.writeFileString(
        world.layout.pointer,
        encodeSelection({
          current: NIGHTLY_3,
          interpreter: yield* plant(world),
          previous: NIGHTLY_2,
          profile: PROFILE,
        }),
      );

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      });

      expect(report.skipped).toContain(
        "Could not resolve the selected Node.js",
      );
      expect(report.removed).toEqual([]);
      expect(yield* names(world.layout.versionsDirectory)).toEqual(FOUR);
      expect(yield* fileSystem.readFileString(join(runtime, "sentinel"))).toBe(
        "kept",
      );
    }),
  );

  it.effect(
    "removes nothing when a version becomes a file before its identity is read",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded(FOUR);
        yield* fileSystem.writeFileString(
          world.layout.pointer,
          encodeSelection({
            current: NIGHTLY_3,
            interpreter: process.execPath,
            previous: NIGHTLY_2,
            profile: PROFILE,
          }),
        );
        const tree = join(world.layout.versionsDirectory, NIGHTLY_1);
        const saved = join(world.ambientHome, "saved");
        const state = { swapped: false };
        const files = fileHooks((call, real) => {
          if (state.swapped || call.method !== "lstat" || call.path !== tree) {
            return Effect.void;
          }
          state.swapped = true;
          return real
            .rename(tree, saved)
            .pipe(Effect.andThen(real.writeFileString(tree, "precious")));
        });

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: homeFacts(world.layout, listUpdates),
        }).pipe(Effect.provide(files));

        expect(state.swapped).toBe(true);
        expect(report.skipped).toContain("is not a folder");
        expect(report.removed).toEqual([]);
        expect(yield* fileSystem.readFileString(tree)).toBe("precious");
      }),
  );

  it.effect("removes no folder put in place of a version it moved aside", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded(FOUR);
      yield* fileSystem.writeFileString(
        world.layout.pointer,
        encodeSelection({
          current: NIGHTLY_3,
          interpreter: process.execPath,
          previous: NIGHTLY_2,
          profile: PROFILE,
        }),
      );
      const saved = join(world.ambientHome, "saved");
      const state = { aside: "" };
      const files = fileHooks((call, real) => {
        const to = call.to ?? "";
        if (
          state.aside !== "" ||
          call.method !== "renamed" ||
          !to.includes(REMOVING_PREFIX)
        ) {
          return Effect.void;
        }
        state.aside = to;
        return real
          .rename(to, saved)
          .pipe(
            Effect.andThen(real.makeDirectory(to)),
            Effect.andThen(real.writeFileString(join(to, "sentinel"), "new")),
          );
      });

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      }).pipe(Effect.provide(files));

      expect(report.removed).toEqual([]);
      expect(report.failed).toContainEqual({
        error: expect.stringContaining("changed since its facts were read"),
        version: NIGHTLY_1,
      });
      expect(
        yield* fileSystem.readFileString(join(state.aside, "sentinel")),
      ).toBe("new");
      expect(yield* fileSystem.exists(saved)).toBe(true);
    }),
  );

  it.effect("touches nothing through a linked versions folder", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded([NIGHTLY_1]);
      yield* useAt(world, NIGHTLY_1);
      const outside = join(world.ambientHome, "outside");
      yield* fileSystem.rename(world.layout.versionsDirectory, outside);
      yield* fileSystem.symlink(outside, world.layout.versionsDirectory);
      const victim = join(outside, `${REMOVING_PREFIX}${NIGHTLY_2}-1a`);
      yield* fileSystem.makeDirectory(victim);

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      });

      expect(report.skipped).toContain("symbolic link");
      expect(yield* fileSystem.exists(victim)).toBe(true);
    }),
  );

  it.effect("leaves a folder or a link that only looks like a leftover", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
      const outside = join(world.ambientHome, "outside");
      yield* fileSystem.makeDirectory(outside);
      const lookalikes = [
        `${REMOVING_PREFIX}user-folder`,
        `${REMOVING_PREFIX}${NIGHTLY_1}-not-a-nonce`,
      ];
      yield* Effect.forEach(
        lookalikes,
        (name) =>
          fileSystem.makeDirectory(join(world.layout.versionsDirectory, name)),
        { discard: true },
      );
      yield* fileSystem.symlink(
        outside,
        join(
          world.layout.versionsDirectory,
          `${REMOVING_PREFIX}${NIGHTLY_1}-1b`,
        ),
      );

      yield* useAt(world, NIGHTLY_2);

      expect(yield* names(world.layout.versionsDirectory)).toEqual(
        [
          `${REMOVING_PREFIX}${NIGHTLY_1}-1b`,
          ...lookalikes,
          NIGHTLY_2,
        ].toSorted(),
      );
      expect(yield* fileSystem.exists(outside)).toBe(true);
    }),
  );

  it.effect(
    "reports a removal that fails partway and finishes it next time",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1]);
        yield* useAt(world, NIGHTLY_1);
        yield* installAt(world, NIGHTLY_2);
        yield* useAt(world, NIGHTLY_2);
        const locked = join(
          world.layout.versionsDirectory,
          NIGHTLY_1,
          "locked",
        );
        yield* fileSystem.makeDirectory(locked);
        yield* fileSystem.writeFileString(join(locked, "file"), "");
        yield* fileSystem.chmod(locked, 0o555);
        yield* installAt(world, NIGHTLY_3);

        const switched = yield* useAt(world, NIGHTLY_3);
        const leftover =
          (yield* names(world.layout.versionsDirectory)).find((name) =>
            name.startsWith(REMOVING_PREFIX),
          ) ?? "";
        yield* fileSystem.chmod(
          join(world.layout.versionsDirectory, leftover, "locked"),
          0o755,
        );
        const next = yield* pruneVersions(world.layout, {
          command: [],
          facts: homeFacts(world.layout, listUpdates),
        });

        expect(switched.pruned?.removed).toEqual([]);
        expect(switched.pruned?.failed).toEqual([
          {
            error: expect.stringContaining("PermissionDenied"),
            version: NIGHTLY_1,
          },
        ]);
        expect(next.failed).toEqual([]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_2,
          NIGHTLY_3,
        ]);
      }),
  );
});
