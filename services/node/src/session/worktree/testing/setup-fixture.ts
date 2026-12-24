import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import type { UserNamespaceSources } from "../../../harness/sandbox-host/index.js";

export const launch = {
  arguments_: ["-c", "make"],
  executable: "/bin/sh",
  gitCommonDirectory: "/repo/.git",
  gitCommonReadable: true,
  temporaryDirectory: "/node/tmp",
  worktreeRoot: "/work/tree",
};

/** No sysctl and no AppArmor profiles: user namespaces read as open, whatever the test host's are. */
export const OPEN_NAMESPACES: UserNamespaceSources = {
  profiles: "/nonexistent/maia-apparmor-profiles",
  restrictSysctl: "/nonexistent/maia-restrict-sysctl",
};

/** A stand-in bubblewrap the test user owns, on a host with open user namespaces unless the test names others. */
export const standIn = (
  bwrapPath: string,
  userNamespaces: UserNamespaceSources = OPEN_NAMESPACES,
) => ({
  bwrapOwner: process.getuid?.() ?? -1,
  bwrapPath,
  userNamespaces,
});

/** A folder with a stand-in `bwrap` when asked, and folders to hide beside it. */
export const pathFolder = (withBwrap: boolean) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const folder = await realpath(await mkdtemp(join(tmpdir(), "maia-bw-")));
      if (withBwrap) {
        await writeFile(join(folder, "bwrap"), "#!/bin/sh\n");
        await chmod(join(folder, "bwrap"), 0o755);
      }
      await mkdir(join(folder, "home", "nested"), { recursive: true });
      await mkdir(join(folder, "state"));
      return folder;
    }),
    (folder) =>
      Effect.promise(() => rm(folder, { force: true, recursive: true })),
  );
