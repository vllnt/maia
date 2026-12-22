import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  completedTurn,
  failedTurn,
  queuedTurn,
  runningSession,
  runningTurn,
} from "../testing/transcript-fixtures.js";

import { TranscriptView } from "./transcript.js";
import type { TranscriptSnapshot } from "./use-transcript.js";

const snapshotOf = (
  turns: TranscriptSnapshot["turns"],
  rest: Partial<TranscriptSnapshot> = {},
): TranscriptSnapshot => ({
  pruned: false,
  session: runningSession(),
  total: turns.length,
  turns,
  ...rest,
});

const html = (snapshot: TranscriptSnapshot) =>
  renderToStaticMarkup(<TranscriptView snapshot={snapshot} />);

describe("the transcript view", () => {
  it("shows each message and the response of its completed turn, in order", () => {
    const markup = html(
      snapshotOf([
        completedTurn(1, "Reply one"),
        completedTurn(2, "Reply two"),
      ]),
    );
    expect(markup).toMatch(/Message 1.*Reply one.*Message 2.*Reply two/su);
    expect(markup).not.toContain("turn-badge");
  });

  it("is a log that names its speakers, and sets no live region of its own", () => {
    const markup = html(snapshotOf([completedTurn(1, "Reply one")]));
    expect(markup).toContain('role="log"');
    expect(markup).toContain('aria-label="Transcript"');
    expect(markup).not.toContain("aria-live");
    expect(markup).toMatch(/<p class="turn-author">You <time/u);
    expect(markup).toContain('<p class="turn-author">Agent</p>');
  });

  it.each([
    {
      badge: "Running",
      note: "The agent is working…",
      turn: runningTurn(1),
    },
    { badge: "Queued", note: "waits behind other turns", turn: queuedTurn(1) },
    {
      badge: "Failed",
      note: "The turn failed: the runtime failed.",
      turn: failedTurn(1),
    },
  ])("marks a $badge turn with its state and note", ({ badge, note, turn }) => {
    const markup = html(snapshotOf([turn]));
    expect(markup).toContain(`data-state="${turn.state}"`);
    expect(markup).toContain(badge);
    expect(markup).toContain(note);
    expect(markup).toContain("Message 1");
  });

  it("keeps the place of a turn whose text the Node did not give", () => {
    const markup = html(
      snapshotOf([
        { id: "turn_01", state: "unavailable" },
        completedTurn(2, "Reply two"),
      ]),
    );
    expect(markup).toContain('data-state="unavailable"');
    expect(markup).toContain("Turn text unavailable");
    expect(markup.indexOf("Turn text unavailable")).toBeLessThan(
      markup.indexOf("Reply two"),
    );
  });
});

describe("the transcript view of what it does not show", () => {
  it("says a Session with no turns has no messages", () => {
    const markup = html(snapshotOf([]));
    expect(markup).toContain("No messages in this Session yet.");
    expect(markup).not.toContain("<ol");
  });

  it("says what it does not show: pruned events, older turns, newer events still read", () => {
    const markup = html(
      snapshotOf([completedTurn(1, "Reply one")], {
        partial: true,
        pruned: true,
        total: 60,
      }),
    );
    expect(markup).toContain("The Node pruned older events");
    expect(markup).toContain("Showing the latest 1 of 60 turns.");
    expect(markup).toContain("Still reading the events of this Session.");
  });

  it("tells a reader the last read failed while it keeps the turns", () => {
    const markup = html(
      snapshotOf([completedTurn(1, "Reply one")], { stale: "offline" }),
    );
    expect(markup).toContain("The Node did not answer. Showing the last read.");
    expect(markup).toContain("Reply one");
  });

  it("tells a reader the Session is gone from the Node when the last read found none, and keeps the turns", () => {
    const markup = html(
      snapshotOf([completedTurn(1, "Reply one")], { stale: "not_found" }),
    );
    expect(markup).toContain(
      "The Node no longer holds this Session. Showing the last read.",
    );
    expect(markup).toContain("Reply one");
  });
});
