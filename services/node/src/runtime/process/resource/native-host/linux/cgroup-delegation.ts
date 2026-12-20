import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Context, Effect, FileSystem, Layer, Option } from "effect";

export const CGROUP_ROOT = "/sys/fs/cgroup";
const TREE_CONTROLLERS = ["cpu", "memory", "pids"] as const;

/**
 * Whether the Linux helper can give a tree its own cgroup. The helper puts each
 * tree beside its own cgroup, in the parent. This state covers a helper that
 * inherits the Node's cgroup. `HelperPlacement` answers for a Terminal's helper
 * that the Node moves into the helper unit, at each launch, so this state stays
 * the Node unit's.
 */
export type CgroupDelegationState =
  "cgroup_delegation_unavailable" | "delegated";

/**
 * The parent of the cgroup a `/proc/self/cgroup` text names, read as the
 * helper reads it (`maia_open_parent_cgroup` in `linux.c`): a single
 * cgroup v2 line, and a parent below the root.
 */
export const delegationParent = (selfCgroup: string): string | undefined => {
  if (
    !selfCgroup.startsWith("0::/") ||
    selfCgroup.indexOf("\n") !== selfCgroup.length - 1
  ) {
    return undefined;
  }
  const path = selfCgroup.slice(3, -1);
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? undefined : path.slice(0, slash);
};

const words = (text: string): ReadonlySet<string> =>
  new Set(text.split(/[ \n]+/u).filter((word) => word !== ""));

const hasTreeControllers = (text: string): boolean => {
  const present = words(text);
  return TREE_CONTROLLERS.every((controller) => present.has(controller));
};

type FileSystemService = FileSystem.FileSystem;

/**
 * The helper's decision, made without writing (`maia_open_parent_cgroup` and
 * `maia_enable_controllers`): the parent belongs to this user and offers cpu,
 * memory and pids. When the parent has not enabled them for its children yet,
 * the helper enables them, which the kernel refuses while the parent holds
 * processes of its own. A `cgroup.controllers` file also proves cgroup v2, so
 * the helper's `statfs` check needs no twin here. Errs toward unavailable: a
 * parent whose modes a worker removed reads as unavailable, though the
 * helper's next launch restores them.
 */
export const parentDelegated = Effect.fnUntraced(function* (
  fileSystem: FileSystemService,
  parent: string,
  effectiveUserId: number,
) {
  const directory = `${CGROUP_ROOT}${parent}`;
  const { uid } = yield* fileSystem.stat(directory);
  if (
    !Option.contains(uid, effectiveUserId) ||
    !hasTreeControllers(
      yield* fileSystem.readFileString(`${directory}/cgroup.controllers`),
    )
  ) {
    return false;
  }
  if (
    hasTreeControllers(
      yield* fileSystem.readFileString(`${directory}/cgroup.subtree_control`),
    )
  ) {
    return true;
  }
  const processes = yield* fileSystem.readFileString(
    `${directory}/cgroup.procs`,
  );
  return processes.trim() === "";
});

const probe = (
  fileSystem: FileSystemService,
  effectiveUserId: number | undefined,
): Effect.Effect<CgroupDelegationState> =>
  Effect.gen(function* () {
    const parent = delegationParent(
      yield* fileSystem.readFileString("/proc/self/cgroup"),
    );
    if (parent === undefined || effectiveUserId === undefined) return false;
    return yield* parentDelegated(fileSystem, parent, effectiveUserId);
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.map((delegated): CgroupDelegationState =>
      delegated ? "delegated" : "cgroup_delegation_unavailable",
    ),
  );

/**
 * Reports whether a Linux launch can get its tree cgroup, so Node status never
 * claims hard containment the helper would refuse. Every read failure reports
 * `cgroup_delegation_unavailable`; the helper stays the launch authority.
 */
export class CgroupDelegation extends Context.Service<
  CgroupDelegation,
  { readonly state: Effect.Effect<CgroupDelegationState> }
>()("@maiaos/node/runtime/process/CgroupDelegation") {}

/** Reads `/proc/self/cgroup` and the parent cgroup on every call. */
export const makeCgroupDelegation = Effect.fnUntraced(function* (
  effectiveUserId: number | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  return CgroupDelegation.of({ state: probe(fileSystem, effectiveUserId) });
});

export const cgroupDelegationLayer: Layer.Layer<CgroupDelegation> =
  Layer.effect(
    CgroupDelegation,
    Effect.suspend(() => makeCgroupDelegation(process.geteuid?.())),
  ).pipe(Layer.provide(NodeFileSystem.layer));
