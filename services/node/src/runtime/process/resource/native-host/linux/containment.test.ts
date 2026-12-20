import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem, PlatformError } from "effect";
import { describe, expect } from "vitest";

import { linuxHelperContainment } from "./containment.js";

const NODE_UNIT = "/user.slice/user-1000.slice/maia-node-dev.service";

/**
 * A host that mounts `/proc` with `hidepid`: the Node reads its own cgroup,
 * and the mount hides the non-dumpable helper's `/proc/<pid>` from it.
 */
const hiddenHelperProc = FileSystem.layerNoop({
  readFileString: (path) =>
    path === "/proc/self/cgroup"
      ? Effect.succeed(`0::${NODE_UNIT}/node\n`)
      : Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            method: "readFileString",
            module: "FileSystem",
            pathOrDescriptor: path,
          }),
        ),
});

describe("Linux helper containment", () => {
  effectIt.effect(
    "records the tree parent from the Node's own cgroup when the helper's /proc entry is hidden",
    () =>
      linuxHelperContainment().pipe(
        Effect.provide(hiddenHelperProc),
        Effect.map((containment) => {
          expect(containment).toEqual({
            kind: "linux_cgroup_parent",
            path: NODE_UNIT,
          });
        }),
      ),
  );

  effectIt.effect(
    "records the helper unit as the tree parent of a helper placed in its subgroup",
    () =>
      linuxHelperContainment(
        "/user.slice/user-1000.slice/maia-helpers-dev.service/holder",
      ).pipe(
        Effect.provide(hiddenHelperProc),
        Effect.map((containment) => {
          expect(containment).toEqual({
            kind: "linux_cgroup_parent",
            path: "/user.slice/user-1000.slice/maia-helpers-dev.service",
          });
        }),
      ),
  );
});
