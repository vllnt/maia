import { MAX_TURN_INPUT_BYTES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { FORK_HANDOFF_TURN_LIMIT, forkHandoff } from "./handoff.js";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const turn = (label: string, size = 20) => ({
  inputText: `ask ${label}`,
  responseText: `${label} `.repeat(size).trim(),
});

describe("fork handoff", () => {
  it("names the source, lists its turns oldest first and ends with the message to answer, holding nothing from the Node", () => {
    const text = forkHandoff("session_source", [turn("one")], "ask two");

    expect(text.split("\n\n")).toEqual([
      "Context handoff from Session session_source. Its earlier turns follow, oldest first, then the message to answer.",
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

  it("is the message alone when the message leaves no room for earlier turns", () => {
    const message = "p".repeat(MAX_TURN_INPUT_BYTES);

    expect(forkHandoff("session_source", [turn("one")], message)).toBe(message);
  });
});
