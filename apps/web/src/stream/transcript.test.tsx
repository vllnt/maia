import type { SessionHistoryMessage } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FAULT_MESSAGES } from "../connection";

import { NO_MESSAGES, Transcript } from "./transcript";

const message = (
  index: number,
  role: SessionHistoryMessage["role"],
  text: string,
): SessionHistoryMessage => ({ index, role, text, truncated: false });

const toolCall = (index: number, text: string, toolName: string) => ({
  ...message(index, "tool", text),
  toolName,
});

const ready = (messages: readonly SessionHistoryMessage[]) =>
  renderToStaticMarkup(
    <Transcript
      executor="codex-cli"
      stream={{ status: "ready", value: { messages, queued: 0 } }}
    />,
  );

describe("the transcript", () => {
  it("is a named region that scrolls, holds a log of turns and lays its content from the bottom", () => {
    const markup = ready([message(0, "user", "Hello")]);
    expect(markup).toContain('aria-label="Transcript"');
    expect(markup).toContain('role="region"');
    expect(markup).toContain('aria-label="Messages"');
    expect(markup).toContain('role="log"');
    expect(markup).toContain("flex-col-reverse");
  });

  it("shows each message with a square avatar, a bold speaker and the harness it came through", () => {
    const markup = ready([
      message(0, "user", "Run the tests."),
      message(1, "assistant", "Done."),
    ]);
    expect(markup).toContain(">You</span>");
    expect(markup).toContain("font-semibold");
    expect(markup).toContain("rounded-sm");
    expect(markup).toContain("via codex-cli");
    expect(markup.match(/data-testid="message"/gu)).toHaveLength(2);
  });

  it("puts inline code in a bordered pill and a fenced block in its own block", () => {
    const markup = ready([
      message(0, "assistant", "Run `pnpm test`.\n```\nline one\n```"),
    ]);
    expect(markup).toContain('<code class="code-pill">pnpm test</code>');
    expect(markup).toContain("<pre");
    expect(markup).toContain("line one");
  });

  it("separates turns with a 1px divider, and none before the first", () => {
    const markup = ready([
      message(0, "user", "One"),
      message(1, "assistant", "Two"),
      message(2, "user", "Three"),
    ]);
    expect(markup.match(/border-t border-border/gu)).toHaveLength(1);
  });

  it("shows a tool call as the UI package's flat block", () => {
    const markup = ready([toolCall(0, "ok", "Bash")]);
    expect(markup).toContain("Bash");
    expect(markup).toContain("ok");
  });
});

describe("the transcript when it has little to show", () => {
  it("says the Node cut a message short", () => {
    const markup = renderToStaticMarkup(
      <Transcript
        stream={{
          status: "ready",
          value: {
            messages: [{ ...message(0, "user", "Long"), truncated: true }],
            queued: 0,
          },
        }}
      />,
    );
    expect(markup).toContain("The Node cut this message short.");
  });

  it("says why there is no transcript, and waits with a skeleton while it loads", () => {
    expect(ready([])).toContain(NO_MESSAGES);
    const failed = renderToStaticMarkup(
      <Transcript stream={{ fault: "offline", status: "failed" }} />,
    );
    expect(failed).toContain(FAULT_MESSAGES.offline);
    const loading = renderToStaticMarkup(
      <Transcript stream={{ status: "loading" }} />,
    );
    expect(loading).toContain('aria-label="Loading messages"');
  });

  it("says why the history is missing when the Node gave a transcript fault", () => {
    const markup = renderToStaticMarkup(
      <Transcript
        stream={{
          status: "ready",
          value: { fault: "denied", messages: [], queued: 0 },
        }}
      />,
    );
    expect(markup).toContain(FAULT_MESSAGES.denied);
  });
});
