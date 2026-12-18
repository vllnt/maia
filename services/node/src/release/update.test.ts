import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Cause, Effect, Exit, FileSystem, Layer, PlatformError } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { LATEST_SCHEMA_VERSION } from "../storage/schema/index.js";
import { migratedTo, writeDatabase } from "../testing/database-files.js";
import {
  CANARY_2,
  crashingServices,
  databasePathOf,
  fakeReleases,
  fakeSource,
  holdProfile,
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
  setVerdict,
  type SourceCalls,
  spawnerLayer,
} from "../testing/release-fixture.js";
import {
  copyingUpdatesAfterListing,
  swappingUpdates,
  troubledUpdates,
} from "../testing/updates-file-system.js";

import { FreeSpace } from "./disk/index.js";
import { installRelease } from "./install.js";
import { encodeSelection } from "./layout.js";
import { pruneVersions, REMOVING_PREFIX } from "./prune.js";
import type { ReleaseSource } from "./source.js";
import { homeFacts, STAGING_PREFIX, withInstallLock } from "./store.js";
import {
  COMMIT_BYTES,
  INSTALL_PEAK_BYTES,
  RESERVE_BYTES,
  type UpdateConfirmation,
  updateRelease,
} from "./update.js";
import { type Actor, listUpdates, writeUpdate } from "./update-record.js";
import { useRelease, withProfileLock } from "./use.js";

// Each test installs and selects releases through real child processes, so a test gets more time than the default before it counts as hung.
vi.setConfig({ testTimeout: 40_000 });

const ACTOR: Actor = { name: "tester", uid: 501 };
const INTRUDER: Actor = { name: "intruder", uid: 502 };
const none: UpdateConfirmation = { kind: "none" };
const yes: UpdateConfirmation = { kind: "yes" };
const MIB = 1024 * 1024;
const FIRST_FIT = INSTALL_PEAK_BYTES + 3 * COMMIT_BYTES + RESERVE_BYTES;
const INSTALLED_FIT = 3 * COMMIT_BYTES + RESERVE_BYTES;

/** `<id>:<digest>` as a preview prints it. */
const confirming = (confirmation: string | undefined): UpdateConfirmation => {
  const [id = "", digest = ""] = (confirmation ?? "").split(":");
  return { digest, id, kind: "id" };
};

const spaceOf = (available: (path: string) => number) =>
  Layer.succeed(
    FreeSpace,
    FreeSpace.of({ available: (path) => Effect.succeed(available(path)) }),
  );
const ample = spaceOf(() => Number.MAX_SAFE_INTEGER);

type Setup = {
  readonly actor?: Actor;
  readonly calls?: SourceCalls;
  readonly files?: Layer.Layer<ChildProcessSpawner | FileSystem.FileSystem>;
  readonly profile?: string;
  readonly runtimeRoot?: string;
  readonly source?: Layer.Layer<ReleaseSource>;
  readonly space?: Layer.Layer<FreeSpace>;
};

const updateOn =
  (world: ReleaseWorld) =>
  (request: string, confirmation: UpdateConfirmation, setup: Setup = {}) =>
    updateRelease({
      actor: setup.actor ?? ACTOR,
      confirmation,
      interpreter: process.execPath,
      layout: world.layout,
      platform: "darwin-arm64",
      profile: setup.profile ?? PROFILE,
      request,
      runtimeRootOverride: setup.runtimeRoot ?? world.runtimeRoot,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          setup.files ?? platformLayer,
          setup.space ?? ample,
          setup.source ??
            fakeSource(
              fakeReleases,
              { canary: CANARY_2, nightly: NIGHTLY_2 },
              setup.calls,
            ),
        ),
      ),
      Effect.provide(world.configuration),
    );

const useAt = (
  world: ReleaseWorld,
  target: string,
  files: Layer.Layer<
    ChildProcessSpawner | FileSystem.FileSystem
  > = platformLayer,
) =>
  useRelease({
    confirmation: yes,
    interpreter: process.execPath,
    layout: world.layout,
    profile: PROFILE,
    runtimeRootOverride: world.runtimeRoot,
    target,
  }).pipe(Effect.provide(files), Effect.provide(world.configuration));

/** Makes `link` a symbolic link to `target`, replacing any link there. */
const pointLink = (link: string, target: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem
      .remove(link, { force: true })
      .pipe(Effect.andThen(fileSystem.symlink(target, link))),
  );

/** A runtime root behind a link in the world's folder, which `pointLink` can move. */
const linkedRoot = (world: ReleaseWorld) => ({
  link: join(world.ambientHome, "l"),
  runtimeRoot: join(world.ambientHome, "l", "rt"),
});

const makePrivate = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.makeDirectory(path, { mode: 0o700 }),
  );

/** A world with these versions installed and the first one selected. */
const selectedAt = (installed: readonly string[]) =>
  Effect.gen(function* () {
    const world = yield* seeded(installed);
    yield* useAt(world, NIGHTLY_1);
    return world;
  });

/**
 * A home whose update preview keeps NIGHTLY_2, and outside it a copy of
 * the preview's record that names it abandoned, which keeps nothing.
 */
const abandonedOutside = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_4]);
  yield* updateOn(world)(NIGHTLY_2, none);
  const record = yield* soleRecord(world);
  const file = join(world.layout.updatesDirectory, `${record.id}.json`);
  const outside = join(world.ambientHome, `${record.id}.json`);
  const text = yield* fileSystem.readFileString(file);
  expect(text).toContain('"phase":"planned"');
  yield* fileSystem.writeFileString(
    outside,
    text.replace('"phase":"planned"', '"phase":"abandoned"'),
  );
  return { file, outside, world };
});

/**
 * The real file system, except that right after the first listing of the
 * record's folder the record becomes a link to `outside`; a read of where
 * the record leads still answers as before the swap, as a check made right
 * before it would.
 */
const swappingAfterListing = (
  file: string,
  outside: string,
  state: { swapped: boolean },
) =>
  Layer.mergeAll(
    Layer.effect(
      FileSystem.FileSystem,
      FileSystem.FileSystem.use((real) =>
        Effect.succeed<FileSystem.FileSystem>({
          ...real,
          readDirectory: (path, options) =>
            real.readDirectory(path, options).pipe(
              Effect.tap(() => {
                if (state.swapped || path !== dirname(file)) return Effect.void;
                state.swapped = true;
                return real
                  .symlink(outside, `${file}.swap`)
                  .pipe(Effect.andThen(real.rename(`${file}.swap`, file)));
              }),
            ),
          readLink: (path) =>
            path === file && state.swapped
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "InvalidData",
                    cause: Object.assign(new Error("EINVAL"), {
                      code: "EINVAL",
                    }),
                    description: "Not a link before the swap",
                    method: "readLink",
                    module: "FileSystem",
                    pathOrDescriptor: path,
                  }),
                )
              : real.readLink(path),
        }),
      ),
    ).pipe(Layer.provide(NodeFileSystem.layer)),
    spawnerLayer,
  );

const recordsOf = (world: ReleaseWorld) =>
  listUpdates(world.layout).pipe(Effect.provide(platformLayer));

const soleRecord = (world: ReleaseWorld) =>
  Effect.gen(function* () {
    const records = yield* recordsOf(world);
    expect(records).toHaveLength(1);
    const [record] = records;
    return yield* record === undefined
      ? Effect.die("expected one update record")
      : Effect.succeed(record);
  });

const phasesOf = (world: ReleaseWorld) =>
  recordsOf(world).pipe(
    Effect.map((records) => records.map(({ phase }) => phase).toSorted()),
  );

const pointerOf = (world: ReleaseWorld) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readFileString(world.layout.pointer),
  );

/** A preview, then its record turned into the unfinished `applying` an interrupted apply leaves. */
const leaveApplying = (world: ReleaseWorld) =>
  Effect.gen(function* () {
    const preview = yield* updateOn(world)("nightly", none);
    const record = yield* soleRecord(world);
    yield* writeUpdate(world.layout, { ...record, phase: "applying" }).pipe(
      Effect.provide(platformLayer),
    );
    return { preview, record };
  });

const refusalOf = <TSuccess, TError>(effect: Effect.Effect<TSuccess, TError>) =>
  Effect.flip(effect);

const leftoversOf = (world: ReleaseWorld) =>
  Effect.forEach(
    [
      world.layout.root,
      world.layout.updatesDirectory,
      world.layout.binDirectory,
      world.layout.locksDirectory,
    ],
    (directory) =>
      names(directory).pipe(
        Effect.map((entries) =>
          entries.filter(
            (entry) => entry.includes(".new-") || entry.endsWith(".lock"),
          ),
        ),
      ),
  ).pipe(Effect.map((lists) => lists.flat()));

const UPDATE_RECORD = /\/updates\/[0-9a-f]{32}\.json$/u;

/** A file system whose rename into a path fails the way a full disk does, after `allowed` renames into it succeed. */
const fullDisk = (target: RegExp, allowed = 0) =>
  Layer.mergeAll(
    Layer.effect(
      FileSystem.FileSystem,
      FileSystem.FileSystem.use((real) =>
        Effect.sync(() => {
          let left = allowed;
          return {
            ...real,
            rename: (from, to) => {
              if (!target.test(to)) return real.rename(from, to);
              if (left > 0) {
                left -= 1;
                return real.rename(from, to);
              }
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "Unknown",
                  cause: Object.assign(new Error("ENOSPC"), {
                    code: "ENOSPC",
                  }),
                  description: "No space left on device",
                  method: "rename",
                  module: "FileSystem",
                  pathOrDescriptor: to,
                }),
              );
            },
          } satisfies FileSystem.FileSystem;
        }),
      ),
    ).pipe(Layer.provide(NodeFileSystem.layer)),
    spawnerLayer,
  );

/** The real file system, except that `bin/` reports another device than the rest of the home. */
const binOnItsOwnDevice = Layer.mergeAll(
  Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((real) =>
      Effect.succeed<FileSystem.FileSystem>({
        ...real,
        stat: (path) =>
          real
            .stat(path)
            .pipe(
              Effect.map((info) =>
                path.endsWith("/bin") ? { ...info, dev: info.dev + 1n } : info,
              ),
            ),
      }),
    ),
  ).pipe(Layer.provide(NodeFileSystem.layer)),
  spawnerLayer,
);

layer(platformLayer)("maia-node release update", (it) => {
  it.effect(
    "each applied update keeps the selected and the previous version alone",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([]);
        const update = updateOn(world);
        yield* update(NIGHTLY_1, yes);
        yield* update(NIGHTLY_2, yes);

        const third = yield* update(NIGHTLY_3, yes);

        expect(third.pruned?.removed).toEqual([NIGHTLY_1]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_2,
          NIGHTLY_3,
        ]);
        expect(yield* selectionOf(world)).toMatchObject({
          current: NIGHTLY_3,
          previous: NIGHTLY_2,
        });
      }),
  );

  it.effect(
    "a refused update still removes what the home no longer keeps",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2, NIGHTLY_3]);
        yield* setVerdict(world, "diverged");

        yield* refusalOf(updateOn(world)(NIGHTLY_4, yes));

        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_4,
        ]);
      }),
  );

  it.effect("an update record that is a link keeps everything", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_4]);
      yield* updateOn(world)(NIGHTLY_2, none);
      const record = yield* soleRecord(world);
      const file = join(world.layout.updatesDirectory, `${record.id}.json`);
      const outside = join(world.ambientHome, `${record.id}.json`);
      yield* fileSystem.rename(file, outside);
      yield* fileSystem.symlink(outside, file);
      const leftover = join(
        world.layout.versionsDirectory,
        `${REMOVING_PREFIX}${NIGHTLY_1}-1a`,
      );
      yield* fileSystem.makeDirectory(leftover);
      yield* fileSystem.writeFileString(join(leftover, "sentinel"), "kept");
      const before = yield* names(world.layout.versionsDirectory);

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      }).pipe(Effect.provide(platformLayer));

      expect(report.skipped).toBe(
        "An update record cannot be read safely: The file is a link or cannot be opened safely. Maia reads only a regular file with one name and never follows a link in its home. Nothing was removed.",
      );
      expect(report.removed).toEqual([]);
      expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
      expect(yield* fileSystem.exists(outside)).toBe(true);
      expect(yield* fileSystem.readFileString(join(leftover, "sentinel"))).toBe(
        "kept",
      );
    }),
  );

  it.effect.each([
    { calls: "first", ending: "error", method: "lstat" },
    { calls: "every", ending: "error", method: "lstat" },
    { calls: "first", ending: "error", method: "readDirectory" },
    { calls: "first", ending: "defect", method: "lstat" },
    { calls: "first", ending: "interruption", method: "lstat" },
  ] as const)(
    "an update whose $calls $method of updates/ fails with $ending removes nothing",
    (trouble) =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        yield* installRelease({
          layout: world.layout,
          platform: "darwin-arm64",
          request: NIGHTLY_3,
        }).pipe(
          Effect.provide(
            fakeSource(fakeReleases, { canary: CANARY_2, nightly: NIGHTLY_2 }),
          ),
          Effect.provide(platformLayer),
          Effect.provide(world.configuration),
        );
        const before = yield* names(world.layout.versionsDirectory);
        const state = { calls: 0 };

        const exit = yield* Effect.exit(
          updateOn(world)(NIGHTLY_4, yes, {
            files: troubledUpdates(world, trouble, state),
          }),
        );

        const endedBy = {
          defect: Cause.hasDies,
          error: Cause.hasFails,
          interruption: Cause.hasInterrupts,
        };
        expect(
          Exit.isFailure(exit) && endedBy[trouble.ending](exit.cause),
        ).toBe(true);
        expect(state.calls).toBeGreaterThan(0);
        expect(before).toEqual([NIGHTLY_1, NIGHTLY_2, NIGHTLY_3]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
      }),
  );

  it.effect(
    "a refused update whose clean-up finds updates/ missing keeps a preview's target",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_4]);
        const preview = yield* updateOn(world)(NIGHTLY_2, none);
        const before = yield* names(world.layout.versionsDirectory);
        const trouble = {
          calls: "third",
          ending: "missing",
          method: "readDirectory",
        } as const;

        yield* refusalOf(
          updateOn(world)("next", yes, {
            files: troubledUpdates(world, trouble, { calls: 0 }),
          }),
        );

        expect(before).toEqual([NIGHTLY_1, NIGHTLY_2, NIGHTLY_4]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
        expect(
          yield* updateOn(world)(NIGHTLY_2, confirming(preview.confirmation)),
        ).toMatchObject({ applied: true, to: NIGHTLY_2 });
      }),
  );

  it.effect(
    "updates/ replaced by a copy after its listing keeps everything",
    () =>
      Effect.gen(function* () {
        const { world } = yield* abandonedOutside;
        const state = { swapped: false };
        const before = yield* names(world.layout.versionsDirectory);

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: homeFacts(world.layout, listUpdates),
        }).pipe(Effect.provide(copyingUpdatesAfterListing(world, state)));

        expect(state.swapped).toBe(true);
        expect(report.skipped).toContain("updates/ changed");
        expect(report.removed).toEqual([]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
      }),
  );

  it.effect("an update record another hard link names keeps everything", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { file, outside, world } = yield* abandonedOutside;
      yield* fileSystem.remove(file);
      yield* fileSystem.link(outside, file);
      const before = yield* names(world.layout.versionsDirectory);

      const report = yield* pruneVersions(world.layout, {
        command: [],
        facts: homeFacts(world.layout, listUpdates),
      }).pipe(Effect.provide(platformLayer));

      expect(report.skipped).toContain("Another hard link names the file.");
      expect(report.removed).toEqual([]);
      expect(before).toContain(NIGHTLY_2);
      expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
    }),
  );

  it.effect(
    "an update record swapped for a link after its listing keeps everything",
    () =>
      Effect.gen(function* () {
        const { file, outside, world } = yield* abandonedOutside;
        const state = { swapped: false };
        const before = yield* names(world.layout.versionsDirectory);

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: homeFacts(world.layout, listUpdates),
        }).pipe(Effect.provide(swappingAfterListing(file, outside, state)));

        expect(state.swapped).toBe(true);
        expect(report.skipped).toContain(
          "An update record cannot be read safely",
        );
        expect(report.removed).toEqual([]);
        expect(before).toContain(NIGHTLY_2);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
      }),
  );

  it.effect.each([{ when: "before" as const }, { when: "after" as const }])(
    "updates/ swapped for a link $when its listing keeps everything",
    ({ when }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { world } = yield* abandonedOutside;
        const empty = join(world.ambientHome, "empty-updates");
        yield* fileSystem.makeDirectory(empty);
        const state = { swapped: false };
        const before = yield* names(world.layout.versionsDirectory);

        const report = yield* pruneVersions(world.layout, {
          command: [],
          facts: homeFacts(world.layout, listUpdates),
        }).pipe(
          Effect.provide(
            swappingUpdates(
              world,
              {
                outside: when === "before" ? empty : world.ambientHome,
                when,
              },
              state,
            ),
          ),
        );

        expect(state.swapped).toBe(true);
        expect(report.skipped).toContain("updates/");
        expect(report.removed).toEqual([]);
        expect(before).toContain(NIGHTLY_2);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(before);
      }),
  );

  it.effect(
    "a preview and an unfinished apply keep a target that is not the newest; an unreadable expiry keeps everything",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_4]);
        yield* updateOn(world)(NIGHTLY_2, none);
        const record = yield* soleRecord(world);
        const pruneWith = (changes: Partial<typeof record>) =>
          writeUpdate(world.layout, { ...record, ...changes }).pipe(
            Effect.andThen(
              pruneVersions(world.layout, {
                command: [],
                facts: homeFacts(world.layout, listUpdates),
              }),
            ),
            Effect.provide(platformLayer),
          );
        const kept = {
          reason: "an unfinished update targets it",
          version: NIGHTLY_2,
        };

        expect((yield* pruneWith({})).kept).toContainEqual(kept);
        expect(
          (yield* pruneWith({
            expiresAt: "1969-12-31T00:00:00.000Z",
            phase: "applying",
          })).kept,
        ).toContainEqual(kept);
        const unreadable = yield* pruneWith({ expiresAt: "not a time" });

        expect(unreadable.skipped).toBe(
          "An update record has an unreadable expiry. Nothing was removed.",
        );
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
          NIGHTLY_4,
        ]);
      }),
  );

  it.effect("an expired preview no longer keeps its target", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      yield* updateOn(world)(NIGHTLY_2, none);
      yield* updateOn(world)(NIGHTLY_3, none);
      yield* Effect.forEach(
        yield* recordsOf(world),
        (record) =>
          writeUpdate(world.layout, {
            ...record,
            expiresAt: "1969-12-31T00:00:00.000Z",
          }),
        { discard: true },
      ).pipe(Effect.provide(platformLayer));

      const applied = yield* updateOn(world)(NIGHTLY_4, yes);

      expect(applied.pruned?.removed).toEqual([NIGHTLY_2, NIGHTLY_3]);
      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_4,
      ]);
    }),
  );

  it.effect("a version it cannot remove does not fail the update", () =>
    Effect.gen(function* () {
      const world = yield* seeded([]);
      const update = updateOn(world);
      yield* update(NIGHTLY_1, yes);
      yield* update(NIGHTLY_2, yes);

      const third = yield* update(NIGHTLY_3, yes, {
        files: fullDisk(new RegExp(`/\\${REMOVING_PREFIX}`, "u")),
      });

      expect(third).toMatchObject({
        applied: true,
        state: "selected_pending_restart",
      });
      expect(third.pruned?.failed).toContainEqual({
        error: expect.stringContaining("No space left"),
        version: NIGHTLY_1,
      });
      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_2,
        NIGHTLY_3,
      ]);
      expect(
        (yield* recordsOf(world)).find(({ to }) => to === NIGHTLY_3)?.phase,
      ).toBe("selected");
    }),
  );

  it.effect(
    "a preview installs the target, records the plan and selects nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([NIGHTLY_1]);
        yield* useAt(world, NIGHTLY_1);
        const calls: SourceCalls = [];

        const result = yield* updateOn(world)("nightly", none, { calls });

        expect(result).toMatchObject({
          applied: false,
          profile: PROFILE,
          resumed: false,
          state: "planned",
          to: NIGHTLY_2,
        });
        expect(result.confirmation).toBe(
          `${result.id ?? ""}:${result.plan?.digest ?? ""}`,
        );
        expect(result.expiresAt).toBe("1970-01-01T00:10:00.000Z");
        expect(calls[0]).toBe("channel nightly");
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
        ]);
        expect(yield* selectionOf(world)).toMatchObject({ current: NIGHTLY_1 });
        expect(yield* soleRecord(world)).toMatchObject({
          actor: ACTOR,
          digest: result.plan?.digest,
          id: result.id,
          phase: "planned",
          profile: PROFILE,
          request: "nightly",
          selectionAfter: { current: NIGHTLY_2, previous: NIGHTLY_1 },
          selectionBefore: { current: NIGHTLY_1 },
          to: NIGHTLY_2,
        });
      }),
  );

  it.effect(
    "--yes selects the first version of a home and reports selected_pending_restart",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([]);

        const result = yield* updateOn(world)("nightly", yes);

        expect(result).toMatchObject({
          applied: true,
          resumed: false,
          state: "selected_pending_restart",
          to: NIGHTLY_2,
        });
        expect(yield* selectionOf(world)).toEqual({
          current: NIGHTLY_2,
          interpreter: process.execPath,
          profile: PROFILE,
        });
        expect(yield* names(world.layout.binDirectory)).toEqual([
          "maia",
          "maia-node",
        ]);
        expect((yield* soleRecord(world)).phase).toBe("selected");
        expect(yield* leftoversOf(world)).toEqual([]);
      }),
  );

  it.effect("--yes keeps the version it replaced as previous", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);

      yield* updateOn(world)("nightly", yes);

      expect(yield* selectionOf(world)).toMatchObject({
        current: NIGHTLY_2,
        previous: NIGHTLY_1,
      });
      const back = yield* useAt(world, "previous");
      expect(back.plan.to).toBe(NIGHTLY_1);
    }),
  );

  it.effect(
    "an update to the selected version changes and records nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        yield* useAt(world, NIGHTLY_2);
        const pointer = yield* pointerOf(world);

        const result = yield* updateOn(world)("nightly", yes);

        expect(result).toMatchObject({ applied: false, state: "unchanged" });
        expect(yield* pointerOf(world)).toBe(pointer);
        expect(yield* recordsOf(world)).toEqual([]);
      }),
  );

  it.effect(
    "confirming a preview applies it without asking the network again",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const preview = yield* updateOn(world)("nightly", none);
        const calls: SourceCalls = [];

        const result = yield* updateOn(world)(
          "nightly",
          confirming(preview.confirmation),
          { calls, source: fakeSource(new Map(), {}, calls) },
        );

        expect(result).toMatchObject({
          applied: true,
          state: "selected_pending_restart",
          to: NIGHTLY_2,
        });
        expect(calls).toEqual([]);
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
        expect((yield* soleRecord(world)).phase).toBe("selected");
      }),
  );
});

/** A confirmation has its own identity and binds the complete selection, beyond the plan digest. */
layer(platformLayer)("maia-node release update confirmation identity", (it) => {
  it.effect(
    "gives every preview its own confirmation id beside the same plan digest",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);

        const first = yield* updateOn(world)("nightly", none);
        const second = yield* updateOn(world)("nightly", none);

        expect(first.plan?.digest).toBe(second.plan?.digest);
        expect(first.id).toMatch(/^[0-9a-f]{32}$/u);
        expect(first.id).not.toBe(second.id);
        expect(first.confirmation).not.toBe(second.confirmation);
        expect(yield* recordsOf(world)).toHaveLength(2);
      }),
  );

  it.effect(
    "applying one preview leaves the other unusable, and a repeat of the used one only reports",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const first = yield* updateOn(world)("nightly", none);
        const second = yield* updateOn(world)("nightly", none);

        yield* updateOn(world)("nightly", confirming(first.confirmation));
        const pointer = yield* pointerOf(world);
        const repeat = yield* updateOn(world)(
          "nightly",
          confirming(first.confirmation),
        );
        const other = yield* refusalOf(
          updateOn(world)("nightly", confirming(second.confirmation)),
        );

        expect(repeat).toMatchObject({
          applied: false,
          resumed: true,
          state: "selected_pending_restart",
        });
        expect(other.message).toContain("plan changed");
        expect(yield* pointerOf(world)).toBe(pointer);
      }),
  );

  it.effect("refuses a confirmation from another user", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const preview = yield* updateOn(world)("nightly", none);
      const pointer = yield* pointerOf(world);

      const error = yield* refusalOf(
        updateOn(world)("nightly", confirming(preview.confirmation), {
          actor: INTRUDER,
        }),
      );

      expect(error.message).toContain("tester");
      expect(yield* pointerOf(world)).toBe(pointer);
      expect((yield* soleRecord(world)).phase).toBe("planned");
    }),
  );

  it.effect("refuses a confirmation after ten minutes, not before", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const stale = yield* updateOn(world)("nightly", none);
      const fresh = yield* updateOn(world)("nightly", none);
      yield* TestClock.adjust("9 minutes");
      const pointer = yield* pointerOf(world);

      yield* TestClock.adjust("1 minute");
      const error = yield* refusalOf(
        updateOn(world)("nightly", confirming(stale.confirmation)),
      );

      expect(error.message).toContain("expired");
      expect(yield* pointerOf(world)).toBe(pointer);
      expect(fresh.expiresAt).toBe(stale.expiresAt);
    }),
  );

  it.effect("accepts a confirmation just inside its ten minutes", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const preview = yield* updateOn(world)("nightly", none);
      yield* TestClock.adjust("599 seconds");

      const result = yield* updateOn(world)(
        "nightly",
        confirming(preview.confirmation),
      );

      expect(result.applied).toBe(true);
    }),
  );

  it.effect("refuses an unknown id and a digest that is not the record's", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const preview = yield* updateOn(world)("nightly", none);
      const pointer = yield* pointerOf(world);
      const digest = preview.plan?.digest ?? "";

      const wrong = [
        confirming(`${"0".repeat(32)}:${digest}`),
        confirming(`${preview.id ?? ""}:${"0".repeat(64)}`),
      ];

      const errors = yield* Effect.forEach(wrong, (confirmation) =>
        refusalOf(updateOn(world)("nightly", confirmation)),
      );

      errors.forEach((error) => {
        expect(error.message).toContain("No current preview");
      });
      expect(yield* pointerOf(world)).toBe(pointer);
    }),
  );

  it.effect("refuses a confirmation that belongs to another target", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const preview = yield* updateOn(world)("nightly", none);

      const error = yield* refusalOf(
        updateOn(world)("canary", confirming(preview.confirmation)),
      );

      expect(error.message).toContain("nightly");
      expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_1);
    }),
  );

  it.effect(
    "changed live data needs a fresh confirmation, and the fresh one applies",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* selectedAt([NIGHTLY_1]);
        const preview = yield* updateOn(world)("nightly", none);
        yield* fileSystem.makeDirectory(
          (yield* databasePathOf(world)).replace(/\/[^/]+$/u, ""),
          { mode: 0o700, recursive: true },
        );
        yield* fileSystem.writeFileString(yield* databasePathOf(world), "rows");

        const error = yield* refusalOf(
          updateOn(world)("nightly", confirming(preview.confirmation)),
        );
        const fresh = yield* updateOn(world)("nightly", none);
        const applied = yield* updateOn(world)(
          "nightly",
          confirming(fresh.confirmation),
        );

        expect(error.message).toContain("plan changed");
        expect(fresh.plan?.digest).not.toBe(preview.plan?.digest);
        expect(applied.applied).toBe(true);
      }),
  );

  it.effect(
    "compares the complete selection: a changed previous version voids the confirmation",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2, CANARY_2]);
        const fileSystem = yield* FileSystem.FileSystem;
        const preview = yield* updateOn(world)("nightly", none);
        // A pointer written by something other than this build's `release use`, which would retire the preview.
        yield* fileSystem.writeFileString(
          world.layout.pointer,
          encodeSelection({
            current: NIGHTLY_1,
            interpreter: process.execPath,
            previous: CANARY_2,
            profile: PROFILE,
          }),
        );
        const live = yield* selectionOf(world);
        expect(live).toMatchObject({ current: NIGHTLY_1, previous: CANARY_2 });
        const again = yield* updateOn(world)("nightly", none);
        expect(again.plan?.digest).toBe(preview.plan?.digest);

        const error = yield* refusalOf(
          updateOn(world)("nightly", confirming(preview.confirmation)),
        );

        expect(error.message).toContain("plan changed");
        expect(yield* selectionOf(world)).toEqual(live);
      }),
  );

  it.effect(
    "binds a confirmation to the database location, which the plan digest does not name",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const elsewhere = yield* seeded([]);
        const moved = { runtimeRoot: elsewhere.runtimeRoot };
        const preview = yield* updateOn(world)("nightly", none);
        const twin = yield* updateOn(world)("nightly", none, moved);
        const pointer = yield* pointerOf(world);

        const error = yield* refusalOf(
          updateOn(world)("nightly", confirming(preview.confirmation), moved),
        );

        expect(twin.plan?.digest).toBe(preview.plan?.digest);
        expect(error.message).toContain("plan changed");
        expect(yield* pointerOf(world)).toBe(pointer);
      }),
  );

  it.effect(
    "binds a confirmation to the real database location, so a parent link moved after the preview is another place",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const first = join(world.ambientHome, "a");
        const second = join(world.ambientHome, "b");
        const { link, runtimeRoot } = linkedRoot(world);
        yield* Effect.forEach([first, second], makePrivate);
        yield* pointLink(link, first);
        const behind = { runtimeRoot };
        const preview = yield* updateOn(world)("nightly", none, behind);
        yield* pointLink(link, second);
        const twin = yield* updateOn(world)("nightly", none, behind);
        const pointer = yield* pointerOf(world);

        const error = yield* refusalOf(
          updateOn(world)("nightly", confirming(preview.confirmation), behind),
        );

        expect(twin.plan?.digest).toBe(preview.plan?.digest);
        expect(error.message).toContain("plan changed");
        expect(yield* pointerOf(world)).toBe(pointer);
      }),
  );

  it.effect(
    "records an absent database location by its real path and keeps the missing part as written",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const fileSystem = yield* FileSystem.FileSystem;
        const first = join(world.ambientHome, "a");
        const { link, runtimeRoot } = linkedRoot(world);
        yield* makePrivate(first);
        yield* pointLink(link, first);
        const behind = { runtimeRoot };
        const written = yield* databasePathOf({ ...world, runtimeRoot });
        const preview = yield* updateOn(world)("nightly", none, behind);
        const { database } = yield* soleRecord(world);

        const done = yield* updateOn(world)(
          "nightly",
          confirming(preview.confirmation),
          behind,
        );

        expect(database).toBe(
          written.replace(link, yield* fileSystem.realPath(first)),
        );
        expect(done).toMatchObject({
          applied: true,
          state: "selected_pending_restart",
        });
      }),
  );

  it.effect(
    "refuses a database location behind a link that does not resolve",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const { link, runtimeRoot } = linkedRoot(world);
        yield* pointLink(link, join(world.ambientHome, "gone"));
        const pointer = yield* pointerOf(world);

        const error = yield* refusalOf(
          updateOn(world)("nightly", none, { runtimeRoot }),
        );

        expect(error.message).toContain("Could not resolve");
        expect(yield* recordsOf(world)).toEqual([]);
        expect(yield* pointerOf(world)).toBe(pointer);
      }),
  );

  it.effect("refuses a database location below a file", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const fileSystem = yield* FileSystem.FileSystem;
      const { link, runtimeRoot } = linkedRoot(world);
      yield* fileSystem.writeFileString(link, "");

      const error = yield* refusalOf(
        updateOn(world)("nightly", none, { runtimeRoot }),
      );

      expect(error.message).toContain("Could not resolve");
      expect(yield* recordsOf(world)).toEqual([]);
    }),
  );

  it.effect(
    "keeps an update retired when the switch that retired it crashes before its commit, and the switch can be retried",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2, CANARY_2]);
        const preview = yield* updateOn(world)("nightly", none);
        yield* refusalOf(useAt(world, CANARY_2, fullDisk(/\/current$/u)));
        expect(yield* phasesOf(world)).toEqual(["abandoned"]);
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_1);

        const replay = yield* refusalOf(
          updateOn(world)("nightly", confirming(preview.confirmation)),
        );
        yield* useAt(world, CANARY_2);

        expect(replay.message).toContain("No current preview");
        expect(yield* selectionOf(world)).toMatchObject({
          current: CANARY_2,
          previous: NIGHTLY_1,
        });
      }),
  );

  it.effect("binds a confirmation to the Maia home it was made in", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const preview = yield* updateOn(world)("nightly", none);
      const record = yield* soleRecord(world);
      yield* writeUpdate(world.layout, {
        ...record,
        home: "/elsewhere/.maia",
      }).pipe(Effect.provide(platformLayer));
      const pointer = yield* pointerOf(world);

      const error = yield* refusalOf(
        updateOn(world)("nightly", confirming(preview.confirmation)),
      );

      expect(error.message).toContain("plan changed");
      expect(yield* pointerOf(world)).toBe(pointer);
    }),
  );

  it.effect(
    "an explicit release use retires unfinished updates, so an old confirmation cannot undo a rollback",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        yield* useAt(world, NIGHTLY_2);
        yield* useAt(world, NIGHTLY_1);
        const preview = yield* updateOn(world)(NIGHTLY_2, none);
        yield* refusalOf(
          updateOn(world)(NIGHTLY_2, confirming(preview.confirmation), {
            files: fullDisk(UPDATE_RECORD, 1),
          }),
        );
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
        yield* useAt(world, "previous");
        expect(yield* selectionOf(world)).toMatchObject({
          current: NIGHTLY_1,
          previous: NIGHTLY_2,
        });
        const pointer = yield* pointerOf(world);

        const replay = yield* refusalOf(
          updateOn(world)(NIGHTLY_2, confirming(preview.confirmation)),
        );

        expect(replay.message).toContain("No current preview");
        expect(yield* pointerOf(world)).toBe(pointer);
        expect(yield* phasesOf(world)).toEqual(["abandoned"]);
        const fresh = yield* updateOn(world)(NIGHTLY_2, yes);
        expect(fresh).toMatchObject({ applied: true, resumed: false });
        expect(fresh.id).not.toBe(preview.id);
      }),
  );

  it.effect(
    "reports a repeat of a used confirmation as superseded once the selection moved on",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const preview = yield* updateOn(world)("nightly", none);
        yield* updateOn(world)("nightly", confirming(preview.confirmation));
        yield* useAt(world, "previous");

        const repeat = yield* updateOn(world)(
          "nightly",
          confirming(preview.confirmation),
        );

        expect(repeat).toMatchObject({
          applied: false,
          resumed: true,
          state: "superseded",
          to: NIGHTLY_2,
        });
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_1);
      }),
  );
});

/** Reconcile first: the update settles pending work under the install lock before it resolves or installs anything. */
layer(platformLayer)("maia-node release update reconcile first", (it) => {
  it.effect(
    "finishes an unfinished update offline, on the saved version, whatever the channel names now",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const { record } = yield* leaveApplying(world);
        const calls: SourceCalls = [];

        const result = yield* updateOn(world)("nightly", yes, {
          source: fakeSource(
            fakeReleases,
            { canary: CANARY_2, nightly: NIGHTLY_1 },
            calls,
          ),
        });

        expect(result).toMatchObject({
          applied: true,
          id: record.id,
          resumed: true,
          state: "selected_pending_restart",
          to: NIGHTLY_2,
        });
        expect(calls).toEqual([]);
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
        expect(yield* phasesOf(world)).toEqual(["selected"]);
      }),
  );

  it.effect("finishes it from its own confirmation, also offline", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const { preview } = yield* leaveApplying(world);
      const calls: SourceCalls = [];

      const result = yield* updateOn(world)(
        NIGHTLY_2,
        confirming(preview.confirmation),
        { calls, source: fakeSource(new Map(), {}, calls) },
      );

      expect(result).toMatchObject({ applied: true, resumed: true });
      expect(calls).toEqual([]);
    }),
  );

  it.effect(
    "names an unfinished update and starts nothing when asked for another target or only a preview",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const { record } = yield* leaveApplying(world);
        const calls: SourceCalls = [];
        const versions = yield* names(world.layout.versionsDirectory);

        const refusals = [
          yield* refusalOf(updateOn(world)("canary", yes, { calls })),
          yield* refusalOf(updateOn(world)("nightly", none, { calls })),
          yield* refusalOf(
            updateOn(world)(
              "nightly",
              confirming(`${"1".repeat(32)}:${"2".repeat(64)}`),
              {
                calls,
              },
            ),
          ),
        ];

        refusals.forEach((error) => {
          expect(error).toMatchObject({ code: "release_refused" });
          expect(error.message).toContain(record.id);
          expect(error.message).toContain("unfinished");
        });
        expect(calls).toEqual([]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual(versions);
        expect(yield* phasesOf(world)).toEqual(["applying"]);
      }),
  );

  it.effect(
    "abandons an unfinished update whose plan changed, then a new attempt goes through",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* selectedAt([NIGHTLY_1]);
        yield* leaveApplying(world);
        const database = yield* databasePathOf(world);
        yield* fileSystem.makeDirectory(database.replace(/\/[^/]+$/u, ""), {
          mode: 0o700,
          recursive: true,
        });
        yield* fileSystem.writeFileString(database, "rows");

        const error = yield* refusalOf(updateOn(world)("nightly", yes));
        expect(error.message).toContain("plan changed");
        expect(yield* phasesOf(world)).toEqual(["abandoned"]);
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_1);

        const next = yield* updateOn(world)("nightly", yes);

        expect(next).toMatchObject({ applied: true, resumed: false });
        expect(yield* phasesOf(world)).toEqual(["abandoned", "selected"]);
      }),
  );

  it.effect(
    "answers a retry of an update whose commit landed with its receipt, with no channel lookup and no other selection",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        yield* refusalOf(
          updateOn(world)("nightly", yes, {
            files: fullDisk(UPDATE_RECORD, 2),
          }),
        );
        const stuck = yield* soleRecord(world);
        expect(stuck.phase).toBe("applying");
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
        const calls: SourceCalls = [];

        const retry = yield* updateOn(world)("nightly", yes, {
          source: fakeSource(
            fakeReleases,
            { canary: CANARY_2, nightly: NIGHTLY_1 },
            calls,
          ),
        });

        expect(retry).toMatchObject({
          applied: false,
          id: stuck.id,
          resumed: true,
          state: "selected_pending_restart",
          to: NIGHTLY_2,
        });
        expect(calls).toEqual([]);
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
        expect(yield* phasesOf(world)).toEqual(["selected"]);
      }),
  );
});

/** Disk admission: a reserve, each filesystem on its own and a recheck before the commit. */
layer(platformLayer)("maia-node release update disk admission", (it) => {
  it.effect("refuses before downloading when the install does not fit", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1]);
      const calls: SourceCalls = [];

      const error = yield* refusalOf(
        updateOn(world)("nightly", yes, {
          calls,
          space: spaceOf(() => FIRST_FIT - 1),
        }),
      );

      expect(error).toMatchObject({
        code: "release_refused",
        retryable: true,
      });
      expect(error.message).toContain("free space");
      expect(calls).toEqual(["channel nightly"]);
      expect(yield* names(world.layout.versionsDirectory)).toEqual([NIGHTLY_1]);
      expect(yield* recordsOf(world)).toEqual([]);
    }),
  );

  it.effect(
    "keeps a reserve: the install alone fitting is not enough, the reserve on top is",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const exact = spaceOf(() => FIRST_FIT);
        const reserveless = spaceOf(
          () => INSTALL_PEAK_BYTES + 3 * COMMIT_BYTES + RESERVE_BYTES - 1,
        );

        const refused = yield* refusalOf(
          updateOn(world)("nightly", none, { space: reserveless }),
        );
        const accepted = yield* updateOn(world)("nightly", none, {
          space: exact,
        });

        expect(refused.message).toContain("reserve");
        expect(accepted.state).toBe("planned");
        expect(RESERVE_BYTES).toBeGreaterThanOrEqual(256 * MIB);
      }),
  );

  it.effect("asks for nothing to install when the target is installed", () =>
    Effect.gen(function* () {
      const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);

      const refused = yield* refusalOf(
        updateOn(world)(NIGHTLY_2, none, {
          space: spaceOf(() => INSTALLED_FIT - 1),
        }),
      );
      const accepted = yield* updateOn(world)(NIGHTLY_2, none, {
        space: spaceOf(() => INSTALLED_FIT),
      });

      expect(refused.message).toContain("free space");
      expect(accepted.state).toBe("planned");
    }),
  );

  it.effect(
    "adds the needs of paths on one filesystem and checks each filesystem on its own",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        const split = (binFree: number, otherFree: number) =>
          spaceOf((path) => (path.endsWith("/bin") ? binFree : otherFree));
        const apart = (binFree: number, otherFree: number) => ({
          files: binOnItsOwnDevice,
          space: split(binFree, otherFree),
        });

        const together = yield* refusalOf(
          updateOn(world)(NIGHTLY_2, none, {
            space: spaceOf(() => INSTALLED_FIT - 1),
          }),
        );
        const binFull = yield* refusalOf(
          updateOn(world)(
            NIGHTLY_2,
            none,
            apart(COMMIT_BYTES + RESERVE_BYTES - 1, Number.MAX_SAFE_INTEGER),
          ),
        );
        const otherFull = yield* refusalOf(
          updateOn(world)(
            NIGHTLY_2,
            none,
            apart(
              Number.MAX_SAFE_INTEGER,
              2 * COMMIT_BYTES + RESERVE_BYTES - 1,
            ),
          ),
        );
        const fits = yield* updateOn(world)(
          NIGHTLY_2,
          none,
          apart(COMMIT_BYTES + RESERVE_BYTES, 2 * COMMIT_BYTES + RESERVE_BYTES),
        );

        expect(together.message).toContain("free space");
        expect(binFull.message).toContain("/bin");
        expect(otherFull.message).not.toContain("/bin");
        expect(fits.state).toBe("planned");
      }),
  );

  it.effect(
    "rechecks the space while it holds both locks and leaves the preview confirmable",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        const held: { install: boolean; profile: boolean }[] = [];
        const dwindling = Layer.succeed(
          FreeSpace,
          FreeSpace.of({
            available: () =>
              Effect.gen(function* () {
                const install = yield* Effect.exit(
                  withInstallLock(world.layout, Effect.void),
                );
                const profile = yield* Effect.exit(
                  withProfileLock(
                    {
                      profile: PROFILE,
                      runtimeRootOverride: world.runtimeRoot,
                    },
                    Effect.void,
                  ),
                );
                held.push({
                  install: Exit.isFailure(install),
                  profile: Exit.isFailure(profile),
                });
                return held.length === 1 ? Number.MAX_SAFE_INTEGER : 0;
              }).pipe(
                Effect.provide(platformLayer),
                Effect.provide(world.configuration),
              ),
          }),
        );
        const pointer = yield* pointerOf(world);

        const error = yield* refusalOf(
          updateOn(world)(NIGHTLY_2, yes, { space: dwindling }),
        );

        expect(held).toEqual([
          { install: true, profile: false },
          { install: true, profile: true },
        ]);
        expect(error.message).toContain("free space");
        expect(yield* pointerOf(world)).toBe(pointer);
        const record = yield* soleRecord(world);
        expect(record.phase).toBe("planned");

        const done = yield* updateOn(world)(
          NIGHTLY_2,
          confirming(`${record.id}:${record.digest}`),
        );

        expect(done.applied).toBe(true);
      }),
  );

  it.effect(
    "reclaims an interrupted install's staging space before it checks the disk",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* selectedAt([NIGHTLY_1]);
        yield* fileSystem.makeDirectory(
          join(world.layout.versionsDirectory, `${STAGING_PREFIX}leftover`),
          { mode: 0o700 },
        );
        const reclaimed = Layer.succeed(
          FreeSpace,
          FreeSpace.of({
            available: () =>
              names(world.layout.versionsDirectory).pipe(
                Effect.map((entries) =>
                  entries.some((entry) => entry.startsWith(STAGING_PREFIX))
                    ? FIRST_FIT - 1
                    : FIRST_FIT,
                ),
                Effect.provide(platformLayer),
              ),
          }),
        );

        const preview = yield* updateOn(world)("nightly", none, {
          space: reclaimed,
        });

        expect(preview.state).toBe("planned");
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
        ]);
      }),
  );

  it.effect(
    "a disk that fills during the commit leaves the update unfinished, and a rerun completes it offline",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const calls: SourceCalls = [];

        const error = yield* refusalOf(
          updateOn(world)("nightly", yes, { files: fullDisk(/\/current$/u) }),
        );
        const stuck = yield* soleRecord(world);
        const rerun = yield* updateOn(world)("nightly", yes, {
          calls,
          source: fakeSource(fakeReleases, { nightly: NIGHTLY_1 }, calls),
        });

        expect(error).toMatchObject({ code: "release_failed" });
        expect(error.message).toContain("No space left");
        expect(error.message).toContain(
          `Update ${stuck.id} to ${NIGHTLY_2} is unfinished`,
        );
        expect(stuck.phase).toBe("applying");
        expect(rerun).toMatchObject({ applied: true, id: stuck.id });
        expect(calls).toEqual([]);
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
      }),
  );
});

layer(platformLayer)("maia-node release update refusals", (it) => {
  it.effect(
    "selects a release that migrates the profile's data and records the restore point first",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        yield* setVerdict(world, "migrates", 7);

        const done = yield* updateOn(world)(NIGHTLY_2, yes);

        expect(done).toMatchObject({ applied: true });
        expect(done.plan?.state.verdict).toBe("migrates");
        expect((yield* selectionOf(world))?.current).toBe(NIGHTLY_2);
        const marker = yield* FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.readFileString(join(world.home, ".restore-point")),
        );
        expect(marker).toContain(`release=${NIGHTLY_1}\nto=${NIGHTLY_2}\n`);
        expect(marker.endsWith("end\n")).toBe(true);
      }),
  );

  it.effect(
    "refuses to go back to a build that cannot read migrated data, even with its backup there, and leaves the restore to release use",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* seeded([NIGHTLY_1, NIGHTLY_2]);
        const database = yield* databasePathOf(world);
        const backups = join(dirname(database), "migration-backups");
        yield* fileSystem.makeDirectory(backups, {
          mode: 0o700,
          recursive: true,
        });
        yield* writeDatabase(database, migratedTo(LATEST_SCHEMA_VERSION - 1));
        yield* useAt(world, NIGHTLY_1);
        yield* setVerdict(world, "migrates", LATEST_SCHEMA_VERSION - 1);
        yield* updateOn(world)(NIGHTLY_2, yes);
        yield* fileSystem.copyFile(
          database,
          join(
            backups,
            `migration-v${String(LATEST_SCHEMA_VERSION - 1)}-${"a".repeat(32)}.sqlite`,
          ),
        );
        yield* writeDatabase(database, migratedTo(LATEST_SCHEMA_VERSION));
        yield* setVerdict(world, "newer", LATEST_SCHEMA_VERSION);
        const pointer = yield* pointerOf(world);
        const migrated = yield* fileSystem.readFile(database);

        const error = yield* refusalOf(updateOn(world)(NIGHTLY_1, yes));

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("release update does not restore data");
        expect(error.message).toContain("Nothing was changed");
        expect(yield* pointerOf(world)).toBe(pointer);
        expect(yield* fileSystem.readFile(database)).toEqual(migrated);
      }),
  );

  (["newer", "diverged", "unreadable"] as const).forEach((verdict) => {
    it.effect(
      `still refuses a profile whose verdict is ${verdict} for the target, names it and records nothing`,
      () =>
        Effect.gen(function* () {
          const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
          yield* setVerdict(world, verdict, 7);
          const pointer = yield* pointerOf(world);

          const refusals = [
            yield* refusalOf(updateOn(world)(NIGHTLY_2, yes)),
            yield* refusalOf(updateOn(world)(NIGHTLY_2, none)),
          ];

          refusals.forEach((error) => {
            expect(error).toMatchObject({ code: "release_refused" });
            expect(error.message).toContain(verdict);
            expect(error.message).toContain("Nothing was changed");
          });
          expect(yield* pointerOf(world)).toBe(pointer);
          expect(yield* recordsOf(world)).toEqual([]);
        }),
    );
  });

  it.effect(
    "stops with node_running while a Node holds the profile, and the preview stays confirmable",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1, NIGHTLY_2]);
        const held = yield* holdProfile(world);
        const pointer = yield* pointerOf(world);

        const error = yield* refusalOf(updateOn(world)(NIGHTLY_2, yes));
        yield* held.release;

        expect(error).toMatchObject({ code: "node_running", retryable: true });
        expect(yield* pointerOf(world)).toBe(pointer);
        const record = yield* soleRecord(world);
        expect(record.phase).toBe("planned");
        const done = yield* updateOn(world)(
          NIGHTLY_2,
          confirming(`${record.id}:${record.digest}`),
        );
        expect(done.applied).toBe(true);
      }),
  );

  it.effect(
    "binds the home to one profile and refuses another before any network call",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const calls: SourceCalls = [];

        const error = yield* refusalOf(
          updateOn(world)("nightly", yes, { calls, profile: "other" }),
        );

        expect(error.message).toContain(PROFILE);
        expect(error.message).toContain("other");
        expect(calls).toEqual([]);
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
        ]);
        expect(yield* recordsOf(world)).toEqual([]);
      }),
  );

  ["1.0.0", "next", "latest", "0.1.0-rc.1"].forEach((request) => {
    it.effect(`refuses ${request} before any network call`, () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);
        const calls: SourceCalls = [];

        const error = yield* refusalOf(
          updateOn(world)(request, yes, { calls }),
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(calls).toEqual([]);
      }),
    );
  });

  it.effect(
    "refuses a machine that is neither darwin-arm64 nor linux-x64",
    () =>
      Effect.gen(function* () {
        const world = yield* selectedAt([NIGHTLY_1]);

        const error = yield* refusalOf(
          updateRelease({
            actor: ACTOR,
            confirmation: yes,
            interpreter: process.execPath,
            layout: world.layout,
            platform: "linux-arm64",
            profile: PROFILE,
            request: "nightly",
            runtimeRootOverride: world.runtimeRoot,
          }).pipe(
            Effect.provide(Layer.mergeAll(platformLayer, ample)),
            Effect.provide(fakeSource(fakeReleases, {})),
          ),
        );

        expect(error.message).toContain("darwin-arm64 and linux-x64");
      }),
  );
});

/** Every write of an update, the install included, crashed in turn; the rerun completes. */
layer(platformLayer)("maia-node release update crash sweeps", (it) => {
  const sweep = (
    title: string,
    options: {
      readonly installed: readonly string[];
      readonly mode: "clean" | "torn";
      readonly request: string;
    },
  ) => {
    it.effect(
      title,
      () =>
        Effect.gen(function* () {
          const { installed, mode, request } = options;
          const probe = yield* selectedAt(installed);
          const counting = crashingServices(Number.POSITIVE_INFINITY, mode);
          yield* updateOn(probe)(request, yes, { files: counting.services });
          const steps = counting.operations();
          expect(steps).toBeGreaterThanOrEqual(5);

          yield* Effect.forEach(
            Array.from({ length: steps }, (_, allowed) => allowed),
            (allowed) =>
              Effect.gen(function* () {
                const world = yield* selectedAt(installed);
                const exit = yield* Effect.exit(
                  updateOn(world)(request, yes, {
                    files: crashingServices(allowed, mode).services,
                  }),
                );
                expect(Exit.isFailure(exit)).toBe(true);

                const found = yield* selectionOf(world);
                expect(
                  (found?.current === NIGHTLY_1 &&
                    found.previous === undefined) ||
                    (found?.current === NIGHTLY_2 &&
                      found.previous === NIGHTLY_1),
                ).toBe(true);

                yield* updateOn(world)(request, yes);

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
                expect(yield* names(world.layout.versionsDirectory)).toEqual([
                  NIGHTLY_1,
                  NIGHTLY_2,
                ]);
                const phases = yield* phasesOf(world);
                expect(phases).not.toContain("applying");
                expect(
                  phases.filter((phase) => phase === "selected"),
                ).toHaveLength(1);
                expect(yield* leftoversOf(world)).toEqual([]);
              }),
            { discard: true },
          );
        }),
      240_000,
    );
  };

  sweep(
    "a crash at any write of the apply leaves a whole selection and a rerun completes (clean)",
    {
      installed: [NIGHTLY_1, NIGHTLY_2],
      mode: "clean",
      request: NIGHTLY_2,
    },
  );
  sweep(
    "a torn write at any write of the apply leaves a whole selection and a rerun completes",
    {
      installed: [NIGHTLY_1, NIGHTLY_2],
      mode: "torn",
      request: NIGHTLY_2,
    },
  );
  sweep(
    "a crash at any write of the install and the apply leaves a whole selection and a rerun completes",
    {
      installed: [NIGHTLY_1],
      mode: "clean",
      request: "nightly",
    },
  );
  sweep(
    "a torn write at any write of the install and the apply leaves a whole selection and a rerun completes",
    {
      installed: [NIGHTLY_1],
      mode: "torn",
      request: "nightly",
    },
  );
});
