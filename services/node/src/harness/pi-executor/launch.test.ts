import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Redacted } from "effect";
import { describe, expect } from "vitest";

import { validateProcessLaunch } from "../../runtime/process/resource/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  piExecutorFolders,
  piExecutorLaunchRequest,
  piGatewayModels,
  preparePiExecutorHome,
} from "./launch.js";

const KEY = "gateway-key-under-test";

const gateway = {
  baseUrl: "http://127.0.0.1:4000",
  key: Redacted.make(KEY),
  model: "model-a",
};

const activation = (
  kind: "resume" | "start",
): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_pi_launch",
  executor: { connectionId: "connection_gateway", kind: "maia-agent" },
  nodePrivateRoot: "/state/private",
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request:
    kind === "resume"
      ? { kind, runtimeSessionId: "pi_session", runtimeThreadId: "pi_session" }
      : { kind },
  runtimeDirectory: "/state/run/0",
  sessionId: "session_pi",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.undefined,
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: "/work/tree",
  workspaceId: "workspace_pi",
});

const launch = (kind: "resume" | "start") => {
  const input = activation(kind);
  return piExecutorLaunchRequest({
    activation: input,
    base: { ["HOME"]: "/home/person", ["PATH"]: "/usr/bin", ["SECRET"]: "x" },
    executable: { executable: "/opt/maia/bin/maia", prefixArguments: [] },
    executorId: "maia-agent",
    folders: piExecutorFolders("maia-agent", input),
    gateway,
    model: "model-a",
  });
};

describe("a Maia agent launch", () => {
  it("runs Pi RPC on the gateway model as the Session's owner kind", () => {
    const request = launch("start");
    expect(request.executable).toBe("/opt/maia/bin/maia");
    expect(request.arguments_).toEqual([
      "agent",
      "--rpc",
      "--model",
      "maia-gateway/model-a",
    ]);
    expect(request.owner).toEqual({
      commandId: "command_pi_launch",
      kind: "maia-agent-session",
      sessionId: "session_pi",
      workspaceId: "workspace_pi",
    });
    expect(request.workingDirectory).toBe("/work/tree");
    expect(request.standardInput).toBe("pipe");
  });

  it("continues the Session's own Pi session on a resume", () => {
    expect(launch("resume").arguments_.at(-1)).toBe("--continue");
  });

  it("carries a fixed environment: a private home, the Node's PATH and the key by variable", () => {
    const home = "/state/private/harness/maia-agent/session_pi/home";
    expect(launch("start").environment).toEqual({
      ["HOME"]: home,
      ["LANG"]: "C.UTF-8",
      ["MAIA_GATEWAY_API_KEY"]: KEY,
      ["MAIA_HOME"]: home,
      ["PATH"]: "/usr/bin",
      ["PI_OFFLINE"]: "1",
      ["PI_SKIP_VERSION_CHECK"]: "1",
      ["TMPDIR"]: "/state/private/harness/maia-agent/session_pi/tmp",
    });
    expect(launch("start").arguments_.join(" ")).not.toContain(KEY);
  });
});

const piLaunch = (kind: "resume" | "start") => {
  const input = activation(kind);
  return piExecutorLaunchRequest({
    activation: input,
    base: { ["HOME"]: "/home/person", ["PATH"]: "/usr/bin" },
    executable: { executable: "/opt/pi/bin/pi", prefixArguments: [] },
    executorId: "pi",
    folders: piExecutorFolders("pi", input),
    gateway,
    model: "model-a",
    piExtension: "/opt/maia/agent/rpc-extension.js",
  });
};

describe("a Pi executor launch request", () => {
  it("passes the process policy, so the host accepts its stream limits (P1-1)", () => {
    expect(validateProcessLaunch(launch("start"))).toBeUndefined();
    expect(validateProcessLaunch(piLaunch("resume"))).toBeUndefined();
  });
});

describe("a Pi executor tree's memory cap", () => {
  it("stays at 4 GiB for the Maia agent and pi, which never run with host authority (SELF-FU12)", () => {
    expect(launch("start").limits.maximumMemoryBytes).toBe(
      4 * 1024 * 1024 * 1024,
    );
    expect(piLaunch("resume").limits.maximumMemoryBytes).toBe(
      4 * 1024 * 1024 * 1024,
    );
  });
});

describe("a pi launch", () => {
  it("runs official Pi RPC with the reading tools and Maia's extension alone", () => {
    const request = piLaunch("start");
    expect(request.executable).toBe("/opt/pi/bin/pi");
    expect(request.arguments_).toEqual([
      "--mode",
      "rpc",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--tools",
      "find,grep,ls,question,read",
      "--extension",
      "/opt/maia/agent/rpc-extension.js",
      "--model",
      "maia-gateway/model-a",
    ]);
    expect(request.owner.kind).toBe("pi-session");
    expect(piLaunch("resume").arguments_.at(-1)).toBe("--continue");
  });

  it("keeps Pi's models and sessions in the Session's own agent folder", () => {
    const home = "/state/private/harness/pi/session_pi/home";
    expect(piLaunch("start").environment).toEqual({
      ["HOME"]: home,
      ["LANG"]: "C.UTF-8",
      ["MAIA_GATEWAY_API_KEY"]: KEY,
      ["MAIA_HOME"]: home,
      ["PATH"]: "/usr/bin",
      ["PI_CODING_AGENT_DIR"]: `${home}/agent`,
      ["PI_OFFLINE"]: "1",
      ["PI_SKIP_VERSION_CHECK"]: "1",
      ["TMPDIR"]: "/state/private/harness/pi/session_pi/tmp",
    });
  });
});

describe("a Maia agent's home", () => {
  it.effect(
    "is owner-private and its model file names the key's variable, never the key",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "pi-home-",
        });
        const folders = piExecutorFolders("maia-agent", {
          nodePrivateRoot: root,
          sessionId: "session_pi",
        });
        yield* preparePiExecutorHome(
          fileSystem,
          folders,
          piGatewayModels(gateway, "model-a"),
        );
        const file = join(folders.home, "agent", "models.json");
        const text = yield* fileSystem.readFileString(file);
        expect(JSON.parse(text)).toEqual({
          providers: {
            ["maia-gateway"]: {
              api: "anthropic-messages",
              apiKey: "$MAIA_GATEWAY_API_KEY",
              baseUrl: "http://127.0.0.1:4000",
              models: [{ id: "model-a" }],
            },
          },
        });
        expect(text).not.toContain(KEY);
        const modes = yield* Effect.forEach(
          [folders.root, folders.home, folders.temporary, file],
          (path) =>
            fileSystem.stat(path).pipe(Effect.map(({ mode }) => mode & 0o777)),
        );
        expect(modes).toEqual([0o700, 0o700, 0o700, 0o600]);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );
});
