import { describe, expect, it } from "vitest";

import { claudeHistoryMessage, codexHistoryMessage } from "./history.js";

describe("native history mapping", () => {
  it("keeps Claude text, summarizes tool calls and leaves tool results out", () => {
    expect(
      claudeHistoryMessage(0, {
        message: { content: "Fix it", role: "user" },
        type: "user",
      }),
    ).toEqual({ index: 0, role: "user", text: "Fix it", truncated: false });
    expect(
      claudeHistoryMessage(1, {
        message: {
          content: [
            {
              input: { command: "pnpm test" },
              name: "Bash",
              type: "tool_use",
            },
            {
              input: Object.fromEntries([["file_path", "/a.ts"]]),
              name: "Read",
              type: "tool_use",
            },
          ],
        },
        type: "assistant",
      }),
    ).toEqual({
      index: 1,
      role: "tool",
      text: "Bash pnpm test\nRead /a.ts",
      toolName: "Bash",
      truncated: false,
    });
    expect(
      claudeHistoryMessage(2, {
        message: { content: [{ content: "secret", type: "tool_result" }] },
        type: "user",
      }),
    ).toBeUndefined();
    expect(
      claudeHistoryMessage(3, { message: {}, type: "system" }),
    ).toBeUndefined();
  });

  it("bounds long text and marks it", () => {
    const long = claudeHistoryMessage(0, {
      message: { content: "x".repeat(5000) },
      type: "user",
    });
    expect(long?.text).toHaveLength(4000);
    expect(long?.truncated).toBe(true);
  });

  it("maps Codex items and leaves reasoning out", () => {
    expect(
      codexHistoryMessage(0, {
        content: [{ text: "Hello", type: "text" }],
        type: "userMessage",
      }),
    ).toMatchObject({ role: "user", text: "Hello" });
    expect(
      codexHistoryMessage(1, { command: "ls", type: "commandExecution" }),
    ).toMatchObject({ role: "tool", text: "ls", toolName: "command" });
    expect(
      codexHistoryMessage(2, {
        server: "linear",
        tool: "search",
        type: "mcpToolCall",
      }),
    ).toMatchObject({ toolName: "linear.search" });
    expect(
      codexHistoryMessage(3, { changes: [{}, {}], type: "fileChange" }),
    ).toMatchObject({ text: "2 file(s)", toolName: "file_change" });
    expect(
      codexHistoryMessage(4, { content: ["think"], type: "reasoning" }),
    ).toBeUndefined();
    expect(codexHistoryMessage(5, "not an item")).toBeUndefined();
  });
});
