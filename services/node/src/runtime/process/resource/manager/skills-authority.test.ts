import { describe, expect, it } from "vitest";

import type {
  ProcessResourceLaunchRequest,
  SkillsLaunchAuthorization,
} from "../contract/index.js";
import type { ResolvedSkillsPackage } from "../launch/index.js";

import { skillsAuthorizationForRequest } from "./skills-authority.js";

const artifact: ResolvedSkillsPackage = {
  closureSha256: "x",
  entryPath: "/install/node_modules/skills/bin/cli.mjs",
  files: [],
  fromUrl: "file:///install/node/main.mjs",
  interpreterPath: "/usr/bin/node",
  interpreterSha256: "a".repeat(64),
  packageRoot: "/install/node_modules/skills",
  version: "1.7.0",
};

const request = (
  change: Partial<ProcessResourceLaunchRequest> = {},
): ProcessResourceLaunchRequest => ({
  arguments_: [artifact.entryPath, "list", "-g", "--json"],
  environment: {
    ["DISABLE_TELEMETRY"]: "1",
    ["DO_NOT_TRACK"]: "1",
    ["HOME"]: "/home/person",
    ["NODE_DISABLE_COMPILE_CACHE"]: "1",
  },
  executable: "/usr/bin/node",
  limits: {
    maximumCpuTimeMilliseconds: 3000,
    maximumMemoryBytes: 256 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 3000,
  },
  owner: { commandId: "skills_one", kind: "skills-listing" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/state",
  ...change,
});

const authorized = (launch: ProcessResourceLaunchRequest) =>
  ({ artifact, launchRequest: launch }) as SkillsLaunchAuthorization;

const accepts = (
  launch: ProcessResourceLaunchRequest,
  supplied = launch,
): boolean =>
  skillsAuthorizationForRequest(launch, { skills: authorized(supplied) }) !==
  undefined;

describe("Skills listing authorization", () => {
  it("accepts the exact request", () => {
    expect(accepts(request())).toBe(true);
  });

  it("refuses a request without authorization", () => {
    expect(skillsAuthorizationForRequest(request(), {})).toBeUndefined();
    expect(skillsAuthorizationForRequest(request())).toBeUndefined();
  });

  it.each([
    [
      "another script",
      { arguments_: ["/tmp/other.mjs", "list", "-g", "--json"] },
    ],
    ["another command", { arguments_: [artifact.entryPath, "add", "x"] }],
    [
      "an extra argument",
      { arguments_: [artifact.entryPath, "list", "-g", "--json", "--x"] },
    ],
    ["another interpreter", { executable: "/tmp/node" }],
    ["open standard input", { standardInput: "pipe" as const }],
    [
      "a Session owner",
      { owner: { kind: "skills-listing" as const, sessionId: "s" } },
    ],
    [
      "another owner kind",
      { owner: { commandId: "c", kind: "git-inspection" as const } },
    ],
  ])("refuses %s", (_name, change) => {
    const launch = request(change);
    expect(accepts(launch)).toBe(false);
  });

  it.each([
    ["NODE_OPTIONS", { ["NODE_OPTIONS"]: "--require=/x.js" }],
    ["an XDG lookalike key", { ["XDG_STATE_HOME_X"]: "/x" }],
    ["a changed fixed value", { ["NODE_DISABLE_COMPILE_CACHE"]: "0" }],
  ])("refuses %s in the environment", (_name, extra) => {
    const launch = request({
      environment: { ...request().environment, ...extra },
    });
    expect(accepts(launch)).toBe(false);
  });

  it("refuses an environment that drops a fixed key", () => {
    const { ["DO_NOT_TRACK"]: _dropped, ...rest } = request().environment;
    expect(accepts(request({ environment: rest }))).toBe(false);
  });

  it("refuses a request that differs from the authorized one", () => {
    expect(accepts(request(), request({ workingDirectory: "/other" }))).toBe(
      false,
    );
    expect(
      accepts(
        request(),
        request({ limits: { ...request().limits, maximumProcessCount: 9 } }),
      ),
    ).toBe(false);
  });

  it("refuses another package version", () => {
    const launch = request();
    const other: ResolvedSkillsPackage = { ...artifact, version: "1.8.0" };
    expect(
      skillsAuthorizationForRequest(launch, {
        skills: {
          artifact: other,
          launchRequest: launch,
        } as SkillsLaunchAuthorization,
      }),
    ).toBeUndefined();
  });
});
