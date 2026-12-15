import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option, type PlatformError, Schema } from "effect";

import type { ProcessTreeContainment } from "../contract/index.js";

import { parseLinuxProcessIdentity } from "./linux-process-identity.js";

/** `unknown`: the check could not decide; recovery treats it as alive. */
export type ProcessTreeContainmentCheck = "alive" | "ended" | "unknown";

export type ProcessTreeContainmentChecker = (
  containment: ProcessTreeContainment,
) => Effect.Effect<ProcessTreeContainmentCheck>;

const LINUX_CGROUP_ROOT = "/sys/fs/cgroup";
const LINUX_PROC_ROOT = "/proc";
const LINUX_BOOT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const LINUX_TREE_NAME = /^maia-tree-[0-9a-f]{16}$/u;
/** systemd's unit and slice name characters, so the stored JSON stays small. */
const LINUX_CGROUP_PATH = /^(?:\/[\w.@:+=,\\-]+)+$/u;
/** Even with every backslash escaped, the record fits migration 57's cap. */
const MAXIMUM_CGROUP_PATH_BYTES = 2048;
const MAXIMUM_PROCESS_GROUP_ID = 2_147_483_647;
const MAXIMUM_TREE_ENTRIES = 4096;

/** A cgroupfs path below the root: absolute, no empty, `.` or `..` part. */
const isLinuxCgroupParentPath = (path: string): boolean =>
  path.length <= MAXIMUM_CGROUP_PATH_BYTES &&
  LINUX_CGROUP_PATH.test(path) &&
  path
    .slice(1)
    .split("/")
    .every((part) => part !== "." && part !== "..");

const containmentSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("windows_job") }),
  Schema.Struct({
    kind: Schema.Literal("darwin_process_group"),
    processGroupId: Schema.Int.check(
      Schema.isBetween({ maximum: MAXIMUM_PROCESS_GROUP_ID, minimum: 2 }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("linux_cgroup_parent"),
    path: Schema.String.check(Schema.makeFilter(isLinuxCgroupParentPath)),
  }),
  Schema.Struct({
    bootId: Schema.String.check(Schema.isPattern(LINUX_BOOT_ID)),
    kind: Schema.Literal("linux_process_group"),
    processGroupId: Schema.Int.check(
      Schema.isBetween({ maximum: MAXIMUM_PROCESS_GROUP_ID, minimum: 2 }),
    ),
    startTicks: Schema.Int.check(
      Schema.isBetween({ maximum: Number.MAX_SAFE_INTEGER, minimum: 0 }),
    ),
  }),
]);

const decodeContainmentJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(containmentSchema),
  { onExcessProperty: "error" },
);

/** Decodes a stored record; anything else is no evidence at all. */
export const decodeProcessTreeContainment = (
  json: string,
): ProcessTreeContainment | undefined =>
  Option.getOrUndefined(decodeContainmentJson(json));

/**
 * The parent of the cgroup in a /proc/PID/cgroup file ("0::/a/b\n" is
 * "/a"), the way the Linux host finds where to create its trees.
 */
export const linuxCgroupParentFromMembership = (
  membership: string,
): string | undefined => {
  if (!membership.startsWith("0::/") || !membership.endsWith("\n")) return;
  const path = membership.slice(3, -1);
  if (path.includes("\n")) return;
  const parent = path.slice(0, path.lastIndexOf("/"));
  return isLinuxCgroupParentPath(parent) ? parent : undefined;
};

/**
 * The process group and start (clock ticks since boot) of a /proc/PID/stat
 * line, the start as a record holds it.
 */
const linuxProcessStart = (stat: string) => {
  const identity = parseLinuxProcessIdentity(stat);
  if (identity === undefined) return;
  const startTicks = Number(identity.startTimeTicks);
  return Number.isSafeInteger(startTicks)
    ? { processGroupId: identity.processGroupId, startTicks }
    : undefined;
};

const readBootId = (fileSystem: FileSystem.FileSystem, procRoot: string) =>
  fileSystem
    .readFileString(join(procRoot, "sys", "kernel", "random", "boot_id"))
    .pipe(
      Effect.map((text) => text.trim()),
      Effect.filterOrFail((bootId) => LINUX_BOOT_ID.test(bootId)),
    );

/**
 * The record of a target that leads its own process group, read from /proc
 * before the target runs: nothing when the process is not a group leader or
 * /proc cannot tell, so a crash then leaves the permit fenced.
 */
export const linuxProcessGroupContainment = (
  processId: number,
  options: { readonly procRoot?: string } = {},
): Effect.Effect<ProcessTreeContainment | undefined> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const procRoot = options.procRoot ?? LINUX_PROC_ROOT;
    const bootId = yield* readBootId(fileSystem, procRoot);
    const start = linuxProcessStart(
      yield* fileSystem.readFileString(
        join(procRoot, String(processId), "stat"),
      ),
    );
    if (start?.processGroupId !== processId || processId < 2) return;
    return {
      bootId,
      kind: "linux_process_group" as const,
      processGroupId: processId,
      startTicks: start.startTicks,
    };
  }).pipe(
    Effect.catch(() => Effect.succeed(void 0)),
    Effect.provide(NodeFileSystem.layer),
  );

const errorCode = (error: unknown): string | undefined =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : undefined;

/** Signal 0 checks the group and delivers nothing; ESRCH alone means empty. */
const checkProcessGroup = (
  processGroupId: number,
): Effect.Effect<ProcessTreeContainmentCheck> =>
  Effect.sync(() => {
    try {
      process.kill(-processGroupId, 0);
      return "alive";
    } catch (error) {
      const code = errorCode(error);
      if (code === "ESRCH") return "ended";
      return code === "EPERM" ? "alive" : "unknown";
    }
  });

/** A file or cgroup that vanished during the read belongs to a tree that ended. */
const endedIfMissing = (error: PlatformError.PlatformError) =>
  Effect.succeed<ProcessTreeContainmentCheck>(
    error.reason._tag === "NotFound" ? "ended" : "unknown",
  );

const populatedCheck = (events: string): ProcessTreeContainmentCheck => {
  const populated = /^populated ([01])$/mu.exec(events)?.[1];
  if (populated === undefined) return "unknown";
  return populated === "0" ? "ended" : "alive";
};

const checkLinuxTree = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
): Effect.Effect<ProcessTreeContainmentCheck> =>
  fileSystem
    .readFileString(join(directory, "cgroup.events"))
    .pipe(Effect.map(populatedCheck), Effect.catch(endedIfMissing));

const worstCheck = (
  checks: readonly ProcessTreeContainmentCheck[],
): ProcessTreeContainmentCheck => {
  if (checks.includes("alive")) return "alive";
  return checks.includes("unknown") ? "unknown" : "ended";
};

/**
 * A missing parent shows its trees ended when cgroupfs sits at the root:
 * the kernel refuses to remove a cgroup that holds a process.
 */
const missingParentCheck = (
  fileSystem: FileSystem.FileSystem,
  cgroupRoot: string,
) =>
  fileSystem.exists(join(cgroupRoot, "cgroup.controllers")).pipe(
    Effect.map((mounted): ProcessTreeContainmentCheck =>
      mounted ? "ended" : "unknown",
    ),
    Effect.catch(() => Effect.succeed<ProcessTreeContainmentCheck>("unknown")),
  );

type LinuxProcessGroup = Extract<
  ProcessTreeContainment,
  { readonly kind: "linux_process_group" }
>;

/**
 * The leader of a group that still has members: its own start, read again.
 * A leader that ended left members of the tree behind; another start means
 * a new process took the ID, which the kernel allows once the recorded
 * group has no member left.
 */
const checkLinuxGroupLeader = (
  fileSystem: FileSystem.FileSystem,
  procRoot: string,
  containment: LinuxProcessGroup,
) =>
  fileSystem
    .readFileString(join(procRoot, String(containment.processGroupId), "stat"))
    .pipe(
      Effect.map((stat): ProcessTreeContainmentCheck => {
        const start = linuxProcessStart(stat);
        if (start === undefined) return "unknown";
        return start.startTicks === containment.startTicks ? "alive" : "ended";
      }),
      Effect.catch((error) =>
        Effect.succeed<ProcessTreeContainmentCheck>(
          error.reason._tag === "NotFound" ? "alive" : "unknown",
        ),
      ),
    );

/**
 * Another boot ended every process of the last one; in this boot, an empty
 * group ended, and a group with members asks its leader.
 */
const checkLinuxProcessGroup = (
  procRoot: string,
  containment: LinuxProcessGroup,
): Effect.Effect<ProcessTreeContainmentCheck> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if ((yield* readBootId(fileSystem, procRoot)) !== containment.bootId)
      return "ended";
    const group = yield* checkProcessGroup(containment.processGroupId);
    if (group !== "alive") return group;
    return yield* checkLinuxGroupLeader(fileSystem, procRoot, containment);
  }).pipe(
    Effect.catch(() => Effect.succeed<ProcessTreeContainmentCheck>("unknown")),
    Effect.provide(NodeFileSystem.layer),
  );

const checkLinuxCgroupParent = (
  cgroupRoot: string,
  path: string,
): Effect.Effect<ProcessTreeContainmentCheck> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const parent = join(cgroupRoot, path);
    const entries = yield* fileSystem.readDirectory(parent).pipe(
      Effect.map(Option.some),
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(Option.none<readonly string[]>())
          : Effect.fail(error),
      ),
    );
    if (Option.isNone(entries))
      return yield* missingParentCheck(fileSystem, cgroupRoot);
    const trees = entries.value.filter((entry) => LINUX_TREE_NAME.test(entry));
    if (trees.length > MAXIMUM_TREE_ENTRIES) return "unknown";
    return worstCheck(
      yield* Effect.forEach(trees, (tree) =>
        checkLinuxTree(fileSystem, join(parent, tree)),
      ),
    );
  }).pipe(
    Effect.catch(() => Effect.succeed<ProcessTreeContainmentCheck>("unknown")),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * Checks a recorded tree without signalling anything. `ended` is the
 * evidence recovery frees a vendor on; a reused process group or another
 * Node's tree under the same cgroup parent reads as `alive`, which keeps the
 * permit fenced rather than wrongly freed. A Windows job ends with its host
 * (kill-on-close, no breakaway), which a Windows Node alone can rely on, and
 * recovery asks about it once the host's grace has passed.
 */
export const makeProcessTreeContainmentChecker =
  (
    options: {
      readonly cgroupRoot?: string;
      readonly platform?: NodeJS.Platform;
      readonly procRoot?: string;
    } = {},
  ): ProcessTreeContainmentChecker =>
  (containment) => {
    switch (containment.kind) {
      case "darwin_process_group":
        return checkProcessGroup(containment.processGroupId);
      case "linux_cgroup_parent":
        return checkLinuxCgroupParent(
          options.cgroupRoot ?? LINUX_CGROUP_ROOT,
          containment.path,
        );
      case "linux_process_group":
        return checkLinuxProcessGroup(
          options.procRoot ?? LINUX_PROC_ROOT,
          containment,
        );
      case "windows_job":
        return Effect.succeed(
          (options.platform ?? process.platform) === "win32"
            ? "ended"
            : "unknown",
        );
    }
  };

export const checkProcessTreeContainment = makeProcessTreeContainmentChecker();
