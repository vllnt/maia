import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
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
  spawnerLayer,
  spawnerWithoutProcessList,
  stopProcess,
} from "../testing/release-fixture.js";

import { installRelease } from "./install.js";
import { programPath } from "./layout.js";
import { keepersOf, pruneVersions, REMOVING_PREFIX } from "./prune.js";
import { homeFacts } from "./store.js";
import { listUpdates } from "./update-record.js";
import { useRelease } from "./use.js";

// Each test installs and selects up to four releases through real child processes: about 2 s idle, 10 s under gate load.
vi.setConfig({ testTimeout: 40_000 });

const FOUR = [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, NIGHTLY_4];

type Files = Layer.Layer<FileSystem.FileSystem | Spawner>;

const installAt = (
  world: ReleaseWorld,
  version: string,
  files: Files = platformLayer,
) =>
  installRelease({
    layout: world.layout,
    listUpdates,
    platform: "darwin-arm64",
    request: version,
  }).pipe(
    Effect.provide(fakeSource(fakeReleases, FAKE_TAGS)),
    Effect.provide(files),
    Effect.provide(world.configuration),
  );

const useAt = (
  world: ReleaseWorld,
  target: string,
  options: { readonly files?: Files; readonly interpreter?: string } = {},
) =>
  useRelease({
    confirmation: { kind: "yes" },
    interpreter: options.interpreter ?? process.execPath,
    layout: world.layout,
    profile: PROFILE,
    runtimeRootOverride: world.runtimeRoot,
    target,
  }).pipe(
    Effect.provide(options.files ?? platformLayer),
    Effect.provide(world.configuration),
  );

/** Installs and selects each of the four versions in turn, as the updater does, and returns the last switch. */
const updateThroughFour = (
  world: ReleaseWorld,
  options: { readonly files?: Files; readonly interpreter?: string } = {},
) =>
  Effect.gen(function* () {
    yield* useAt(world, NIGHTLY_1, options);
    yield* Effect.forEach(
      [NIGHTLY_2, NIGHTLY_3],
      (version) =>
        installAt(world, version, options.files).pipe(
          Effect.andThen(useAt(world, version, options)),
        ),
      { discard: true },
    );
    yield* installAt(world, NIGHTLY_4, options.files);
    return yield* useAt(world, NIGHTLY_4, options);
  });

/** A process that runs the Node bundle of `version` in this home, as a started Node does, until its scope closes. */
const runningNodeOf = (world: ReleaseWorld, version: string) =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make(
        "sh",
        [
          "-c",
          "sleep 60; :",
          "sh",
          programPath(world.layout, version, "maia-node"),
        ],
        { stderr: "ignore", stdin: "ignore", stdout: "ignore" },
      ),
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
      const node = yield* runningNodeOf(world, NIGHTLY_1);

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
        expect(last.pruned?.kept).toContainEqual({
          reason: expect.stringContaining("not removed"),
          version: NIGHTLY_2,
        });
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
});
