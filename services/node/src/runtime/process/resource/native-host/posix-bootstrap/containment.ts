import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";

import type { ProcessTreeContainment } from "../../contract/index.js";
import { linuxCgroupParentFromMembership } from "../../tree/index.js";

import type { PosixHelper } from "./handle.js";
import type { VouchedHelperInput } from "./inputs.js";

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

/**
 * The macOS helper leads its own process group and spawns an ordinary target
 * into it; a terminal target gets a group of its own, so it records nothing.
 */
export const helperContainment = (
  child: PosixHelper,
  input: VouchedHelperInput,
): Effect.Effect<ProcessTreeContainment | undefined> => {
  const processId = child.pid;
  if (processId === undefined) return Effect.succeed(void 0);
  if (input.artifact.targetTriple.startsWith("linux-"))
    return linuxHelperContainment(input.placement).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
  return Effect.succeed(
    input.artifact.targetTriple === "darwin-arm64" &&
      input.request.owner.kind !== "interactive-terminal"
      ? { kind: "darwin_process_group", processGroupId: processId }
      : void 0,
  );
};
