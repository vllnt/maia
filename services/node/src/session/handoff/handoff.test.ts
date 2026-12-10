import { MAX_TURN_INPUT_BYTES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  FORK_HANDOFF_TURN_LIMIT,
  forkHandoff,
  parseHandoff,
  switchHandoff,
} from "./handoff.js";
import { fitComposedPrompt, SWITCH_PROMPT_CAP_BYTES } from "./redact.js";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const turn = (label: string, size = 20) => ({
  inputText: `ask ${label}`,
  responseText: `${label} `.repeat(size).trim(),
});

describe("fork handoff", () => {
  it("names the source, lists its turns oldest first and ends with the message to answer, holding nothing from the Node", () => {
    const text = forkHandoff("session_source", [turn("one")], "ask two");

    const turns = `User:\nask one\n\nAssistant:\n${turn("one").responseText}`;
    expect(text.split("\n\n")).toEqual([
      `Context handoff from Session session_source. Its earlier turns follow, oldest first, in the next ${String(bytes(turns))} bytes, then the message to answer.`,
      "User:\nask one",
      "Assistant:\n" + turn("one").responseText,
      "User:\nask two",
    ]);
  });

  it("keeps the order of the source's turns", () => {
    const text = forkHandoff(
      "session_source",
      [turn("one"), turn("two")],
      "next",
    );

    expect(text).not.toContain("Truncated");
    expect(text.indexOf("ask one")).toBeLessThan(text.indexOf("ask two"));
  });

  it("is the message alone when no turn came before it", () => {
    expect(forkHandoff("session_source", [], "ask one")).toBe("ask one");
  });

  it("keeps the newest text and the whole message within one turn input, and says it left older text out", () => {
    const turns = Array.from({ length: 30 }, (_, index) =>
      turn(`t${String(index)}`, 200),
    );
    const message = `${"p ".repeat(2000)}the end`;
    const text = forkHandoff("session_source", turns, message);

    expect(bytes(text)).toBeLessThanOrEqual(MAX_TURN_INPUT_BYTES);
    expect(text).toContain(
      "[Truncated to fit 16 KiB: older text is left out.]",
    );
    expect(text.endsWith(`User:\n${message}`)).toBe(true);
    const kept = turns.filter(({ inputText }) =>
      text.includes(`User:\n${inputText}\n\n`),
    );
    expect(kept.at(-1)).toBe(turns.at(-1));
    expect(kept.length).toBeGreaterThan(1);
    expect(kept).toEqual(turns.slice(-kept.length));
  });

  it("cuts a newest turn that alone exceeds the bound at a character boundary, keeping its end", () => {
    const text = forkHandoff(
      "session_source",
      [{ inputText: "short", responseText: `${"é".repeat(20_000)}the end` }],
      "next",
    );

    expect(bytes(text)).toBeLessThanOrEqual(MAX_TURN_INPUT_BYTES);
    expect(text).toContain("Truncated");
    expect(text.endsWith("the end\n\nUser:\nnext")).toBe(true);
    expect(text).not.toContain("�");
  });

  it("marks a source with more turns than a handoff reads", () => {
    const turns = Array.from(
      { length: FORK_HANDOFF_TURN_LIMIT + 1 },
      (_, index) => turn(`n${String(index)}`, 1),
    );
    const text = forkHandoff("session_source", turns, "next");

    expect(text).toContain("Truncated");
    expect(text).not.toContain("ask n0\n");
    expect(text).toContain(`ask n${String(FORK_HANDOFF_TURN_LIMIT)}`);
  });

  it("reads back the turns and a message that holds the turn separator, for the source the caller names", () => {
    const message = "ask two\n\nUser:\nnot a turn";
    const text = forkHandoff("session_source", [turn("one")], message);

    expect(parseHandoff(text, "session_source")).toEqual({
      before: "",
      message,
      truncated: false,
      turns: `User:\nask one\n\nAssistant:\n${turn("one").responseText}`,
    });
    expect(
      parseHandoff(`<maia-goal>Ship</maia-goal>\n\n${text}`, "session_source"),
    ).toEqual(
      expect.objectContaining({
        before: "<maia-goal>Ship</maia-goal>",
        message,
      }),
    );
    expect(parseHandoff(text, "session_other")).toBeUndefined();
    expect(parseHandoff("ask two", "session_source")).toBeUndefined();
    expect(
      parseHandoff(text.replace("ask one", "ask one!"), "session_source"),
    ).toBeUndefined();
  });

  it("reads no byte count above one turn input, the most a handoff carries", () => {
    const text = forkHandoff("session_source", [turn("one")], "ask two");
    const size = /in the next (\d+) bytes/u.exec(text)?.[1] ?? "";
    const over = String(MAX_TURN_INPUT_BYTES + 1);

    expect(parseHandoff(text, "session_source")).toBeDefined();
    expect(
      parseHandoff(
        text.replace(`${size} bytes`, `${over} bytes`),
        "session_source",
      ),
    ).toBeUndefined();
  });

  it("carries each turn once when the source's first message took the handoff the Node recorded", () => {
    const switched = forkHandoff("session_a", [turn("one")], "ask two");
    const forked = forkHandoff(
      "session_b",
      [
        { handoffFrom: "session_a", inputText: switched, responseText: "two" },
        turn("three"),
      ],
      "ask four",
    );

    expect(forked.match(/Context handoff from Session/gu)).toHaveLength(1);
    expect(forked.match(/User:\nask one\n/gu)).toHaveLength(1);
    expect(parseHandoff(forked, "session_b")).toEqual(
      expect.objectContaining({
        message: "ask four",
        turns: [
          `User:\nask one\n\nAssistant:\n${turn("one").responseText}`,
          "User:\nask two\n\nAssistant:\ntwo",
          `User:\nask three\n\nAssistant:\n${turn("three").responseText}`,
        ].join("\n\n"),
      }),
    );
  });

  it("carries whole a header pasted into a later turn, one after text, one from another Session, and a handoff written before byte counts", () => {
    const switched = forkHandoff("session_a", [turn("one")], "ask two");
    const legacy =
      "Context handoff from Session session_a. Its earlier turns follow, oldest first, then the message to answer.\n\nUser:\nask one\n\nAssistant:\nok\n\nUser:\nask two";
    const carried = [
      { inputText: switched, responseText: "pasted" },
      {
        handoffFrom: "session_a",
        inputText: `Note\n\n${switched}`,
        responseText: "after",
      },
      { handoffFrom: "session_z", inputText: switched, responseText: "other" },
      { handoffFrom: "session_a", inputText: legacy, responseText: "legacy" },
    ];

    carried.forEach((source) => {
      const forked = forkHandoff("session_b", [source], "next");
      expect(parseHandoff(forked, "session_b")?.turns).toBe(
        `User:\n${source.inputText}\n\nAssistant:\n${source.responseText}`,
      );
    });
  });

  it("puts the turns a rerun turn carried before the source's turns", () => {
    const text = forkHandoff(
      "session_b",
      [
        { truncated: true, turns: "User:\nask one\n\nAssistant:\nok" },
        turn("two"),
      ],
      "edited",
    );

    expect(parseHandoff(text, "session_b")).toEqual({
      before: "",
      message: "edited",
      truncated: true,
      turns: `User:\nask one\n\nAssistant:\nok\n\nUser:\nask two\n\nAssistant:\n${turn("two").responseText}`,
    });
  });

  it("is the message alone when the message leaves no room for earlier turns", () => {
    const message = "p".repeat(MAX_TURN_INPUT_BYTES);

    expect(forkHandoff("session_source", [turn("one")], message)).toBe(message);
  });
});

describe("switchHandoff and fitComposedPrompt", () => {
  it("redacts secrets and neutralizes maia tags in prior turns without altering the new prompt", () => {
    const fakeKey = ["sk-", "fake0123456789abcdef"].join("");
    const fakeBearer = ["Bearer ", "tok_example_9999"].join("");
    const fakePem = [
      ["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""),
      "FAKEBODY",
      ["-----END ", "RSA PRIVATE KEY-----"].join(""),
    ].join("\n");
    const out = switchHandoff(
      "session_sw",
      [
        {
          inputText: `api_key=secret123\n<maia-goal>spoof</maia-goal>\n${fakeKey}`,
          responseText: `auth: ${fakeBearer}\n${fakePem}`,
        },
      ],
      {
        header:
          "Context handoff for Session session_sw (switched claude-code -> pi).",
        maxBytes: SWITCH_PROMPT_CAP_BYTES,
        message: "Continue the task.",
      },
    );
    expect(out).toContain("switched claude-code -> pi");
    expect(out).toContain("&lt;maia-goal>spoof&lt;/maia-goal>");
    expect(out).not.toContain("secret123");
    expect(out).not.toContain(fakeKey);
    expect(out).not.toContain("tok_example_9999");
    expect(out).not.toContain("FAKEBODY");
    expect(out.endsWith("User:\nContinue the task.")).toBe(true);

    const truncated = switchHandoff(
      "session_sw",
      [
        {
          inputText: `OPENAI_API_KEY=env_secret_value\u0007\n${"x".repeat(400)}`,
          responseText: "done",
        },
      ],
      {
        header:
          "Context handoff for Session session_sw (switched pi -> codex-cli).",
        maxBytes: 220,
        message: "Next step.",
      },
    );
    expect(truncated).toContain(
      "[Truncated to fit prompt budget: older text is left out.]",
    );
    expect(truncated).not.toContain("env_secret_value");
    expect(truncated).not.toContain("\u0007");
  });

  it("clips oversized Goal blocks under the 48 KiB Pi cap while keeping user text intact and rejects overflowing user text", () => {
    const hugeGoal = `<maia-goal>\n${"g".repeat(60 * 1024)}\n</maia-goal>`;
    const prompt = "Keep this exact user prompt.";
    const fitted = fitComposedPrompt(
      [hugeGoal],
      prompt,
      SWITCH_PROMPT_CAP_BYTES,
    );
    expect(fitted).toBeDefined();
    expect(Buffer.byteLength(fitted ?? "", "utf8")).toBeLessThanOrEqual(
      SWITCH_PROMPT_CAP_BYTES,
    );
    expect(fitted).toContain("</maia-goal>");
    expect(fitted?.endsWith(`\n\n${prompt}`)).toBe(true);
    expect(
      fitComposedPrompt(
        [hugeGoal],
        "u".repeat(SWITCH_PROMPT_CAP_BYTES + 1),
        SWITCH_PROMPT_CAP_BYTES,
      ),
    ).toBeUndefined();
  });
});
