import { describe, expect, it } from "vitest";

import {
  cleanupMessage,
  exitMessage,
  startMessage,
} from "../testing/process-host-messages.js";

import {
  cleanupOutcome,
  hostFailure,
  isNativeProcessHostInboundMessage,
  managedExit,
  reportedHostExit,
  SharedReadDenialError,
} from "./host-report.js";

describe("native process-host report", () => {
  it("accepts what the helper reports and refuses what only the Node sends", () => {
    expect(isNativeProcessHostInboundMessage(exitMessage)).toBe(true);
    expect(
      isNativeProcessHostInboundMessage(cleanupMessage("linux_cgroup_empty")),
    ).toBe(true);
    expect(isNativeProcessHostInboundMessage(startMessage)).toBe(false);
  });

  it("names a clean cleanup by its proof and an unknown one by its reason", () => {
    expect(cleanupOutcome("linux_cgroup_empty")).toEqual({
      proof: "linux_cgroup_empty",
      state: "clean",
    });
    expect(cleanupOutcome("cleanup_unknown")).toEqual({
      reason: "cleanup_unknown",
      state: "unknown",
    });
  });

  it("reports a signalled exit by its signal name", () => {
    expect(managedExit({ code: 143, signal: "SIGTERM" })).toEqual({
      code: 143,
      signal: "SIGTERM",
      state: "exited",
    });
  });

  it("reports a normal exit by its code and no signal", () => {
    expect(JSON.stringify(managedExit({ code: 0, signal: "none" }))).toBe(
      '{"code":0,"signal":null,"state":"exited"}',
    );
  });

  it("keeps a lost outcome apart from a refused launch", () => {
    expect(
      hostFailure({
        code: "outcome_unknown",
        diagnostic: "lost",
        phase: "run",
      }),
    ).toMatchObject({ code: "outcome_unknown" });
    expect(
      hostFailure({ code: "internal", diagnostic: "boom", phase: "run" }),
    ).toMatchObject({ code: "transport_failed" });
  });

  it("tells a person how to delegate a cgroup when the helper found none", () => {
    const error = hostFailure({
      code: "limit_unavailable",
      diagnostic: "cgroup_delegation_unavailable",
      phase: "prepare",
    });
    expect(error.message).toContain("Delegate=yes");
    expect(error.message).toContain("DelegateSubgroup=node");
  });

  it("fails a shared sticky folder with the fix and keeps the folder out of the exit", () => {
    const failure = {
      code: "path_invalid",
      diagnostic: "read_denial_shared_ancestor:/shared/folder",
      phase: "prepare",
    } as const;
    const error = hostFailure(failure);
    expect(error).toBeInstanceOf(SharedReadDenialError);
    expect(error).toMatchObject({ folder: "/shared/folder" });
    const exit = reportedHostExit(failure, error);
    expect(exit).toMatchObject({ reason: "host_failed", state: "failed" });
    expect(JSON.stringify(exit)).not.toContain("/shared/folder");
  });
});
