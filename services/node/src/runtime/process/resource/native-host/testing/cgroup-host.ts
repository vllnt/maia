import {
  ByteSize,
  Effect,
  FileSystem,
  Option,
  PlatformError,
  Ref,
} from "effect";

export const USER = 1001;
/** The Node of the defect report: an SSH login session, not a user unit. */
export const LOGIN_SESSION =
  "0::/user.slice/user-1001.slice/session-68.scope\n";
export const LOGIN_PARENT = "/sys/fs/cgroup/user.slice/user-1001.slice";
/** A systemd user unit with Delegate=yes and DelegateSubgroup=node. */
export const USER_UNIT =
  "0::/user.slice/user-1001.slice/user@1001.service/app.slice/maia-node.service/node\n";
export const UNIT_PARENT =
  "/sys/fs/cgroup/user.slice/user-1001.slice/user@1001.service/app.slice/maia-node.service";

export type Directory = {
  readonly controllers?: string;
  readonly owner: number;
  readonly processes?: string;
  readonly subtreeControl?: string;
};

export type Host = {
  readonly directories: Readonly<Record<string, Directory>>;
  readonly selfCgroup: string;
};

export const notFound = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    method,
    module: "FileSystem",
    pathOrDescriptor: path,
  });

export const directoryInfo = (owner: number): FileSystem.File.Info => ({
  atime: Option.none(),
  birthtime: Option.none(),
  blksize: Option.none(),
  blocks: Option.none(),
  dev: 0n,
  gid: Option.some(owner),
  ino: Option.none(),
  mode: 0o4_0755,
  mtime: Option.none(),
  nlink: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(0),
  type: "Directory",
  uid: Option.some(owner),
});

export const FILES = [
  ["cgroup.controllers", "controllers"],
  ["cgroup.procs", "processes"],
  ["cgroup.subtree_control", "subtreeControl"],
] as const;

/** A procfs and cgroupfs that answer what the host declares and fail the rest. */
export const hostFileSystem = (host: Ref.Ref<Host>) =>
  FileSystem.layerNoop({
    readFileString: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ directories, selfCgroup }) => {
          if (path === "/proc/self/cgroup") return Effect.succeed(selfCgroup);
          const slash = path.lastIndexOf("/");
          const key = FILES.find(
            ([file]) => file === path.slice(slash + 1),
          )?.[1];
          const text =
            key === undefined
              ? undefined
              : directories[path.slice(0, slash)]?.[key];
          return text === undefined
            ? Effect.fail(notFound("readFileString", path))
            : Effect.succeed(text);
        }),
      ),
    stat: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ directories }) => {
          const directory = directories[path];
          return directory === undefined
            ? Effect.fail(notFound("stat", path))
            : Effect.succeed(directoryInfo(directory.owner));
        }),
      ),
  });

export const delegated: Directory = {
  controllers: "cpuset cpu io memory pids\n",
  owner: USER,
  processes: "",
  subtreeControl: "cpu memory pids\n",
};
