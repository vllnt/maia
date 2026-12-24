import { join } from "node:path";

import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { leavingUntouched } from "../../testing/database-files.js";
import {
  faultyFileSystem,
  type FileSystemFault,
} from "../../testing/faulty-file-system.js";
import { flushLedger } from "../../testing/flush-ledger-file-system.js";
import {
  CANARY_2,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  seeded,
} from "../../testing/release-fixture.js";
import {
  encodeSelection,
  layoutOf,
  type ReleaseLayout,
} from "../base/index.js";

import { encodeInstallRecord, makeInstallRecord } from "./records.js";
import {
  ensureHome,
  homeFacts,
  homeFileText,
  installedReleaseManifest,
  isTemporaryOf,
  listInstalled,
  nonce,
  readInstalled,
  readSelection,
  readStatus,
  replaceAtomically,
  sweepTemporaries,
  syncTree,
  withInstallLock,
} from "./store.js";
import { listUpdates } from "./update-record.js";

const freshRoot = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const base = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-store-",
  });
  return { base, layout: layoutOf(join(base, "home")) };
});

const homeReady = Effect.gen(function* () {
  const { base, layout } = yield* freshRoot;
  yield* ensureHome(layout);
  return { base, layout };
});

const recordOf = (version: string) =>
  makeInstallRecord({
    projectSha256: "a".repeat(64),
    tarballs: [{ name: `maiaos-node-${version}.tgz`, sha256: "b".repeat(64) }],
    version,
  });

const installedAs = (layout: ReleaseLayout, version: string, record?: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = join(layout.versionsDirectory, version);
    yield* fileSystem.makeDirectory(directory, { mode: 0o700 });
    if (record !== undefined) {
      yield* fileSystem.writeFileString(
        join(directory, ".maia-installed.json"),
        record,
      );
    }
    return directory;
  });

const modeOf = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.stat(path)).pipe(
    Effect.map((info) => info.mode & 0o777),
  );

layer(platformLayer)("the Maia home", (it) => {
  it.effect("is created private, with versions/ and locks/", () =>
    Effect.gen(function* () {
      const { layout } = yield* freshRoot;

      yield* ensureHome(layout);

      expect(yield* modeOf(layout.root)).toBe(0o700);
      expect(yield* modeOf(layout.versionsDirectory)).toBe(0o700);
      expect(yield* modeOf(layout.locksDirectory)).toBe(0o700);
    }),
  );

  it.effect("is left as it is when it already exists", () =>
    Effect.gen(function* () {
      const { layout } = yield* homeReady;
      yield* leavingUntouched(layout.root, ensureHome(layout));
    }),
  );

  it.effect(
    "refuses a root other users can enter, and a root that is a file",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const open = yield* homeReady;
        yield* fileSystem.chmod(open.layout.root, 0o750);
        expect((yield* Effect.flip(ensureHome(open.layout))).message).toContain(
          "private",
        );

        const file = yield* freshRoot;
        yield* fileSystem.writeFileString(file.layout.root, "x");
        expect((yield* Effect.flip(ensureHome(file.layout))).message).toContain(
          "not a directory",
        );
      }),
  );

  [
    ["the root", (layout: ReleaseLayout) => layout.root],
    ["versions/", (layout: ReleaseLayout) => layout.versionsDirectory],
    ["locks/", (layout: ReleaseLayout) => layout.locksDirectory],
  ].forEach(([name, locate]) => {
    it.effect(`refuses a symbolic link in place of ${String(name)}`, () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { base, layout } = yield* homeReady;
        const target = join(base, "elsewhere");
        yield* fileSystem.makeDirectory(target, { mode: 0o700 });
        const path =
          typeof locate === "function" ? locate(layout) : layout.root;
        yield* fileSystem.remove(path, { recursive: true });
        yield* fileSystem.symlink(target, path);

        const error = yield* Effect.flip(ensureHome(layout));

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("symbolic link");
        expect(yield* fileSystem.readDirectory(target)).toEqual([]);
      }),
    );
  });
});

layer(platformLayer)("an atomic replace", (it) => {
  it.effect(
    "writes the content with the mode asked and leaves no temporary file",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { layout } = yield* homeReady;
        const path = join(layout.root, "file");

        yield* replaceAtomically(path, "one\n", 0o755);
        yield* replaceAtomically(path, "two\n", 0o755);

        expect(yield* fileSystem.readFileString(path)).toBe("two\n");
        expect(yield* modeOf(path)).toBe(0o755);
        expect(
          (yield* fileSystem.readDirectory(layout.root)).toSorted(),
        ).toEqual(["file", "locks", "versions"]);
      }),
  );

  it.effect("sweeps the leftovers of its own path and no other", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { layout } = yield* homeReady;
      const path = join(layout.root, "maia");
      yield* Effect.forEach(
        ["maia.new-1", "maia.new-ff", "maia-node.new-1", "maia-node"],
        (name) => fileSystem.writeFileString(join(layout.root, name), "x"),
      );

      yield* sweepTemporaries(path);

      expect((yield* fileSystem.readDirectory(layout.root)).toSorted()).toEqual(
        ["locks", "maia-node", "maia-node.new-1", "versions"],
      );
    }),
  );

  it.effect(
    "removes the names it generates and keeps every other name that starts alike",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { layout } = yield* homeReady;
        const path = join(layout.root, "current");
        const generated = ["current.new-0", "current.new-7fffffff"];
        const others = [
          "current.new-",
          "current.new-FF",
          "current.new-backup",
          "current.new-123456789",
          "current.new-1f.keep",
          "current.new-deadbeef",
          "current.new-80000000",
          "current.new-00000001",
        ];
        yield* Effect.forEach([...generated, ...others], (name) =>
          fileSystem.writeFileString(join(layout.root, name), "x"),
        );
        yield* fileSystem.makeDirectory(join(layout.root, "current.new-ab"));

        yield* sweepTemporaries(path);

        expect(
          (yield* fileSystem.readDirectory(layout.root)).toSorted(),
        ).toEqual(
          [...others, "current.new-ab", "locks", "versions"].toSorted(),
        );
      }),
  );

  it.effect("makes names that are safe in a file name", () =>
    Effect.gen(function* () {
      const names = yield* Effect.all(Array.from({ length: 300 }, () => nonce));
      names.forEach((name) => {
        expect(name).toMatch(/^[0-9a-f]+$/u);
        expect(isTemporaryOf("base", `base.new-${name}`)).toBe(true);
      });
      expect(new Set(names).size).toBeGreaterThan(250);
    }),
  );
});

layer(platformLayer)("flushing a tree", (it) => {
  const treeWithLinks = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { base } = yield* freshRoot;
    const tree = join(base, "tree");
    yield* fileSystem.makeDirectory(join(tree, "folder"), { recursive: true });
    yield* fileSystem.makeDirectory(join(base, "outside"));
    yield* fileSystem.writeFileString(join(base, "outside", "payload"), "x");
    yield* fileSystem.writeFileString(join(tree, "folder", "file"), "x");
    yield* fileSystem.symlink(join(base, "outside"), join(tree, "to-folder"));
    yield* fileSystem.symlink(join(base, "missing"), join(tree, "dangling"));
    return tree;
  });

  it.effect("flushes a link neither to open it nor to follow it", () =>
    Effect.gen(function* () {
      const tree = yield* treeWithLinks;

      yield* syncTree(tree).pipe(
        Effect.provide(
          faultyFileSystem({
            method: "sync",
            path: /\/(to-folder|dangling)$/u,
          }),
        ),
      );
    }),
  );

  const linkTargetFaults: FileSystemFault["method"][] = [
    "open",
    "readDirectory",
    "stat",
    "sync",
  ];
  linkTargetFaults.forEach((method) => {
    it.effect(
      `never visits what a link points to: ${method} of it would fail`,
      () =>
        Effect.gen(function* () {
          const tree = yield* treeWithLinks;

          yield* syncTree(tree).pipe(
            Effect.provide(
              faultyFileSystem({ method, path: /\/to-folder(\/|$)/u }),
            ),
          );
        }),
    );
  });

  const walkFaults: FileSystemFault["method"][] = ["readLink", "stat"];
  walkFaults.forEach((method) => {
    it.effect(`fails when ${method} of a folder fails while it walks`, () =>
      Effect.gen(function* () {
        const tree = yield* treeWithLinks;

        const error = yield* Effect.flip(
          syncTree(tree).pipe(
            Effect.provide(faultyFileSystem({ method, path: /\/folder$/u })),
          ),
        );

        expect(error).toMatchObject({ code: "release_failed" });
        expect(error.message).toContain("flush the installed tree");
      }),
    );
  });

  it.effect(
    "flushes a folder's payload even where a recursive listing would skip the folder",
    () => {
      const ledger = flushLedger();
      return Effect.gen(function* () {
        const tree = yield* treeWithLinks;

        yield* syncTree(tree).pipe(
          Effect.provide(
            faultyFileSystem({ method: "skipsDescent", path: /\/folder$/u }),
          ),
        );

        expect(
          ledger.unflushed([
            tree,
            join(tree, "folder"),
            join(tree, "folder", "file"),
          ]),
        ).toEqual([]);
      }).pipe(Effect.provide(ledger.layer));
    },
  );

  it.effect("flushes the files and folders it reads", () =>
    Effect.gen(function* () {
      const tree = yield* treeWithLinks;

      const error = yield* Effect.flip(
        syncTree(tree).pipe(
          Effect.provide(
            faultyFileSystem({ method: "sync", path: /\/folder\/file$/u }),
          ),
        ),
      );

      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).toContain("flush the installed tree");
    }),
  );
});

layer(platformLayer)("the selection file", (it) => {
  it.effect("is nothing before the first selection", () =>
    Effect.gen(function* () {
      const { layout } = yield* homeReady;
      expect(yield* readSelection(layout)).toBeUndefined();
    }),
  );

  it.effect("is read back", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { layout } = yield* homeReady;
      const selection = {
        current: NIGHTLY_2,
        interpreter: process.execPath,
        previous: NIGHTLY_1,
        profile: "default",
      };
      yield* fileSystem.writeFileString(
        layout.pointer,
        encodeSelection(selection),
      );
      expect(yield* readSelection(layout)).toEqual(selection);
    }),
  );

  it.effect("is refused when it is a symbolic link", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { base, layout } = yield* homeReady;
      yield* fileSystem.writeFileString(
        join(base, "real"),
        encodeSelection({
          current: NIGHTLY_1,
          interpreter: process.execPath,
          profile: "default",
        }),
      );
      yield* fileSystem.symlink(join(base, "real"), layout.pointer);
      const error = yield* Effect.flip(readSelection(layout));
      expect(error.message).toContain("symbolic link");
    }),
  );

  it.effect("fails, not reads nothing, when reading it as a link fails", () =>
    Effect.gen(function* () {
      const { layout } = yield* homeReady;
      const error = yield* Effect.flip(
        readSelection(layout).pipe(
          Effect.provide(
            faultyFileSystem({ method: "readLink", path: /\/current$/u }),
          ),
        ),
      );
      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).toContain("is a link");
    }),
  );
});

layer(platformLayer)("installed versions", (it) => {
  it.effect("are nothing when absent", () =>
    Effect.gen(function* () {
      const { layout } = yield* homeReady;
      expect(yield* readInstalled(layout, NIGHTLY_1)).toBeUndefined();
    }),
  );

  it.effect("are read from their completion record", () =>
    Effect.gen(function* () {
      const { layout } = yield* homeReady;
      yield* installedAs(
        layout,
        NIGHTLY_1,
        encodeInstallRecord(recordOf(NIGHTLY_1)),
      );
      expect(yield* readInstalled(layout, NIGHTLY_1)).toEqual(
        recordOf(NIGHTLY_1),
      );
    }),
  );

  const unusable: readonly (readonly [string, string | undefined, string])[] = [
    ["no record", undefined, "no install record"],
    [
      "a record of an unknown format",
      '{"format":"maia.release-install/v3"}',
      "maia.release-install/v3",
    ],
    [
      "a record for another version",
      encodeInstallRecord(recordOf(NIGHTLY_2)),
      "another version",
    ],
    ["a record that is not JSON", "{", "not valid JSON"],
  ];
  unusable.forEach(([name, record, message]) => {
    it.effect(`are refused with ${name}`, () =>
      Effect.gen(function* () {
        const { layout } = yield* homeReady;
        yield* installedAs(layout, NIGHTLY_1, record);
        const error = yield* Effect.flip(readInstalled(layout, NIGHTLY_1));
        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message.toLowerCase()).toContain(message.toLowerCase());
      }),
    );
  });

  it.effect(
    "are refused when the record or the directory is a symbolic link",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { base, layout } = yield* homeReady;
        yield* fileSystem.writeFileString(
          join(base, "record"),
          encodeInstallRecord(recordOf(NIGHTLY_1)),
        );
        const directory = yield* installedAs(layout, NIGHTLY_1);
        yield* fileSystem.symlink(
          join(base, "record"),
          join(directory, ".maia-installed.json"),
        );
        expect(
          (yield* Effect.flip(readInstalled(layout, NIGHTLY_1))).message,
        ).toContain("no install record");

        yield* fileSystem.makeDirectory(join(base, "tree"));
        yield* fileSystem.symlink(
          join(base, "tree"),
          join(layout.versionsDirectory, CANARY_2),
        );
        expect(
          (yield* Effect.flip(readInstalled(layout, CANARY_2))).message,
        ).toContain("symbolic link");
      }),
  );

  it.effect(
    "are listed oldest first, with staging directories and strangers set apart",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { layout } = yield* homeReady;
        yield* installedAs(
          layout,
          NIGHTLY_2,
          encodeInstallRecord(recordOf(NIGHTLY_2)),
        );
        yield* installedAs(
          layout,
          NIGHTLY_1,
          encodeInstallRecord(recordOf(NIGHTLY_1)),
        );
        yield* fileSystem.makeDirectory(
          join(layout.versionsDirectory, ".staging-1a"),
        );
        yield* fileSystem.makeDirectory(
          join(layout.versionsDirectory, "notes"),
        );

        const listed = yield* listInstalled(layout);

        expect(listed.installed.map(({ version }) => version)).toEqual([
          NIGHTLY_1,
          NIGHTLY_2,
        ]);
        expect(listed.incomplete).toEqual([".staging-1a"]);
      }),
  );
});

layer(platformLayer)("the release status", (it) => {
  it.effect("reads a home that does not exist without creating it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { layout } = yield* freshRoot;

      const status = yield* readStatus(layout);

      expect(status).toEqual({
        incomplete: [],
        installed: [],
        selection: undefined,
      });
      expect(yield* fileSystem.exists(layout.root)).toBe(false);
    }),
  );

  it.effect("changes nothing in a home that exists", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { layout } = yield* homeReady;
      yield* installedAs(
        layout,
        NIGHTLY_1,
        encodeInstallRecord(recordOf(NIGHTLY_1)),
      );
      yield* fileSystem.writeFileString(
        layout.pointer,
        encodeSelection({
          current: NIGHTLY_1,
          interpreter: process.execPath,
          profile: "default",
        }),
      );

      const status = yield* leavingUntouched(layout.root, readStatus(layout));

      expect(status.selection?.current).toBe(NIGHTLY_1);
      expect(status.installed).toHaveLength(1);
    }),
  );
});

const OVERRIDE = "pass --release <maia-node.release.json>";

layer(platformLayer)("the default release manifest", (it) => {
  it.effect("is the manifest of the installed version this program runs", () =>
    Effect.gen(function* () {
      const { home } = yield* seeded([CANARY_2]);

      const manifest = yield* installedReleaseManifest({
        home,
        version: CANARY_2,
      });

      expect(manifest).toBe(
        join(
          home,
          "versions",
          CANARY_2,
          "node_modules/@maiaos/node/dist/bin/maia-node.release.json",
        ),
      );
    }),
  );

  it.effect(
    "refuses a version the store does not hold, with what to type",
    () =>
      Effect.gen(function* () {
        const { home } = yield* seeded([CANARY_2]);

        const refusal = yield* Effect.flip(
          installedReleaseManifest({ home, version: NIGHTLY_1 }),
        );

        expect(refusal.code).toBe("release_refused");
        expect(refusal.message).toBe(
          `Release ${NIGHTLY_1} is not installed on this machine: run 'maia-node release install ${NIGHTLY_1}', or ${OVERRIDE}.`,
        );
      }),
  );

  it.effect("refuses a build that is not a release, with what to type", () =>
    Effect.gen(function* () {
      const { home } = yield* seeded([CANARY_2]);

      const refusal = yield* Effect.flip(
        installedReleaseManifest({ home, version: "0.0.0" }),
      );

      expect(refusal.message).toBe(
        `This build (0.0.0) is not a release, so no release can be the default: ${OVERRIDE}.`,
      );
    }),
  );
});

layer(platformLayer)("the install lock", (it) => {
  it.effect("is released after the work, whether it succeeds or fails", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { layout } = yield* homeReady;

      yield* withInstallLock(layout, Effect.void);
      yield* Effect.exit(withInstallLock(layout, Effect.fail("boom")));

      expect(yield* fileSystem.readDirectory(layout.locksDirectory)).toEqual(
        [],
      );
    }),
  );

  it.effect("serializes two holders: the second gets a retryable refusal", () =>
    Effect.gen(function* () {
      const { layout } = yield* homeReady;

      const inner = yield* withInstallLock(
        layout,
        Effect.flip(withInstallLock(layout, Effect.void)),
      );

      expect(inner).toMatchObject({ code: "release_refused", retryable: true });
    }),
  );
});

/** The code point of the UTF-8 signature some editors write first. */
const UTF8_SIGNATURE = String.fromCodePoint(65_279);

/** Root opens any file, so a test of a file it may not open runs as a user. */
const asRoot = process.getuid?.() === 0;

layer(platformLayer)("a record in the Maia home", (it) => {
  it.effect("is read without a leading UTF-8 signature", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { layout } = yield* homeReady;
      const path = join(layout.root, ".restore-point");
      yield* fileSystem.writeFileString(
        path,
        `${UTF8_SIGNATURE}release=${NIGHTLY_1}\n`,
      );

      expect(yield* homeFileText(path, "The restore point")).toBe(
        `release=${NIGHTLY_1}\n`,
      );
    }),
  );

  it.effect.skipIf(asRoot)(
    "fails, as a failed read did, when the system will not open it",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { layout } = yield* homeReady;
        yield* fileSystem.writeFileString(
          join(layout.root, ".restore-point"),
          `release=${NIGHTLY_1}\nto=${NIGHTLY_2}\nend\n`,
          { mode: 0o000 },
        );

        const error = yield* Effect.flip(homeFacts(layout, listUpdates));

        expect(error).toMatchObject({ code: "release_failed" });
        expect(error.message).toContain("cannot be opened");
      }),
  );

  it.effect("fails an update record that is a link, as a failed read did", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { base, layout } = yield* homeReady;
      const outside = join(base, "record.json");
      yield* fileSystem.writeFileString(outside, "{}");
      yield* fileSystem.makeDirectory(layout.updatesDirectory);
      yield* fileSystem.symlink(
        outside,
        join(layout.updatesDirectory, `${"a".repeat(32)}.json`),
      );

      const error = yield* Effect.flip(listUpdates(layout));

      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).toContain("symbolic link");
    }),
  );
});
