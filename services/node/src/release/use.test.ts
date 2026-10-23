import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import { type NodeCliIo, runNodeCli } from "../command-line/index.js";
import { acquireProcessOwnedLock, ProfilePaths } from "../runtime/index.js";
import { LATEST_SCHEMA_VERSION } from "../storage/schema/index.js";
import { crashingFileSystem } from "../testing/crashing-file-system.js";
import {
  editedChecksum,
  futureMigration,
  leavingUntouched,
  migratedTo,
  writeDatabase,
} from "../testing/database-files.js";
import {
  CANARY_2,
  fakeAssets,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  type ReleaseWorld,
  releaseWorld,
  setVerdict,
  spawnerLayer,
} from "../testing/release-fixture.js";

import { runProcess } from "./child-process.js";
import { installRelease } from "./install.js";
import { encodeSelection, POINTER_FORMAT } from "./layout.js";
import { readStatus } from "./store.js";
import {
  decodeStateCheckOutput,
  type UseConfirmation,
  useRelease,
} from "./use.js";

const PROFILE = "default";
const none: UseConfirmation = { kind: "none" };
const yes: UseConfirmation = { kind: "yes" };

const releases = new Map(
  [NIGHTLY_1, NIGHTLY_2, CANARY_2].map(
    (version) => [version, fakeAssets(version)] as const,
  ),
);
const tags = { canary: CANARY_2, nightly: NIGHTLY_2 };

const seeded = (
  versions: readonly string[] = [NIGHTLY_1, NIGHTLY_2, CANARY_2],
) =>
  Effect.gen(function* () {
    const world = yield* releaseWorld();
    yield* Effect.forEach(
      versions,
      (request) =>
        installRelease({
          layout: world.layout,
          platform: "darwin-arm64",
          request,
        }).pipe(
          Effect.provide(fakeSource(releases, tags)),
          Effect.provide(platformLayer),
          Effect.provide(world.configuration),
        ),
      { discard: true },
    );
    return world;
  });

const useOn = (
  world: ReleaseWorld,
  request: {
    readonly confirmation: UseConfirmation;
    readonly profile?: string;
    readonly target: string;
  },
  services?: Layer.Layer<ChildProcessSpawner | FileSystem.FileSystem>,
) =>
  useRelease({
    profile: PROFILE,
    ...request,
    interpreter: process.execPath,
    layout: world.layout,
    runtimeRootOverride: world.runtimeRoot,
  }).pipe(
    Effect.provide(services ?? platformLayer),
    Effect.provide(world.configuration),
  );

const use = (
  world: ReleaseWorld,
  target: string,
  confirmation: UseConfirmation = yes,
) => useOn(world, { confirmation, target });

const refusalOf = <TSuccess, TError>(effect: Effect.Effect<TSuccess, TError>) =>
  Effect.flip(effect);

const selectionOf = (world: ReleaseWorld) =>
  readStatus(world.layout).pipe(
    Effect.provide(platformLayer),
    Effect.map(({ selection }) => selection),
  );

const pointerOf = (world: ReleaseWorld) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readFileString(world.layout.pointer),
  );

const names = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(path),
  ).pipe(
    Effect.map((entries) => entries.toSorted()),
    Effect.orElseSucceed((): string[] => []),
  );

const databasePathOf = (world: ReleaseWorld) =>
  ProfilePaths.use((paths) =>
    paths.locateDatabase({
      profile: PROFILE,
      runtimeRootOverride: world.runtimeRoot,
    }),
  ).pipe(Effect.provide(ProfilePaths.layer));

const holdProfile = (world: ReleaseWorld) =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths.use((profilePaths) =>
      profilePaths.resolve({
        profile: PROFILE,
        runtimeRootOverride: world.runtimeRoot,
      }),
    ).pipe(Effect.provide(ProfilePaths.layer));
    return yield* acquireProcessOwnedLock(paths.lockPath, {
      instanceId: "node-1",
      pid: process.pid,
      startedAt: "2026-10-23T00:00:00.000Z",
    });
  });

const crashingServices = (allowed: number) => {
  const crashing = crashingFileSystem(allowed);
  return {
    operations: crashing.operations,
    services: Layer.mergeAll(
      crashing.layer.pipe(Layer.provide(NodeFileSystem.layer)),
      spawnerLayer,
    ),
  };
};

const launch = (
  world: ReleaseWorld,
  program: string,
  arguments_: readonly string[],
) =>
  runProcess(
    program,
    ChildProcess.make(join(world.layout.binDirectory, program), arguments_, {
      env: {
        ["NODE_OPTIONS"]: "--max-old-space-size=1",
        ["PATH"]: "/usr/bin:/bin",
      },
      extendEnv: false,
      stdin: "ignore",
    }),
    "20 seconds",
  ).pipe(Effect.provide(platformLayer));

layer(platformLayer)("maia-node release use", (it) => {
  it.effect(
    "a preview names the plan and changes nothing, not even a lock",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();

        const result = yield* leavingUntouched(
          world.home,
          leavingUntouched(world.runtimeRoot, use(world, NIGHTLY_1, none)),
        );

        expect(result.applied).toBe(false);
        expect(result.plan).toMatchObject({
          interpreter: process.execPath,
          profile: PROFILE,
          state: { verdict: "absent" },
          to: NIGHTLY_1,
          unchanged: false,
        });
        expect(result.plan.from).toBeUndefined();
        expect(result.plan.digest).toMatch(/^[0-9a-f]{64}$/u);
        expect(result.plan.artifacts.tarballs).toHaveLength(5);
        expect(yield* selectionOf(world)).toBeUndefined();
      }),
  );

  it.effect(
    "applies with --yes: launchers, then the pointer, and keeps the previous version",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();

        const first = yield* use(world, NIGHTLY_1);
        expect(first.applied).toBe(true);
        expect(yield* selectionOf(world)).toEqual({
          current: NIGHTLY_1,
          interpreter: process.execPath,
          profile: PROFILE,
        });
        const second = yield* use(world, NIGHTLY_2);
        expect(second.plan.from).toBe(NIGHTLY_1);
        expect(yield* selectionOf(world)).toEqual({
          current: NIGHTLY_2,
          interpreter: process.execPath,
          previous: NIGHTLY_1,
          profile: PROFILE,
        });
        expect(yield* names(world.layout.binDirectory)).toEqual([
          "maia",
          "maia-node",
        ]);
        expect(
          (yield* fileSystem.stat(join(world.layout.binDirectory, "maia-node")))
            .mode & 0o777,
        ).toBe(0o755);
        expect(yield* names(world.layout.locksDirectory)).toEqual([]);
      }),
  );

  it.effect(
    "switches back with previous, and the two versions swap places",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* use(world, NIGHTLY_1);
        yield* use(world, NIGHTLY_2);

        const back = yield* use(world, "previous");

        expect(back.plan.to).toBe(NIGHTLY_1);
        expect(yield* selectionOf(world)).toMatchObject({
          current: NIGHTLY_1,
          previous: NIGHTLY_2,
        });
      }),
  );

  it.effect("refuses previous when no version was replaced", () =>
    Effect.gen(function* () {
      const world = yield* seeded();
      yield* use(world, NIGHTLY_1);

      const error = yield* refusalOf(use(world, "previous"));

      expect(error).toMatchObject({ code: "release_refused" });
      expect(error.message).toContain("previous");
    }),
  );

  it.effect("picks the newest installed build for nightly and canary", () =>
    Effect.gen(function* () {
      const world = yield* seeded();
      expect((yield* use(world, "nightly", none)).plan.to).toBe(NIGHTLY_2);
      expect((yield* use(world, "canary", none)).plan.to).toBe(CANARY_2);
    }),
  );

  it.effect("refuses a channel with no installed build", () =>
    Effect.gen(function* () {
      const world = yield* seeded([NIGHTLY_1]);
      const error = yield* refusalOf(use(world, "canary", none));
      expect(error.message).toContain("release install canary");
    }),
  );

  it.effect("refuses a version that is not installed", () =>
    Effect.gen(function* () {
      const world = yield* seeded([NIGHTLY_1]);
      const error = yield* refusalOf(use(world, NIGHTLY_2));
      expect(error.message).toContain("not installed");
      expect(yield* selectionOf(world)).toBeUndefined();
    }),
  );

  ["1.0.0", "next", "latest", "stable", "0.1.0-rc.1"].forEach((target) => {
    it.effect(`refuses ${target} without looking at the profile`, () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);
        const error = yield* leavingUntouched(
          world.home,
          refusalOf(use(world, target)),
        );
        expect(error).toMatchObject({ code: "release_refused" });
      }),
    );
  });

  it.effect(
    "binds a confirmation to the plan digest it was previewed with",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        const preview = yield* use(world, NIGHTLY_1, none);

        const applied = yield* use(world, NIGHTLY_1, {
          digest: preview.plan.digest,
          kind: "digest",
        });

        expect(applied.applied).toBe(true);
        expect(applied.plan.digest).toBe(preview.plan.digest);
      }),
  );

  it.effect(
    "refuses a digest that belongs to another plan and changes nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        const other = yield* use(world, NIGHTLY_2, none);

        const error = yield* refusalOf(
          use(world, NIGHTLY_1, { digest: other.plan.digest, kind: "digest" }),
        );

        expect(error.message).toContain("plan changed");
        expect(yield* selectionOf(world)).toBeUndefined();
        expect(yield* names(world.layout.binDirectory)).toEqual([]);
      }),
  );

  it.effect(
    "refuses a digest after the profile's data changed since the preview",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        const preview = yield* use(world, NIGHTLY_1, none);
        const database = yield* databasePathOf(world);
        yield* fileSystem.makeDirectory(dirname(database), {
          mode: 0o700,
          recursive: true,
        });
        yield* fileSystem.writeFileString(database, "rows");

        const error = yield* refusalOf(
          use(world, NIGHTLY_1, {
            digest: preview.plan.digest,
            kind: "digest",
          }),
        );

        expect(error.message).toContain("plan changed");
        expect(yield* selectionOf(world)).toBeUndefined();
      }),
  );

  it.effect(
    "puts the target's artifact digests in the plan, so changed files change the digest",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        const before = yield* use(world, NIGHTLY_1, none);
        const recordPath = join(
          world.layout.versionsDirectory,
          NIGHTLY_1,
          ".maia-installed.json",
        );
        const record = JSON.parse(yield* fileSystem.readFileString(recordPath));
        yield* fileSystem.writeFileString(
          recordPath,
          `${JSON.stringify({ ...record, projectSha256: "b".repeat(64) })}\n`,
        );

        const after = yield* use(world, NIGHTLY_1, none);

        expect(after.plan.artifacts.projectSha256).toBe("b".repeat(64));
        expect(after.plan.digest).not.toBe(before.plan.digest);
      }),
  );

  const readable = [
    ["absent", undefined],
    ["readable", LATEST_SCHEMA_VERSION],
  ] as const;
  readable.forEach(([verdict, schemaVersion]) => {
    it.effect(`allows a profile that is ${verdict}`, () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* setVerdict(world, verdict, schemaVersion);

        const result = yield* use(world, NIGHTLY_1);

        expect(result.plan.state).toMatchObject({ verdict });
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_1);
      }),
    );
  });

  const refusedVerdicts = [
    "migrates",
    "newer",
    "diverged",
    "unreadable",
  ] as const;
  refusedVerdicts.forEach((verdict) => {
    it.effect(
      `refuses a profile that ${verdict} for the target, names the verdict and changes nothing`,
      () =>
        Effect.gen(function* () {
          const world = yield* seeded();
          yield* use(world, NIGHTLY_1);
          yield* setVerdict(world, verdict, 7);
          const pointer = yield* FileSystem.FileSystem.use((fileSystem) =>
            fileSystem.readFileString(world.layout.pointer),
          );

          const error = yield* refusalOf(use(world, NIGHTLY_2));
          const preview = yield* refusalOf(use(world, NIGHTLY_2, none));

          expect(error.message).toContain(verdict);
          expect(error.message).toContain("Nothing was changed");
          expect(preview.message).toContain(verdict);
          expect(error).toMatchObject({ code: "release_refused" });
          expect(
            yield* FileSystem.FileSystem.use((fileSystem) =>
              fileSystem.readFileString(world.layout.pointer),
            ),
          ).toBe(pointer);
          expect(yield* names(world.layout.locksDirectory)).toEqual([]);
        }),
    );
  });

  it.effect(
    "binds the home to one profile and refuses any other, in a preview and when applying",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* use(world, NIGHTLY_1);
        const pointer = yield* pointerOf(world);
        const other = (confirmation: UseConfirmation) =>
          leavingUntouched(
            world.runtimeRoot,
            leavingUntouched(
              world.home,
              refusalOf(
                useOn(world, {
                  confirmation,
                  profile: "other",
                  target: NIGHTLY_2,
                }),
              ),
            ),
          );

        const refusals = [yield* other(none), yield* other(yes)];

        refusals.forEach((error) => {
          expect(error).toMatchObject({ code: "release_refused" });
          expect(error.message).toContain(PROFILE);
          expect(error.message).toContain("other");
        });
        expect(yield* pointerOf(world)).toBe(pointer);
      }),
  );

  it.effect("keeps the bound profile through a switch to previous", () =>
    Effect.gen(function* () {
      const world = yield* seeded();
      yield* use(world, NIGHTLY_1);
      yield* use(world, NIGHTLY_2);
      yield* use(world, "previous");
      expect(yield* selectionOf(world)).toMatchObject({ profile: PROFILE });
    }),
  );

  it.effect(
    "refuses a target build that does not declare the start guard, and changes nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* setVerdict(world, "unguarded");

        const refusals = [
          yield* refusalOf(use(world, NIGHTLY_1, none)),
          yield* refusalOf(use(world, NIGHTLY_1)),
        ];

        refusals.forEach((error) => {
          expect(error).toMatchObject({ code: "release_refused" });
          expect(error.message).toContain(NIGHTLY_1);
          expect(error.message).toContain("start guard");
        });
        expect(yield* selectionOf(world)).toBeUndefined();
        expect(yield* names(world.layout.binDirectory)).toEqual([]);
      }),
  );

  it.effect(
    "refuses a bin/ that is a symbolic link and writes nothing through it",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        const elsewhere = join(world.ambientHome, "elsewhere");
        yield* fileSystem.makeDirectory(elsewhere, { mode: 0o700 });
        yield* fileSystem.symlink(elsewhere, world.layout.binDirectory);

        const error = yield* refusalOf(use(world, NIGHTLY_1));

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("bin/");
        expect(error.message).toContain("symbolic link");
        expect(yield* names(elsewhere)).toEqual([]);
        expect(yield* selectionOf(world)).toBeUndefined();
      }),
  );

  it.effect("refuses a bin/ that other users can enter", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* seeded();
      yield* fileSystem.makeDirectory(world.layout.binDirectory, {
        mode: 0o700,
      });
      yield* fileSystem.chmod(world.layout.binDirectory, 0o755);

      const error = yield* refusalOf(use(world, NIGHTLY_1));

      expect(error.message).toContain("bin/");
      expect(error.message).toContain("private");
      expect(yield* names(world.layout.binDirectory)).toEqual([]);
      expect(yield* selectionOf(world)).toBeUndefined();
    }),
  );

  it.effect("refuses a target build that cannot run state check", () =>
    Effect.gen(function* () {
      const world = yield* seeded();
      yield* setVerdict(world, "legacy");

      const error = yield* refusalOf(use(world, NIGHTLY_1));

      expect(error.message).toContain("state check");
      expect(yield* selectionOf(world)).toBeUndefined();
    }),
  );

  it.effect(
    "refuses a pointer of an unknown format before it writes anything",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        yield* fileSystem.writeFileString(
          world.layout.pointer,
          encodeSelection({
            current: NIGHTLY_1,
            interpreter: process.execPath,
            profile: PROFILE,
          }).replace(POINTER_FORMAT, "maia.release-current/v2"),
        );

        const error = yield* leavingUntouched(
          world.home,
          refusalOf(use(world, NIGHTLY_2)),
        );

        expect(error.message).toContain("maia.release-current/v2");
        expect(yield* names(world.layout.binDirectory)).toEqual([]);
      }),
  );

  it.effect(
    "stops with node_running while a Node holds the profile, and changes nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* use(world, NIGHTLY_1);
        const held = yield* holdProfile(world);
        const pointer = yield* FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.readFileString(world.layout.pointer),
        );

        const error = yield* refusalOf(use(world, NIGHTLY_2));
        yield* held.release;

        expect(error).toMatchObject({ code: "node_running", retryable: true });
        expect(
          yield* FileSystem.FileSystem.use((fileSystem) =>
            fileSystem.readFileString(world.layout.pointer),
          ),
        ).toBe(pointer);
        expect(yield* names(world.layout.locksDirectory)).toEqual([]);
      }),
  );

  it.effect("applies once the Node has stopped", () =>
    Effect.gen(function* () {
      const world = yield* seeded();
      const held = yield* holdProfile(world);
      yield* refusalOf(use(world, NIGHTLY_1));
      yield* held.release;

      expect((yield* use(world, NIGHTLY_1)).applied).toBe(true);
    }),
  );

  it.effect(
    "gives a retryable refusal while another release command holds the install lock",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        const held = yield* acquireProcessOwnedLock(world.layout.installLock, {
          instanceId: "install-1",
          pid: process.pid,
          startedAt: "2026-10-23T00:00:00.000Z",
        });

        const error = yield* refusalOf(use(world, NIGHTLY_1));
        yield* held.release;

        expect(error).toMatchObject({
          code: "release_refused",
          retryable: true,
        });
        expect(yield* selectionOf(world)).toBeUndefined();
      }),
  );

  it.effect(
    "selecting the selected version again changes the pointer not at all",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        yield* use(world, NIGHTLY_1);
        yield* use(world, NIGHTLY_2);
        const pointer = yield* fileSystem.readFileString(world.layout.pointer);

        const again = yield* use(world, NIGHTLY_2);

        expect(again).toMatchObject({
          applied: false,
          plan: { unchanged: true },
        });
        expect(yield* fileSystem.readFileString(world.layout.pointer)).toBe(
          pointer,
        );
      }),
  );

  it.effect(
    "selecting the selected version again repairs a missing launcher",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        yield* use(world, NIGHTLY_1);
        yield* fileSystem.remove(join(world.layout.binDirectory, "maia"));

        yield* use(world, NIGHTLY_1);

        expect(yield* names(world.layout.binDirectory)).toEqual([
          "maia",
          "maia-node",
        ]);
      }),
  );

  it.effect(
    "the stable launcher runs the selected version, and the next one after a switch",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* use(world, NIGHTLY_1);
        expect((yield* launch(world, "maia-node", ["--version"])).stdout).toBe(
          `${NIGHTLY_1}\n`,
        );
        yield* use(world, NIGHTLY_2);
        expect((yield* launch(world, "maia-node", ["--version"])).stdout).toBe(
          `${NIGHTLY_2}\n`,
        );
        expect((yield* launch(world, "maia", ["--version"])).stdout).toBe(
          `${NIGHTLY_2}\n`,
        );
        yield* use(world, "previous");
        expect((yield* launch(world, "maia-node", ["--version"])).stdout).toBe(
          `${NIGHTLY_1}\n`,
        );
      }),
  );

  it.effect(
    "concurrent switches leave one whole selection and a consistent previous version",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded();
        yield* use(world, CANARY_2);

        const exits = yield* Effect.all(
          [NIGHTLY_1, NIGHTLY_2, NIGHTLY_1, NIGHTLY_2].map((target) =>
            Effect.exit(use(world, target)),
          ),
          { concurrency: "unbounded" },
        );

        expect(exits.some((exit) => Exit.isSuccess(exit))).toBe(true);
        exits.forEach((exit) => {
          if (Exit.isFailure(exit))
            expect(JSON.stringify(exit.cause)).toContain('retryable":true');
        });
        const selection = yield* selectionOf(world);
        expect([NIGHTLY_1, NIGHTLY_2]).toContain(selection?.current);
        expect(selection?.previous).toBeDefined();
        expect(yield* names(world.layout.locksDirectory)).toEqual([]);
        expect(
          (yield* names(world.layout.root)).filter((name) =>
            name.includes(".new-"),
          ),
        ).toEqual([]);
      }),
  );

  const crashLoop = (first: boolean) =>
    Effect.gen(function* () {
      const probe = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
      if (!first) yield* use(probe, NIGHTLY_1);
      const counting = crashingServices(Number.POSITIVE_INFINITY);
      const target = first ? NIGHTLY_1 : NIGHTLY_2;
      yield* useOn(probe, { confirmation: yes, target }, counting.services);
      const steps = counting.operations();
      expect(steps).toBeGreaterThanOrEqual(3);

      yield* Effect.forEach(
        Array.from({ length: steps }, (_, allowed) => allowed),
        (allowed) =>
          Effect.gen(function* () {
            const world = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
            if (!first) yield* use(world, NIGHTLY_1);
            const exit = yield* Effect.exit(
              useOn(
                world,
                { confirmation: yes, target },
                crashingServices(allowed).services,
              ),
            );
            expect(Exit.isFailure(exit)).toBe(true);

            const found = yield* selectionOf(world);
            const wholeOld = first
              ? found === undefined
              : found?.current === NIGHTLY_1 && found.previous === undefined;
            const wholeNew = first
              ? found?.current === NIGHTLY_1
              : found?.current === NIGHTLY_2 && found.previous === NIGHTLY_1;
            expect(wholeOld || wholeNew).toBe(true);
            if (wholeNew) {
              expect(yield* names(world.layout.binDirectory)).toEqual([
                "maia",
                "maia-node",
              ]);
            }

            yield* use(world, target);
            expect(yield* selectionOf(world)).toMatchObject(
              first
                ? { current: NIGHTLY_1 }
                : { current: NIGHTLY_2, previous: NIGHTLY_1 },
            );
            expect(yield* names(world.layout.binDirectory)).toEqual([
              "maia",
              "maia-node",
            ]);
            expect(
              (yield* names(world.layout.root)).filter((name) =>
                name.includes(".new-"),
              ),
            ).toEqual([]);
          }),
        { discard: true },
      );
    });

  it.effect(
    "a crash at any step of the first selection leaves none or the new one, and a rerun completes",
    () => crashLoop(true),
    60_000,
  );

  it.effect(
    "a crash at any step of a switch leaves the old or the new selection whole, and a rerun completes",
    () => crashLoop(false),
    60_000,
  );
});

const run = (root: string) =>
  Effect.gen(function* () {
    const out: string[] = [];
    const errors: string[] = [];
    const io: NodeCliIo = {
      stderr: (text) => void errors.push(text),
      stdout: (text) => void out.push(text),
    };
    yield* runNodeCli(["state", "check", "--profile", PROFILE, "--json"], {
      io,
      runtimeRootOverride: root,
      version: "0.1.0-canary.2",
    });
    return out.join("");
  });

layer(platformLayer)("the state check contract", (it) => {
  const databases = [
    ["absent", undefined],
    ["readable", migratedTo(LATEST_SCHEMA_VERSION)],
    ["migrates", migratedTo(LATEST_SCHEMA_VERSION - 1)],
    ["newer", futureMigration],
    ["diverged", editedChecksum],
  ] as const;
  databases.forEach(([verdict, prepare]) => {
    it.effect(
      `decodes the real output of a build that finds the profile ${verdict}`,
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const root = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "maia-contract-",
          });
          const path = yield* ProfilePaths.use((paths) =>
            paths.locateDatabase({
              profile: PROFILE,
              runtimeRootOverride: root,
            }),
          ).pipe(Effect.provide(ProfilePaths.layer));
          if (prepare !== undefined) {
            yield* fileSystem.makeDirectory(dirname(path), {
              mode: 0o700,
              recursive: true,
            });
            yield* writeDatabase(path, prepare);
          }

          const decoded = yield* decodeStateCheckOutput(yield* run(root));

          expect(decoded.result.profiles[0].database.verdict).toBe(verdict);
          expect(decoded.result.version).toBe("0.1.0-canary.2");
          expect(decoded.result.startGuard).toBe(true);
        }),
    );
  });
});
