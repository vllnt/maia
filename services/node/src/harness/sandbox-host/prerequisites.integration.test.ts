import { it } from "@effect/vitest";
import { ByteSize, Effect, FileSystem, Option } from "effect";
import { describe, expect } from "vitest";

import { type FakeEntry, fakeFileSystem } from "../testing/fake-file-system.js";
import type { ResolverFiles } from "../worker-folders/index.js";

import { readExecutorHost } from "./prerequisites.js";

/** A host folder tree: `/home/user` and `/tmp` exist, any other path not named is missing. */
const HOST: Readonly<Record<string, FakeEntry>> = {
  "/home": { identity: [1, 3] },
  "/home/user": { identity: [1, 4] },
  "/tmp": { identity: [1, 5] },
};

/** The host's files, where looking at `forbidden` fails as a folder the Node may not search does. */
const filesOf = (
  entries: Readonly<Record<string, FakeEntry>>,
  forbidden?: string,
): ResolverFiles => {
  const files = fakeFileSystem(entries);
  return {
    ...files,
    lstat: (path) => {
      if (path === forbidden)
        throw Object.assign(new Error(`EACCES: '${path}'`), { code: "EACCES" });
      return files.lstat(path);
    },
  };
};

/** What `stat` says lies at a path: a folder, unless the test names it a file. */
const infoOf = (type: FileSystem.File.Type): FileSystem.File.Info => ({
  atime: Option.none(),
  birthtime: Option.none(),
  blksize: Option.none(),
  blocks: Option.none(),
  dev: 1n,
  gid: Option.none(),
  ino: Option.none(),
  mode: 0o755,
  mtime: Option.none(),
  nlink: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(0),
  type,
  uid: Option.none(),
});

const readDenialsOn = (
  entries: Readonly<Record<string, FakeEntry>>,
  readDenials: readonly string[],
  host: { readonly file?: string; readonly forbidden?: string } = {},
) =>
  readExecutorHost({
    path: "",
    readDenials,
    resolver: { files: filesOf(entries, host.forbidden), platform: "linux" },
  }).pipe(
    Effect.provide(
      FileSystem.layerNoop({
        stat: (path) =>
          Effect.succeed(infoOf(path === host.file ? "File" : "Directory")),
      }),
    ),
    Effect.map((reading) => reading.readDenials),
  );

const RUNTIME = "/home/user/.cache/run/maia/0123456789abcdef";

const AUTH = "/home/user/.maia/auth.json";

describe("worker read denials", () => {
  it.effect(
    "lie inside /tmp when a denial, as named or where its links lead, is inside it",
    () =>
      Effect.gen(function* () {
        expect(yield* readDenialsOn(HOST, [RUNTIME, AUTH])).toBe("outside_tmp");
        // The default runtime root with no XDG_RUNTIME_DIR.
        expect(
          yield* readDenialsOn(HOST, ["/tmp/maia-1000/0123456789abcdef", AUTH]),
        ).toBe("inside_tmp");
        // A runtime folder outside /tmp whose parent links into it.
        expect(
          yield* readDenialsOn(
            { ...HOST, "/home/user/.cache": { link: "/tmp/cache" } },
            [RUNTIME, AUTH],
          ),
        ).toBe("inside_tmp");
        // An existing link into /tmp, apart from a link to a missing target.
        expect(
          yield* readDenialsOn(
            {
              ...HOST,
              "/home/user/.cache": { link: "/tmp/cache" },
              "/tmp/cache": { identity: [1, 10] },
            },
            [RUNTIME, AUTH],
          ),
        ).toBe("inside_tmp");
        // Named inside /tmp, it refuses even where its link leads out of it.
        expect(
          yield* readDenialsOn(
            { ...HOST, "/tmp/run": { link: "/home/user/run" } },
            ["/tmp/run/maia", AUTH],
          ),
        ).toBe("inside_tmp");
        expect(yield* readDenialsOn(HOST, [])).toBeUndefined();
      }),
  );

  it.effect(
    "follow a dangling link, at the path or an ancestor, to where it leads",
    () =>
      Effect.gen(function* () {
        expect(
          yield* readDenialsOn(
            {
              ...HOST,
              "/home/user/.maia": { identity: [1, 6] },
              [AUTH]: { link: "/tmp/not-yet/auth.json" },
            },
            [RUNTIME, AUTH],
          ),
        ).toBe("inside_tmp");
        // A relative target resolves against the link's folder.
        expect(
          yield* readDenialsOn(
            { ...HOST, "/home/user/.maia": { link: "../../tmp/maia-home" } },
            [RUNTIME, AUTH],
          ),
        ).toBe("inside_tmp");
      }),
  );

  it.effect(
    "count /tmp where it lies: through its own link and a bind mount of it",
    () =>
      Effect.gen(function* () {
        const linked = {
          ...HOST,
          "/private": { identity: [1, 7] },
          "/private/tmp": { identity: [1, 5] },
          "/tmp": { link: "private/tmp" },
        } as const;
        expect(
          yield* readDenialsOn(linked, ["/private/tmp/maia-1000/run", AUTH]),
        ).toBe("inside_tmp");
        expect(
          yield* readDenialsOn({ ...HOST, "/srv": { identity: [1, 5] } }, [
            "/srv/maia-1000/run",
          ]),
        ).toBe("inside_tmp");
      }),
  );

  it.effect(
    "compare normalized paths: a sibling of /tmp and a path that leaves it are outside it",
    () =>
      Effect.gen(function* () {
        expect(
          yield* readDenialsOn({ ...HOST, "/tmpfoo": { identity: [1, 8] } }, [
            "/tmpfoo/x",
          ]),
        ).toBe("outside_tmp");
        expect(
          yield* readDenialsOn({ ...HOST, "/tmp/a": { identity: [1, 9] } }, [
            "/tmp/a/../../home/user/maia",
            AUTH,
          ]),
        ).toBe("outside_tmp");
        expect(yield* readDenialsOn(HOST, ["/tmp", "/tmp/."])).toBe(
          "inside_tmp",
        );
      }),
  );

  it.effect(
    "are unreadable, never outside /tmp, when the resolver cannot locate one",
    () =>
      Effect.gen(function* () {
        // A folder on the path the Node may not search.
        expect(
          yield* readDenialsOn(HOST, [RUNTIME, AUTH], {
            forbidden: "/home/user/.cache",
          }),
        ).toBe("unreadable");
        // Links that lead to each other.
        expect(
          yield* readDenialsOn(
            {
              ...HOST,
              "/home/user/a": { link: "/home/user/b" },
              "/home/user/b": { link: "/home/user/a" },
            },
            ["/home/user/a"],
          ),
        ).toBe("unreadable");
        // A step up below a missing name, a relative path, and no /tmp.
        expect(
          yield* readDenialsOn(HOST, ["/tmp/a/../../home/user/maia"]),
        ).toBe("unreadable");
        expect(yield* readDenialsOn(HOST, ["tmp/maia-1000/run"])).toBe(
          "unreadable",
        );
        expect(
          yield* readDenialsOn(
            {
              "/home": { identity: [1, 3] },
              "/home/user": { identity: [1, 4] },
            },
            [RUNTIME],
          ),
        ).toBe("unreadable");
        // A file where /tmp should be a folder.
        expect(
          yield* readDenialsOn(HOST, [RUNTIME, AUTH], { file: "/tmp" }),
        ).toBe("unreadable");
      }),
  );
});
