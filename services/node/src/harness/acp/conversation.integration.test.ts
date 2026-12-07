import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { SessionItem } from "@maiaos/protocol";
import { EXECUTOR_IDS, MAX_TURN_RESPONSE_BYTES } from "@maiaos/protocol";
import { Duration, Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type {
  ExecutorSessionActivationInput,
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
} from "../conversation/index.js";
import type { AcpEntry } from "../registry/index.js";

import { openAcpConversation } from "./conversation.js";

const STUB = fileURLToPath(
  new URL("../../../scripts/acp-stub-agent.mjs", import.meta.url),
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
  id: EXECUTOR_IDS.pi,
  label: "Stub",
  ownerKind: "execution-command",
  readMode: { modeId: "read" },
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
    const manager = makeTestProcessResourceManager().manager;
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
      entry: entry({ readMode: { modeId }, serverArguments }),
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
        executor: EXECUTOR_IDS.pi,
        forSessionOffered: true,
        kind: "command",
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

  it("cancels the turn on interrupt, and a permission request still waiting with it", async () => {
    const waiting = await withConversation(
      { activation: activation("session_cancel"), entry: entry() },
      (conversation) =>
        Effect.gen(function* () {
          const run = yield* conversation.prompt(turn("wait"));
          yield* Effect.sleep("200 millis");
          yield* run.interrupt ?? Effect.void;
          return yield* run.settled;
        }),
    );
    expect(waiting.responseText).toBe("");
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
          yield* run.settled;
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
      message: `The ${EXECUTOR_IDS.pi} executor did not confirm its read mode 'read' (the agent does not offer it), so Maia ends the Session.`,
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
      message: `The ${EXECUTOR_IDS.pi} executor did not confirm its read mode 'read' (it switched to 'default'), so Maia ends the Session.`,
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
      message: `The ${EXECUTOR_IDS.pi} executor's previous turn has not returned yet; stopping the Session clears it.`,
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
