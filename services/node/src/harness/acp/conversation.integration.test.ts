import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { SessionItem } from "@maiaos/protocol";
import { EXECUTOR_IDS, MAX_TURN_RESPONSE_BYTES } from "@maiaos/protocol";
import { Deferred, Duration, Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ANTIGRAVITY_ACP_ENTRY } from "../../executors/antigravity/index.js";
import {
  makeTestProcessResourceManager,
  type ProcessResourceLaunchRequest,
} from "../../runtime/process/resource/index.js";
import type { AcpEntry } from "../acp-entry/index.js";
import type {
  ExecutorSessionActivationInput,
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
} from "../conversation/index.js";

import { openAcpConversation } from "./conversation.js";
import { makeAcpExecutorRegistration } from "./executor-runtime.js";

const STUB = fileURLToPath(
  new URL("../../../scripts/harness/acp-stub-agent.mjs", import.meta.url),
);

let directory = "";
let executable = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "maia-acp-")));
  executable = join(directory, "stub-agent");
  await writeFile(
    executable,
    `#!/bin/sh\nexec '${process.execPath}' '${STUB}' "$@"\n`,
    { encoding: "utf8", mode: 0o700 },
  );
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

/** A test double of an entry: the stub raises approvals, so it takes an approval-raising id. */
const entry = (overrides: Partial<AcpEntry> = {}): AcpEntry => ({
  command: "stub-agent",
  id: EXECUTOR_IDS.antigravity,
  label: "Stub",
  ownerKind: "antigravity-session",
  readMode: { enforcedPlatforms: [process.platform], modeId: "read" },
  resume: true,
  serverArguments: [],
  signInStep: "run 'stub-agent login'",
  ...overrides,
});

const START: ExecutorSessionActivationInput["request"] = { kind: "start" };

const activation = (
  sessionId: string,
  request: ExecutorSessionActivationInput["request"] = START,
): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_acp",
  executor: { connectionId: "connection_acp", kind: EXECUTOR_IDS.pi },
  nodePrivateRoot: join(directory, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request,
  runtimeDirectory: join(directory, "runtime"),
  sessionId,
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.undefined,
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: directory,
  workspaceId: "workspace_acp",
});

type Seen = {
  readonly asked: WorkerApprovalAsk[];
  readonly completed: SessionItem[];
  readonly signedIn: boolean[];
};

/** Opens a conversation on the stub with a person who answers `decide`, and runs `body` on it. */
const withConversation = <TValue>(
  input: {
    readonly activation: ExecutorSessionActivationInput;
    readonly decide?: (
      ask: WorkerApprovalAsk,
    ) => Effect.Effect<WorkerApprovalOutcome>;
    readonly entry: AcpEntry;
    readonly platform?: NodeJS.Platform;
    /** Where the run records each launch request it spawns. */
    readonly requests?: ProcessResourceLaunchRequest[];
    /** Where the run records what it saw, kept when the open fails. */
    readonly seen?: Seen;
    readonly stopWindow?: Duration.Duration;
    readonly unknownCleanup?: boolean;
  },
  body: (
    conversation: Effect.Success<ReturnType<typeof openAcpConversation>>,
    seen: Seen,
  ) => Effect.Effect<TValue, unknown>,
) => {
  const seen: Seen = input.seen ?? { asked: [], completed: [], signedIn: [] };
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const tested = makeTestProcessResourceManager().manager;
    const manager = {
      ...tested,
      spawn: (request: ProcessResourceLaunchRequest) => {
        input.requests?.push(request);
        return tested.spawn(request);
      },
    };
    const conversation = yield* openAcpConversation({
      activation: input.activation,
      dependencies: {
        approvals: {
          ask: (ask) =>
            Effect.suspend(() => {
              seen.asked.push(ask);
              return input.decide === undefined
                ? Effect.succeed<WorkerApprovalOutcome>({
                    decision: "deny",
                    reason: "no",
                  })
                : input.decide(ask);
            }),
        },
        environment: Object.fromEntries([
          ["HOME", directory],
          ["PATH", process.env.PATH ?? ""],
        ]),
        fileSystem,
        manager:
          input.unknownCleanup === true
            ? {
                ...manager,
                spawn: (request) =>
                  manager.spawn(request).pipe(
                    Effect.map((spawned) =>
                      spawned.control === "process"
                        ? {
                            ...spawned,
                            terminate: spawned.terminate.pipe(
                              Effect.as({
                                reason: "cleanup_unknown",
                                state: "unknown",
                              } as const),
                            ),
                          }
                        : spawned,
                    ),
                  ),
              }
            : manager,
        ...(input.platform === undefined ? {} : { platform: input.platform }),
        resolveExecutable: () => Effect.succeed(executable),
        ...(input.stopWindow === undefined
          ? {}
          : { stopWindow: input.stopWindow }),
      },
      entry: input.entry,
      items: {
        itemCompleted: ({ item }) => {
          seen.completed.push(item);
        },
        itemDelta: () => seen.completed.length,
        itemStarted: () => seen.completed.length,
      },
      signedIn: (signedIn) =>
        Effect.sync(() => {
          seen.signedIn.push(signedIn);
        }),
    });
    return yield* body(conversation, seen);
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeFileSystem.layer),
    Effect.timeout("15 seconds"),
    Effect.runPromise,
  );
};

/** Opens a conversation on a stub started with `serverArguments` for an entry that names `modeId`. */
const openInMode = (serverArguments: readonly string[], modeId = "read") =>
  withConversation(
    {
      activation: activation(`session_mode_${serverArguments.join("")}`),
      entry: entry({
        readMode: { enforcedPlatforms: [process.platform], modeId },
        serverArguments,
      }),
    },
    () => Effect.succeed("opened"),
  ).catch((error: unknown) => error);

const turn = (message: string, id = "turn_1") => ({
  message,
  requestId: `request_${id}`,
  turnId: id,
});

describe("the generic ACP adapter on Maia's stub agent", () => {
  it("runs a prompt to its end and reports the answer as the turn's text and a message", async () => {
    const { binding, completed, text } = await withConversation(
      { activation: activation("session_prompt"), entry: entry() },
      (conversation, seen) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("hello"));
          const settled = yield* run.settled;
          return {
            binding: conversation.binding,
            completed: seen.completed,
            text: settled.responseText,
          };
        }),
    );
    expect(text).toBe("stub: hello");
    expect(binding.runtimeSessionId).toMatch(/^stub-session-\d+$/u);
    expect(completed).toEqual([
      { kind: "message", role: "assistant", text: "stub: hello" },
    ]);
  });

  it("holds a permission request for a person and selects the option they chose", async () => {
    const decisions: readonly WorkerApprovalOutcome[] = [
      { decision: "approve", forSession: false },
      { decision: "deny", reason: "not now" },
    ];
    const answers = await Promise.all(
      decisions.map((decision, index) =>
        withConversation(
          {
            activation: activation(`session_permission_${String(index)}`),
            decide: () => Effect.succeed(decision),
            entry: entry(),
          },
          (conversation, seen) =>
            Effect.gen(function* () {
              const run = yield* conversation.prompt(turn("ask"));
              const { responseText } = yield* run.settled;
              return { asked: seen.asked, responseText, tools: seen.completed };
            }),
        ),
      ),
    );
    expect(answers.map(({ responseText }) => responseText)).toEqual([
      "allowed",
      "rejected",
    ]);
    expect(answers[0]?.asked).toEqual([
      expect.objectContaining({
        executor: EXECUTOR_IDS.antigravity,
        forSessionOffered: false,
        kind: "tool",
        sessionId: "session_permission_0",
        summary: 'Run stub-command\n{\n  "command": "stub-command"\n}',
        turnId: "turn_1",
      }),
    ]);
    expect(answers[1]?.tools[0]).toEqual({
      kind: "tool_call",
      name: "Run stub-command",
      output: "rejected",
    });
  });

  it("refuses a request to edit, run or change anything without asking a person, even one they would approve", async () => {
    const kinds = [
      "edit",
      "delete",
      "move",
      "execute",
      "switch_mode",
      "other",
      "none",
    ];
    const answers = await Promise.all(
      kinds.map((kind) =>
        withConversation(
          {
            activation: activation(`session_refused_${kind}`),
            decide: () =>
              Effect.succeed({ decision: "approve", forSession: false }),
            entry: entry(),
          },
          (conversation, seen) =>
            Effect.gen(function* () {
              const run = yield* conversation.prompt(turn(`ask ${kind}`));
              const { responseText } = yield* run.settled;
              return { asked: seen.asked.length, responseText };
            }),
        ),
      ),
    );
    expect(answers).toEqual(
      kinds.map(() => ({ asked: 0, responseText: "rejected" })),
    );
  });

  it("launches a macOS Session under a Seatbelt profile of its worktree, and Antigravity on Linux not at all", async () => {
    const requests: ProcessResourceLaunchRequest[] = [];
    await withConversation(
      {
        activation: activation("session_seatbelt"),
        entry: entry({
          readMode: { enforcedPlatforms: ["darwin"], modeId: "read" },
        }),
        platform: "darwin",
        requests,
      },
      () => Effect.void,
    );
    const seatbelt = requests[0]?.darwinSeatbelt;
    expect(seatbelt?.parameters).toMatchObject({
      ["DENY_0"]: join(directory, "runtime"),
      ["ROOT_0"]: directory,
    });
    expect(seatbelt?.profile).not.toContain(directory);
    const linux = await withConversation(
      {
        activation: activation("session_seatbelt_linux"),
        entry: ANTIGRAVITY_ACP_ENTRY,
        platform: "linux",
        requests,
      },
      () => Effect.void,
    ).catch((error: unknown) => error);
    expect(linux).toMatchObject({
      code: "command_not_implemented",
      message: `The ${EXECUTOR_IDS.antigravity} executor cannot enforce an OS-level read-only workspace on linux, so it runs no Session.`,
    });
    expect(requests).toHaveLength(1);
  });

  it("cancels the turn on interrupt, keeping stopReason cancelled distinct from success", async () => {
    const waiting = await withConversation(
      { activation: activation("session_cancel"), entry: entry() },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("wait"));
          yield* Effect.sleep("200 millis");
          yield* run.interrupt ?? Effect.void;
          return yield* Effect.flip(run.settled);
        }),
    );
    expect(waiting).toMatchObject({
      code: "transport_failed",
      message: "The Stub CLI cancelled the turn.",
    });
    const asked = await withConversation(
      {
        activation: activation("session_cancel_permission"),
        decide: () => Effect.never,
        entry: entry(),
      },
      (conversation, seen) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("ask"));
          yield* Effect.sleep("300 millis");
          yield* run.interrupt ?? Effect.void;
          yield* Effect.flip(run.settled);
          return seen;
        }),
    );
    expect(asked.asked).toHaveLength(1);
    expect(asked.completed[0]).toEqual({
      kind: "tool_call",
      name: "Run stub-command",
      output: "cancelled",
    });
  });

  it("loads the recorded session on a resume and counts none of its replayed history as the new turn", async () => {
    const first = await withConversation(
      { activation: activation("session_resume"), entry: entry() },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("first"));
          yield* run.settled;
          return conversation.binding;
        }),
    );
    const resumed = await withConversation(
      {
        activation: activation("session_resume", {
          kind: "resume",
          runtimeSessionId: first.runtimeSessionId,
          runtimeThreadId: first.runtimeThreadId,
        }),
        entry: entry(),
      },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("second", "turn_2"));
          return {
            binding: conversation.binding,
            settled: yield* run.settled,
          };
        }),
    );
    expect(resumed.binding).toEqual(first);
    expect(resumed.settled.responseText).toBe("stub: second");
    const refused = await withConversation(
      {
        activation: activation("session_resume", {
          kind: "resume",
          runtimeSessionId: first.runtimeSessionId,
          runtimeThreadId: first.runtimeThreadId,
        }),
        entry: entry({ resume: false }),
      },
      () => Effect.void,
    ).catch((error: unknown) => error);
    expect(String(refused)).toContain("cannot load a recorded session");
    expect(refused).toMatchObject({ code: "configuration_invalid" });
  });

  it.each([
    { code: "native_resume_unavailable", unknownCleanup: false },
    { code: "resource_cleanup_failed", unknownCleanup: true },
  ])(
    "reports $code when initialize declares loadSession false",
    async ({ code, unknownCleanup }) => {
      const refused = await withConversation(
        {
          activation: activation(
            `session_resume_capability_${String(unknownCleanup)}`,
            {
              kind: "resume",
              runtimeSessionId: "recorded-session",
              runtimeThreadId: "recorded-session",
            },
          ),
          entry: entry({ serverArguments: ["--no-load-session"] }),
          unknownCleanup,
        },
        () => Effect.succeed("opened"),
      ).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code, retryable: false });
    },
  );

  it("starts a new session when initialize declares loadSession false", async () => {
    const opened = await withConversation(
      {
        activation: activation("session_start_without_resume"),
        entry: entry({ serverArguments: ["--no-load-session"] }),
      },
      (conversation) => Effect.succeed(conversation.binding),
    );
    expect(opened.runtimeSessionId).toMatch(/^stub-session-\d+$/u);
  });

  it("names the sign-in step when the CLI answers that it is not signed in, and records it", async () => {
    const seen: Seen = { asked: [], completed: [], signedIn: [] };
    const refused = await withConversation(
      {
        activation: activation("session_signed_out"),
        entry: entry({
          authentication: {
            meta: { headless: true },
            methodId: "cached_token",
          },
          serverArguments: ["--signed-out", "--no-load-session"],
        }),
        seen,
      },
      () => Effect.void,
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: "authentication_failed",
      message:
        "The Stub CLI is not signed in on this node: run 'stub-agent login'.",
    });
    expect(seen.signedIn).toEqual([false]);
    const signedIn = await withConversation(
      {
        activation: activation("session_signed_in"),
        entry: entry({
          authentication: { methodId: "cached_token" },
        }),
      },
      (_conversation, again) => Effect.succeed(again.signedIn),
    );
    expect(signedIn).toEqual([true]);
  });

  it("takes a steer into the running turn through the entry's extension", async () => {
    const steered = await withConversation(
      {
        activation: activation("session_steer"),
        entry: entry({
          serverArguments: ["--steer"],
          steer: { method: "_stub/steer" },
        }),
      },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("wait"));
          yield* Effect.sleep("200 millis");
          yield* run.steer?.("and more") ?? Effect.void;
          return yield* run.settled;
        }),
    );
    expect(steered.responseText).toBe("steered: and more");
  });

  it("offers no steer for an entry that names no extension", async () => {
    const steer = await withConversation(
      { activation: activation("session_no_steer"), entry: entry() },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("hello"));
          yield* run.settled;
          return run.steer;
        }),
    );
    expect(steer).toBeUndefined();
  });

  it("fails the running turn and the conversation when the agent process ends", async () => {
    const ended = await withConversation(
      {
        activation: activation("session_exit"),
        entry: entry({ serverArguments: ["--exit-on-prompt"] }),
      },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("hello"));
          const turnFailure = yield* Effect.flip(run.settled);
          const failure = yield* Effect.flip(conversation.failure);
          return { failure, turnFailure };
        }),
    );
    expect(ended.turnFailure.processExit).toBe(true);
    expect(ended.failure).toBe(ended.turnFailure);
  });

  it("refuses a Session whose agent does not offer or refuses the entry's read mode", async () => {
    expect(await openInMode(["--no-modes"])).toMatchObject({
      code: "configuration_invalid",
      message: `The ${EXECUTOR_IDS.antigravity} executor did not confirm its read mode 'read' (the agent does not offer it), so Maia ends the Session.`,
    });
    expect(await openInMode([], "plan")).toMatchObject({
      code: "configuration_invalid",
    });
    const refused = await openInMode(["--refuse-mode"]);
    expect(refused).toMatchObject({ code: "configuration_invalid" });
    expect(String(refused)).toContain("did not confirm its read mode");
    expect(await openInMode(["--refuse-mode"], "default")).toBe("opened");
  });

  it("refuses an entry that declares no read mode before it launches anything", async () => {
    const refused = await withConversation(
      {
        activation: activation("session_unenforced"),
        entry: entry({ readMode: "unenforced", serverArguments: ["--steer"] }),
      },
      () => Effect.succeed("opened"),
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: "command_not_implemented" });
  });

  it("fails the running turn and the conversation when the agent leaves the read mode", async () => {
    const left = await withConversation(
      { activation: activation("session_leave"), entry: entry() },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("leave"));
          const turnFailure = yield* Effect.flip(run.settled);
          const failure = yield* Effect.flip(conversation.failure);
          return { failure, turnFailure };
        }),
    );
    expect(left.turnFailure).toMatchObject({
      code: "configuration_invalid",
      message: `The ${EXECUTOR_IDS.antigravity} executor did not confirm its read mode 'read' (it switched to 'default'), so Maia ends the Session.`,
    });
    expect(left.failure).toBe(left.turnFailure);
  });

  it("settles an interrupted turn as unknown when the agent does not stop within the stop window", async () => {
    const stopped = await withConversation(
      {
        activation: activation("session_ignore_cancel"),
        entry: entry({ serverArguments: ["--ignore-cancel"] }),
        stopWindow: Duration.millis(300),
      },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("wait"));
          yield* Effect.sleep("200 millis");
          yield* run.interrupt ?? Effect.void;
          return yield* Effect.flip(run.settled);
        }),
    );
    expect(stopped).toMatchObject({
      code: "deadline_exceeded",
      message: "The Stub CLI did not confirm it stopped the turn.",
    });
  });

  it("refuses a new turn until a turn past its stop window returns, and drops what that turn sends late", async () => {
    const late = await withConversation(
      {
        activation: activation("session_slow_cancel"),
        entry: entry({ serverArguments: ["--slow-cancel"] }),
        stopWindow: Duration.millis(300),
      },
      (conversation, seen) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("wait"));
          yield* Effect.sleep("200 millis");
          yield* run.interrupt ?? Effect.void;
          const stopped = yield* Effect.flip(run.settled);
          const refused = yield* Effect.flip(
            conversation.prompt(turn("hello", "turn_2")),
          );
          yield* Effect.sleep("1500 millis");
          const next = yield* conversation.prompt(turn("hello", "turn_3"));
          const { responseText } = yield* next.settled;
          return { completed: seen.completed, refused, responseText, stopped };
        }),
    );
    expect(late.stopped.code).toBe("deadline_exceeded");
    expect(late.refused).toMatchObject({
      code: "already_running",
      message: `The ${EXECUTOR_IDS.antigravity} executor's previous turn has not returned yet; stopping the Session clears it.`,
    });
    expect(late.responseText).toBe("stub: hello");
    expect(late.completed).toEqual([
      { kind: "message", role: "assistant", text: "stub: hello" },
    ]);
  });

  it("cuts the turn's text at the turn response cap, on a character boundary", async () => {
    const { responseText } = await withConversation(
      { activation: activation("session_long"), entry: entry() },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("repeat 40000"));
          return yield* run.settled;
        }),
    );
    expect(Buffer.byteLength(responseText, "utf8")).toBe(
      MAX_TURN_RESPONSE_BYTES,
    );
    expect(responseText).toBe("é".repeat(MAX_TURN_RESPONSE_BYTES / 2));
  });
});

const ACP_SDK_URL = import.meta.resolve("@agentclientprotocol/sdk");

/** Self-contained ACP test agent covering configOptions, dual mode updates, and cancel races (H2). */
const CONFIG_STUB_SOURCE = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Readable, Writable } from "node:stream";
import { agent, ndJsonStream } from ${JSON.stringify(ACP_SDK_URL)};

const store = join(tmpdir(), "acp-cfg-stub.json");
const dropEcho = process.argv.includes("--drop-echo");
const lateEndTurn = process.argv.includes("--late-end-turn");
const startPlan = process.argv.includes("--start-plan");
const noModeConfig = process.argv.includes("--no-mode-config");
const driftOnModel = process.argv.includes("--drift-on-model");
const silentSetMode = process.argv.includes("--silent-set-mode");
const state = new Map();
const readLog = () => existsSync(store) ? JSON.parse(readFileSync(store, "utf8")) : { calls: [], sessions: {} };
const writeLog = (d) => writeFileSync(store, JSON.stringify(d));

const optionsFor = (s) => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: s.model, options: [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }] },
  { id: "thought_level", name: "Effort", category: "thought_level", type: "select", currentValue: s.effort, options: s.model === "model-b" ? [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }] : [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ...(noModeConfig ? [] : [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: s.mode, options: [{ value: "default", name: "Default" }, { value: "plan", name: "Plan" }] }]),
];

const modesFor = (s) => ({
  availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }],
  currentModeId: s.mode,
});

const app = agent({ name: "cfg-stub" })
  .onRequest("initialize", () => ({
    agentCapabilities: { loadSession: true },
    agentInfo: { name: "cfg-stub", version: "1.0.0" },
    protocolVersion: 1,
  }))
  .onRequest("session/new", () => {
    const s = { effort: "high", mode: startPlan ? "plan" : "default", model: "model-a" };
    state.set("session-a", s);
    const log = readLog();
    writeLog({ ...log, sessions: { ...log.sessions, "session-a": true } });
    return { configOptions: optionsFor(s), modes: modesFor(s), sessionId: "session-a" };
  })
  .onRequest("session/load", ({ params }) => {
    const s = { effort: "high", mode: "default", model: "model-a" };
    state.set(params.sessionId, s);
    return { configOptions: optionsFor(s), modes: modesFor(s) };
  })
  .onRequest("session/set_mode", async ({ client, params }) => {
    const s = state.get(params.sessionId);
    s.mode = params.modeId;
    if (!silentSetMode) {
      await client.notify("session/update", {
        sessionId: params.sessionId,
        update: { currentModeId: params.modeId, sessionUpdate: "current_mode_update" },
      });
    }
    return {};
  })
  .onRequest("session/set_config_option", async ({ client, params }) => {
    const s = state.get(params.sessionId);
    const log = readLog();
    log.calls.push({ configId: params.configId, value: params.value });
    writeLog(log);
    if (!dropEcho) {
      if (params.configId === "model") {
        s.model = params.value;
        if (s.model === "model-b" && s.effort === "high") s.effort = "medium";
        if (driftOnModel) {
          s.mode = "default";
          await client.notify("session/update", {
            sessionId: params.sessionId,
            update: { currentModeId: "default", sessionUpdate: "current_mode_update" },
          });
        }
      } else if (params.configId === "thought_level") {
        s.effort = params.value;
      } else if (params.configId === "mode") {
        s.mode = params.value;
      }
    }
    return { configOptions: optionsFor(s) };
  })
  .onNotification("session/cancel", () => {})
  .onRequest("session/prompt", async ({ client, params }) => {
    const text = params.prompt.map((b) => b.type === "text" ? b.text : "").join("");
    const s = state.get(params.sessionId);
    if (text === "drift-config-mode") {
      s.mode = "default";
      await client.notify("session/update", {
        sessionId: params.sessionId,
        update: { configOptions: optionsFor(s), sessionUpdate: "config_option_update" },
      });
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    if (lateEndTurn) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await client.notify("session/update", {
        sessionId: params.sessionId,
        update: { content: { text: "late-reply", type: "text" }, sessionUpdate: "agent_message_chunk" },
      });
      return { stopReason: "end_turn" };
    }
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { content: { text: s.model + ":" + s.effort + ":" + s.mode, type: "text" }, sessionUpdate: "agent_message_chunk" },
    });
    return { stopReason: "end_turn" };
  });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`;

const cfgEntry = (overrides: Partial<AcpEntry> = {}): AcpEntry => ({
  ...entry({
    configOptions: {
      effortId: "thought_level",
      modeId: "mode",
      modelId: "model",
    },
    readMode: { enforcedPlatforms: [process.platform], modeId: "plan" },
  }),
  ...overrides,
});

const runCfg = async <TValue>(
  input: {
    readonly effort?: "high" | "low" | "medium";
    readonly entry?: Partial<AcpEntry>;
    readonly model?: string;
    readonly request?: ExecutorSessionActivationInput["request"];
    readonly sessionId: string;
  },
  body: (
    conversation: Effect.Success<ReturnType<typeof openAcpConversation>>,
  ) => Effect.Effect<TValue, unknown>,
) => {
  const script = join(directory, "cfg-stub.mjs");
  const wrapper = join(directory, "cfg-agent");
  await writeFile(script, CONFIG_STUB_SOURCE, { encoding: "utf8" });
  await writeFile(
    wrapper,
    `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,
    { encoding: "utf8", mode: 0o700 },
  );
  const base = activation(input.sessionId, input.request);
  const act: ExecutorSessionActivationInput = {
    ...base,
    executor: {
      ...base.executor,
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.model === undefined ? {} : { model: input.model }),
    },
  };
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const conversation = yield* openAcpConversation({
      activation: act,
      dependencies: {
        environment: Object.fromEntries([
          ["HOME", directory],
          ["PATH", process.env.PATH ?? ""],
        ]),
        fileSystem,
        manager: makeTestProcessResourceManager().manager,
        resolveExecutable: () => Effect.succeed(wrapper),
      },
      entry: cfgEntry(input.entry),
      signedIn: () => Effect.void,
    });
    return yield* body(conversation);
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeFileSystem.layer),
    Effect.timeout("15 seconds"),
    Effect.runPromise,
  );
};

describe("ACP configOptions, dual-channel mode watch, and cancel race (F2, H2)", () => {
  it("selects model first, validates effort against reply, reapplies on load, and omits writes when unset", async () => {
    // Omitted model & effort lets CLI choose defaults.
    const defaultRun = await runCfg({ sessionId: "cfg_default" }, (conv) =>
      conv.prompt(turn("ping")).pipe(Effect.flatMap((r) => r.settled)),
    );
    expect(defaultRun.responseText).toBe("model-a:high:plan");
    expect(defaultRun.model).toBe("model-a");

    // Explicit model narrows effort: model-b + low succeeds and reports model-b.
    const selected = await runCfg(
      { effort: "low", model: "model-b", sessionId: "cfg_select" },
      (conv) =>
        conv.prompt(turn("ping")).pipe(Effect.flatMap((r) => r.settled)),
    );
    expect(selected.responseText).toBe("model-b:low:plan");
    expect(selected.model).toBe("model-b");

    // Reapplies model, effort, and read mode on session/load (which reset to model-a/high/default).
    const reloaded = await runCfg(
      {
        effort: "low",
        model: "model-b",
        request: {
          kind: "resume",
          runtimeSessionId: "session-a",
          runtimeThreadId: "session-a",
        },
        sessionId: "cfg_reload",
      },
      (conv) =>
        conv.prompt(turn("ping")).pipe(Effect.flatMap((r) => r.settled)),
    );
    expect(reloaded.responseText).toBe("model-b:low:plan");

    // Effort narrowed away by model-b ("high") fails before prompting.
    const narrowed = await runCfg(
      { effort: "high", model: "model-b", sessionId: "cfg_narrowed" },
      () => Effect.succeed("opened"),
    ).catch((error: unknown) => error);
    expect(narrowed).toMatchObject({ code: "configuration_invalid" });

    // Un-echoed config option fails closed before prompting.
    const unechoed = await runCfg(
      {
        entry: { serverArguments: ["--drop-echo"] },
        model: "model-b",
        sessionId: "cfg_unechoed",
      },
      () => Effect.succeed("opened"),
    ).catch((error: unknown) => error);
    expect(unechoed).toMatchObject({ code: "configuration_invalid" });
  });

  it("fails closed when config_option_update changes the mode option away from read mode (F2)", async () => {
    const failed = await runCfg({ sessionId: "cfg_mode_drift" }, (conv) =>
      Effect.gen(function* () {
        const run = yield* conv.prompt(turn("drift-config-mode"));
        const turnError = yield* Effect.flip(run.settled);
        const convError = yield* Effect.flip(conv.failure);
        return { convError, turnError };
      }),
    );
    expect(failed.turnError).toMatchObject({
      code: "configuration_invalid",
      message: `The ${EXECUTOR_IDS.antigravity} executor did not confirm its read mode 'plan' (it switched to 'default'), so Maia ends the Session.`,
    });
    expect(failed.convError).toBe(failed.turnError);
  });

  it("tracks mode drift during model writes and re-verifies read mode before prompting (F1, F2)", async () => {
    // Starts in plan (legacy channel without mode config option), drifts to default during model write:
    // confirmReadMode must detect the drift, re-apply plan, and confirm it before prompting.
    const recovered = await runCfg(
      {
        entry: {
          serverArguments: [
            "--start-plan",
            "--no-mode-config",
            "--drift-on-model",
          ],
        },
        model: "model-b",
        sessionId: "cfg_drift_recover",
      },
      (conv) =>
        conv.prompt(turn("ping")).pipe(Effect.flatMap((r) => r.settled)),
    );
    expect(recovered.responseText).toBe("model-b:medium:plan");

    // If the agent does not confirm plan after drifting during model write, fail closed before prompting.
    const unconfirmed = await runCfg(
      {
        entry: {
          serverArguments: [
            "--start-plan",
            "--no-mode-config",
            "--drift-on-model",
            "--silent-set-mode",
          ],
        },
        model: "model-b",
        sessionId: "cfg_drift_unconfirmed",
      },
      () => Effect.succeed("opened"),
    ).catch((error: unknown) => error);
    expect(unconfirmed).toMatchObject({ code: "configuration_invalid" });
  });

  it("preserves a late end_turn reply in the cancel race instead of dropping it", async () => {
    const raced = await runCfg(
      {
        entry: { serverArguments: ["--late-end-turn"] },
        sessionId: "cfg_cancel_race",
      },
      (conv) =>
        Effect.gen(function* () {
          const run = yield* conv.prompt(turn("race"));
          yield* Effect.sleep("30 millis");
          yield* run.interrupt ?? Effect.void;
          return yield* run.settled;
        }),
    );
    expect(raced.responseText).toBe("late-reply");
  });

  it("recovers from a recorded signed-out failure when refreshAvailability runs on status reread (S5)", async () => {
    const outcome = await Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const failed = yield* Deferred.make<true>();
      const registration = yield* makeAcpExecutorRegistration(
        entry({
          authentication: { methodId: "cached_token" },
          serverArguments: ["--signed-out"],
        }),
        {
          environment: Object.fromEntries([
            ["HOME", directory],
            ["PATH", process.env.PATH ?? ""],
          ]),
          fileSystem,
          manager: makeTestProcessResourceManager().manager,
          resolveExecutable: () => Effect.succeed(executable),
        },
      );
      const act: ExecutorSessionActivationInput = {
        ...activation("session_s5"),
        onFailed: () => Deferred.succeed(failed, true).pipe(Effect.asVoid),
      };
      yield* registration.runtime?.activateSession(act) ?? Effect.void;
      yield* Deferred.await(failed);
      const whileSignedOut = yield* registration.unavailable?.() ??
        Effect.undefined;
      yield* registration.refreshAvailability?.() ?? Effect.void;
      const afterRefresh = yield* registration.unavailable?.() ??
        Effect.undefined;
      return { afterRefresh, whileSignedOut };
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
      Effect.timeout("15 seconds"),
      Effect.runPromise,
    );
    expect(outcome.whileSignedOut).toContain("not signed in on this node");
    expect(outcome.afterRefresh).toBeUndefined();
  });
});
