import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { ANTIGRAVITY_ACP_ENTRY } from "../../../executors/antigravity/index.js";
import { validateProcessLaunch } from "../../../runtime/process/resource/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import { ACP_ENTRIES } from "../../registry/index.js";

import { acpLaunchRequest } from "./launch.js";

const activation: ExecutorSessionActivationInput = {
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_acp_launch",
  executor: { connectionId: "connection_acp", kind: "maia-agent" },
  nodePrivateRoot: "/state/private",
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" },
  runtimeDirectory: "/state/run/0",
  sessionId: "session_acp",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.undefined,
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: "/work/tree",
  workspaceId: "workspace_acp",
};

describe("an ACP launch request", () => {
  it.each(ACP_ENTRIES.map((entry) => [entry.id, entry] as const))(
    "passes the process policy for %s, so the host accepts its stream limits (P1-1)",
    (_id, entry) => {
      const request = acpLaunchRequest({
        activation,
        base: { ["HOME"]: "/home/person", ["PATH"]: "/usr/bin" },
        entry,
        executable: "/opt/acp/bin/server",
        temporary: "/state/private/harness/acp/session_acp/tmp",
      });
      expect(validateProcessLaunch(request)).toBeUndefined();
    },
  );

  it("denies Node secrets and HOME credential stores while allowlisting native keyring env (F5)", () => {
    const request = acpLaunchRequest({
      activation,
      base: {
        ["DBUS_SESSION_BUS_ADDRESS"]: "unix:path=/run/user/1000/bus",
        ["HOME"]: "/home/person",
        ["HTTP_PROXY"]: "http://198.51.100.1:8080",
        ["MAIA_SECRET"]: "redacted-secret-value",
        ["PATH"]: "/usr/bin",
        ["XDG_RUNTIME_DIR"]: "/run/user/1000",
      },
      entry: ANTIGRAVITY_ACP_ENTRY,
      executable: "/opt/acp/bin/agy",
      readDenials: ["/state/run/0", "/home/person/.maia/auth.json"],
      temporary: "/state/private/harness/antigravity/session_acp/tmp",
    });
    expect(validateProcessLaunch(request)).toBeUndefined();
    expect(request.readDenials).toEqual([
      "/state/run/0",
      "/home/person/.maia/auth.json",
      "/state/private/maia.sqlite",
      "/home/person/.ssh",
      "/home/person/.gnupg",
      "/home/person/.aws",
      "/home/person/.netrc",
      "/home/person/.config/gh",
    ]);
    // Extra caller denials never truncate built-in HOME credential denials.
    const withExtra = acpLaunchRequest({
      activation,
      base: { ["HOME"]: "/home/person", ["PATH"]: "/usr/bin" },
      entry: ANTIGRAVITY_ACP_ENTRY,
      executable: "/opt/acp/bin/agy",
      readDenials: [
        "/state/run/0",
        "/home/person/.maia/auth.json",
        "/extra/secret-1",
        "/extra/secret-2",
        "/extra/secret-3",
      ],
      temporary: "/state/private/harness/antigravity/session_acp/tmp",
    });
    expect(withExtra.readDenials).toContain("/home/person/.aws");
    expect(withExtra.readDenials).toContain("/home/person/.netrc");
    expect(request.environment).toMatchObject({
      ["DBUS_SESSION_BUS_ADDRESS"]: "unix:path=/run/user/1000/bus",
      ["HOME"]: "/home/person",
      ["LANG"]: "C.UTF-8",
      ["PATH"]: "/usr/bin",
      ["TMPDIR"]: "/state/private/harness/antigravity/session_acp/tmp",
      ["XDG_RUNTIME_DIR"]: "/run/user/1000",
    });
    expect(request.environment.HTTP_PROXY).toBeUndefined();
    expect(request.environment.MAIA_SECRET).toBeUndefined();
  });
});
