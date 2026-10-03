import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option, type PlatformError, Schema } from "effect";

import type { ProcessTreeContainment } from "../contract/index.js";

/** `unknown`: the check could not decide; recovery treats it as alive. */
export type ProcessTreeContainmentCheck = "alive" | "ended" | "unknown";

export type ProcessTreeContainmentChecker = (
  containment: ProcessTreeContainment,
) => Effect.Effect<ProcessTreeContainmentCheck>;

const LINUX_CGROUP_ROOT = "/sys/fs/cgroup";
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
      case "windows_job":
        return Effect.succeed(
          (options.platform ?? process.platform) === "win32"
            ? "ended"
            : "unknown",
        );
    }
  };

export const checkProcessTreeContainment = makeProcessTreeContainmentChecker();
