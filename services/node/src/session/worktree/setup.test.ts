import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import type { UserNamespaceSources } from "../../harness/sandbox-host/index.js";
import {
  BUBBLEWRAP_PATH,
  normalizeProcessLaunch,
  type ProcessResourceLaunchRequest,
} from "../../runtime/process/resource/contract/index.js";

import { bubblewrapContainment, setupHiddenFolders } from "./setup.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

const launch = {
  arguments_: ["-c", "make"],
  executable: "/bin/sh",
  gitCommonDirectory: "/repo/.git",
  gitCommonReadable: true,
  temporaryDirectory: "/node/tmp",
  worktreeRoot: "/work/tree",
};

/** No sysctl and no AppArmor profiles: user namespaces read as open, whatever the test host's are. */
const OPEN_NAMESPACES: UserNamespaceSources = {
  profiles: "/nonexistent/maia-apparmor-profiles",
  restrictSysctl: "/nonexistent/maia-restrict-sysctl",
};

/** A stand-in bubblewrap the test user owns, on a host with open user namespaces unless the test names others. */
const standIn = (
  bwrapPath: string,
  userNamespaces: UserNamespaceSources = OPEN_NAMESPACES,
) => ({
  bwrapOwner: process.getuid?.() ?? -1,
  bwrapPath,
  userNamespaces,
});

/** A folder with a stand-in `bwrap` when asked, and folders to hide beside it. */
const pathFolder = (withBwrap: boolean) =>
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

/** A sysctl file and a profiles folder, as the kernel shows them. */
const kernelWith = (restrict: string, profiles: readonly string[]) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const folder = await mkdtemp(join(tmpdir(), "maia-userns-"));
      await writeFile(join(folder, "restrict"), restrict);
      await Promise.all(
        profiles.map((name) =>
          mkdir(join(folder, "profiles", name), { recursive: true }),
        ),
      );
      await mkdir(join(folder, "profiles"), { recursive: true });
      return {
        folder,
        sources: {
          profiles: join(folder, "profiles"),
          restrictSysctl: join(folder, "restrict"),
        },
      };
    }),
    ({ folder }) =>
      Effect.promise(() => rm(folder, { force: true, recursive: true })),
  );

it.effect(
  "wraps the command in bubblewrap: read-only file system, an empty run folder and tmp, the home and the Node's files hidden, the worktree writable, the Git directory read-only",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);

      const { arguments_, executable, filesystem } =
        yield* bubblewrapContainment({
          ...standIn(join(folder, "bwrap")),
          fileSystem,
          hidden: [join(folder, "home"), join(folder, "state")],
        })(launch);

      expect(executable).toBe(join(folder, "bwrap"));
      // A stand-in is not bubblewrap at its one path, so it keeps the process host's rules.
      expect(filesystem).toBeUndefined();
      expect(arguments_).toEqual([
        "--die-with-parent",
        "--new-session",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/run",
        "--ro-bind-try",
        "/run/systemd/resolve",
        "/run/systemd/resolve",
        "--tmpfs",
        "/tmp",
        "--tmpfs",
        join(folder, "home"),
        "--tmpfs",
        join(folder, "state"),
        "--tmpfs",
        "/node/tmp",
        "--bind",
        "/work/tree",
        "/work/tree",
        "--ro-bind",
        "/repo/.git",
        "/repo/.git",
        "--chdir",
        "/work/tree",
        "--",
        "/bin/sh",
        "-c",
        "make",
      ]);
    }),
);

it.effect(
  "mounts the worktree read-only for a script that only decides, such as a routine precheck",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);

      const { arguments_ } = yield* bubblewrapContainment({
        ...standIn(join(folder, "bwrap")),
        fileSystem,
        hidden: [],
      })({ ...launch, gitCommonReadable: false, readOnlyWorktree: true });

      const worktree = arguments_.indexOf("/work/tree");
      expect(arguments_.slice(worktree - 1, worktree + 2)).toEqual([
        "--ro-bind",
        "/work/tree",
        "/work/tree",
      ]);
      expect(arguments_).not.toContain("--bind");
      expect(
        arguments_.slice(
          arguments_.indexOf("/repo/.git") - 1,
          arguments_.indexOf("/repo/.git") + 1,
        ),
      ).toEqual(["--tmpfs", "/repo/.git"]);
    }),
);

it.effect(
  "hides each folder once: not the root, a folder that is missing, or one inside another",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);

      const { arguments_ } = yield* bubblewrapContainment({
        ...standIn(join(folder, "bwrap")),
        fileSystem,
        hidden: [
          join(folder, "home", "nested"),
          "/",
          join(folder, "missing"),
          join(folder, "home"),
          join(folder, "home"),
        ],
      })(launch);

      const hidden = arguments_.flatMap((flag, index) =>
        flag === "--tmpfs" ? [arguments_[index + 1]] : [],
      );
      expect(hidden).toEqual([
        "/run",
        "/tmp",
        join(folder, "home"),
        "/node/tmp",
      ]);
    }),
);

it.effect(
  "masks the Git directory empty and read-only, laid after the worktree, when the command may not read it",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);

      const { arguments_ } = yield* bubblewrapContainment({
        ...standIn(join(folder, "bwrap")),
        fileSystem,
        hidden: [],
      })({ ...launch, gitCommonReadable: false });

      // Everything after the view, which ends with the mask over /tmp.
      expect(arguments_.slice(arguments_.lastIndexOf("/tmp") + 1)).toEqual([
        "--tmpfs",
        "/node/tmp",
        "--bind",
        "/work/tree",
        "/work/tree",
        "--tmpfs",
        "/repo/.git",
        "--remount-ro",
        "/repo/.git",
        "--chdir",
        "/work/tree",
        "--",
        "/bin/sh",
        "-c",
        "make",
      ]);
    }),
);

it("hides the OS user's home and the Node's state, runtime and observability roots, wherever they are", () => {
  const hidden = setupHiddenFolders({
    observabilityPath: "/xdg/maia/observability/h1/events.ndjson",
    runtimeDirectory: "/var/tmp/run/maia/h1",
    stateDirectory: "/xdg/maia/state/h1",
  });

  expect(hidden).toContain(homedir());
  // The roots hold the other profiles' folders and the Sessions' temp folders.
  expect(hidden).toContain("/xdg/maia/state");
  expect(hidden).toContain("/var/tmp/run/maia");
  expect(hidden).toContain("/xdg/maia/observability");
  // This profile's own folders stay named, for a root the sandbox cannot mask.
  expect(hidden).toContain("/xdg/maia/state/h1");
  expect(hidden).toContain("/var/tmp/run/maia/h1");
  expect(hidden).toContain("/xdg/maia/observability/h1");
});

it.effect(
  "refuses to run the command where no bubblewrap is at its path, or a link stands there",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(false);
      const linked = yield* pathFolder(true);
      yield* Effect.promise(() =>
        symlink(join(linked, "bwrap"), join(folder, "linked-bwrap")),
      );

      const refused = yield* Effect.forEach(["bwrap", "linked-bwrap"], (name) =>
        Effect.flip(
          bubblewrapContainment({
            ...standIn(join(folder, name)),
            fileSystem,
            hidden: [],
          })(launch),
        ),
      );

      expect(refused.map(({ code }) => code)).toEqual([
        EXECUTOR_HOST_ERROR_CODES.bubblewrap,
        EXECUTOR_HOST_ERROR_CODES.bubblewrap,
      ]);
      expect(refused[0]?.message).toContain(join(folder, "bwrap"));
      expect(refused[0]?.message).toContain("install the bubblewrap package");
    }),
);

it.effect(
  "refuses a bubblewrap root does not own, or that another user can write, naming the fix",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);
      const bwrapPath = join(folder, "bwrap");

      const notRoot = yield* Effect.flip(
        bubblewrapContainment({
          ...standIn(bwrapPath),
          bwrapOwner: 0,
          fileSystem,
          hidden: [],
        })(launch),
      );
      yield* Effect.promise(() => chmod(bwrapPath, 0o777));
      const writable = yield* Effect.flip(
        bubblewrapContainment({
          ...standIn(bwrapPath),
          fileSystem,
          hidden: [],
        })(launch),
      );

      [notRoot, writable].forEach((refused) => {
        expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.bubblewrap);
        expect(refused.message).toContain(`${bwrapPath} is not owned by root`);
      });
    }),
);

it.effect(
  "refuses where the kernel withholds user namespaces from bubblewrap, naming the sysctl, and runs where a profile grants them",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);
      const restricted = yield* kernelWith("1\n", []);
      const granted = yield* kernelWith("1\n", ["bwrap.1"]);
      const contain = (sources: UserNamespaceSources) =>
        bubblewrapContainment({
          ...standIn(join(folder, "bwrap"), sources),
          fileSystem,
          hidden: [],
        })(launch);

      const refused = yield* Effect.flip(contain(restricted.sources));
      const admitted = yield* contain(granted.sources);

      expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.userNamespaces);
      expect(refused.message).toContain(
        "kernel.apparmor_restrict_unprivileged_userns",
      );
      expect(admitted.executable).toBe(join(folder, "bwrap"));
    }),
);

it.effect(
  "builds the one argument vector the process policy runs in bubblewrap's own sandbox",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);
      const contain = bubblewrapContainment({
        ...standIn(join(folder, "bwrap")),
        fileSystem,
        hidden: [join(folder, "home"), join(folder, "state")],
      });
      const launches = yield* Effect.forEach(
        [
          launch,
          { ...launch, gitCommonReadable: false },
          { ...launch, gitCommonReadable: false, readOnlyWorktree: true },
        ],
        contain,
      );

      launches.forEach(({ arguments_ }) => {
        const request: ProcessResourceLaunchRequest = {
          arguments_,
          environment: {},
          executable: BUBBLEWRAP_PATH,
          filesystem: "vendor-sandbox",
          limits: {
            maximumCpuTimeMilliseconds: 60_000,
            maximumMemoryBytes: 512 * 1024 * 1024,
            maximumProcessCount: 8,
            maximumWallTimeMilliseconds: 60_000,
          },
          owner: {
            commandId: "command_setup",
            kind: "execution-command",
            workspaceId: "workspace_01",
          },
          repositoryAuthority: {
            gitCommonDevice: "1",
            gitCommonDirectory: launch.gitCommonDirectory,
            gitCommonInode: "3",
            rootDevice: "1",
            rootInode: "2",
            rootPath: launch.worktreeRoot,
          },
          standardInput: "ignore",
          streamLimits: {
            maximumDataChunkBytes: 16 * 1024,
            maximumPendingInputBytes: 1024,
            maximumPendingOutputBytes: 256 * 1024,
          },
          workingDirectory: launch.worktreeRoot,
        };
        expect(normalizeProcessLaunch(request).state).toBe("valid");
      });
    }),
);
