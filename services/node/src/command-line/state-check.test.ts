import { dirname } from "node:path";
import type * as NodeSqlite from "node:sqlite";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { expect, vi } from "vitest";

import { InstanceLock, ProfilePaths } from "../runtime/index.js";
import { LATEST_SCHEMA_VERSION } from "../storage/schema/index.js";
import {
  editedChecksum,
  futureMigration,
  holdHotWal,
  leavingUntouched,
  migratedTo,
  scopedDirectory,
  snapshotTree,
  visitDatabase,
  withSidecars,
  writeDatabase,
} from "../testing/database-files.js";

import { type NodeCliIo, runNodeCli } from "./node-cli.js";
import { checkState } from "./state-check.js";

const connections = vi.hoisted((): { readonly options: unknown[] } => ({
  options: [],
}));

vi.mock("node:sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeSqlite>();
  const recording = new Proxy(actual.DatabaseSync, {
    construct: (target, arguments_) => {
      connections.options.push(arguments_[1]);
      const database: object = Reflect.construct(target, arguments_);
      return database;
    },
  });
  return Object.fromEntries([
    ...Object.entries(actual),
    ["DatabaseSync", recording],
  ]);
});

const VERSION = "0.4.0-canary.7";
const olderSchema = 12;
const check = ["state", "check", "--json"];

const databasePathOf = (root: string, profile = "default") =>
  ProfilePaths.use((paths) =>
    paths.locateDatabase({ profile, runtimeRootOverride: root }),
  ).pipe(Effect.provide(ProfilePaths.layer));

const prepareProfile = (
  root: string,
  prepare: (database: DatabaseSync) => void,
  profile = "default",
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* databasePathOf(root, profile);
    yield* fileSystem.makeDirectory(dirname(path), {
      mode: 0o700,
      recursive: true,
    });
    yield* writeDatabase(path, prepare);
    yield* visitDatabase(path);
    return path;
  });

const listing = (directory: string) =>
  snapshotTree(directory).pipe(
    Effect.map((snapshot) => Object.keys(snapshot).toSorted()),
  );

const run = (root: string, arguments_: readonly string[]) =>
  Effect.gen(function* () {
    const stderr: string[] = [];
    const stdout: string[] = [];
    const io: NodeCliIo = {
      stderr: (text) => {
        stderr.push(text);
      },
      stdout: (text) => {
        stdout.push(text);
      },
    };
    const exitCode = yield* runNodeCli(arguments_, {
      io,
      runtimeRootOverride: root,
      version: VERSION,
    });
    return { exitCode, stderr: stderr.join(""), stdout: stdout.join("") };
  });

const jsonOf = (text: string): unknown => JSON.parse(text);

const expectedJson = (
  database: object,
  profile = "default",
): { readonly ok: true; readonly result: object } => ({
  ok: true,
  result: {
    command: "state.check",
    profiles: [{ database, profile }],
    reads: { schemaVersion: LATEST_SCHEMA_VERSION },
    schema: "maia.state-check/v1",
    startGuard: true,
    version: VERSION,
  },
});

/** The real file system, except that any operation beyond `exists` and `stat` kills the test. */
const lookingOnly = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const real = yield* FileSystem.FileSystem;
    const looks = new Set<PropertyKey>(["exists", "stat"]);
    return new Proxy(real, {
      get: (target, key) => {
        const member: unknown = Reflect.get(target, key);
        return typeof member === "function" && !looks.has(key)
          ? () =>
              Effect.die(`The check used file-system operation ${String(key)}`)
          : member;
      },
    });
  }),
);

const checkLookingOnly = (runtimeRootOverride: string) =>
  checkState({
    profile: "default",
    runtimeRootOverride,
    version: VERSION,
  }).pipe(Effect.provide(lookingOnly));

const verdicts: readonly (readonly [
  string,
  (database: DatabaseSync) => void,
  object,
])[] = [
  [
    "readable",
    migratedTo(LATEST_SCHEMA_VERSION),
    {
      present: true,
      schemaVersion: LATEST_SCHEMA_VERSION,
      verdict: "readable",
    },
  ],
  [
    "migrates",
    migratedTo(olderSchema),
    { present: true, schemaVersion: olderSchema, verdict: "migrates" },
  ],
  [
    "newer",
    futureMigration,
    {
      present: true,
      schemaVersion: LATEST_SCHEMA_VERSION + 1,
      verdict: "newer",
    },
  ],
  [
    "diverged",
    editedChecksum,
    {
      present: true,
      schemaVersion: LATEST_SCHEMA_VERSION,
      verdict: "diverged",
    },
  ],
];

layer(NodeFileSystem.layer)("maia-node state check", (it) => {
  verdicts.forEach(([verdict, prepare, database]) => {
    it.effect(
      `reports ${verdict} as JSON and leaves the profile's files untouched`,
      () =>
        Effect.gen(function* () {
          const root = yield* scopedDirectory;
          const path = yield* prepareProfile(root, prepare);

          const result = yield* leavingUntouched(root, run(root, check));

          expect(result.exitCode).toBe(0);
          expect(result.stderr).toBe("");
          expect(jsonOf(result.stdout)).toEqual(expectedJson(database));
          expect(yield* listing(dirname(path))).toEqual(withSidecars);
        }),
    );
  });

  it.effect("reports a profile with no database and creates no directory", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;

      const result = yield* leavingUntouched(root, run(root, check));

      expect(result.exitCode).toBe(0);
      expect(jsonOf(result.stdout)).toEqual(
        expectedJson({ present: false, verdict: "absent" }),
      );
      expect(yield* listing(root)).toEqual(["."]);
    }),
  );

  it.effect(
    "reports a file that is not a database as unreadable and leaves it",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* scopedDirectory;
        const path = yield* databasePathOf(root);
        yield* fileSystem.makeDirectory(dirname(path), {
          mode: 0o700,
          recursive: true,
        });
        yield* fileSystem.writeFileString(
          path,
          "this is not a SQLite database, ".repeat(64),
        );

        const result = yield* leavingUntouched(root, run(root, check));

        expect(result.exitCode).toBe(0);
        expect(jsonOf(result.stdout)).toEqual(
          expectedJson({ present: true, verdict: "unreadable" }),
        );
      }),
  );

  it.effect(
    "reads a hot write-ahead log and changes neither the database nor the log",
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        const path = yield* prepareProfile(root, migratedTo(olderSchema));
        yield* holdHotWal(path, migratedTo(LATEST_SCHEMA_VERSION));

        const result = yield* leavingUntouched(root, run(root, check));

        expect(jsonOf(result.stdout)).toEqual(
          expectedJson({
            present: true,
            schemaVersion: LATEST_SCHEMA_VERSION,
            verdict: "readable",
          }),
        );
        expect(yield* listing(dirname(path))).toEqual(withSidecars);
      }),
  );

  it.effect(
    "checks a profile whose Node holds the instance lock, and leaves the lock and the database alone",
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        const paths = yield* ProfilePaths.use((profiles) =>
          profiles.resolve({ profile: "default", runtimeRootOverride: root }),
        ).pipe(Effect.provide(ProfilePaths.layer));
        yield* Effect.acquireRelease(
          InstanceLock.use((locks) =>
            locks.acquire(paths, {
              instanceId: "instance_state_check",
              pid: process.pid,
              startedAt: "2026-10-23T00:00:00.000Z",
            }),
          ).pipe(Effect.provide(InstanceLock.layer)),
          (lock) => lock.release,
        );
        yield* writeDatabase(
          paths.databasePath,
          migratedTo(LATEST_SCHEMA_VERSION),
        );
        yield* visitDatabase(paths.databasePath);

        const result = yield* leavingUntouched(root, run(root, check));

        expect(result.exitCode).toBe(0);
        expect(jsonOf(result.stdout)).toEqual(
          expectedJson({
            present: true,
            schemaVersion: LATEST_SCHEMA_VERSION,
            verdict: "readable",
          }),
        );
        expect(yield* listing(paths.lockPath)).toContain(".");
      }),
  );

  it.effect(
    "uses no file-system operation beyond exists and stat, so it makes no directory, file or lock",
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        yield* prepareProfile(root, migratedTo(LATEST_SCHEMA_VERSION));
        const empty = yield* scopedDirectory;

        const present = yield* checkLookingOnly(root);
        const absent = yield* checkLookingOnly(empty);

        expect(present.profiles[0]?.database.verdict).toBe("readable");
        expect(absent.profiles[0]?.database.verdict).toBe("absent");
      }),
  );

  it.effect("opens every database connection read-only", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;
      yield* prepareProfile(root, migratedTo(olderSchema));
      const hot = yield* prepareProfile(root, migratedTo(olderSchema), "work");
      yield* holdHotWal(hot, migratedTo(LATEST_SCHEMA_VERSION));
      connections.options.splice(0);

      yield* run(root, check);
      yield* run(root, [...check, "--profile", "work"]);

      expect(connections.options).toEqual([
        expect.objectContaining({ readOnly: true }),
        expect.objectContaining({ readOnly: true }),
      ]);
    }),
  );

  it.effect("checks the named profile and not the default one", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;
      yield* prepareProfile(root, migratedTo(olderSchema), "work");

      const named = yield* run(root, [...check, "--profile", "work"]);
      const other = yield* run(root, ["--json", "state", "check"]);

      expect(jsonOf(named.stdout)).toEqual(
        expectedJson(
          { present: true, schemaVersion: olderSchema, verdict: "migrates" },
          "work",
        ),
      );
      expect(jsonOf(other.stdout)).toEqual(
        expectedJson({ present: false, verdict: "absent" }),
      );
    }),
  );

  it.effect("prints a readable line per profile without --json", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;
      yield* prepareProfile(root, migratedTo(olderSchema));

      const result = yield* run(root, ["state", "check"]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(
        `Maia Node ${VERSION} reads schema ${String(LATEST_SCHEMA_VERSION)}.\n` +
          `default: migrates (schema ${String(olderSchema)}), readable after a migration, which this build applies on start\n`,
      );
    }),
  );

  [
    ["state"],
    ["state", "check", "extra"],
    ["state", "check", "--profile"],
    ["state", "check", "--profile", "bad/name"],
    ["state", "check", "--profile", "a", "--profile", "b"],
    ["state", "check", "--root", "x"],
    ["state", "verify"],
  ].forEach((arguments_) => {
    it.effect(
      `refuses ${JSON.stringify(arguments_)} as a usage error and reads nothing`,
      () =>
        Effect.gen(function* () {
          const root = yield* scopedDirectory;

          const result = yield* run(root, [...arguments_, "--json"]);

          expect(result.exitCode).toBe(64);
          expect(result.stdout).toBe("");
          expect(jsonOf(result.stderr)).toMatchObject({
            error: { code: "invalid_argument" },
            ok: false,
          });
          expect(yield* listing(root)).toEqual(["."]);
        }),
    );
  });

  it.effect("lists state check in the help", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;

      const result = yield* run(root, ["--json", "--help"]);

      const help = jsonOf(result.stdout) as {
        readonly result: { readonly usage: readonly string[] };
      };
      expect(help.result.usage).toContain(
        "maia-node state check [--profile <name>] [--json]",
      );
    }),
  );
});
