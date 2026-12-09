import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { ByteSize, Effect, FileSystem, Option } from "effect";
import { describe, expect } from "vitest";

import { type FakeEntry, fakeFileSystem } from "../testing/fake-file-system.js";
import type { ResolverFiles } from "../worker-folders/index.js";

import {
  type ExecutorHost,
  executorHostRefusal,
  readExecutorHost,
} from "./prerequisites.js";

type Fixture = {
  /** Loaded AppArmor profile folders, `<name>.<n>`, with their `mode` file. */
  readonly profiles?: readonly (readonly [string, string])[];
  /** Programs in the PATH folder, with their modes. */
  readonly programs?: readonly (readonly [string, number])[];
  readonly restrict?: string;
};

/** A host laid out in a temporary folder: a PATH folder, the sysctl and the profiles. */
const readFixture = (fixture: Fixture) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const bin = join(root, "bin");
    const profiles = join(root, "profiles");
    yield* fileSystem.makeDirectory(bin);
    yield* Effect.forEach(fixture.programs ?? [], ([name, mode]) =>
      fileSystem
        .writeFileString(join(bin, name), "#!/bin/sh\n")
        .pipe(Effect.andThen(fileSystem.chmod(join(bin, name), mode))),
    );
    if (fixture.profiles !== undefined)
      yield* fileSystem.makeDirectory(profiles);
    yield* Effect.forEach(fixture.profiles ?? [], ([name, mode]) =>
      fileSystem
        .makeDirectory(join(profiles, name))
        .pipe(
          Effect.andThen(
            fileSystem.writeFileString(join(profiles, name, "mode"), mode),
          ),
        ),
    );
    const restrictSysctl = join(root, "restrict");
    if (fixture.restrict !== undefined)
      yield* fileSystem.writeFileString(restrictSysctl, fixture.restrict);
    return yield* readExecutorHost({
      path: `relative/bin:${join(root, "empty")}:${bin}`,
      profiles,
      restrictSysctl,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

const UBUNTU_PROFILES = [
  ["bwrap.3", "enforce\n"],
  ["unpriv_bwrap.4", "enforce\n"],
] as const;

describe("executor host read", () => {
  it.effect(
    "finds executable bwrap and socat on the Node's absolute PATH folders only",
    () =>
      Effect.gen(function* () {
        expect(
          yield* readFixture({
            programs: [
              ["bwrap", 0o755],
              ["socat", 0o755],
            ],
            restrict: "0\n",
          }),
        ).toEqual({
          bubblewrap: "found",
          socat: "found",
          userNamespaces: "allowed",
        });
        expect(
          yield* readFixture({
            programs: [
              ["bwrap", 0o755],
              ["socat", 0o644],
            ],
          }),
        ).toMatchObject({ bubblewrap: "found", socat: "missing" });
        expect(yield* readFixture({})).toMatchObject({
          bubblewrap: "missing",
          socat: "missing",
        });
      }),
  );

  it.effect("reads the userns sysctl and the bwrap profiles Ubuntu loads", () =>
    Effect.gen(function* () {
      const states = [
        // The defect host: restricted, and no profile lets bwrap through.
        yield* readFixture({ restrict: "1\n" }),
        yield* readFixture({ profiles: UBUNTU_PROFILES, restrict: "1\n" }),
        yield* readFixture({ profiles: UBUNTU_PROFILES, restrict: "0\n" }),
        yield* readFixture({
          profiles: [
            ["bwrap.3", "enforce\n"],
            ["unpriv_bwrap.4", "complain\n"],
          ],
          restrict: "0\n",
        }),
        // The owner's fix: sysctl 0 and the stock profile disabled.
        yield* readFixture({ profiles: [], restrict: "0\n" }),
        // A kernel without the sysctl or AppArmor.
        yield* readFixture({}),
      ];
      expect(states.map((host) => host.userNamespaces)).toEqual([
        "restricted",
        "no_nesting",
        "no_nesting",
        "allowed",
        "allowed",
        "allowed",
      ]);
    }),
  );
});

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

const READY: ExecutorHost = {
  bubblewrap: "found",
  socat: "found",
  userNamespaces: "allowed",
};

const refusalOf = (
  host: ExecutorHost | undefined,
  executor: "claude-code" | "codex-cli",
  access: "read" | "write",
) => {
  const refused = executorHostRefusal(host, executor, access);
  return refused === undefined
    ? undefined
    : { code: refused.code, message: refused.message };
};

describe("executor host refusal", () => {
  it("refuses Codex at any access without bubblewrap or user namespaces", () => {
    (["read", "write"] as const).forEach((access) => {
      expect(
        refusalOf({ ...READY, bubblewrap: "missing" }, "codex-cli", access),
      ).toEqual({
        code: "host_bubblewrap_missing",
        message:
          "Codex Sessions on this Linux Node need bubblewrap, and no bwrap is on the Node's PATH: install the bubblewrap package, then retry. The owner applies the fix; Maia never changes the host. 'maia status' lists every prerequisite.",
      });
      expect(
        refusalOf(
          { ...READY, userNamespaces: "restricted" },
          "codex-cli",
          access,
        ),
      ).toMatchObject({
        code: "host_user_namespaces_restricted",
        message: expect.stringContaining(
          "kernel.apparmor_restrict_unprivileged_userns is 1 with no AppArmor profile for bwrap loaded",
        ) as string,
      });
    });
    // Codex nests no user namespace, and needs no socat.
    expect(
      refusalOf(
        { ...READY, socat: "missing", userNamespaces: "no_nesting" },
        "codex-cli",
        "write",
      ),
    ).toBeUndefined();
  });

  it("refuses a coding Claude Code Session without bwrap, socat or nesting, and never a reading one", () => {
    const nothing: ExecutorHost = {
      bubblewrap: "missing",
      socat: "missing",
      userNamespaces: "restricted",
    };
    expect(refusalOf(nothing, "claude-code", "read")).toBeUndefined();
    expect(refusalOf(nothing, "claude-code", "write")?.code).toBe(
      "host_bubblewrap_missing",
    );
    expect(
      refusalOf({ ...READY, socat: "missing" }, "claude-code", "write"),
    ).toEqual({
      code: "host_socat_missing",
      message:
        "Coding Claude Code Sessions on this Linux Node need socat, and no socat is on the Node's PATH: install the socat package, then retry. The owner applies the fix; Maia never changes the host. 'maia status' lists every prerequisite.",
    });
    (["no_nesting", "restricted"] as const).forEach((userNamespaces) => {
      expect(
        refusalOf({ ...READY, userNamespaces }, "claude-code", "write"),
      ).toMatchObject({
        code: "host_user_namespaces_restricted",
        message: expect.stringContaining(
          "set kernel.apparmor_restrict_unprivileged_userns to 0 and stop enforcing the unpriv_bwrap AppArmor profile",
        ) as string,
      });
    });
    expect(refusalOf(READY, "claude-code", "write")).toBeUndefined();
  });

  it("refuses Codex at any access while a read denial lies inside /tmp, and names the fix", () => {
    (["read", "write"] as const).forEach((access) => {
      expect(
        refusalOf({ ...READY, readDenials: "inside_tmp" }, "codex-cli", access),
      ).toEqual({
        code: "host_read_denial_in_tmp",
        message:
          "Codex Sessions on this Linux Node cannot start their sandbox: the Node's runtime folder, its state folder or Maia's auth file lies inside /tmp, which Codex's sandbox hides before it mounts Maia's denial of it. Set XDG_RUNTIME_DIR and XDG_STATE_HOME, or runtime.root (and MAIA_HOME, if the auth file is there), to private folders outside /tmp, then restart the Node. The owner applies the fix; Maia never changes the host. 'maia status' lists every prerequisite.",
      });
      expect(
        refusalOf(
          { ...READY, readDenials: "outside_tmp" },
          "codex-cli",
          access,
        ),
      ).toBeUndefined();
    });
    expect(
      refusalOf({ ...READY, readDenials: "unreadable" }, "codex-cli", "read"),
    ).toMatchObject({
      code: "host_read_denial_in_tmp",
      message: expect.stringContaining(
        "cannot tell where the Node's runtime folder, its state folder, Maia's auth file or /tmp lies",
      ) as string,
    });
    // Claude Code's sandbox mounts its own denials, so this never refuses it.
    expect(
      refusalOf(
        { ...READY, readDenials: "inside_tmp" },
        "claude-code",
        "write",
      ),
    ).toBeUndefined();
  });

  it("refuses nothing where the Node reads no host, off Linux", () => {
    expect(refusalOf(undefined, "codex-cli", "write")).toBeUndefined();
    expect(refusalOf(undefined, "claude-code", "write")).toBeUndefined();
  });
});
