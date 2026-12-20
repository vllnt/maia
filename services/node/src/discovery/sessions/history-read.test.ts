import { it } from "@effect/vitest";
import type { SessionHistoryReadParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { forkHandoff } from "../../session/handoff/index.js";
import type { CodexConfigRoot, CodexThreadItem } from "../sources/index.js";
import type { SessionAccount, SessionTurnKey } from "../storage/index.js";

import { readSessionHistory, searchSessionHistory } from "./history-read.js";

const text = (content: string) => ({ content, role: "user" });

/**
 * A Node whose Session `session_1` runs on `executor` with these turns, on
 * `account` (the user's own by default), and the native history it reads.
 * `roots` collects the account folder each vendor read names.
 */
const services = (
  executor: "claude-code" | "codex-cli" | "pi",
  history: {
    readonly account?: SessionAccount;
    readonly entries?: readonly {
      readonly message: unknown;
      readonly type: "assistant" | "user";
      readonly uuid: string;
    }[];
    readonly items?: readonly CodexThreadItem[];
    readonly turns: readonly SessionTurnKey[];
  },
) => {
  const roots: CodexConfigRoot[] = [];
  return {
    claude: {
      messages: (
        _sessionId: string,
        {
          limit,
          offset = 0,
        }: { readonly limit?: number; readonly offset?: number },
        configRoot: CodexConfigRoot,
      ) => {
        roots.push(configRoot);
        return Effect.succeed(
          (history.entries ?? [])
            .slice(offset, limit === undefined ? undefined : offset + limit)
            .map((entry) => ({
              ...entry,
              ["parent_agent_id"]: JSON.parse("null"),
              ["parent_tool_use_id"]: JSON.parse("null"),
              ["session_id"]: "native_1",
            })),
        );
      },
    },
    codex: {
      items: (_threadId: string, configRoot: CodexConfigRoot) => {
        roots.push(configRoot);
        return Effect.succeed(history.items ?? []);
      },
    },
    database: {
      readSessionNativeIdentity: () =>
        Effect.succeed({
          account: history.account ?? { kind: "system-default" as const },
          executor,
          nativeId: "native_1",
        }),
      readSessionTurnKeys: () => Effect.succeed(history.turns),
    },
    roots,
  };
};

const read = (
  target: SessionHistoryReadParameters["target"],
  node: ReturnType<typeof services>,
) =>
  readSessionHistory(node, { limit: 10, target }).pipe(
    Effect.map(({ messages }) => messages.map(({ turnId }) => turnId)),
  );

const session = { kind: "session" as const, sessionId: "session_1" };
const uuid = (last: string) => `8b9f0c55-0000-4000-8000-00000000000${last}`;

/** A Claude `tool_use` block for the call `id`. */
const toolUse = (id: string) => ({
  id,
  input: { command: "ls" },
  name: "Bash",
  type: "tool_use",
});

/** A Claude `tool_result` block answering the call `id`. */
const toolResult = (id: string, failed: boolean) => ({
  content: "out",
  ["is_error"]: failed,
  ["tool_use_id"]: id,
  type: "tool_result",
});

describe("the Maia turn of a history message", () => {
  it.effect(
    "names a Claude person message by the UUID the Node kept for its turn, names its reply after it, and leaves a steer unnamed",
    () =>
      Effect.gen(function* () {
        const node = services("claude-code", {
          entries: [
            {
              message: text("ask"),
              type: "user",
              uuid: "8b9f0c55-0000-4000-8000-000000000000",
            },
            {
              message: { content: "answer", role: "assistant" },
              type: "assistant",
              uuid: "8b9f0c55-0000-4000-8000-000000000001",
            },
            {
              message: text("steer"),
              type: "user",
              uuid: "8b9f0c55-0000-4000-8000-000000000002",
            },
          ],
          turns: [
            {
              nativeTurnId: "8b9f0c55-0000-4000-8000-000000000000",
              turnId: "turn_1",
            },
            { turnId: "turn_2" },
          ],
        });

        expect(yield* read(session, node)).toEqual([
          "turn_1",
          "turn_1",
          undefined,
        ]);
      }),
  );

  it.effect(
    "names how a single Claude tool call ended from its result, and no outcome for several calls or a missing result",
    () =>
      Effect.gen(function* () {
        const node = services("claude-code", {
          entries: [
            { message: text("ask"), type: "user", uuid: uuid("0") },
            {
              message: { content: [toolUse("a")], role: "assistant" },
              type: "assistant",
              uuid: uuid("1"),
            },
            {
              message: { content: [toolResult("a", true)], role: "user" },
              type: "user",
              uuid: uuid("2"),
            },
            {
              message: { content: [toolUse("b")], role: "assistant" },
              type: "assistant",
              uuid: uuid("3"),
            },
            {
              message: { content: [toolResult("b", false)], role: "user" },
              type: "user",
              uuid: uuid("4"),
            },
            {
              message: {
                content: [toolUse("c"), toolUse("d")],
                role: "assistant",
              },
              type: "assistant",
              uuid: uuid("5"),
            },
            {
              message: { content: [toolUse("e")], role: "assistant" },
              type: "assistant",
              uuid: uuid("6"),
            },
          ],
          turns: [{ nativeTurnId: uuid("0"), turnId: "turn_1" }],
        });
        const { messages } = yield* readSessionHistory(node, {
          limit: 10,
          target: session,
        });
        expect(
          messages.map(({ role, toolOutcome, turnId }) => [
            role,
            toolOutcome,
            turnId,
          ]),
        ).toEqual([
          ["user", undefined, "turn_1"],
          ["tool", "failed", "turn_1"],
          ["tool", "succeeded", "turn_1"],
          ["tool", undefined, "turn_1"],
          ["tool", undefined, "turn_1"],
        ]);
      }),
  );

  it.effect(
    "names every Codex item of a turn by the ID Codex gave it, and none of a turn from before Maia",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [
            {
              item: {
                content: [{ text: "before", type: "text" }],
                type: "userMessage",
              },
              turnId: "codex-pre",
            },
            {
              item: {
                content: [{ text: "ask", type: "text" }],
                type: "userMessage",
              },
              turnId: "codex-a",
            },
            {
              item: { text: "answer", type: "agentMessage" },
              turnId: "codex-a",
            },
          ],
          turns: [{ nativeTurnId: "codex-a", turnId: "turn_1" }],
        });

        expect(yield* read(session, node)).toEqual([
          undefined,
          "turn_1",
          "turn_1",
        ]);
      }),
  );

  it.effect("names no turn of a native session Maia does not hold", () =>
    Effect.gen(function* () {
      const node = services("codex-cli", {
        items: [
          {
            item: {
              content: [{ text: "ask", type: "text" }],
              type: "userMessage",
            },
            turnId: "codex-a",
          },
        ],
        turns: [{ nativeTurnId: "codex-a", turnId: "turn_1" }],
      });

      expect(
        yield* read(
          { executor: "codex-cli", kind: "native", nativeId: "native_1" },
          node,
        ),
      ).toEqual([undefined]);
    }),
  );
});

/** A Codex reply of the native turn `turnId`. */
const reply = (said: string, turnId: string): CodexThreadItem => ({
  item: { text: said, type: "agentMessage" },
  turnId,
});

/** The Session's turns: `turn_1` ran under `codex-a`; the scheduler dispatched `turn_2`, which waits on its native key. */
const dispatched: readonly SessionTurnKey[] = [
  { nativeTurnId: "codex-a", turnId: "turn_1" },
  { dispatching: true, turnId: "turn_2" },
];

describe("a Codex turn read before the Node saves its native key", () => {
  it.effect(
    "names the dispatched turn on every item of the one key Codex wrote after the last key the Node saved",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [
            reply("before", "codex-pre"),
            reply("one", "codex-a"),
            reply("two", "codex-b"),
            reply("two more", "codex-b"),
          ],
          turns: dispatched,
        });

        expect(yield* read(session, node)).toEqual([
          undefined,
          "turn_1",
          "turn_2",
          "turn_2",
        ]);
      }),
  );

  it.effect(
    "names no turn on an unknown key while no turn is dispatching",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [reply("one", "codex-a"), reply("two", "codex-b")],
          turns: [
            { nativeTurnId: "codex-a", turnId: "turn_1" },
            { turnId: "turn_2" },
          ],
        });

        expect(yield* read(session, node)).toEqual(["turn_1", undefined]);
      }),
  );

  it.effect(
    "leaves items unnamed while a turn is dispatching and no item carries a key the Node saved",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [reply("before", "codex-pre")],
          turns: [{ dispatching: true, turnId: "turn_1" }],
        });

        expect(yield* read(session, node)).toEqual([undefined]);
      }),
  );

  it.effect(
    "names no turn when two unknown keys follow the last known one",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [
            reply("one", "codex-a"),
            reply("two", "codex-b"),
            reply("three", "codex-c"),
          ],
          turns: dispatched,
        });

        expect(yield* read(session, node)).toEqual([
          "turn_1",
          undefined,
          undefined,
        ]);
      }),
  );

  it.effect(
    "names no turn on an earlier turn's items when that turn ended without its key",
    () =>
      Effect.gen(function* () {
        // A person interrupted turn_2 while it dispatched, after Codex wrote its items.
        const node = services("codex-cli", {
          items: [reply("one", "codex-a"), reply("two", "codex-b")],
          turns: [
            { nativeTurnId: "codex-a", turnId: "turn_1" },
            { turnId: "turn_2" },
            { dispatching: true, turnId: "turn_3" },
          ],
        });

        expect(yield* read(session, node)).toEqual(["turn_1", undefined]);
      }),
  );

  it.effect(
    "names no turn when the turn before the dispatching one wrote no item",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [reply("one", "codex-a"), reply("two", "codex-b")],
          turns: [
            { nativeTurnId: "codex-a", turnId: "turn_1" },
            { nativeTurnId: "codex-c", turnId: "turn_2" },
            { dispatching: true, turnId: "turn_3" },
          ],
        });

        expect(yield* read(session, node)).toEqual(["turn_1", undefined]);
      }),
  );

  it.effect(
    "still names the dispatching turn with a turn queued after it",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [reply("one", "codex-a"), reply("two", "codex-b")],
          turns: [...dispatched, { turnId: "turn_3" }],
        });

        expect(yield* read(session, node)).toEqual(["turn_1", "turn_2"]);
      }),
  );

  it.effect(
    "names a turn the scheduler dispatched while the read took Codex's items",
    () =>
      Effect.gen(function* () {
        let turns: readonly SessionTurnKey[] = [
          { nativeTurnId: "codex-a", turnId: "turn_1" },
          { turnId: "turn_2" },
        ];
        const node = services("codex-cli", {
          items: [reply("one", "codex-a"), reply("two", "codex-b")],
          turns: [],
        });
        // The scheduler dispatches turn_2, and Codex writes its reply, while the read takes the items.
        const racing = {
          ...node,
          codex: {
            items: (...input: Parameters<typeof node.codex.items>) =>
              node.codex.items(...input).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    turns = dispatched;
                  }),
                ),
              ),
          },
          database: {
            ...node.database,
            readSessionTurnKeys: () => Effect.sync(() => turns),
          },
        };

        expect(yield* read(session, racing)).toEqual(["turn_1", "turn_2"]);
      }),
  );
});

/** A fork's first turn, and the same text pasted into a later message. */
const handedOff = forkHandoff(
  "session_source",
  [{ inputText: "ask one", responseText: "one" }],
  "ask two",
);

const handoffsOf = (node: ReturnType<typeof services>) =>
  readSessionHistory(node, { limit: 10, target: session }).pipe(
    Effect.map(({ messages }) =>
      messages.map(({ handoffFrom, text }) => [handoffFrom, text]),
    ),
  );

const userItem = (said: string, turnId: string): CodexThreadItem => ({
  item: { content: [{ text: said, type: "text" }], type: "userMessage" },
  turnId,
});

/** The Session's turns: its first message carries a handoff from `session_source`. */
const keys = (first: string, second: string): readonly SessionTurnKey[] => [
  { handoffFrom: "session_source", nativeTurnId: first, turnId: "turn_1" },
  { nativeTurnId: second, turnId: "turn_2" },
];

describe("the handoff a history message carried", () => {
  it.effect(
    "marks the Session's first message alone, from the source the Node recorded; a pasted handoff stays whole, for Claude",
    () =>
      Effect.gen(function* () {
        const node = services("claude-code", {
          entries: [
            { message: text(handedOff), type: "user", uuid: uuid("0") },
            { message: text(handedOff), type: "user", uuid: uuid("1") },
          ],
          turns: keys(uuid("0"), uuid("1")),
        });

        expect(yield* handoffsOf(node)).toEqual([
          ["session_source", "ask two"],
          [undefined, handedOff],
        ]);
      }),
  );

  it.effect(
    "marks the first item of the Session's first turn alone; a steer in that turn and a later message that paste a handoff stay whole, for Codex",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [
            userItem(handedOff, "codex-a"),
            userItem(handedOff, "codex-a"),
            userItem(handedOff, "codex-b"),
          ],
          turns: keys("codex-a", "codex-b"),
        });

        expect(yield* handoffsOf(node)).toEqual([
          ["session_source", "ask two"],
          [undefined, handedOff],
          [undefined, handedOff],
        ]);
      }),
  );
});

const managed = { kind: "maia-managed" as const, path: "/accounts/work" };
const executors = ["claude-code", "codex-cli"] as const;

describe("the account a Session's history is read from", () => {
  it.effect.each(executors)(
    "reads a %s Session on a Maia-managed account from that account's folder alone",
    (executor) =>
      Effect.gen(function* () {
        const node = services(executor, { account: managed, turns: [] });
        yield* read(session, node);
        expect(node.roots).toEqual([managed]);
      }),
  );

  it.effect.each(executors)(
    "reads a %s Session on the user's own account, and a native session, from the user's own folder",
    (executor) =>
      Effect.gen(function* () {
        const node = services(executor, { turns: [] });
        yield* read(session, node);
        yield* read({ executor, kind: "native", nativeId: "native_1" }, node);
        expect(node.roots).toEqual([
          { kind: "system-default" },
          { kind: "system-default" },
        ]);
      }),
  );

  it.effect.each(executors)(
    "refuses a %s Session on a gateway account and reads nothing",
    (executor) =>
      Effect.gen(function* () {
        const node = services(executor, {
          account: { kind: "gateway" },
          turns: [],
        });
        const refused = yield* Effect.flip(read(session, node));
        expect(refused).toMatchObject({
          code: "configuration_invalid",
          message:
            "History reads do not support a Session on a gateway account.",
        });
        expect(node.roots).toEqual([]);
      }),
  );

  it.effect(
    "refuses a Session of a harness other than Claude Code or Codex and reads nothing",
    () =>
      Effect.gen(function* () {
        const node = services("pi", { turns: [] });
        expect(yield* Effect.flip(read(session, node))).toMatchObject({
          code: "configuration_invalid",
          message:
            "History reads support Claude Code and Codex Sessions; this Session runs pi.",
        });
        expect(node.roots).toEqual([]);
      }),
  );
});

describe("find in a Session's history", () => {
  it.effect.each(executors)(
    "reads one %s snapshot, counts literal occurrences and returns exact jump indexes",
    (executor) =>
      Effect.gen(function* () {
        const words = [
          "Find A+B, then a+b.",
          ...Array.from({ length: 51 }, () => "aab"),
          "Last A+b",
        ];
        const node = services(executor, {
          account: managed,
          entries: words.map((content, position) => ({
            message: text(content),
            type: "user",
            uuid: uuid(String(position)),
          })),
          items: words.map((content, position) =>
            userItem(content, String(position)),
          ),
          turns: [],
        });
        const result = yield* searchSessionHistory(node, {
          limit: 2,
          offset: 1,
          query: "a+b",
          sessionId: session.sessionId,
        });
        expect(node.roots).toEqual([managed]);
        expect(result).toEqual({
          matches: [
            {
              after: ".",
              before: "Find A+B, then ",
              match: "a+b",
              messageIndex: 0,
              start: 15,
            },
            {
              after: "",
              before: "Last ",
              match: "A+b",
              messageIndex: 52,
              start: 5,
            },
          ],
          method: "session.history.search",
          offset: 1,
          sessionId: session.sessionId,
          total: 3,
        });
        const page = yield* readSessionHistory(node, {
          limit: 1,
          offset: 52,
          target: session,
        });
        expect(page.messages).toMatchObject([{ index: 52, text: "Last A+b" }]);
      }),
  );

  it.effect(
    "keeps native indexes across skipped entries and hides compaction summaries",
    () =>
      Effect.gen(function* () {
        const node = services("codex-cli", {
          items: [
            { item: { content: ["hit"], type: "reasoning" }, turnId: "first" },
            {
              item: { summary: "hit", type: "contextCompaction" },
              turnId: "first",
            },
            userItem("Last hit", "second"),
          ],
          turns: [],
        });
        const result = yield* searchSessionHistory(node, {
          limit: 1,
          query: "hit",
          sessionId: session.sessionId,
        });
        expect(result.total).toBe(1);
        expect(result.matches).toMatchObject([{ messageIndex: 2, start: 5 }]);
      }),
  );
});
