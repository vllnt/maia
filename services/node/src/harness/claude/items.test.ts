import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionStreamRecord, SessionTurnStatus } from "@maiaos/protocol";
import { Deferred, Effect, Semaphore } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
  type SessionItemSink,
} from "../../session/stream/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import { sessionStreamOrderingViolations } from "../../testing/session-stream-ordering.js";

import {
  ClaudeItemStream,
  claudeModelCall,
  claudeTurnUsage,
  failedExitCode,
  sandboxRaceMessage,
  type SandboxRaceNote,
} from "./items.js";
import {
  type ClaudeRecording,
  loadClaudeRecording as loadFixture,
} from "./testing/agent-sdk.js";
import {
  failedToolResultFrame,
  promptEcho,
  successResult,
  toolResultFrame,
} from "./testing/sdk-frames.js";
import { ClaudeTurns } from "./turns.js";

// A hang guard: a replay migrates a fresh SQLite database to the latest
// schema; five in parallel take 4.5-5.5 s at load 12-16 on 12 CPUs.
vi.setConfig({ testTimeout: 15_000 });

/** Fixture fields no record may keep: hidden or raw content, or detail Maia drops. */
const SENTINELS = [
  "ORIGINAL-FILE-SENTINEL",
  "OLD-STRING-SENTINEL",
  "PARTIAL-JSON-SENTINEL",
  "PERMISSION-DENIALS-SENTINEL",
  "REDACTED-THINKING-SENTINEL",
  "SIGNATURE-SENTINEL",
  "SUBAGENT-SENTINEL",
  "THINKING-SENTINEL",
];
const THINKING = { kind: "reasoning", text: "Thinking…" };
const SESSION = "session_claude";

const takeTurn = (
  take: Effect.Effect<readonly SessionStreamRecord[], unknown>,
): Effect.Effect<SessionStreamRecord[], unknown> =>
  take.pipe(
    Effect.flatMap((records) =>
      records.some((record) => record.type === "turn.completed")
        ? Effect.succeed([...records])
        : takeTurn(take).pipe(Effect.map((rest) => [...records, ...rest])),
    ),
  );

/**
 * Streams one turn through the real hub over real SQLite and returns what a
 * viewer receives and what the durable lane kept once the hub closed.
 */
const streamTurn = async (
  drive: (items: SessionItemSink) => Effect.Effect<SessionTurnStatus>,
) => {
  const database = makeSessionTestDatabase();
  database
    .prepare(
      `INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(SESSION, sessionTestRecordedAt, sessionTestRecordedAt);
  const viewed = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeSessionStreamDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        const hub = yield* makeSessionStreamHub({
          epoch: "instance_claude",
          store,
        });
        const viewer = yield* hub.attach(SESSION);
        const ingest = yield* hub.openIngest(SESSION);
        ingest.turnStarted("turn_fixture");
        ingest.turnCompleted(yield* drive(ingest.items));
        return yield* takeTurn(viewer.take);
      }),
    ),
  );
  const durable = database
    .prepare("SELECT record_json FROM session_stream_records ORDER BY sequence")
    .all()
    .map((row) => String(row.record_json));
  return { durable, viewed };
};

const replay = (
  recording: ClaudeRecording,
  status: SessionTurnStatus,
  interrupted = false,
) =>
  streamTurn((items) =>
    Effect.sync(() => {
      const stream = new ClaudeItemStream(items);
      stream.prompted("Say hello.");
      if (interrupted) stream.interrupted();
      recording.messages.forEach((message) => {
        stream.observe(message);
      });
      return status;
    }),
  );

const types = (records: readonly SessionStreamRecord[]) =>
  records.map((record) =>
    "item" in record ? `${record.type}:${record.item.kind}` : record.type,
  );

const completedItems = (records: readonly SessionStreamRecord[]) =>
  records.flatMap((record) =>
    record.type === "item.completed" ? [record] : [],
  );

const kinds = (records: readonly SessionStreamRecord[]) =>
  completedItems(records).map((record) => record.item.kind);

const deltaText = (records: readonly SessionStreamRecord[], itemId: string) =>
  records
    .flatMap((record) =>
      record.type === "item.delta" && record.itemId === itemId
        ? [record.delta]
        : [],
    )
    .join("");

const SCENARIOS = ["declined", "failure", "interrupt", "message", "tools"];

describe("Claude Agent SDK item adapter (synthetic fixtures)", () => {
  it("records each fixture's provenance: synthetic, and the Agent SDK version it was written for", async () => {
    const recordings = await Promise.all(SCENARIOS.map(loadFixture));
    expect(recordings.map((recording) => recording.header)).toEqual(
      SCENARIOS.map((scenario) => ({
        scenario,
        sdkVersion: "0.3.285",
        synthetic: true,
      })),
    );
  });

  it("keeps no hidden or dropped content in any record of any fixture", async () => {
    const replays = await Promise.all(
      SCENARIOS.map(async (scenario) =>
        replay(await loadFixture(scenario), "completed"),
      ),
    );
    const kept = replays
      .flatMap(({ durable, viewed }) => [JSON.stringify(viewed), ...durable])
      .join("\n");
    expect(SENTINELS.filter((sentinel) => kept.includes(sentinel))).toEqual([]);
    replays.forEach(({ durable, viewed }) => {
      expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
      expect(durable).toHaveLength(
        viewed.filter((record) => record.type !== "item.delta").length,
      );
    });
  });

  it("streams the answer and shows thinking as a marker with its length, never its text", async () => {
    const { durable, viewed } = await replay(
      await loadFixture("message"),
      "completed",
    );
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    expect(types(viewed)).toEqual([
      "turn.started",
      "item.started:message",
      "item.completed:message",
      "item.started:reasoning",
      "item.completed:reasoning",
      "item.started:message",
      "item.delta",
      "item.completed:message",
      "item.started:usage",
      "item.completed:usage",
      "turn.completed",
    ]);
    const [user, summary, answer, usage] = completedItems(viewed);
    expect(user?.item).toEqual({
      kind: "message",
      role: "user",
      text: "Say hello.",
    });
    expect(summary?.item).toEqual(THINKING);
    expect(summary?.extension).toEqual({
      data: { characters: 44, itemType: "thinking" },
      namespace: "claude",
    });
    expect(answer?.item).toEqual({
      kind: "message",
      role: "assistant",
      text: "Hello from Claude.",
    });
    expect(deltaText(viewed, answer?.itemId ?? "")).toBe("Hello from Claude.");
    expect(answer?.extension).toEqual({
      data: { itemType: "text" },
      namespace: "claude",
    });
    expect(usage?.item).toEqual({
      cachedInputTokens: 20,
      inputTokens: 120,
      kind: "usage",
      modelCallCount: 1,
      outputTokens: 18,
      reasoningOutputTokens: 0,
      totalTokens: 138,
    });
    expect(durable.join("\n")).not.toContain("README");
  });

  it("maps Bash to commands, the editors to file changes and other tools to calls", async () => {
    const { viewed } = await replay(await loadFixture("tools"), "completed");
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    expect(
      completedItems(viewed).map((record) => [record.status, record.item]),
    ).toEqual([
      ["completed", { kind: "message", role: "user", text: "Say hello." }],
      [
        "completed",
        {
          arguments: '{"file_path":"/workspace/README.md"}',
          kind: "tool_call",
          name: "Read",
          output: "     1\t# Example\n",
        },
      ],
      [
        "completed",
        {
          command: "printf 'one\\ntwo\\n'",
          kind: "command",
          output: "one\ntwo",
        },
      ],
      [
        "completed",
        {
          changes: [
            {
              change: "update",
              diff: "@@ -1,1 +1,1 @@\n-first note\n+second note\n",
              path: "/workspace/notes.txt",
            },
          ],
          kind: "file_change",
        },
      ],
      [
        "completed",
        {
          changes: [
            { change: "add", diff: "ship it\n", path: "/workspace/todo.txt" },
          ],
          kind: "file_change",
        },
      ],
      [
        "failed",
        {
          command: "exit 3",
          exitCode: 3,
          kind: "command",
          output: "Exit code 3",
        },
      ],
      ["completed", { kind: "message", role: "assistant", text: "Done." }],
      [
        "completed",
        {
          cachedInputTokens: 300,
          inputTokens: 700,
          kind: "usage",
          modelCallCount: 6,
          outputTokens: 60,
          reasoningOutputTokens: 0,
          totalTokens: 760,
        },
      ],
    ]);
    const started = viewed.flatMap((record) =>
      record.type === "item.started" && record.item.kind === "command"
        ? [record]
        : [],
    );
    expect(started[0]).toMatchObject({
      extension: { data: { itemType: "tool_use", tool: "Bash" } },
      item: { command: "printf 'one\\ntwo\\n'", kind: "command" },
    });
  });

  it("marks a refused call declined and reports API failures as error items", async () => {
    const declined = await replay(await loadFixture("declined"), "completed");
    expect(
      completedItems(declined.viewed).find(
        (record) => record.item.kind === "command",
      ),
    ).toMatchObject({
      item: { command: "cat ../other/notes.txt" },
      status: "declined",
    });
    const failure = await replay(await loadFixture("failure"), "failed");
    expect(sessionStreamOrderingViolations(failure.viewed)).toEqual([]);
    expect(
      completedItems(failure.viewed).map((record) => record.item.kind),
    ).toEqual(["message", "error", "error", "usage"]);
    expect(
      completedItems(failure.viewed)
        .slice(1, 3)
        .map((record) => record.item),
    ).toEqual([
      {
        kind: "error",
        message: "Claude's API is overloaded or unavailable. Retry 1 of 10.",
        retrying: true,
      },
      {
        kind: "error",
        message: "Claude's API is overloaded or unavailable.",
        retrying: false,
      },
    ]);
  });

  it("closes the answer an interrupt cuts off with its partial text and no error", async () => {
    const { viewed } = await replay(
      await loadFixture("interrupt"),
      "interrupted",
      true,
    );
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    expect(completedItems(viewed).map((record) => record.item.kind)).toEqual([
      "message",
      "usage",
      "message",
    ]);
    expect(completedItems(viewed).at(-1)).toMatchObject({
      item: { kind: "message", role: "assistant", text: "This answer is " },
      status: "interrupted",
    });
    expect(viewed.at(-1)).toMatchObject({
      status: "interrupted",
      type: "turn.completed",
    });
  });

  it("reports each whole block of one message, one frame per block, when Claude sends no partial messages", async () => {
    const recording = await loadFixture("message");
    const { viewed } = await replay(
      {
        ...recording,
        messages: recording.messages.filter(
          (message) => message.type !== "stream_event",
        ),
      },
      "completed",
    );
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    const completed = completedItems(viewed);
    expect(completed.map((record) => record.item)).toEqual([
      { kind: "message", role: "user", text: "Say hello." },
      THINKING,
      { kind: "message", role: "assistant", text: "Hello from Claude." },
      expect.objectContaining({ kind: "usage" }),
    ]);
    expect(new Set(completed.map((record) => record.itemId)).size).toBe(4);
    expect(JSON.stringify(viewed)).not.toContain("SENTINEL");
  });

  it("reports no whole block again once the turn streams, whatever its message ids", async () => {
    const recording = await loadFixture("message");
    const renamed = recording.messages.map((message) =>
      message.type === "assistant"
        ? { ...message, message: { ...message.message, id: "msg_gateway" } }
        : message,
    );
    const { viewed } = await replay(
      { ...recording, messages: renamed },
      "completed",
    );
    expect(completedItems(viewed).map((record) => record.item.kind)).toEqual([
      "message",
      "reasoning",
      "message",
      "usage",
    ]);
  });

  it("drops a frame it cannot read and keeps streaming the turn", async () => {
    const malformed = [
      { type: "assistant" },
      { message: {}, type: "assistant" },
      { message: { content: [JSON.parse("null")] }, type: "assistant" },
      { message: {}, type: "user" },
      { event: { type: "message_start" }, type: "stream_event" },
      {
        event: { index: 0, type: "content_block_start" },
        type: "stream_event",
      },
    ].map((frame) => Object.fromEntries<unknown>(Object.entries(frame)));
    const recording = await loadFixture("message");
    const { viewed } = await streamTurn((items) =>
      Effect.sync(() => {
        const stream = new ClaudeItemStream(items);
        malformed.forEach((frame) => {
          expect(() => {
            stream.observe(frame as unknown as SDKMessage);
          }).not.toThrow();
        });
        recording.messages.forEach((message) => {
          stream.observe(message);
        });
        return "completed" as const;
      }),
    );
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    expect(completedItems(viewed).map((record) => record.item.kind)).toEqual([
      "reasoning",
      "message",
      "usage",
    ]);
  });
});

const guardEvent = (toolUseId: string): Record<string, unknown> =>
  Object.fromEntries<unknown>([
    ["cwd", "/workspace"],
    ["hook_event_name", "PreToolUse"],
    ["session_id", "s"],
    ["tool_input", Object.fromEntries([["command", "cat ../other/notes.txt"]])],
    ["tool_name", "Bash"],
    ["tool_use_id", toolUseId],
    ["transcript_path", ""],
  ]);

const interruptedTurn = (failed: boolean) =>
  streamTurn((items) =>
    Effect.promise(async () => {
      const recording = await loadFixture("interrupt");
      const turns = new ClaudeTurns(new ClaudeItemStream(items));
      turns.start({
        requestId: "claude.turn.1",
        text: "Write a long answer.",
        turnId: "turn_1",
      });
      expect(turns.markInterrupted("claude.turn.1")).toBe(true);
      if (failed) turns.interruptFailed("claude.turn.1");
      recording.messages.forEach((message) => {
        turns.observe(message);
      });
      return "interrupted" as const;
    }),
  );

describe("Claude turns with the item stream", () => {
  it("shows no error for a turn Maia interrupted, and one when the interrupt failed", async () => {
    const [interrupted, failed] = await Promise.all([
      interruptedTurn(false),
      interruptedTurn(true),
    ]);
    expect(kinds(interrupted.viewed)).toEqual(["message", "usage", "message"]);
    expect(kinds(failed.viewed)).toEqual([
      "message",
      "error",
      "usage",
      "message",
    ]);
  });

  it("shows a steered message once, as a user message, and renders its echo as nothing", async () => {
    const { viewed } = await streamTurn((items) =>
      Effect.sync(() => {
        const turns = new ClaudeTurns(new ClaudeItemStream(items));
        turns.start({
          requestId: "claude.turn.1",
          text: "first",
          turnId: "turn_1",
        });
        expect(turns.steer("claude.turn.1", "second")).toBe(true);
        [
          promptEcho("first"),
          toolResultFrame,
          promptEcho("second"),
          successResult("SECOND", 20),
        ].forEach((message) => {
          turns.observe(message);
        });
        return "completed" as const;
      }),
    );
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    expect(kinds(viewed)).toEqual(["message", "message", "usage"]);
    expect(completedItems(viewed).map(({ item }) => item)).toMatchObject([
      { kind: "message", role: "user", text: "first" },
      { kind: "message", role: "user", text: "second" },
      { kind: "usage" },
    ]);
  });

  it("streams the prompt and declines the call Maia's guard refuses", async () => {
    const recording = await loadFixture("declined");
    const { viewed } = await streamTurn((items) =>
      Effect.gen(function* () {
        const turns = new ClaudeTurns(new ClaudeItemStream(items));
        turns.start({
          requestId: "claude.turn.1",
          text: "Read the other notes.",
          turnId: "turn_1",
        });
        const guard = turns.guard({
          access: "read",
          realpath: () => void 0,
          unsafeLink: () => Effect.succeed(false),
          worktree: "/workspace",
        });
        const decision = yield* Effect.promise(() =>
          guard(
            guardEvent("toolu_06Bash") as Parameters<typeof guard>[0],
            undefined,
            { signal: new AbortController().signal },
          ),
        );
        expect(JSON.stringify(decision)).toContain('"deny"');
        recording.messages
          .filter(
            (message) =>
              message.type !== "system" ||
              message.subtype !== "permission_denied",
          )
          .forEach((message) => {
            turns.observe(message);
          });
        return "completed" as const;
      }),
    );
    expect(sessionStreamOrderingViolations(viewed)).toEqual([]);
    expect(
      completedItems(viewed).map((record) => [record.status, record.item.kind]),
    ).toEqual([
      ["completed", "message"],
      ["declined", "command"],
      ["completed", "usage"],
    ]);
    expect(completedItems(viewed)[0]?.item).toEqual({
      kind: "message",
      role: "user",
      text: "Read the other notes.",
    });
  });
});

/** A result message with snake_case fields, as the SDK sends it. */
const resultWith = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries([
    ["is_error", false],
    ["result", "Done."],
    ["subtype", "success"],
    ["type", "result"],
    ...entries,
  ]) as unknown as Extract<SDKMessage, { type: "result" }>;

/** A synthetic credential with no label or known prefix in front of it. */
const UNLABELLED_CREDENTIAL = `fake${"0a".repeat(10)}`;

const sdkMessage = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries) as unknown as SDKMessage;

/** An answer standing in for a rate-limit error, its text echoing the key. */
const rateLimitedAnswer = sdkMessage([
  ["error", "rate_limit"],
  [
    "message",
    {
      content: [{ text: `Invalid key ${UNLABELLED_CREDENTIAL}`, type: "text" }],
    },
  ],
  ["type", "assistant"],
  ["uuid", "assistant_1"],
]);

/**
 * Claude errors whose vendor-written fields echo the credential or carry a
 * count out of bounds.
 */
const ECHOING_ERRORS = [
  sdkMessage([
    ["attempt", 1],
    ["error", `bad ${UNLABELLED_CREDENTIAL}`],
    ["error_status", 529],
    ["max_retries", 10],
    ["subtype", "api_retry"],
    ["type", "system"],
  ]),
  sdkMessage([
    ["attempt", UNLABELLED_CREDENTIAL],
    ["error", "rate_limit"],
    ["max_retries", Number.MAX_SAFE_INTEGER],
    ["subtype", "api_retry"],
    ["type", "system"],
  ]),
  sdkMessage([
    ["attempt", -1],
    ["error", "rate_limit"],
    ["max_retries", 1.5],
    ["subtype", "api_retry"],
    ["type", "system"],
  ]),
  rateLimitedAnswer,
  resultWith([
    ["api_error_status", 401],
    ["is_error", true],
    ["result", `Invalid API key ${UNLABELLED_CREDENTIAL}`],
  ]),
  rateLimitedAnswer,
  resultWith([
    ["errors", [`upstream said ${UNLABELLED_CREDENTIAL}`]],
    ["subtype", "error_during_execution"],
  ]),
  resultWith([
    ["api_error_status", UNLABELLED_CREDENTIAL],
    ["subtype", `error_${UNLABELLED_CREDENTIAL}`],
  ]),
];

/** The error items of a turn whose model Claude's API does not serve, on a Session that names `model`. */
const refusedModel = (model?: string) =>
  streamTurn((items) =>
    Effect.sync(() => {
      const stream = new ClaudeItemStream(items, model);
      stream.observe(
        sdkMessage([
          ["error", "model_not_found"],
          ["message", { content: [{ text: "no", type: "text" }] }],
          ["type", "assistant"],
          ["uuid", "assistant_1"],
        ]),
      );
      stream.observe(resultWith([["is_error", true]]));
      return "failed" as const;
    }),
  ).then(({ viewed }) =>
    completedItems(viewed).flatMap((record) =>
      record.item.kind === "error" ? [record.item.message] : [],
    ),
  );

describe("Claude error items", () => {
  it("say in Maia's words what failed and keep no part of Claude's text", async () => {
    const { durable, viewed } = await streamTurn((items) =>
      Effect.sync(() => {
        const stream = new ClaudeItemStream(items);
        ECHOING_ERRORS.forEach((message) => {
          stream.observe(message);
        });
        return "failed" as const;
      }),
    );
    expect(
      completedItems(viewed).flatMap((record) =>
        record.item.kind === "error" ? [record.item] : [],
      ),
    ).toEqual([
      {
        kind: "error",
        message: "Claude's API is overloaded or unavailable. Retry 1 of 10.",
        retrying: true,
      },
      {
        kind: "error",
        message: "Claude's API rate limit was reached. Retry ? of ?.",
        retrying: true,
      },
      {
        kind: "error",
        message: "Claude's API rate limit was reached. Retry ? of ?.",
        retrying: true,
      },
      {
        kind: "error",
        message:
          "Claude refused the account: check its sign-in, plan and billing.",
        retrying: false,
      },
      {
        kind: "error",
        message: "Claude Code failed during the turn.",
        retrying: false,
      },
      {
        kind: "error",
        message: "Claude reported an error Maia does not recognise.",
        retrying: false,
      },
    ]);
    expect(JSON.stringify([durable, viewed])).not.toContain(
      UNLABELLED_CREDENTIAL,
    );
  });

  it("name the Session's model when Claude's API does not serve it", async () => {
    expect(await refusedModel("model-x")).toEqual([
      "Claude's API does not serve model 'model-x'.",
    ]);
    expect(await refusedModel()).toEqual([
      "Claude's API does not serve the Session's model.",
    ]);
  });
});

const reportedUsage = Object.fromEntries([
  ["cache_read_input_tokens", 4],
  ["input_tokens", 10],
  ["output_tokens", 3],
]);

describe("Claude turn usage", () => {
  it("reports num_turns as the model calls only when it is a count", () => {
    expect(
      [3, 0, -1, 1.5, "2", undefined].map(
        (count) =>
          claudeTurnUsage(
            resultWith([
              ["num_turns", count],
              ["usage", reportedUsage],
            ]),
          )?.modelCallCount,
      ),
    ).toEqual([3, 0, undefined, undefined, undefined, undefined]);
  });

  it("reports nothing for a result without usage", () => {
    expect(claudeTurnUsage(resultWith([["num_turns", 2]]))).toBeUndefined();
    expect(claudeTurnUsage(resultWith([["usage", reportedUsage]]))).toEqual({
      cachedInputTokens: 4,
      inputTokens: 14,
      outputTokens: 3,
      reasoningOutputTokens: 0,
      totalTokens: 17,
    });
  });

  it("keeps cache writes apart and still counts them in the input", () => {
    expect(
      claudeTurnUsage(
        resultWith([
          [
            "usage",
            {
              ...reportedUsage,
              ...Object.fromEntries([["cache_creation_input_tokens", 6]]),
            },
          ],
        ]),
      ),
    ).toEqual({
      cachedInputTokens: 4,
      cacheWriteTokens: 6,
      inputTokens: 20,
      outputTokens: 3,
      reasoningOutputTokens: 0,
      totalTokens: 23,
    });
  });
});

/** JSON null, which the SDK sends for a main-thread frame's parent tool call. */
const NO_PARENT: unknown = JSON.parse("null");

type Entries = readonly (readonly [string, unknown])[];

/** An assistant frame as the SDK sends it; a subagent's names its parent tool call. */
const assistantFrame = (
  model: string,
  usage: Entries,
  options: { id?: string; parent?: string } = {},
) =>
  sdkMessage([
    ["type", "assistant"],
    ["parent_tool_use_id", options.parent ?? NO_PARENT],
    [
      "message",
      {
        content: [],
        id: options.id ?? "msg_1",
        model,
        usage: Object.fromEntries(usage),
      },
    ],
  ]);

/** A stream event of the main thread's message `id`, as the SDK relays it. */
const streamFrame = (event: Readonly<Record<string, unknown>>) =>
  sdkMessage([
    ["type", "stream_event"],
    ["parent_tool_use_id", NO_PARENT],
    ["event", event],
  ]);

const messageStart = (id: string, usage: Entries) =>
  streamFrame({
    message: { id, model: "claude-main", usage: Object.fromEntries(usage) },
    type: "message_start",
  });

const messageDelta = (usage: Entries) =>
  streamFrame({ type: "message_delta", usage: Object.fromEntries(usage) });

/** A result whose `modelUsage` holds one context window per model name. */
const windowsOf = (windows: Entries) =>
  resultWith([
    ["modelUsage", Object.fromEntries(windows)],
    ["usage", reportedUsage],
  ]);

const WINDOW = { contextWindow: 200_000 };

/** The usage a turn settles with after these frames and a result with a window. */
const settledUsage = async (frames: readonly SDKMessage[]) => {
  const turns = new ClaudeTurns();
  const deferred = turns.start({
    requestId: "claude.turn.delta",
    text: "go",
    turnId: "turn_delta",
  });
  [...frames, windowsOf([["claude-main", WINDOW]])].forEach((message) => {
    turns.observe(message);
  });
  if (deferred === undefined) throw new Error("No turn started.");
  const settlement = await Effect.runPromise(Deferred.await(deferred));
  return settlement.tokenUsage;
};

describe("Claude turn context", () => {
  const call = {
    cacheCreation: 0,
    cacheRead: 0,
    corrected: false,
    id: "msg_1",
    input: 14,
    model: "claude-main",
  };

  it("takes a main-thread call's input with its cache reads and writes", () => {
    expect(
      claudeModelCall(
        assistantFrame("claude-main", [
          ["cache_creation_input_tokens", 5],
          ["cache_read_input_tokens", 4],
          ["input_tokens", 10],
        ]),
      ),
    ).toEqual({
      cacheCreation: 5,
      cacheRead: 4,
      corrected: false,
      id: "msg_1",
      input: 10,
      model: "claude-main",
    });
  });

  it("ignores a subagent's call and any other message", () => {
    expect(
      claudeModelCall(
        assistantFrame("claude-sub", [["input_tokens", 9]], {
          parent: "toolu_1",
        }),
      ),
    ).toBeUndefined();
    expect(claudeModelCall(resultWith([]))).toBeUndefined();
    expect(
      claudeModelCall(sdkMessage([["type", "assistant"]])),
    ).toBeUndefined();
  });

  it("reports the last call's input against its model's window", () => {
    expect(
      claudeTurnUsage(
        windowsOf([
          ["claude-main", WINDOW],
          ["claude-sub", { contextWindow: 1000 }],
        ]),
        call,
      ),
    ).toMatchObject({ contextTokens: 14, contextWindow: 200_000 });
  });

  it("reports no context when the model has no window entry", () => {
    const context = (windows: Entries, last?: typeof call) => {
      const usage = claudeTurnUsage(windowsOf(windows), last);
      return [usage?.contextTokens, usage?.contextWindow];
    };
    const none = [undefined, undefined];
    expect(context([["other-model", WINDOW]], call)).toEqual(none);
    expect(context([["claude-main", {}]], call)).toEqual(none);
    expect(context([], call)).toEqual(none);
    expect(context([["claude-main", WINDOW]])).toEqual(none);
  });

  it("uses the turn's last main-thread call, not a subagent's or the sum", async () => {
    const turns = new ClaudeTurns();
    const deferred = turns.start({
      requestId: "claude.turn.ctx",
      text: "go",
      turnId: "turn_ctx",
    });
    [
      assistantFrame("claude-main", [["input_tokens", 100]], { id: "msg_a" }),
      assistantFrame("claude-sub", [["input_tokens", 900]], {
        id: "msg_s",
        parent: "toolu_1",
      }),
      assistantFrame("claude-main", [["input_tokens", 150]], { id: "msg_b" }),
      windowsOf([["claude-main", { contextWindow: 1000 }]]),
    ].forEach((message) => {
      turns.observe(message);
    });
    if (deferred === undefined) throw new Error("No turn started.");
    const settlement = await Effect.runPromise(Deferred.await(deferred));
    expect(settlement.tokenUsage).toMatchObject({
      contextTokens: 150,
      contextWindow: 1000,
    });
  });

  it("lets a message_delta lower or zero the counts it reports", async () => {
    const start = messageStart("msg_1", [
      ["cache_read_input_tokens", 30],
      ["input_tokens", 100],
    ]);
    const stale = assistantFrame("claude-main", [
      ["cache_read_input_tokens", 30],
      ["input_tokens", 100],
    ]);
    const reclassified = messageDelta([
      ["cache_read_input_tokens", 20],
      ["input_tokens", 80],
    ]);
    expect(await settledUsage([start, stale, reclassified])).toMatchObject({
      contextTokens: 100,
    });
    expect(await settledUsage([start, reclassified, stale])).toMatchObject({
      contextTokens: 100,
    });
    expect(
      await settledUsage([
        start,
        messageDelta([["cache_read_input_tokens", 0]]),
      ]),
    ).toMatchObject({ contextTokens: 100 });
  });

  it("starts the next message from its own counts, not the last one's correction", async () => {
    expect(
      await settledUsage([
        messageStart("msg_1", [["input_tokens", 100]]),
        messageDelta([["input_tokens", 150]]),
        messageStart("msg_2", [["input_tokens", 90]]),
      ]),
    ).toMatchObject({ contextTokens: 90 });
  });

  it("takes the counts a message_delta corrects, in either frame order", async () => {
    const start = messageStart("msg_1", [["input_tokens", 100]]);
    const stale = assistantFrame("claude-main", [["input_tokens", 100]]);
    const correction = messageDelta([
      ["cache_read_input_tokens", 20],
      ["input_tokens", 150],
      ["output_tokens", 7],
    ]);
    expect(await settledUsage([start, stale, correction])).toMatchObject({
      contextTokens: 170,
    });
    expect(await settledUsage([start, correction, stale])).toMatchObject({
      contextTokens: 170,
    });
    expect(
      await settledUsage([start, messageDelta([["output_tokens", 7]])]),
    ).toMatchObject({ contextTokens: 100 });
  });
});

/** Settles a turn through the real turn state and item stream. */
const settledTurn = async (recording: ClaudeRecording) => {
  let settled: SessionTurnStatus = "failed";
  const { viewed } = await streamTurn((items) =>
    Effect.gen(function* () {
      const turns = new ClaudeTurns(new ClaudeItemStream(items));
      const deferred = turns.start({
        requestId: "claude.turn.1",
        text: "go",
        turnId: "turn_fixture",
      });
      recording.messages.forEach((message) => {
        turns.observe(message);
      });
      if (deferred === undefined) return yield* Effect.die("No turn started.");
      const exit = yield* Effect.exit(Deferred.await(deferred));
      settled = exit._tag === "Success" ? "completed" : "failed";
      return settled;
    }),
  );
  return {
    commands: completedItems(viewed).filter(
      (record) => record.item.kind === "command",
    ),
    settled,
  };
};

describe("failed Bash calls inside a turn Claude finished", () => {
  it("leave the turn completed and record each failed command with the exit code Claude stated", async () => {
    const { commands, settled } = await settledTurn(
      await loadFixture("bash-failed"),
    );
    expect(settled).toBe("completed");
    expect(commands.map((record) => record.status)).toEqual([
      "failed",
      "failed",
      "completed",
    ]);
    expect(commands.map((record) => record.item)).toMatchObject([
      { exitCode: 2 },
      {},
      {},
    ]);
    expect(commands[1]?.item).not.toHaveProperty("exitCode");
    expect(commands[2]?.item).not.toHaveProperty("exitCode");
  });
});

describe("the exit code of a failed command", () => {
  it.each([
    ["Exit code 0", 0],
    ["Exit code 1\nboom", 1],
    ["Exit code 255", 255],
    ["Exit code 2\r\nboom", 2],
    ["Exit code 256", undefined],
    ["Exit code 1000", undefined],
    ["Exit code 007", undefined],
    ["Exit code -1", undefined],
    ["Exit code 2abc", undefined],
    ["boom\nExit code 2", undefined],
  ])("reads %j as %s", (output, expected) => {
    expect(failedExitCode(output)).toEqual(
      expected === undefined ? {} : { exitCode: expected },
    );
  });
});

const RACE_OUTPUT =
  "Exit code 1\nbwrap: Can't create file at /proc/1325375/environ: No such file or directory";

/** The ID of a failed tool result in a frame, if it carries one. */
const failedToolUseId = (message: SDKMessage): string | undefined => {
  if (message.type !== "user" || !Array.isArray(message.message.content))
    return undefined;
  const failed = message.message.content.find(
    (block) => block.type === "tool_result" && block.is_error === true,
  );
  return failed?.type === "tool_result" ? failed.tool_use_id : undefined;
};

/** The bash-failed recording with every failed result replaced by the sandbox's `/proc` race. */
const racedRecording = async (
  output: string,
): Promise<readonly SDKMessage[]> => {
  const recording = await loadFixture("bash-failed");
  return recording.messages.map((message) => {
    const toolUseId = failedToolUseId(message);
    return toolUseId === undefined
      ? message
      : failedToolResultFrame(toolUseId, output);
  });
};

const raceErrors = async (note?: SandboxRaceNote, output = RACE_OUTPUT) => {
  const messages = await racedRecording(output);
  const { viewed } = await streamTurn((items) =>
    Effect.sync(() => {
      const stream = new ClaudeItemStream(items, undefined, note);
      messages.forEach((message) => {
        stream.observe(message);
      });
      return "completed" as const;
    }),
  );
  return completedItems(viewed).flatMap((record) =>
    record.item.kind === "error" ? [record.item.message] : [],
  );
};

describe("a coding Session's sandbox hitting the /proc race", () => {
  it("says once, in Maia's words, why Maia withheld its mitigation", async () => {
    const reason =
      "/etc/claude-code/managed-settings.d/50-x.json sets 'env', which Maia does not check";
    const errors = await raceErrors({ kind: "withheld", reason });
    expect(errors).toEqual([sandboxRaceMessage({ kind: "withheld", reason })]);
    expect(errors[0]).toContain(`Maia withheld its mitigation: ${reason}.`);
    expect(errors[0]).not.toContain("1325375");
  });

  it("says the race remains when the mitigation applied, and nothing where no race can happen", async () => {
    expect(await raceErrors({ kind: "narrowed" })).toEqual([
      sandboxRaceMessage({ kind: "narrowed" }),
    ]);
    expect(await raceErrors()).toEqual([]);
  });

  it.each([
    "Exit code 1\nbwrap: Can't mkdir parents for /proc/1177883/task/1177883/environ: No such file or directory",
    "Exit code 1\nbwrap: Can't mkdir parents for /proc/1184084/environ: No such file or directory",
    "Exit code 1\nbwrap: Can't create file at /proc/1177883/task/1177884/environ: No such file or directory",
  ])(
    "knows bwrap's other wording and the per-thread file: %j",
    async (output) => {
      expect(await raceErrors({ kind: "narrowed" }, output)).toEqual([
        sandboxRaceMessage({ kind: "narrowed" }),
      ]);
    },
  );

  it("stays quiet for a bwrap failure outside the environment files", async () => {
    expect(
      await raceErrors(
        { kind: "narrowed" },
        "Exit code 1\nbwrap: Can't mkdir parents for /tmp/x/maia/cache: Read-only file system",
      ),
    ).toEqual([]);
  });
});
