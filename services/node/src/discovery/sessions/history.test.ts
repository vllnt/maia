import { MAX_HISTORY_MESSAGE_IMAGES } from "@maiaos/protocol";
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

  it("counts the images a person's message carried, for Claude and Codex", () => {
    const image = {
      source: {
        data: "iVBORw0KGgo=",
        ["media_type"]: "image/png",
        type: "base64",
      },
      type: "image",
    };
    expect(
      claudeHistoryMessage(0, {
        message: {
          content: [{ text: "Look", type: "text" }, image, image],
          role: "user",
        },
        type: "user",
      }),
    ).toEqual({
      images: 2,
      index: 0,
      role: "user",
      text: "Look",
      truncated: false,
    });
    expect(
      codexHistoryMessage(1, {
        content: [
          { text: "Look", type: "text" },
          { type: "image", url: "data:image/png;base64,iVBORw0KGgo=" },
          { path: "shot.png", type: "localImage" },
        ],
        type: "userMessage",
      }),
    ).toEqual({
      images: 2,
      index: 1,
      role: "user",
      text: "Look",
      truncated: false,
    });
    expect(
      codexHistoryMessage(2, {
        content: [{ text: "Plain", type: "text" }],
        type: "userMessage",
      }),
    ).toEqual({ index: 2, role: "user", text: "Plain", truncated: false });
  });

  it("counts images up to the bound the history schema sets", () => {
    const image = { type: "image", url: "data:image/png;base64,iVBORw0KGgo=" };
    const images = Array.from(
      { length: MAX_HISTORY_MESSAGE_IMAGES + 1 },
      () => image,
    );
    expect(
      codexHistoryMessage(0, {
        content: [{ text: "Look", type: "text" }, ...images],
        type: "userMessage",
      }),
    ).toStrictEqual({
      images: MAX_HISTORY_MESSAGE_IMAGES,
      index: 0,
      role: "user",
      text: "Look",
      truncated: false,
    });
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
