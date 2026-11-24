import type { SessionHistoryMessage } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { initialOf, parseBody, speakerOf, turnsOf } from "./messages";

const message = (
  index: number,
  role: SessionHistoryMessage["role"],
  { text = "text", toolName }: { text?: string; toolName?: string } = {},
): SessionHistoryMessage => ({
  index,
  role,
  text,
  ...(toolName === undefined ? {} : { toolName }),
  truncated: false,
});

describe("parseBody", () => {
  it("keeps plain text as one plain segment", () => {
    expect(parseBody("Run the tests.")).toEqual([
      { kind: "text", segments: [{ code: false, text: "Run the tests." }] },
    ]);
  });

  it("splits inline code into its own segments, in order", () => {
    expect(parseBody("Run `pnpm test` then `pnpm lint`.")).toEqual([
      {
        kind: "text",
        segments: [
          { code: false, text: "Run " },
          { code: true, text: "pnpm test" },
          { code: false, text: " then " },
          { code: true, text: "pnpm lint" },
          { code: false, text: "." },
        ],
      },
    ]);
  });

  it("makes a fenced block a block of its own, between the text around it", () => {
    expect(parseBody("Before\n```ts\nconst a = 1;\n```\nAfter")).toEqual([
      { kind: "text", segments: [{ code: false, text: "Before\n" }] },
      { kind: "code", text: "const a = 1;" },
      { kind: "text", segments: [{ code: false, text: "\nAfter" }] },
    ]);
  });

  it("does not turn a lone backtick into code", () => {
    expect(parseBody("a ` b")).toEqual([
      { kind: "text", segments: [{ code: false, text: "a ` b" }] },
    ]);
  });

  it("gives an empty body no blocks", () => {
    expect(parseBody("")).toEqual([]);
    expect(parseBody("  \n")).toEqual([]);
  });
});

describe("turnsOf", () => {
  it("opens a turn at each message of the person", () => {
    const turns = turnsOf([
      message(0, "user"),
      message(1, "assistant"),
      message(2, "tool", { text: "ok", toolName: "Bash" }),
      message(3, "user"),
      message(4, "assistant"),
    ]);
    expect(turns.map(({ id }) => id)).toEqual(["turn-0", "turn-3"]);
    expect(turns.map(({ messages }) => messages.length)).toEqual([3, 2]);
  });

  it("keeps messages that come before the first user message in a turn of their own", () => {
    const turns = turnsOf([message(0, "assistant"), message(1, "user")]);
    expect(turns.map(({ id }) => id)).toEqual(["turn-0", "turn-1"]);
  });

  it("is empty for no messages", () => {
    expect(turnsOf([])).toEqual([]);
  });
});

describe("speakerOf", () => {
  it("names the person, the assistant through its executor, and a tool by its name", () => {
    expect(speakerOf(message(0, "user"), "codex")).toEqual({ name: "You" });
    expect(speakerOf(message(1, "assistant"), "codex")).toEqual({
      name: "Assistant",
      via: "codex",
    });
    expect(speakerOf(message(2, "assistant"))).toEqual({ name: "Assistant" });
    expect(
      speakerOf(message(3, "tool", { text: "x", toolName: "Bash" })),
    ).toEqual({
      name: "Bash",
    });
    expect(speakerOf(message(4, "tool"))).toEqual({ name: "tool" });
  });

  it("takes the avatar letter from the name", () => {
    expect(initialOf({ name: "assistant" })).toBe("A");
  });
});
