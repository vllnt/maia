import { it } from "@effect/vitest";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type FolderFacts,
  makeRepositoryReadoption,
  type RecordedRepository,
  type RecordedWorktree,
} from "./index.js";

/** When the Node recorded the repository, in nanoseconds since the epoch. */
const RECORDED_AT = 1_000_000_000_000_000_000n;
const OLDER = RECORDED_AT - 1_000_000_000n;
const HOUR = 3_600_000_000_000n;
const OLD_DEVICE = 10n;
const NEW_DEVICE = 11n;

const repository = (
  id: string,
  device = OLD_DEVICE,
  worktrees: readonly RecordedWorktree[] = [],
): RecordedRepository => ({
  gitCommonDirectory: `/${id}/.git`,
  gitCommonIdentity: { device, inode: 2n },
  recordedAtNs: RECORDED_AT,
  repositoryId: id,
  rootIdentity: { device, inode: 1n },
  rootPath: `/${id}`,
  worktrees,
});

const worktree = (recordedAtNs: bigint): RecordedWorktree => ({
  checkoutId: "checkout_01",
  gitCommonDirectory: "/repo/.git",
  gitCommonIdentity: { device: OLD_DEVICE, inode: 2n },
  gitDirectory: "/repo/.git/worktrees/one",
  gitDirectoryIdentity: { device: OLD_DEVICE, inode: 6n },
  lifecycleState: "ready",
  recordedAtNs,
  rootIdentity: { device: OLD_DEVICE, inode: 5n },
  rootPath: "/worktree",
});

/** The folders of `/repo` and its worktree as the renumbered volume shows them, older than the record. */
const volume = (): Map<string, FolderFacts> =>
  new Map(
    [
      ["/repo", 1n],
      ["/repo/.git", 2n],
      ["/repo/.git/objects", 3n],
      ["/repo/.git/refs", 4n],
      ["/worktree", 5n],
      ["/repo/.git/worktrees/one", 6n],
    ].map(([path, ino]) => [
      String(path),
      { birthtimeNs: OLDER, dev: NEW_DEVICE, ino: BigInt(ino ?? 0n) },
    ]),
  );

const proveOn = (
  folders: ReadonlyMap<string, FolderFacts>,
  repositories: readonly RecordedRepository[],
) =>
  makeRepositoryReadoption((path) =>
    Effect.succeed(Option.fromUndefinedOr(folders.get(path))),
  ).prove(repositories);

const bornAt = (
  folders: Map<string, FolderFacts>,
  path: string,
  birthtimeNs: bigint,
) => {
  const folder = folders.get(path);
  if (folder !== undefined) folders.set(path, { ...folder, birthtimeNs });
  return folders;
};

describe("RepositoryReadoption", () => {
  it.effect(
    "re-adopts a repository whose every folder moved, reading each folder once",
    () =>
      Effect.gen(function* () {
        const folders = volume();
        const read: string[] = [];
        const proofs = yield* makeRepositoryReadoption((path) => {
          read.push(path);
          return Effect.succeed(Option.fromUndefinedOr(folders.get(path)));
        }).prove([repository("repo")]);
        expect(read).toEqual([
          "/repo",
          "/repo/.git",
          "/repo/.git/objects",
          "/repo/.git/refs",
        ]);
        expect(proofs).toEqual([
          {
            kind: "readopt",
            readoption: {
              from: OLD_DEVICE,
              repository: repository("repo"),
              to: NEW_DEVICE,
              worktrees: [],
            },
          },
        ]);
      }),
  );

  it.effect.each(["/repo", "/repo/.git", "/repo/.git/objects"])(
    "refuses when %s reports no birth time",
    (path) =>
      Effect.gen(function* () {
        expect(
          yield* proveOn(bornAt(volume(), path, 0n), [repository("repo")]),
        ).toEqual([
          {
            kind: "refused",
            reason: "birth_time_unavailable",
            repositoryId: "repo",
          },
        ]);
      }),
  );

  it.effect.each(["objects", "refs"])(
    "refuses a Git directory whose %s folder is newer than the record, or missing",
    (name) =>
      Effect.gen(function* () {
        const path = `/repo/.git/${name}`;
        const refused = {
          kind: "refused",
          reason: "unproven",
          repositoryId: "repo",
        };
        expect(
          yield* proveOn(bornAt(volume(), path, RECORDED_AT + HOUR), [
            repository("repo"),
          ]),
        ).toEqual([refused]);
        const missing = volume();
        missing.delete(path);
        expect(yield* proveOn(missing, [repository("repo")])).toEqual([
          refused,
        ]);
      }),
  );

  it.effect(
    "proves a worktree's folders against the worktree's own record, not its repository's",
    () =>
      Effect.gen(function* () {
        const folders = bornAt(volume(), "/worktree", RECORDED_AT + HOUR);
        const proven = (recordedAtNs: bigint) =>
          proveOn(folders, [
            repository("repo", OLD_DEVICE, [worktree(recordedAtNs)]),
          ]).pipe(
            Effect.map(([proof]) =>
              proof?.kind === "readopt"
                ? proof.readoption.worktrees.length
                : -1,
            ),
          );
        expect(yield* proven(RECORDED_AT + 2n * HOUR)).toBe(1);
        expect(yield* proven(RECORDED_AT)).toBe(0);
      }),
  );

  it.effect(
    "probes a hung volume once, refuses every repository on it, and still re-adopts one on another volume",
    () =>
      Effect.gen(function* () {
        let hungProbes = 0;
        const folders = volume();
        const probe = (path: string) => {
          if (!path.startsWith("/hung")) {
            return Effect.succeed(Option.fromUndefinedOr(folders.get(path)));
          }
          hungProbes += 1;
          return Effect.never;
        };
        const fiber = yield* Effect.forkChild(
          makeRepositoryReadoption(probe).prove([
            repository("hung/one", 7n),
            repository("hung/two", 7n),
            repository("repo"),
          ]),
        );
        yield* TestClock.adjust("2 seconds");
        const proofs = yield* Fiber.join(fiber);
        expect(proofs.map((proof) => proof.kind)).toEqual([
          "refused",
          "refused",
          "readopt",
        ]);
        expect(proofs.slice(0, 2)).toEqual(
          ["hung/one", "hung/two"].map((repositoryId) => ({
            kind: "refused",
            reason: "volume_unresponsive",
            repositoryId,
          })),
        );
        expect(hungProbes).toBe(1);
      }),
  );

  it.effect(
    "stops probing after two probes hung, and still re-adopts a repository it read before",
    () =>
      Effect.gen(function* () {
        let hungProbes = 0;
        const folders = volume();
        const probe = (path: string) => {
          if (!path.startsWith("/hung")) {
            return Effect.succeed(Option.fromUndefinedOr(folders.get(path)));
          }
          hungProbes += 1;
          return Effect.never;
        };
        const fiber = yield* Effect.forkChild(
          makeRepositoryReadoption(probe).prove([
            repository("hung/one", 1n),
            repository("repo"),
            repository("hung/two", 2n),
            repository("hung/three", 3n),
            repository("hung/four", 4n),
          ]),
        );
        yield* Effect.forEach([1, 2], () => TestClock.adjust("2 seconds"));
        const proofs = yield* Fiber.join(fiber);
        expect(
          proofs.map((proof) =>
            proof.kind === "refused" ? proof.reason : proof.kind,
          ),
        ).toEqual([
          "volume_unresponsive",
          "readopt",
          ...Array.from({ length: 3 }, () => "volume_unresponsive"),
        ]);
        expect(hungProbes).toBe(2);
      }),
  );

  it.effect("ends the whole pass at its deadline", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        makeRepositoryReadoption(() =>
          Effect.as(Effect.sleep("1500 millis"), Option.none()),
        ).prove(
          Array.from({ length: 8 }, (_, index) =>
            repository(`slow${String(index)}`, BigInt(index + 1)),
          ),
        ),
      );
      yield* Effect.forEach(Array.from({ length: 20 }), () =>
        TestClock.adjust("500 millis"),
      );
      const proofs = yield* Fiber.join(fiber);
      expect(
        proofs.map((proof) =>
          proof.kind === "refused" ? proof.reason : proof.kind,
        ),
      ).toEqual([
        ...Array.from({ length: 6 }, () => "unchanged"),
        "start_deadline",
        "start_deadline",
      ]);
    }),
  );
});
