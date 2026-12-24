import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type ChatTools, ChatToolsProvider } from "../../chat-tools";
import { PREVIEW_DATA } from "../../testing/workspace";
import type { ConversationRef } from "../lookup";

import { Conversation } from "./connect";
import { IGNORE, SYNC } from "./testing/connect-fixture";

describe("a new chat on a Node with no room", () => {
  const TEXT = "This machine already runs 4 Sessions, its limit.";
  /** Chat tools whose placement read refused each executor the picker offers. */
  const TOOLS: ChatTools = {
    askAgain: IGNORE,
    cancelFork: IGNORE,
    checkPlacementAgain: IGNORE,
    commands: {
      askAgain: IGNORE,
      cancel: IGNORE,
      confirm: IGNORE,
      lists: new Map(),
      listsFailed: false,
      retry: IGNORE,
      run: { status: "idle" },
      start: IGNORE,
      watch: () => IGNORE,
    },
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
