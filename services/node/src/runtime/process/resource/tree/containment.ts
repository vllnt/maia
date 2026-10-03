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
const MAXIMUM_CGROUP_PATH_BYTES = 4096;
const MAXIMUM_PROCESS_GROUP_ID = 2_147_483_647;
const MAXIMUM_TREE_ENTRIES = 4096;

/** A cgroupfs path below the root: absolute, no empty, `.` or `..` part. */
const isLinuxCgroupParentPath = (path: string): boolean =>
  path.startsWith("/") &&
  !path.includes("\0") &&
  Buffer.byteLength(path, "utf8") <= MAXIMUM_CGROUP_PATH_BYTES &&
  path
    .slice(1)
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");

const containmentSchema = Schema.Union([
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

/** Decodes a stored record; anything else is no proof at all. */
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

const checkLinuxCgroupParent = (
  cgroupRoot: string,
  path: string,
): Effect.Effect<ProcessTreeContainmentCheck> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const parent = join(cgroupRoot, path);
    const trees = (yield* fileSystem.readDirectory(parent)).filter((entry) =>
      LINUX_TREE_NAME.test(entry),
    );
    if (trees.length > MAXIMUM_TREE_ENTRIES) return "unknown";
    return worstCheck(
      yield* Effect.forEach(trees, (tree) =>
        checkLinuxTree(fileSystem, join(parent, tree)),
      ),
    );
  }).pipe(Effect.catch(endedIfMissing), Effect.provide(NodeFileSystem.layer));

/**
 * Checks a recorded tree without signalling anything. `ended` is a proof;
 * a reused process group or another Node's tree under the same cgroup parent
 * reads as `alive`, which keeps the permit fenced rather than wrongly freed.
 */
export const makeProcessTreeContainmentChecker =
  (
    options: { readonly cgroupRoot?: string } = {},
  ): ProcessTreeContainmentChecker =>
  (containment) =>
    containment.kind === "darwin_process_group"
      ? checkProcessGroup(containment.processGroupId)
      : checkLinuxCgroupParent(
          options.cgroupRoot ?? LINUX_CGROUP_ROOT,
          containment.path,
        );

export const checkProcessTreeContainment = makeProcessTreeContainmentChecker();
