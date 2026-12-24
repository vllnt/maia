import { homedir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  BUBBLEWRAP_PATH,
  normalizeProcessLaunch,
  type ProcessResourceLaunchRequest,
} from "../../runtime/process/resource/contract/index.js";

import { bubblewrapContainment, setupHiddenFolders } from "./setup.js";
import { launch, pathFolder, standIn } from "./testing/setup-fixture.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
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
