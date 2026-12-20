import { Effect, FileSystem } from "effect";

import type { ProcessTreeContainment } from "../../contract/index.js";
import { linuxCgroupParentFromMembership } from "../../tree/index.js";

/**
 * The helper's cgroup membership: the subgroup it joined (`joinHelperCgroup`
 * checked that), or else the Node's own, which it inherits. The Node reads its
 * own membership, because a host that mounts `/proc` with `hidepid` hides the
 * non-dumpable helper's entry from it.
 */
const helperMembership = (placement: string | undefined) =>
  placement === undefined
    ? FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.readFileString("/proc/self/cgroup"),
      )
    : Effect.succeed(`0::${placement}\n`);

/** The Linux helper creates its trees beside its own cgroup. */
export const linuxHelperContainment = (
  placement?: string,
): Effect.Effect<
  ProcessTreeContainment | undefined,
  never,
  FileSystem.FileSystem
> =>
  helperMembership(placement).pipe(
    Effect.map((membership) => {
      const path = linuxCgroupParentFromMembership(membership);
      return path === undefined
        ? undefined
        : { kind: "linux_cgroup_parent" as const, path };
    }),
    Effect.tap((containment) =>
      containment === undefined
        ? Effect.logWarning(
            "maia.node.process_host.containment_unrecorded: the cgroup membership has no usable parent",
          )
        : Effect.void,
    ),
    Effect.catch(() =>
      Effect.logWarning(
        "maia.node.process_host.containment_unrecorded: the cgroup membership is unreadable",
      ).pipe(Effect.as(void 0)),
    ),
  );
