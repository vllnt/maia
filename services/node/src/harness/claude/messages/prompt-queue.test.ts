import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { ConversationAttachment } from "../../conversation/index.js";
import { ClaudeTurns } from "../turns/index.js";

import { claudeTurnMessageId, PromptQueue } from "./prompt-queue.js";

const bytes = new Uint8Array(Buffer.from("89504e47", "hex"));
const jpegBytes = new Uint8Array(Buffer.from("ffd8ff", "hex"));
const files: readonly ConversationAttachment[] = [
  { content: bytes, mediaType: "image/png", name: "a.png" },
  { content: jpegBytes, mediaType: "image/jpeg", name: "b.jpg" },
];

const messageOf = async (
  prompts: AsyncIterable<{ readonly message: unknown }>,
) => {
  const result = await prompts[Symbol.asyncIterator]().next();
  return result.done === true ? undefined : result.value.message;
};

describe("Claude streaming prompt", () => {
  it("sends a turn without files as plain text", async () => {
    const queue = new PromptQueue();
    queue.push("hello");
    expect(await messageOf(queue)).toEqual({ content: "hello", role: "user" });
  });

  it("sends the text first, then each file as a base64 image block in order", async () => {
    const queue = new PromptQueue();
    queue.push("look", files);
    expect(await messageOf(queue)).toEqual({
      content: [
        { text: "look", type: "text" },
        {
          source: {
            data: Buffer.from(bytes).toString("base64"),
            ["media_type"]: "image/png",
            type: "base64",
          },
          type: "image",
        },
        {
          source: {
            data: Buffer.from(jpegBytes).toString("base64"),
            ["media_type"]: "image/jpeg",
            type: "base64",
          },
          type: "image",
        },
      ],
      role: "user",
    });
  });

  it("sends a page or a drawing as a text block that names the file and its digest", async () => {
    const queue = new PromptQueue();
    const page = new TextEncoder().encode("<p>chart</p>");
    queue.push("see", [
      { content: page, mediaType: "text/html", name: "chart.html" },
    ]);
    expect(await messageOf(queue)).toEqual({
      content: [
        { text: "see", type: "text" },
        {
          text: `Attached file "chart.html" (text/html, sha256 ${createHash("sha256").update(page).digest("hex")}):\n<p>chart</p>`,
          type: "text",
        },
      ],
      role: "user",
    });
  });

  it("names a turn's message by a UUID its Maia turn ID derives, and a steer by none", async () => {
    const turns = new ClaudeTurns();
    turns.start({ requestId: "claude.turn.1", text: "go", turnId: "turn_1" });
    turns.steer("claude.turn.1", "also this");
    const stream = turns.prompts[Symbol.asyncIterator]();
    const first = await stream.next();
    const steer = await stream.next();

    expect(first.done === true ? undefined : first.value.uuid).toBe(
      claudeTurnMessageId("turn_1"),
    );
    expect(steer.done === true ? "done" : steer.value.uuid).toBeUndefined();
    expect(claudeTurnMessageId("turn_1")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(claudeTurnMessageId("turn_2")).not.toBe(
      claudeTurnMessageId("turn_1"),
    );
  });

  it("sends a turn that continues after a Node stop as a new message, never under a UUID the thread already holds", async () => {
    const before = new ClaudeTurns();
    before.start({ requestId: "claude.turn.1", text: "go", turnId: "turn_1" });
    const first = await before.prompts[Symbol.asyncIterator]().next();
    const held = first.done === true ? undefined : first.value.uuid;

    const after = new ClaudeTurns();
    after.start({
      requestId: "claude.turn.1",
      resumed: "node_restart",
      text: "Maia Node restarted, turn resumed",
      turnId: "turn_1",
    });
    const note = await after.prompts[Symbol.asyncIterator]().next();

    expect(held).toBe(claudeTurnMessageId("turn_1"));
    expect(note.done === true ? undefined : note.value.message.content).toBe(
      "Maia Node restarted, turn resumed",
    );
    expect(note.done === true ? "done" : note.value.uuid).not.toBe(held);
    expect(note.done === true ? "done" : note.value.uuid).toBeUndefined();
  });

  it("carries the files a turn starts with into the stream the query reads", async () => {
    const turns = new ClaudeTurns();
    turns.start({
      attachments: files,
      requestId: "claude.turn.1",
      text: "look",
      turnId: "turn_1",
    });
    const message = await messageOf(turns.prompts);
    const content = (message as { readonly content: unknown }).content;
    expect(
      Array.isArray(content)
        ? content.map((block: { readonly type: string }) => block.type)
        : content,
    ).toEqual(["text", "image", "image"]);
  });
});
