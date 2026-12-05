import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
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

import { sessionWorktreePolicy } from "./policy.js";
import {
  bubblewrapContainment,
  readSetupScript,
  setupHiddenFolders,
} from "./setup.js";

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

const sha256 = (content: string): string =>
  createHash("sha256").update(content).digest("hex");

/** A worktree folder and a folder beside it that the worktree does not own. */
const worktreeFolders = Effect.acquireRelease(
  Effect.promise(async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "maia-ss-")));
    const worktree = join(base, "worktree");
    await mkdir(join(worktree, "scripts"), { recursive: true });
    await writeFile(join(worktree, "setup.sh"), "echo setup\n");
    await writeFile(join(base, "outside.sh"), "echo outside\n");
    return { base, worktree };
  }),
  ({ base }) =>
    Effect.promise(() => rm(base, { force: true, recursive: true })),
);

const review = (worktree: string, command: readonly string[]) =>
  readSetupScript(fileSystem, { command, rootPath: worktree });

/** The review's refusal of the command. */
const refusal = (worktree: string, command: readonly string[]) =>
  Effect.flip(review(worktree, command));

it.effect(
  "hashes the content a link resolves to, so editing the file behind the link changes the digest",
  () =>
    Effect.gen(function* () {
      const { worktree } = yield* worktreeFolders;
      yield* Effect.promise(async () => {
        await writeFile(join(worktree, "real.sh"), "echo one\n");
        await symlink("real.sh", join(worktree, "linked.sh"));
      });
      const command = ["/bin/sh", "linked.sh"];

      const before = yield* review(worktree, command);
      yield* Effect.promise(() =>
        writeFile(join(worktree, "real.sh"), "echo two\n"),
      );
      const after = yield* review(worktree, command);

      expect(before.files).toEqual([
        { path: "linked.sh", sha256: sha256("echo one\n") },
      ]);
      expect(after.files).toEqual([
        { path: "linked.sh", sha256: sha256("echo two\n") },
      ]);
      expect(after.digest).not.toBe(before.digest);
    }),
);

it.effect(
  "hashes an absolute path inside the worktree like the relative one",
  () =>
    Effect.gen(function* () {
      const { worktree } = yield* worktreeFolders;

      const relative = yield* review(worktree, ["/bin/sh", "setup.sh"]);
      const absolute = yield* review(worktree, [
        "/bin/sh",
        join(worktree, "setup.sh"),
      ]);
      yield* Effect.promise(() =>
        writeFile(join(worktree, "setup.sh"), "echo changed\n"),
      );
      const changed = yield* review(worktree, [
        "/bin/sh",
        join(worktree, "setup.sh"),
      ]);

      expect(absolute.files).toEqual(relative.files);
      expect(absolute.files).toEqual([
        { path: "setup.sh", sha256: sha256("echo setup\n") },
      ]);
      expect(changed.files[0]?.sha256).toBe(sha256("echo changed\n"));
    }),
);

it.effect(
  "names only files: a flag, a word, a folder, a device, a missing path and a system tool as the program name nothing",
  () =>
    Effect.gen(function* () {
      const { base, worktree } = yield* worktreeFolders;

      const script = yield* review(worktree, [
        "/bin/sh",
        "setup.sh",
        "-C",
        "scripts",
        ".",
        "--frozen-lockfile",
        "missing.sh",
        "/usr",
        "/dev/null",
        join(base, "not-there.sh"),
      ]);

      expect(script.files.map(({ path }) => path)).toEqual(["setup.sh"]);
    }),
);

it.effect(
  "refuses an absolute path to a file outside the worktree after the program, and takes the program from anywhere",
  () =>
    Effect.gen(function* () {
      const { base, worktree } = yield* worktreeFolders;
      yield* Effect.promise(() =>
        symlink(join(base, "outside.sh"), join(base, "alias.sh")),
      );

      const refusals = yield* Effect.forEach(
        [join(base, "outside.sh"), join(base, "alias.sh"), "/bin/sh"],
        (path) => refusal(worktree, ["/bin/sh", "setup.sh", path]),
      );
      const outsideProgram = yield* review(worktree, [
        join(base, "outside.sh"),
        "setup.sh",
      ]);

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain(
          "a file outside the worktree, which a confirmation does not cover",
        );
      });
      expect(outsideProgram.files.map(({ path }) => path)).toEqual([
        "setup.sh",
      ]);
    }),
);

it.effect(
  "fails when a link leaves the worktree, to a file or to a system tool",
  () =>
    Effect.gen(function* () {
      const { base, worktree } = yield* worktreeFolders;
      yield* Effect.promise(async () => {
        await symlink(join(base, "outside.sh"), join(worktree, "out.sh"));
        await symlink("/bin/sh", join(worktree, "tool"));
        await symlink("scripts/../../outside.sh", join(worktree, "up.sh"));
      });

      const refusals = yield* Effect.forEach(
        ["out.sh", "tool", "up.sh"],
        (name) => refusal(worktree, ["/bin/sh", name]),
      );

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("outside the worktree");
      });
    }),
);

it.effect("fails when a link leads nowhere, or loops", () =>
  Effect.gen(function* () {
    const { worktree } = yield* worktreeFolders;
    yield* Effect.promise(async () => {
      await symlink("nowhere.sh", join(worktree, "dangling.sh"));
      await symlink("loop-b", join(worktree, "loop-a"));
      await symlink("loop-a", join(worktree, "loop-b"));
    });

    const refusals = yield* Effect.forEach(["dangling.sh", "loop-a"], (name) =>
      refusal(worktree, ["/bin/sh", name]),
    );

    refusals.forEach((refused) => {
      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toContain("a link that leads nowhere");
    });
  }),
);

it.effect(
  "fails when a folder link leaves the worktree, even to a file that is not there",
  () =>
    Effect.gen(function* () {
      const { base, worktree } = yield* worktreeFolders;
      yield* Effect.promise(() => symlink(base, join(worktree, "folder")));

      const refusals = yield* Effect.forEach(
        ["folder/outside.sh", "folder/not-there.sh"],
        (name) => refusal(worktree, ["/bin/sh", name]),
      );

      refusals.forEach((refused) => {
        expect(refused.message).toContain("a link that leaves the worktree");
      });
    }),
);

it.effect(
  "refuses a /proc path: inside the sandbox it is not the file the Node reads",
  () =>
    Effect.gen(function* () {
      const { worktree } = yield* worktreeFolders;
      const spellings = [
        "/proc/self/cwd/setup.sh",
        "//proc/self/cwd/setup.sh",
        "/./proc/self/cwd/setup.sh",
        "/proc/thread-self/cwd/setup.sh",
        "/proc/1/root/etc/hostname",
        "/proc",
      ];

      const refusals = yield* Effect.forEach(spellings, (path) =>
        refusal(worktree, ["/bin/sh", path, "setup.sh"]),
      );

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("a /proc path");
      });
    }),
);

/** Linux's /proc, whose links lead out of the worktree; macOS has none, so a link there names nothing. */
const procLinks = existsSync("/proc/self/cwd");

it.effect.skipIf(!procLinks)(
  "refuses a link into /proc, a folder link into /proc, and a path through .. that reaches it",
  () =>
    Effect.gen(function* () {
      const { worktree } = yield* worktreeFolders;
      yield* Effect.promise(async () => {
        await symlink("/proc/self/cwd/setup.sh", join(worktree, "cwd.sh"));
        await symlink("/proc/self/cwd", join(worktree, "cwd"));
        await symlink("/", join(worktree, "root"));
      });

      const refusals = yield* Effect.forEach(
        ["cwd.sh", "cwd/setup.sh", "root/../proc/self/cwd/setup.sh"],
        (name) => refusal(worktree, ["/bin/sh", name, "setup.sh"]),
      );

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
      });
      expect(refusals[0]?.message).toContain("a link into /proc");
      expect(refusals[1]?.message).toContain("a link that leaves the worktree");
      expect(refusals[2]?.message).toContain("goes through ..");
    }),
);

it.effect(
  "refuses a path through .. even when it stays inside the worktree",
  () =>
    Effect.gen(function* () {
      const { worktree } = yield* worktreeFolders;

      const refused = yield* refusal(worktree, [
        "/bin/sh",
        "scripts/../setup.sh",
      ]);

      expect(refused.message).toContain("goes through ..");
    }),
);

it.effect(
  "refuses a command that names no script file inside the worktree, and says to wrap it in one",
  () =>
    Effect.gen(function* () {
      const { worktree } = yield* worktreeFolders;
      const commands = [
        ["/bin/sh", "-c", "sh setup.sh"],
        ["pnpm", "install", "--frozen-lockfile"],
        ["make"],
        [],
      ];

      const refusals = yield* Effect.forEach(commands, (command) =>
        refusal(worktree, command),
      );

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("names no script file");
        expect(refused.message).toContain("Put the commands in a script file");
      });
    }),
);

it.effect("refuses a file over the size the confirmation hashes whole", () =>
  Effect.gen(function* () {
    const { worktree } = yield* worktreeFolders;
    yield* Effect.promise(() =>
      writeFile(
        join(worktree, "big.sh"),
        "x".repeat(sessionWorktreePolicy.maximumSetupFileBytes + 1),
      ),
    );

    const refused = yield* refusal(worktree, ["/bin/sh", "big.sh"]);

    expect(refused.code).toBe("path_invalid");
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
