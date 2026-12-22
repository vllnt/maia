import { createHash } from "node:crypto";

import { MAX_HISTORY_MESSAGE_IMAGES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { attachmentText } from "../../../attachment-text/index.js";
import { forkHandoff } from "../../../session/handoff/index.js";

import { claudeHistoryMessage, codexHistoryMessage } from "./history.js";

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** A Claude user entry holding `content`. */
const user = (content: string) =>
  claudeHistoryMessage(0, { message: { content, role: "user" }, type: "user" });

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

  it("lifts the pages and drawings Maia sent out of the text into files, for Claude and Codex", () => {
    const page = new TextEncoder().encode("<p>chart</p>");
    const drawing = new TextEncoder().encode("<svg></svg>");
    const blocks = [
      { text: "See these", type: "text" },
      {
        text: attachmentText({
          content: page,
          mediaType: "text/html",
          name: 'q"1.html',
        }),
        type: "text",
      },
      {
        text: attachmentText({
          content: drawing,
          mediaType: "image/svg+xml",
          name: "c.svg",
        }),
        type: "text",
      },
    ];
    const expected = {
      files: [
        { mediaType: "text/html", name: 'q"1.html', sha256: digest(page) },
        { mediaType: "image/svg+xml", name: "c.svg", sha256: digest(drawing) },
      ],
      index: 0,
      role: "user",
      text: "See these",
      truncated: false,
    };
    expect(
      claudeHistoryMessage(0, {
        message: { content: blocks, role: "user" },
        type: "user",
      }),
    ).toEqual(expected);
    expect(
      codexHistoryMessage(0, { content: blocks, type: "userMessage" }),
    ).toEqual(expected);
  });

  it("keeps a header with a name that is not plain, or another type, as text", () => {
    const sha = "b".repeat(64);
    const text = [
      `Attached file "../x" (text/html, sha256 ${sha}):\n<p>`,
      `Attached file "a\\q" (text/html, sha256 ${sha}):\n<p>`,
      `Attached file "a.pdf" (application/pdf, sha256 ${sha}):\n%PDF`,
    ];
    text.forEach((value) => {
      expect(
        codexHistoryMessage(0, {
          content: [{ text: value, type: "text" }],
          type: "userMessage",
        }),
      ).toEqual({ index: 0, role: "user", text: value, truncated: false });
    });
  });

  it("shows a context handoff's message alone and names its source only on the message the Node marked, for Claude and Codex", () => {
    const turns = Array.from({ length: 40 }, (_, index) => ({
      inputText: `ask ${String(index)}`,
      responseText: "answer ".repeat(40),
    }));
    const sent = [
      '<maia-goal revision="1" version="1">\nShip\n</maia-goal>',
      forkHandoff("session_source", turns, "what next"),
    ].join("\n\n");
    const expected = {
      handoffFrom: "session_source",
      index: 0,
      role: "user",
      text: '<maia-goal revision="1" version="1">\nShip\n</maia-goal>\n\nwhat next',
      truncated: false,
    };

    const claude = (from?: string) =>
      claudeHistoryMessage(
        0,
        { message: { content: sent, role: "user" }, type: "user" },
        from === undefined ? {} : { handoffFrom: from },
      );
    const codex = (from?: string) =>
      codexHistoryMessage(
        0,
        { content: [{ text: sent, type: "text" }], type: "userMessage" },
        from,
      );

    expect(claude("session_source")).toEqual(expected);
    expect(codex("session_source")).toEqual(expected);
    [undefined, "session_other"].forEach((from) => {
      [claude(from), codex(from)].forEach((message) => {
        expect(message?.handoffFrom).toBeUndefined();
        expect(message?.text).toBe(sent.slice(0, 4000));
      });
    });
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

  it("names how a Codex call ended only when its item records it", () => {
    const outcome = (item: Readonly<Record<string, unknown>>) =>
      codexHistoryMessage(0, item)?.toolOutcome;
    const command = { command: "ls", type: "commandExecution" };
    expect(outcome({ ...command, exitCode: 0, status: "completed" })).toBe(
      "succeeded",
    );
    expect(outcome({ ...command, exitCode: 2, status: "completed" })).toBe(
      "failed",
    );
    expect(outcome({ ...command, status: "declined" })).toBe("failed");
    expect(outcome({ ...command, status: "inProgress" })).toBeUndefined();
    expect(outcome(command)).toBeUndefined();
    expect(
      outcome({
        server: "s",
        status: "failed",
        tool: "t",
        type: "mcpToolCall",
      }),
    ).toBe("failed");
    expect(
      codexHistoryMessage(0, {
        status: "completed",
        text: "Done.",
        type: "agentMessage",
      }),
    ).not.toHaveProperty("toolOutcome");
  });

  it("marks where Claude Code and Codex compacted, with Claude's summary", () => {
    expect(
      claudeHistoryMessage(0, {
        isCompactSummary: true,
        message: { content: "This session is being continued.", role: "user" },
        type: "user",
      }),
    ).toStrictEqual({
      index: 0,
      role: "compaction",
      text: "This session is being continued.",
      truncated: false,
    });
    expect(
      codexHistoryMessage(1, {
        completedAtMs: 2,
        id: "item_1",
        startedAtMs: 1,
        type: "contextCompaction",
      }),
    ).toStrictEqual({
      index: 1,
      role: "compaction",
      text: "",
      truncated: false,
    });
  });

  it("shows a Claude command record as its command line and what it printed", () => {
    expect(
      user(
        "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>",
      ),
    ).toMatchObject({ role: "user", text: "/compact" });
    expect(
      user(
        "<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>Reply with GOAL, then stop.</command-args>",
      ),
    ).toMatchObject({
      role: "user",
      text: "/goal Reply with GOAL, then stop.",
    });
    expect(
      user(
        "<command-message>release-notes</command-message>\n<command-name>/release-notes</command-name>",
      ),
    ).toMatchObject({ role: "user", text: "/release-notes" });
    expect(
      user("<local-command-stdout>Compacted </local-command-stdout>"),
    ).toStrictEqual({
      index: 0,
      role: "tool",
      text: "Compacted",
      toolName: "command",
      truncated: false,
    });
    expect(
      user("<local-command-stderr>Failed</local-command-stderr>"),
    ).toMatchObject({ role: "tool", text: "Failed", toolName: "command" });
    expect(
      user("<local-command-stdout></local-command-stdout>"),
    ).toBeUndefined();
    const quoted =
      "Why does <command-name>/compact</command-name> show up here?";
    expect(user(quoted)).toMatchObject({ role: "user", text: quoted });
  });

  it("adds the slash a command record's bare name leaves out", () => {
    expect(user("<command-name>compact</command-name>")).toMatchObject({
      role: "user",
      text: "/compact",
    });
  });

  it.each([
    "<command-name>/a</command-name><command-name>/b</command-name>",
    "<command-name>/x <command-args>y</command-args></command-name>",
    "<command-message>compact</command-message>",
    "<command-name></command-name>",
    "<local-command-stdout>a</local-command-stdout>\n<local-command-stdout>b</local-command-stdout>",
    "Before <local-command-stdout>a</local-command-stdout>",
  ])("keeps %j as written: it is not one plain command record", (text) => {
    expect(user(text)).toMatchObject({ role: "user", text });
  });

  it("keeps a long compaction summary in blocks, cut and marked", () => {
    expect(
      claudeHistoryMessage(0, {
        isCompactSummary: true,
        message: { content: [{ text: "s".repeat(5000), type: "text" }] },
        type: "user",
      }),
    ).toMatchObject({ role: "compaction", truncated: true });
  });
});
