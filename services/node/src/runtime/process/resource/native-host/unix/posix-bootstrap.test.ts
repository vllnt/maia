import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem, PlatformError } from "effect";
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

import {
  helperEnvironment,
  linuxHelperContainment,
  PROCESS_HOST_FILESYSTEM_VARIABLE,
  PROCESS_HOST_READ_DENIALS_VARIABLE,
  PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE,
  PROCESS_HOST_SEATBELT_PROFILE_VARIABLE,
  requireDarwinSeatbelt,
  resolvedTargets,
} from "./posix-bootstrap.js";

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

const denials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
const claude = { owner: { kind: "claude-code-session" as const } };
const codexAuthorization = {
  codex: {} as NonNullable<ProcessLaunchAuthorization["codex"]>,
};
const codex = {
  authorization: codexAuthorization,
  owner: { kind: "codex-session" as const },
};

describe("helper environment", () => {
  it("hands a Linux helper its read denials, one path per line, and nothing else", () => {
    expect(PROCESS_HOST_READ_DENIALS_VARIABLE).toBe(
      "MAIA_PROCESS_HOST_DENY_READ",
    );
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(
        helperEnvironment(
          { targetTriple },
          { ...claude, readDenials: denials },
        ),
      ).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_READ_DENIALS_VARIABLE, denials.join("\n")],
        ]),
      );
    });
  });

  it("tells a Linux helper that the approved Codex binary's tree runs its own filesystem sandbox", () => {
    expect(PROCESS_HOST_FILESYSTEM_VARIABLE).toBe(
      "MAIA_PROCESS_HOST_FILESYSTEM",
    );
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(helperEnvironment({ targetTriple }, codex)).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"],
        ]),
      );
    });
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { authorization: codexAuthorization, owner: { kind: "codex-probe" } },
      ),
    ).toEqual({});
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { owner: { kind: "codex-session" } },
      ),
    ).toEqual({});
  });

  it("runs a coding Claude Code Session's approved binary in its own sandbox, and keeps Landlock for every other Claude tree", () => {
    const authorization = {
      claudeCode: {} as NonNullable<ProcessLaunchAuthorization["claudeCode"]>,
    };
    const coding = {
      authorization,
      filesystem: "vendor-sandbox" as const,
      owner: claude.owner,
    };
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(helperEnvironment({ targetTriple }, coding)).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"],
        ]),
      );
    });
    const reading = { authorization, owner: claude.owner };
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { ...reading, readDenials: denials },
      ),
    ).toEqual(
      Object.fromEntries([
        [PROCESS_HOST_READ_DENIALS_VARIABLE, denials.join("\n")],
      ]),
    );
    // A tree that does not ask for the mode, or without Claude's approval, keeps Landlock.
    expect(helperEnvironment({ targetTriple: "linux-x64" }, reading)).toEqual(
      {},
    );
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { filesystem: "vendor-sandbox", owner: claude.owner },
      ),
    ).toEqual({});
    expect(helperEnvironment({ targetTriple: "darwin-arm64" }, coding)).toEqual(
      {},
    );
  });

  it("runs a Project command in its own sandbox only when the vouched bubblewrap is the target, and keeps Landlock for every other", () => {
    const setup = {
      filesystem: "vendor-sandbox" as const,
      owner: { kind: "execution-command" as const },
      target: "bubblewrap" as const,
    };
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(helperEnvironment({ targetTriple }, setup)).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"],
        ]),
      );
    });
    [
      { ...setup, target: "git" as const },
      { filesystem: setup.filesystem, owner: setup.owner },
      { owner: setup.owner, target: setup.target },
      { ...setup, owner: { kind: "git-inspection" as const } },
    ].forEach((launch) => {
      expect(helperEnvironment({ targetTriple: "linux-x64" }, launch)).toEqual(
        {},
      );
    });
    expect(helperEnvironment({ targetTriple: "darwin-arm64" }, setup)).toEqual(
      {},
    );
  });

  it("keeps every helper's environment empty without denials or off Linux", () => {
    expect(helperEnvironment({ targetTriple: "linux-x64" }, claude)).toEqual(
      {},
    );
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { ...claude, readDenials: [] },
      ),
    ).toEqual({});
    expect(
      helperEnvironment(
        { targetTriple: "darwin-arm64" },
        { ...claude, readDenials: denials },
      ),
    ).toEqual({});
    expect(helperEnvironment({ targetTriple: "darwin-arm64" }, codex)).toEqual(
      {},
    );
  });

  it("hands a macOS helper an ACP tree's Seatbelt profile and its parameters, one per line, and a Linux helper neither", () => {
    const acp = {
      darwinSeatbelt: {
        parameters: { ["DENY_0"]: "/home/u/.ssh", ["ROOT_0"]: "/work/tree" },
        profile:
          '(version 1)\n(allow default)\n(deny file-write* (subpath (param "ROOT_0")))',
      },
      owner: { kind: "antigravity-session" as const },
    };
    expect(helperEnvironment({ targetTriple: "darwin-arm64" }, acp)).toEqual({
      [PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE]:
        "DENY_0=/home/u/.ssh\nROOT_0=/work/tree",
      [PROCESS_HOST_SEATBELT_PROFILE_VARIABLE]: acp.darwinSeatbelt.profile,
    });
    expect(helperEnvironment({ targetTriple: "linux-x64" }, acp)).toEqual({});
  });
});

const seatbeltOutcome = (
  targetTriple: Parameters<typeof requireDarwinSeatbelt>[0]["targetTriple"],
  request: Parameters<typeof requireDarwinSeatbelt>[1],
) =>
  Effect.runSync(
    Effect.result(requireDarwinSeatbelt({ targetTriple }, request)),
  );

describe("an ACP launch on macOS without its Seatbelt profile", () => {
  const acp = { owner: { kind: "antigravity-session" as const } };
  const outcome = seatbeltOutcome;

  it("is refused before the helper starts, while a Linux ACP launch or another owner on macOS passes", () => {
    expect(outcome("darwin-arm64", acp)).toMatchObject({
      failure: { code: "configuration_invalid" },
    });
    expect(outcome("linux-x64", acp)._tag).toBe("Success");
    expect(outcome("darwin-arm64", claude)._tag).toBe("Success");
    expect(
      outcome("darwin-arm64", {
        ...acp,
        darwinSeatbelt: { parameters: {}, profile: "(version 1)" },
      })._tag,
    ).toBe("Success");
  });
});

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
