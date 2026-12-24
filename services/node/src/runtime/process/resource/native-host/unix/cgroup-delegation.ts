import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Context, Effect, FileSystem, Layer, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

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

/**
 * The cgroup directory under a Node unit that holds the Node
 * (`DelegateSubgroup=node` in `remote/host/unit.ts`; a test there keeps the two
 * equal).
 */
export const NODE_UNIT_SUBGROUP = "node";

/**
 * The cgroup directory under a helper unit that holds its helpers
 * (`DelegateSubgroup=holder` in `remote/host/unit.ts`; a test there keeps the
 * two equal). A helper there creates its trees beside it, in the unit's own
 * cgroup.
 */
export const HELPER_UNIT_SUBGROUP = "holder";

const NODE_UNIT_PATTERN =
  /^maia-node-([A-Za-z0-9][A-Za-z0-9._-]{0,63})\.service$/u;

/**
 * The cgroup of the helper unit that belongs to the Node unit a
 * `/proc/self/cgroup` text names: `<slice>/maia-node-<profile>.service/node`
 * gives `<slice>/maia-helpers-<profile>.service`, its sibling in the same
 * slice. Any other text gives nothing, because the Node guesses no layout.
 */
export const helperUnitCgroupFor = (selfCgroup: string): string | undefined => {
  const unit = delegationParent(selfCgroup);
  if (
    unit === undefined ||
    !selfCgroup.endsWith(`/${NODE_UNIT_SUBGROUP}\n`) ||
    unit.split("/").includes("..")
  ) {
    return undefined;
  }
  const slash = unit.lastIndexOf("/");
  const profile = NODE_UNIT_PATTERN.exec(unit.slice(slash + 1))?.[1];
  return slash <= 0 || profile === undefined
    ? undefined
    : `${unit.slice(0, slash)}/maia-helpers-${profile}.service`;
};

/** Why a helper cannot live in the helper unit. */
export type HelperPlacementRefusal =
  "helper_unit_absent" | "helper_unit_not_delegated" | "not_two_unit_layout";

/**
 * Where a helper the Node launches can live so that the service manager leaves
 * it running when the Node unit restarts: `cgroup` is the helper unit's
 * subgroup for helpers.
 */
export type HelperPlacementState =
  | { readonly cgroup: string; readonly state: "placed" }
  | { readonly reason: HelperPlacementRefusal; readonly state: "unavailable" };

const refused = (reason: HelperPlacementRefusal): HelperPlacementState => ({
  reason,
  state: "unavailable",
});

const writable = (
  fileSystem: FileSystemService,
  path: string,
): Effect.Effect<boolean> =>
  fileSystem.access(path, { writable: true }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

/**
 * The Node's decision, made without a write. The helper unit's cgroup must
 * exist and belong to this user's delegation, as the helper itself demands of
 * a parent for its trees. This user must also write the `cgroup.procs` of the
 * subgroup it joins and of the common ancestor of both units, which the kernel
 * demands of whoever moves a process.
 */
const probePlacement = (
  fileSystem: FileSystemService,
  effectiveUserId: number | undefined,
): Effect.Effect<HelperPlacementState> =>
  Effect.gen(function* () {
    const unit = helperUnitCgroupFor(
      yield* fileSystem.readFileString("/proc/self/cgroup"),
    );
    if (unit === undefined || effectiveUserId === undefined) {
      return refused("not_two_unit_layout");
    }
    if (!(yield* fileSystem.exists(`${CGROUP_ROOT}${unit}`))) {
      return refused("helper_unit_absent");
    }
    const holder = `${unit}/${HELPER_UNIT_SUBGROUP}`;
    const ancestor = unit.slice(0, unit.lastIndexOf("/"));
    const joinable =
      (yield* parentDelegated(fileSystem, unit, effectiveUserId).pipe(
        Effect.orElseSucceed(() => false),
      )) &&
      (yield* writable(fileSystem, `${CGROUP_ROOT}${holder}/cgroup.procs`)) &&
      (yield* writable(fileSystem, `${CGROUP_ROOT}${ancestor}/cgroup.procs`));
    return joinable
      ? ({ cgroup: holder, state: "placed" } as const)
      : refused("helper_unit_not_delegated");
  }).pipe(Effect.orElseSucceed(() => refused("not_two_unit_layout")));

/**
 * What a launch asks before it keeps a Terminal: whether the helper can live
 * in the helper unit now. A Node outside the two-unit layout, and every test
 * composition, read it as unavailable.
 */
export class HelperPlacement extends Context.Reference<
  Effect.Effect<HelperPlacementState>
>("@maiaos/node/runtime/process/resource/HelperPlacement", {
  defaultValue: () => Effect.succeed(refused("not_two_unit_layout")),
}) {}

/** Reads `/proc/self/cgroup` and the helper unit's cgroup on every call. */
export const makeHelperPlacement = Effect.fnUntraced(function* (
  effectiveUserId: number | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  return probePlacement(fileSystem, effectiveUserId);
});

/** The placement of a product Node: it reads its own host's cgroups. */
export const helperPlacementLayer: Layer.Layer<never> = Layer.effect(
  HelperPlacement,
  Effect.suspend(() => makeHelperPlacement(process.geteuid?.())),
).pipe(Layer.provide(NodeFileSystem.layer));

const joinFailure = (detail: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    `The native process host could not join the helper unit's cgroup: ${detail}.`,
  );

const listsProcess = (processes: string, processId: number): boolean =>
  processes.split("\n").includes(String(processId));

const isProcessId = (processId: number | undefined): processId is number =>
  processId !== undefined && Number.isInteger(processId) && processId >= 1;

/** One write of the process ID, then a read of the members: the step that failed names itself. */
const moveAndCheck = (
  fileSystem: FileSystemService,
  processId: number,
  processes: string,
): Effect.Effect<void, NodeRuntimeError> =>
  fileSystem.writeFileString(processes, `${String(processId)}\n`).pipe(
    Effect.mapError((error) =>
      joinFailure(`the move was refused (${error.message})`),
    ),
    Effect.andThen(
      fileSystem
        .readFileString(processes)
        .pipe(
          Effect.mapError((error) =>
            joinFailure(`its members could not be read (${error.message})`),
          ),
        ),
    ),
    Effect.flatMap((members) =>
      listsProcess(members, processId)
        ? Effect.void
        : Effect.fail(joinFailure("the helper is not a member after the move")),
    ),
  );

/**
 * Moves a fresh helper into the helper unit's subgroup before the Node sends
 * it a frame. Its trees then live in the helper unit's cgroup, and so does the
 * process that later cleans up after it. The move is one write followed by a
 * read of the subgroup's `cgroup.procs`: that file lists the helper, or the
 * launch fails and the helper ends where it stands. The Node never reads the
 * helper's own `/proc` entry, which a host that mounts `/proc` with `hidepid`
 * hides, because the helper is not dumpable. A process ID that is not a
 * positive integer fails before any write, because the kernel moves the writer
 * itself when it reads `0`. The failure names the step that failed.
 */
export const joinHelperCgroup = (
  processId: number | undefined,
  cgroup: string,
): Effect.Effect<void, NodeRuntimeError, FileSystemService> =>
  FileSystem.FileSystem.use((fileSystem) =>
    isProcessId(processId)
      ? moveAndCheck(
          fileSystem,
          processId,
          `${CGROUP_ROOT}${cgroup}/cgroup.procs`,
        )
      : Effect.fail(joinFailure("the helper has no process ID")),
  );
