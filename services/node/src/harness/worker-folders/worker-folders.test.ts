import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeFileSystem } from "../testing/fake-file-system.js";

import { locatePath, locationPath } from "./path-location.js";
import { absolutePathSpelling } from "./resolver-host.js";
import {
  reachesDenial,
  requireFoldersUnchanged,
  requireWorkerOutsideDenials,
  temporaryRootLocation,
  type WorkerFolders,
} from "./worker-folders.js";

let root = "";

/** Whether the temporary folder's volume folds letter case, probed with a file of its own. */
const foldsCase = (() => {
  const probe = mkdtempSync(join(tmpdir(), "maia-case-"));
  writeFileSync(join(probe, "probe"), "");
  const folds = existsSync(join(probe, "PROBE"));
  rmSync(probe, { force: true, recursive: true });
  return folds;
})();

/** A permission bit stops nobody running as root. */
const permissionsBind = process.getuid?.() !== 0;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-worker-folders-")));
  await mkdir(join(root, "state", "accounts"), { recursive: true });
  await mkdir(join(root, "runtime"));
  await mkdir(join(root, "worktree"));
  await mkdir(join(root, "home"));
  await mkdir(join(root, "elsewhere", "deep"), { recursive: true });
  await mkdir(join(root, "locked", "inner"), { recursive: true });
  await mkdir(join(root, "search-only", "inner"), { recursive: true });
  await writeFile(join(root, "a-file"), "");
  await symlink(join(root, "state"), join(root, "state-link"));
  await symlink(join(root, "elsewhere", "deep"), join(root, "deep-link"));
  await symlink(
    join(root, "state", "sessions", "not-yet"),
    join(root, "dangling"),
  );
  await symlink(join(root, "loop-b"), join(root, "loop-a"));
  await symlink(join(root, "loop-a"), join(root, "loop-b"));
  await chmod(join(root, "locked"), 0o000);
  await chmod(join(root, "search-only"), 0o111);
});

afterAll(async () => {
  if (root === "") return;
  await chmod(join(root, "locked"), 0o755);
  await chmod(join(root, "search-only"), 0o755);
  await rm(root, { force: true, recursive: true });
});

const launch = (folders: readonly string[], stateRoot = join(root, "state")) =>
  ({
    denials: [join(root, "runtime"), join(root, "home", "auth.json")],
    folders,
    stateRoot,
  }) satisfies WorkerFolders;

/** The refusal code of a launch with these folders, or "allowed". */
const verdict = (folders: readonly string[], stateRoot = join(root, "state")) =>
  Effect.runPromise(
    requireWorkerOutsideDenials(launch(folders, stateRoot)).pipe(
      Effect.as("allowed"),
      Effect.catch((error) => Effect.succeed(error.code)),
    ),
  );

describe("where a path lies", () => {
  it("follows each link before the names after it, the part not created yet included", () => {
    const location = locatePath(join(root, "state-link", "new", "file"));
    expect(location && locationPath(location)).toBe(
      join(root, "state", "new", "file"),
    );
    const stepped = locatePath(`${root}/deep-link/../worktree`);
    expect(stepped && locationPath(stepped)).toBe(
      join(root, "elsewhere", "worktree"),
    );
  });

  it("follows a link to nothing to where it leads", () => {
    const location = locatePath(join(root, "dangling"));
    expect(location && locationPath(location)).toBe(
      join(root, "state", "sessions", "not-yet"),
    );
  });

  it("cannot tell where a relative path, a loop of links or a step up below a missing name lies", () => {
    expect(locatePath("state")).toBeUndefined();
    expect(locatePath(join(root, "loop-a"))).toBeUndefined();
    expect(locatePath(`${root}/missing/../state`)).toBeUndefined();
  });

  it.skipIf(!permissionsBind)(
    "cannot tell where a path lies under a folder it may not search",
    () => {
      expect(locatePath(join(root, "locked", "inner"))).toBeUndefined();
      expect(locatePath(join(root, "search-only", "inner"))?.existing).toBe(
        join(root, "search-only", "inner"),
      );
    },
  );
});

/** The read denials of the guard tests: the state folder and an auth file not created yet. */
const denials = () => [join(root, "state"), join(root, "home", "auth.json")];

describe("a call's path and the read denials", () => {
  it("reaches a denial through a link to nothing, and a search reaches one it holds", () => {
    expect(reachesDenial(join(root, "dangling"), denials())).toBe("denied");
    expect(reachesDenial(root, denials())).toBe("denied");
    expect(reachesDenial(join(root, "worktree"), denials())).toBe("clear");
  });

  it("re-locates a denial created after the launch", async () => {
    const later = join(root, "later");
    expect(reachesDenial(join(root, "worktree"), [later])).toBe("clear");
    await symlink(join(root, "worktree"), later);
    expect(reachesDenial(join(root, "worktree", "x"), [later])).toBe("denied");
    await rm(later);
  });

  it.skipIf(!foldsCase)(
    "refuses a not-yet-created denial in another letter case where the volume folds case",
    () => {
      expect(reachesDenial(join(root, "home", "AUTH.JSON"), denials())).toBe(
        "denied",
      );
    },
  );

  it.skipIf(foldsCase)(
    "allows a sibling whose name differs in letter case on a volume that keeps case",
    () => {
      expect(reachesDenial(join(root, "home", "AUTH.JSON"), denials())).toBe(
        "clear",
      );
      expect(
        reachesDenial(join(root, "home", "AUTH.JSON"), denials(), {
          platform: "darwin",
        }),
      ).toBe("clear");
    },
  );

  it("cannot tell when the path or a denial does not resolve", () => {
    expect(reachesDenial(join(root, "loop-a"), denials())).toBe("unresolved");
    expect(reachesDenial(join(root, "worktree"), [join(root, "loop-a")])).toBe(
      "unresolved",
    );
  });
});

describe("worker folders and the Node's private folders", () => {
  it("refuses a worktree or start folder that is a private folder or lies in one, through a link too, and allows one beside them", async () => {
    expect(
      await Promise.all([
        verdict([join(root, "state")]),
        verdict([join(root, "worktree"), join(root, "state", "accounts")]),
        verdict([join(root, "state-link", "accounts")]),
        verdict([join(root, "runtime")]),
        verdict([join(root, "worktree")], join(root, "state-link")),
        verdict([join(root, "worktree")], "state"),
        verdict([join(root, "worktree")]),
      ]),
    ).toEqual([
      "configuration_invalid",
      "configuration_invalid",
      "configuration_invalid",
      "configuration_invalid",
      "allowed",
      "configuration_invalid",
      "allowed",
    ]);
  });

  it("refuses a folder that does not exist yet, a link to one, a file, a relative path and a step up below a missing name", async () => {
    expect(
      await Promise.all([
        verdict([join(root, "dangling")]),
        verdict([join(root, "worktree", "not-yet")]),
        verdict([join(root, "a-file")]),
        verdict(["worktree"]),
        verdict([`${root}/missing/../worktree`]),
        verdict([join(root, "loop-a")]),
      ]),
    ).toEqual(Array.from({ length: 6 }, () => "configuration_invalid"));
  });

  it("refuses a launch whose private folder cannot be located", async () => {
    expect(
      await Effect.runPromise(
        requireWorkerOutsideDenials({
          denials: [join(root, "loop-a")],
          folders: [join(root, "worktree")],
          stateRoot: join(root, "state"),
        }).pipe(
          Effect.as("allowed"),
          Effect.catch((error) => Effect.succeed(error.code)),
        ),
      ),
    ).toBe("configuration_invalid");
  });

  it.skipIf(!permissionsBind)(
    "refuses a folder under a folder the Node may not search, and finds one under a search-only folder",
    async () => {
      expect(await verdict([join(root, "locked", "inner")])).toBe(
        "configuration_invalid",
      );
      expect(await verdict([join(root, "search-only", "inner")])).toBe(
        "allowed",
      );
      expect(
        await verdict(
          [join(root, "search-only", "inner")],
          join(root, "search-only"),
        ),
      ).toBe("configuration_invalid");
    },
  );

  /* The data volume holds the real path (`/private/var/...`), never the `/var/...` link `tmpdir()` names. */
  it.skipIf(
    process.platform !== "darwin" ||
      !existsSync(`/System/Volumes/Data${realpathSync(tmpdir())}`),
  )(
    "refuses a private folder spelled through macOS's data volume",
    async () => {
      expect(
        locatePath(`/System/Volumes/Data${join(root, "state")}`),
      ).toMatchObject({ existing: join(root, "state"), tail: [] });
      expect(
        await verdict([`/System/Volumes/Data${join(root, "state")}`]),
      ).toBe("configuration_invalid");
      expect(
        await verdict([join(root, "worktree")], `/System/Volumes/Data${root}`),
      ).toBe("configuration_invalid");
    },
  );

  it("refuses at the spawn a folder swapped after the check", async () => {
    const swapped = join(root, "swapped");
    await mkdir(swapped);
    const input = launch([swapped]);
    const checked = await Effect.runPromise(requireWorkerOutsideDenials(input));
    const unchanged = (before = checked) =>
      Effect.runPromise(
        requireFoldersUnchanged(input, before).pipe(
          Effect.as("allowed"),
          Effect.catch((error) => Effect.succeed(error.code)),
        ),
      );
    expect(await unchanged()).toBe("allowed");
    await rename(swapped, join(root, "swapped-away"));
    await mkdir(swapped);
    expect(await unchanged()).toBe("configuration_invalid");
    await rm(swapped, { recursive: true });
    await symlink(join(root, "state", "accounts"), swapped);
    expect(await unchanged()).toBe("configuration_invalid");
  });
});

describe("macOS's data volume, on a fake file system", () => {
  const darwin = {
    files: fakeFileSystem({
      "/private": { identity: [2, 30] },
      "/private/tmp": { identity: [2, 31] },
      "/System": { identity: [1, 10] },
      "/System/Library": { identity: [1, 11] },
      "/System/Volumes": { identity: [1, 12] },
      "/System/Volumes/Data": { identity: [2, 2] },
      "/System/Volumes/Data/private": { identity: [2, 30] },
      "/System/Volumes/Data/private/tmp": { identity: [2, 31] },
      "/System/Volumes/Data/Users": { identity: [2, 20] },
      "/System/Volumes/Data/Users/me": { identity: [2, 21] },
      "/System/Volumes/Data/Users/me/state": { identity: [2, 22] },
      "/tmp": { link: "private/tmp" },
      "/Users": { identity: [2, 20] },
      "/Users/me": { identity: [2, 21] },
      "/Users/me/state": { identity: [2, 22] },
    }),
    platform: "darwin" as const,
  };

  it("strips the data volume's prefix from a path the shorter spelling names too", () => {
    expect(
      locatePath("/System/Volumes/Data/Users/me/state/node.sqlite", darwin),
    ).toMatchObject({ existing: "/Users/me/state", tail: ["node.sqlite"] });
    expect(locatePath("/System/Volumes/Data", darwin)).toMatchObject({
      existing: "/System/Volumes/Data",
      tail: [],
    });
  });

  it("counts the data volume and the folders above it as holding a denial that volume holds", () => {
    expect(
      [
        "/System/Volumes/Data",
        "/System/Volumes",
        "/System",
        "/System/Volumes/Data/Users",
        "/System/Library",
        "/private/tmp",
      ].map((path) => reachesDenial(path, ["/Users/me/state"], darwin)),
    ).toEqual(["denied", "denied", "denied", "denied", "clear", "clear"]);
    expect(
      reachesDenial("/System/Volumes/Data", ["/Users/me/state"], {
        ...darwin,
        platform: "linux",
      }),
    ).toBe("clear");
  });

  it("locates the shared temporary folder through its link", async () => {
    expect(await Effect.runPromise(temporaryRootLocation(darwin))).toBe(
      "/private/tmp",
    );
  });
});

describe("Windows paths", () => {
  it("refuses drive-relative and root-relative paths and drops the verbatim prefix", () => {
    expect(absolutePathSpelling("C:folder", win32)).toBeUndefined();
    expect(absolutePathSpelling("\\folder", win32)).toBeUndefined();
    expect(absolutePathSpelling("\\\\.\\C:\\folder", win32)).toBeUndefined();
    expect(absolutePathSpelling("\\\\?\\C:\\Users\\x", win32)).toBe(
      "C:\\Users\\x",
    );
    expect(absolutePathSpelling("\\\\?\\UNC\\server\\share\\x", win32)).toBe(
      "\\\\server\\share\\x",
    );
    expect(absolutePathSpelling("C:/Users/x", win32)).toBe("C:\\Users\\x");
    expect(absolutePathSpelling("\\\\server\\share\\x", win32)).toBe(
      "\\\\server\\share\\x",
    );
  });
});
