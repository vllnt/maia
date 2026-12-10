import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import {
  openTurnContext,
  sendWithTurnContext,
  type TurnContextSource,
} from "./turn-context.js";

/** A source whose current revision a test moves. Its block stays due until the conversation has received that revision. */
const sourceAt = (
  name: string,
  current: { revision: string },
  launched?: string,
): TurnContextSource => ({
  ...(launched === undefined ? {} : { launched }),
  name,
  read: (delivered) =>
    Effect.succeed(
      delivered === current.revision
        ? undefined
        : {
            block: `[${name} ${current.revision}]`,
            revision: current.revision,
          },
    ),
});

/** The messages `send` took, and a send that takes them. */
const recorder = () => {
  const messages: string[] = [];
  return {
    messages,
    send: (message: string) =>
      Effect.sync(() => {
        messages.push(message);
      }),
  };
};

describe("sendWithTurnContext", () => {
  it.effect(
    "leads the turn with each due block in the sources' order, then sends each only again after it changes",
    () =>
      Effect.gen(function* () {
        const first = { revision: "1" };
        const second = { revision: "1" };
        const sources = [sourceAt("first", first), sourceAt("second", second)];
        const delivered = openTurnContext(sources);
        const sent = recorder();
        const turn = (text: string) =>
          sendWithTurnContext({ delivered, send: sent.send, sources, text });
        yield* turn("one");
        yield* turn("two");
        second.revision = "2";
        yield* turn("three");
        expect(sent.messages).toEqual([
          "[first 1]\n\n[second 1]\n\none",
          "two",
          "[second 2]\n\nthree",
        ]);
      }),
  );

  it.effect("sends the text unchanged when no source has a block", () =>
    Effect.gen(function* () {
      const sent = recorder();
      yield* sendWithTurnContext({
        delivered: openTurnContext(),
        send: sent.send,
        sources: [],
        text: "plain",
      });
      expect(sent.messages).toEqual(["plain"]);
    }),
  );

  it.effect("counts a revision as received only once the send succeeds", () =>
    Effect.gen(function* () {
      const current = { revision: "1" };
      const sources = [sourceAt("only", current)];
      const delivered = openTurnContext(sources);
      const refused = yield* Effect.flip(
        sendWithTurnContext({
          delivered,
          send: () => Effect.fail("refused" as const),
          sources,
          text: "one",
        }),
      );
      expect(refused).toBe("refused");
      expect(delivered.has("only")).toBe(false);
      const sent = recorder();
      yield* sendWithTurnContext({
        delivered,
        send: sent.send,
        sources,
        text: "again",
      });
      expect(sent.messages).toEqual(["[only 1]\n\nagain"]);
    }),
  );

  it.effect("sends nothing when a source cannot be read", () =>
    Effect.gen(function* () {
      const sent = recorder();
      const unreadable: TurnContextSource = {
        name: "broken",
        read: () =>
          Effect.fail(makeNodeRuntimeError("storage_failed", "unreadable")),
      };
      const failure = yield* Effect.flip(
        sendWithTurnContext({
          delivered: openTurnContext(),
          send: sent.send,
          sources: [unreadable],
          text: "one",
        }),
      );
      expect(failure).toMatchObject({ code: "storage_failed" });
      expect(sent.messages).toEqual([]);
    }),
  );

  it.effect(
    "enforces maxPromptBytes by clipping context blocks and failing closed with frame_too_large when user text overflows",
    () =>
      Effect.gen(function* () {
        const sent = recorder();
        const hugeGoal: TurnContextSource = {
          name: "goal",
          read: () =>
            Effect.succeed({
              block: `<maia-goal>\n${"x".repeat(52 * 1024)}\n</maia-goal>`,
              revision: "1",
            }),
        };
        const cap = 48 * 1024;
        yield* sendWithTurnContext({
          delivered: openTurnContext(),
          maxPromptBytes: cap,
          send: sent.send,
          sources: [hugeGoal],
          text: "User question intact.",
        });
        expect(sent.messages).toHaveLength(1);
        expect(
          Buffer.byteLength(sent.messages[0] ?? "", "utf8"),
        ).toBeLessThanOrEqual(cap);
        expect(sent.messages[0]?.endsWith("\n\nUser question intact.")).toBe(
          true,
        );
        const overflow = yield* Effect.flip(
          sendWithTurnContext({
            delivered: openTurnContext(),
            maxPromptBytes: cap,
            send: sent.send,
            sources: [hugeGoal],
            text: "z".repeat(cap + 1),
          }),
        );
        expect(overflow).toMatchObject({ code: "frame_too_large" });
      }),
  );

  it.effect(
    "does not mark clipped or dropped context blocks delivered so they stay due on the next turn",
    () =>
      Effect.gen(function* () {
        const sent = recorder();
        const delivered = openTurnContext();
        const bigInstructions: TurnContextSource = {
          name: "project-instructions",
          read: (seen) =>
            Effect.succeed(
              seen === "1"
                ? undefined
                : {
                    block: `<maia-instructions>${"p".repeat(120)}</maia-instructions>`,
                    revision: "1",
                  },
            ),
        };
        const smallGoal: TurnContextSource = {
          name: "goal",
          read: (seen) =>
            Effect.succeed(
              seen === "1"
                ? undefined
                : { block: "<maia-goal>Ship fix</maia-goal>", revision: "1" },
            ),
        };
        yield* sendWithTurnContext({
          delivered,
          maxPromptBytes: 90,
          send: sent.send,
          sources: [bigInstructions, smallGoal],
          text: "First prompt.",
        });
        expect(delivered.get("goal")).toBe("1");
        expect(delivered.get("project-instructions")).toBeUndefined();
      }),
  );
});

describe("openTurnContext", () => {
  it.effect(
    "starts a conversation with the revision its launch carries, so its first turn repeats nothing",
    () =>
      Effect.gen(function* () {
        const current = { revision: "4" };
        const sources = [sourceAt("launched", current, "4")];
        const delivered = openTurnContext(sources);
        expect(delivered.get("launched")).toBe("4");
        const sent = recorder();
        const turn = (text: string) =>
          sendWithTurnContext({ delivered, send: sent.send, sources, text });
        yield* turn("one");
        current.revision = "5";
        yield* turn("two");
        expect(sent.messages).toEqual(["one", "[launched 5]\n\ntwo"]);
      }),
  );

  it.effect(
    "starts each activation with nothing received beyond its own launch",
    () =>
      Effect.gen(function* () {
        const current = { revision: "1" };
        const sources = [sourceAt("launched", current)];
        const sent = recorder();
        yield* Effect.forEach(["live one", "live two"], (text) =>
          sendWithTurnContext({
            delivered: openTurnContext(sources),
            send: sent.send,
            sources,
            text,
          }),
        );
        expect(sent.messages).toEqual([
          "[launched 1]\n\nlive one",
          "[launched 1]\n\nlive two",
        ]);
      }),
  );
});
