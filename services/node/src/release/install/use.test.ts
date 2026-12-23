import { dirname, join } from "node:path";

import { layer } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, FileSystem, type Layer } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { describe, expect, vi } from "vitest";

import { type NodeCliIo, runNodeCli } from "../../command-line/index.js";
import { acquireProcessOwnedLock, ProfilePaths } from "../../runtime/index.js";
import { LATEST_SCHEMA_VERSION } from "../../storage/schema/index.js";
import {
  editedChecksum,
  futureMigration,
  leavingUntouched,
  migratedTo,
  scopedConnection,
  writeDatabase,
} from "../../testing/database-files.js";
import {
  CANARY_2,
  crashingServices,
  databasePathOf,
  holdProfile,
  names,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  PROFILE,
  type ReleaseWorld,
  seeded,
  selectionOf,
  setVerdict,
} from "../../testing/release-fixture.js";
import { runProcess } from "../base/index.js";
import { encodeSelection, POINTER_FORMAT } from "../base/index.js";

import {
  decodeStateCheckOutput,
  type UseConfirmation,
  useRelease,
} from "./use.js";

// Each test selects a release through real child processes: about 1 s idle, 6 s under gate load.
vi.setConfig({ testTimeout: 20_000 });

const none: UseConfirmation = { kind: "none" };
const yes: UseConfirmation = { kind: "yes" };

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

const pointerOf = (world: ReleaseWorld) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readFileString(world.layout.pointer),
  );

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
        expect(result.plan.artifacts.tarballs).toHaveLength(6);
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
    ["migrates", LATEST_SCHEMA_VERSION - 1],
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

  const refusedVerdicts = ["newer", "diverged", "unreadable"] as const;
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
        // NIGHTLY_1 first: as the previous version, it stays installed after the switch to CANARY_2.
        yield* use(world, NIGHTLY_1);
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

/** The schema version of the database at `path`, read without writing. */
const schemaOf = (path: string) =>
  Effect.scoped(
    Effect.map(scopedConnection(path, { readOnly: true }), (database) =>
      Number(database.prepare("PRAGMA user_version").get()?.user_version),
    ),
  );

const BEFORE = LATEST_SCHEMA_VERSION - 1;
const BACKUP = `migration-v${String(BEFORE)}-${"a".repeat(32)}.sqlite`;

/**
 * A profile at `BEFORE` that ran NIGHTLY_1 and switched to NIGHTLY_2, which
 * migrates it: the switch takes a restore point, and NIGHTLY_2's first start
 * backs the data up and migrates it to the latest schema, as a Node does.
 */
const migratedByNightly2 = (backup: boolean) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const world = yield* seeded();
    const database = yield* databasePathOf(world);
    yield* fileSystem.makeDirectory(
      join(dirname(database), "migration-backups"),
      {
        mode: 0o700,
        recursive: true,
      },
    );
    yield* writeDatabase(database, migratedTo(BEFORE));
    yield* setVerdict(world, "readable", BEFORE);
    yield* use(world, NIGHTLY_1);
    yield* setVerdict(world, "migrates", BEFORE);
    const forward = yield* use(world, NIGHTLY_2);
    if (backup) {
      yield* fileSystem.copyFile(
        database,
        join(dirname(database), "migration-backups", BACKUP),
      );
    }
    yield* writeDatabase(database, migratedTo(LATEST_SCHEMA_VERSION));
    yield* setVerdict(world, "newer", LATEST_SCHEMA_VERSION);
    return { database, forward, world };
  });

layer(platformLayer)("release use across a migration", (it) => {
  describe("a switch to a release that migrates", () => {
    it.effect(
      "selects it and records the restore point: the release it came from and the schema version of the data",
      () =>
        Effect.gen(function* () {
          const { forward, world } = yield* migratedByNightly2(true);

          expect(forward.plan.state.verdict).toBe("migrates");
          expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
          const marker = yield* FileSystem.FileSystem.use((fileSystem) =>
            fileSystem.readFileString(join(world.home, ".restore-point")),
          );
          expect(marker.split("\n")).toEqual([
            "databases=1",
            `version=${String(BEFORE)}`,
            `release=${NIGHTLY_1}`,
            `to=${NIGHTLY_2}`,
            `state=${dirname(yield* databasePathOf(world))}`,
            "end",
            "",
          ]);
        }),
    );
  });

  describe("release use previous on data the newer build migrated", () => {
    it.effect(
      "plans the backup in the preview, restores it, keeps the migrated data and switches back",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const { database, world } = yield* migratedByNightly2(true);

          const preview = yield* use(world, "previous", none);
          expect(preview.plan.restore).toEqual({
            backup: BACKUP,
            schemaVersion: BEFORE,
          });
          expect(yield* schemaOf(database)).toBe(LATEST_SCHEMA_VERSION);

          const back = yield* use(world, "previous");

          const sidecars = (folder: string) =>
            Effect.map(fileSystem.readDirectory(folder), (found) =>
              found.filter((name) => /-(?:shm|wal)$/u.test(name)).sort(),
            );
          const backups = join(dirname(database), "migration-backups");
          const kept = (yield* fileSystem.readDirectory(backups)).find((name) =>
            name.startsWith("rolled-back-"),
          );
          const keptFolder = join(backups, kept ?? "missing");
          const liveWal = `${database}-wal`;
          expect(
            (yield* fileSystem.exists(liveWal))
              ? Number((yield* fileSystem.stat(liveWal)).size)
              : 0,
          ).toBe(0);
          expect(yield* sidecars(keptFolder)).toEqual([
            "maia.sqlite-shm",
            "maia.sqlite-wal",
          ]);
          expect(back.plan.to).toBe(NIGHTLY_1);
          expect(back.restored).toContain(`migration-backups/${BACKUP}`);
          expect(back.restored).toContain(`migration-backups/${kept ?? ""}`);
          expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_1);
          expect(yield* schemaOf(database)).toBe(BEFORE);
          expect(yield* schemaOf(join(keptFolder, "maia.sqlite"))).toBe(
            LATEST_SCHEMA_VERSION,
          );
        }),
    );

    it.effect("refuses without the backup, says why, and changes nothing", () =>
      Effect.gen(function* () {
        const { database, world } = yield* migratedByNightly2(false);
        const pointer = yield* pointerOf(world);

        const error = yield* refusalOf(use(world, "previous"));

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("cannot restore it");
        expect(error.message).toContain("backup");
        expect(error.message).toContain("Nothing was changed");
        expect(yield* pointerOf(world)).toBe(pointer);
        expect(yield* schemaOf(database)).toBe(LATEST_SCHEMA_VERSION);
      }),
    );
  });

  it.effect(
    "gives the target's state check the state location the Node uses, XDG_STATE_HOME included",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded();
        const stateHome = join(world.ambientHome, "xdg-state");
        yield* fileSystem.makeDirectory(stateHome, { recursive: true });
        yield* fileSystem.writeFileString(
          join(stateHome, "verdict"),
          "diverged 7\n",
        );

        const error = yield* refusalOf(
          useRelease({
            confirmation: yes,
            interpreter: process.execPath,
            layout: world.layout,
            profile: PROFILE,
            runtimeRootOverride: world.runtimeRoot,
            target: NIGHTLY_1,
          }).pipe(
            Effect.provide(platformLayer),
            Effect.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: {
                    ["HOME"]: world.ambientHome,
                    ["XDG_STATE_HOME"]: stateHome,
                  },
                }),
              ),
            ),
          ),
        );

        expect(error.message).toContain("diverged");
        expect(yield* selectionOf(world)).toBeUndefined();
      }),
  );
});
