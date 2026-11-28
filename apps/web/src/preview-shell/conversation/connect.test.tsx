import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type ChatTools, ChatToolsProvider } from "../chat-tools";
import { PREVIEW_DATA } from "../testing/workspace";

import { answerOut, Conversation } from "./connect";
import { type ConversationRef, subjectOf } from "./lookup";
import type { SendOptions, SendOutcome } from "./outbox";

const SYNC: ConversationRef = { kind: "session", sessionId: "pantry-sync" };

const IGNORE = () => {
  // The render test sends nothing.
};

describe("a Session's question in the conversation", () => {
  it("offers the answer card only where an answer can reach the Node", () => {
    const html = (onSend?: () => void) =>
      renderToStaticMarkup(
        <Conversation
          data={PREVIEW_DATA}
          show={SYNC}
          {...(onSend === undefined ? {} : { onSend })}
        />,
      );
    expect(html()).not.toContain("Send answer");
    expect(html()).toContain("Waiting for your answer");
    expect(html(IGNORE)).toContain("Send answer");
  });

  it("sends the answer as a message, and a refusal puts the text back and reaches the card", () => {
    const subject = subjectOf(PREVIEW_DATA, SYNC);
    if (subject === undefined)
      throw new Error("The fixture has no pantry-sync.");
    const sent: { options?: SendOptions; text: string }[] = [];
    const settled: [string, SendOutcome["status"]][] = [];
    const heard: SendOutcome["status"][] = [];
    const posted: string[] = [];
    const restored: boolean[] = [];
    const refusal: SendOutcome = {
      retry: IGNORE,
      status: "failed",
      text: "The Node refused.",
    };
    answerOut(
      {
        onSend: (text, options) => {
          sent.push({ text, ...(options === undefined ? {} : { options }) });
          options?.onOutcome?.(refusal);
        },
        post: ({ after, deliver, text }) => {
          posted.push(text);
          deliver((outcome) => {
            restored.push(after(outcome));
          });
        },
        settle: (text, outcome) => {
          settled.push([text, outcome.status]);
          return true;
        },
        subject,
      },
      "Retry for up to 2 minutes",
      {
        after: (outcome) => {
          heard.push(outcome.status);
        },
        mode: "queue",
      },
    );
    expect(posted).toEqual(["Retry for up to 2 minutes"]);
    expect(sent).toMatchObject([
      { options: { mode: "queue" }, text: "Retry for up to 2 minutes" },
    ]);
    expect(settled).toEqual([["Retry for up to 2 minutes", "failed"]]);
    expect(heard).toEqual(["failed"]);
    // The bubble learns the text is back in the composer.
    expect(restored).toEqual([true]);
  });
});

describe("a new chat on a Node with no room", () => {
  const TEXT = "This machine already runs 4 Sessions, its limit.";
  /** Chat tools whose placement read refused each executor the picker offers. */
  const TOOLS: ChatTools = {
    askAgain: IGNORE,
    cancelFork: IGNORE,
    checkPlacementAgain: IGNORE,
    confirmFork: IGNORE,
    files: new Map(),
    fork: { status: "idle" },
    refusals: new Map(
      (PREVIEW_DATA.pickerOptions?.executors ?? []).map(({ id }) => [
        id,
        { reason: "Active Sessions 4 of 4.", text: TEXT },
      ]),
    ),
    startFork: IGNORE,
    startSwitch: IGNORE,
    watchFiles: () => IGNORE,
    watchPlacement: () => IGNORE,
  };
  const html = (show: ConversationRef) =>
    renderToStaticMarkup(
      <ChatToolsProvider tools={TOOLS}>
        <Conversation data={PREVIEW_DATA} onSend={IGNORE} show={show} />
      </ChatToolsProvider>,
    );

  it("says so before the first message and holds Send, where an open Session shows nothing of it", () => {
    const draft = html({ kind: "new", projectId: "pantry" });
    expect(draft).toContain(TEXT);
    expect(draft).toContain("Active Sessions 4 of 4.");
    expect(draft).toContain(">Try again<");
    expect(html(SYNC)).not.toContain(TEXT);
  });
});
