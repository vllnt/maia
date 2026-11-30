import { describe, expect, it } from "vitest";

import { contentText, readPiRecord } from "./records.js";

describe("a Pi RPC record", () => {
  it("is read when the adapter acts on its type", () => {
    expect(
      readPiRecord({
        command: "prompt",
        id: "maia-1",
        success: true,
        type: "response",
      }),
    ).toEqual({
      command: "prompt",
      id: "maia-1",
      success: true,
      type: "response",
    });
    expect(readPiRecord({ type: "agent_settled" })).toEqual({
      type: "agent_settled",
    });
  });

  it("is ignored when the adapter does not act on its type", () => {
    expect(readPiRecord({ type: "message_update" })).toBeUndefined();
    expect(readPiRecord("text")).toBeUndefined();
    expect(readPiRecord(7)).toBeUndefined();
  });

  it("is invalid when a type the adapter reads has a shape it cannot read", () => {
    expect(readPiRecord({ success: "yes", type: "response" })).toBe("invalid");
    expect(
      readPiRecord({ toolName: "read", type: "tool_execution_start" }),
    ).toBe("invalid");
    expect(
      readPiRecord({ method: "input", type: "extension_ui_request" }),
    ).toBe("invalid");
  });
});

describe("a message's text", () => {
  it("joins the text parts and leaves the rest out", () => {
    expect(
      contentText([
        { text: "one ", type: "text" },
        { text: "thinking", type: "thinking" },
        { type: "image" },
        { text: "two", type: "text" },
      ]),
    ).toBe("one two");
    expect(contentText("plain")).toBe("plain");
  });
});
