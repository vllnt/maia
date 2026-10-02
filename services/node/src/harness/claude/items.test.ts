import type { SessionStreamRecord, SessionTurnStatus } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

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

import { ClaudeItemStream } from "./items.js";
import {
  type ClaudeRecording,
  loadClaudeRecording as loadFixture,
} from "./testing/agent-sdk.js";
import { ClaudeTurns } from "./turns.js";

const SENTINELS = [
  "SIGNATURE-SENTINEL",
  "REDACTED-THINKING-SENTINEL",
  "SUBAGENT-SENTINEL",
];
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
  it("shapes each fixture after the pinned Agent SDK without personal data", async () => {
    const recordings = await Promise.all(SCENARIOS.map(loadFixture));
    expect(recordings.map((recording) => recording.header)).toEqual(
      SCENARIOS.map((scenario) => ({
        scenario,
        sdkVersion: "0.3.285",
        synthetic: true,
      })),
    );
  });

  it("keeps a streamed answer and the thinking summary, never signatures, redacted thinking or subagents", async () => {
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
      "item.delta",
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
    expect(summary?.item).toEqual({
      kind: "reasoning",
      text: "**Reading** the README",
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
      outputTokens: 18,
      reasoningOutputTokens: 0,
      totalTokens: 138,
    });
    expect(durable).toHaveLength(
      viewed.filter((record) => record.type !== "item.delta").length,
    );
    const kept = [JSON.stringify(viewed), ...durable].join("\n");
    expect(SENTINELS.filter((sentinel) => kept.includes(sentinel))).toEqual([]);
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
      ["failed", { command: "exit 3", kind: "command", output: "Exit code 3" }],
      ["completed", { kind: "message", role: "assistant", text: "Done." }],
      [
        "completed",
        {
          cachedInputTokens: 300,
          inputTokens: 700,
          kind: "usage",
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
        message: "Claude API overloaded error; retry 1 of 10.",
        retrying: true,
      },
      {
        kind: "error",
        message: "API Error: 500 Internal server error",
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

  it("reports a whole answer when Claude sends no partial messages", async () => {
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
    expect(completedItems(viewed).map((record) => record.item)).toEqual([
      { kind: "message", role: "user", text: "Say hello." },
      { kind: "reasoning", text: "**Reading** the README" },
      { kind: "message", role: "assistant", text: "Hello from Claude." },
      expect.objectContaining({ kind: "usage" }),
    ]);
    expect(JSON.stringify(viewed)).not.toContain("SENTINEL");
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

describe("Claude turns with the item stream", () => {
  it("streams the prompt and declines the call Maia's guard refuses", async () => {
    const recording = await loadFixture("declined");
    const { viewed } = await streamTurn((items) =>
      Effect.gen(function* () {
        const turns = new ClaudeTurns(new ClaudeItemStream(items));
        turns.start("claude.turn.1", "Read the other notes.");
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
