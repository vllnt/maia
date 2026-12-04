import { it } from "@effect/vitest";
import type { SessionHistoryReadParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { CodexThreadItem } from "../sources/index.js";
import type { SessionTurnKey } from "../storage/index.js";

import { readSessionHistory } from "./history-read.js";

const text = (content: string) => ({ content, role: "user" });

/** A Node whose Session `session_1` runs on `executor` with these turns, and the native history it reads. */
const services = (
  executor: "claude-code" | "codex-cli",
  history: {
    readonly entries?: readonly {
      readonly message: unknown;
      readonly type: "assistant" | "user";
      readonly uuid: string;
    }[];
    readonly items?: readonly CodexThreadItem[];
    readonly turns: readonly SessionTurnKey[];
  },
) => ({
  claude: {
    messages: () =>
      Effect.succeed(
        (history.entries ?? []).map((entry) => ({
          ...entry,
          ["parent_agent_id"]: JSON.parse("null"),
          ["parent_tool_use_id"]: JSON.parse("null"),
          ["session_id"]: "native_1",
        })),
      ),
  },
  codex: { items: () => Effect.succeed(history.items ?? []) },
  database: {
    readSessionNativeIdentity: () =>
      Effect.succeed({ executor, nativeId: "native_1", systemDefault: true }),
    readSessionTurnKeys: () => Effect.succeed(history.turns),
  },
});

const read = (
  target: SessionHistoryReadParameters["target"],
  node: ReturnType<typeof services>,
) =>
  readSessionHistory(node, { limit: 10, target }).pipe(
    Effect.map(({ messages }) => messages.map(({ turnId }) => turnId)),
  );

const session = { kind: "session" as const, sessionId: "session_1" };

describe("the Maia turn of a history message", () => {
  it.effect(
    "names a Claude person message by the UUID the Node kept for its turn, and leaves a steer and a reply unnamed",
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
          undefined,
          undefined,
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
