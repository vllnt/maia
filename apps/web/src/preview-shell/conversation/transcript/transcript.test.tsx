import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../..";

import { overflows } from "./browser";
import { Transcript } from "./transcript";

describe("Transcript", () => {
  it("takes no tab stop before its turns overflow", () => {
    const markup = renderToStaticMarkup(
      <Transcript messages={[]} turn={{ kind: "idle" }} />,
    );
    expect(markup).toContain('aria-label="Conversation"');
    expect(markup).not.toContain("tabindex");
  });

  it("renders the newest window of a long conversation, not every message", () => {
    const messages = Array.from(
      { length: 1000 },
      (_, index): ConversationMessage => ({
        id: `m${String(index)}`,
        kind: index % 2 === 0 ? "person" : "assistant",
        text: `Message ${String(index)}`,
      }),
    );
    const markup = renderToStaticMarkup(
      <Transcript messages={messages} turn={{ kind: "idle" }} />,
    );
    const articles = markup.match(/<article/gu) ?? [];
    expect(articles.length).toBeGreaterThan(0);
    expect(articles.length).toBeLessThan(30);
    expect(markup).toContain("Message 999");
    expect(markup).not.toContain("Message 0<");
  });

  it("counts a scroll box as overflowing once it holds more than it shows", () => {
    expect(overflows({ clientHeight: 400, scrollHeight: 400 })).toBe(false);
    expect(overflows({ clientHeight: 400, scrollHeight: 401 })).toBe(false);
    expect(overflows({ clientHeight: 400, scrollHeight: 640 })).toBe(true);
  });
});
