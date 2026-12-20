import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type {
  ProcessLaunchAuthorization,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import {
  managedPiVouchTarget,
  openDarwinVouchedTarget,
} from "../../launch/index.js";
import { codexAuthorizationHooks } from "../../testing/codex-authorization.js";
import { managedPiLaunch } from "../../testing/managed-pi-launch.js";
import { baseRequest } from "../../testing/manager-stub.js";
import {
  piRpcAuthorization,
  piRpcRequest,
} from "../../testing/pi-rpc-authorization.js";

import { resolvedTargets } from "./posix-bootstrap.js";

const noHostTargets = { targets: [] };

/** The authorizations a managed Pi launch may carry beside its own. */
const mixedWith = (managed: ReturnType<typeof managedPiLaunch>) => {
  const piRpc = piRpcRequest(baseRequest());
  return [
    { managedPi: managed, piRpc: piRpcAuthorization(piRpc) },
    { codex: codexAuthorizationHooks(), managedPi: managed },
    {
      managedPi: managed,
      skills: {
        artifact: {
          interpreterPath: "/opt/node/bin/node",
          interpreterSha256: "b".repeat(64),
          version: "1.7.0",
        },
      } as NonNullable<ProcessLaunchAuthorization["skills"]>,
    },
  ];
};

describe("the vouch target of a managed Pi launch", () => {
  it("is the worker's interpreter at its digest, on its entry, only when managed Pi is the launch's sole authority", () => {
    const managed = managedPiLaunch(baseRequest());
    const { artifact } = managed;

    expect(resolvedTargets({ managedPi: managed }, noHostTargets)).toEqual([
      managedPiVouchTarget(artifact),
    ]);
    expect(managedPiVouchTarget(artifact)).toMatchObject({
      adapter: "pi-managed",
      entryPath: artifact.entryPath,
      executablePath: artifact.interpreterPath,
      ownerKinds: ["pi-managed-session"],
      sha256: artifact.interpreterSha256,
    });
    mixedWith(managed).forEach((authorization) => {
      expect(
        resolvedTargets(authorization, noHostTargets).flatMap(
          ({ ownerKinds }) => ownerKinds,
        ),
      ).not.toContain("pi-managed-session");
    });
  });

  it("opens the real worker's interpreter for its own launch and refuses another owner, a changed digest or mixed authority", async () => {
    const managed = managedPiLaunch(baseRequest());
    const launch: RegisteredProcessResourceLaunchRequest = {
      ...managed.launchRequest,
      selectedTier: "hard_containment",
    };
    const opened = (
      attempt: RegisteredProcessResourceLaunchRequest,
      authorization: ProcessLaunchAuthorization,
    ) =>
      Effect.runPromise(
        Effect.scoped(
          Effect.result(
            openDarwinVouchedTarget(
              attempt,
              resolvedTargets(authorization, noHostTargets),
            ),
          ).pipe(
            Effect.map((result) =>
              result._tag === "Success" ? result.success.adapter : "refused",
            ),
          ),
        ),
      );
    const changedDigest = {
      ...managed,
      artifact: { ...managed.artifact, interpreterSha256: "0".repeat(64) },
    };

    expect(await opened(launch, { managedPi: managed })).toBe("pi-managed");
    expect(
      await Promise.all([
        opened(
          { ...launch, owner: piRpcRequest(baseRequest()).owner },
          { managedPi: managed },
        ),
        opened(launch, { managedPi: changedDigest }),
        ...mixedWith(managed).map((authorization) =>
          opened(launch, authorization),
        ),
      ]),
    ).toEqual(Array.from({ length: 5 }, () => "refused"));
  }, 60_000);
});
