import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ForkActions, forkTextOf } from "./fork-dialog";
import type { ForkState } from "./tools";

const ignore = () => {
  // The markup alone is under test.
};

const PREVIEW = {
  checkpoint: "0123456789abcdef",
  sessionId: "session_one",
  turnId: "turn_three",
  validUntil: "2026-11-26T18:45:00.000Z",
};

const buttonsOf = (fork: ForkState, onOpen?: (id: string) => void) =>
  renderToStaticMarkup(
    <ForkActions
      fork={fork}
      onAskAgain={ignore}
      onCancel={ignore}
      onConfirm={ignore}
      {...(onOpen === undefined ? {} : { onOpen })}
    />,
  );

describe("forkTextOf", () => {
  it("names the turn the fork stops at and when the Node's offer ends, in UTC", () => {
    const text = forkTextOf({ preview: PREVIEW, status: "ready" });
    expect(text).toContain("turn_three");
    expect(text).toContain("18:45 UTC");
  });

  it("shows the receipt once forked, and the Node's words on a refusal", () => {
    expect(
      forkTextOf({
        receiptId: "receipt_one",
        sessionId: "session_two",
        status: "forked",
      }),
    ).toBe("Forked. Receipt receipt_one.");
    expect(forkTextOf({ status: "failed", text: "The proof expired." })).toBe(
      "The proof expired.",
    );
  });
});

describe("ForkActions", () => {
  it("offers Fork Session only on a ready preview, never while asking or forking", () => {
    expect(buttonsOf({ preview: PREVIEW, status: "ready" })).toContain(
      "Fork Session",
    );
    expect(
      buttonsOf({ sessionId: "session_one", status: "previewing" }),
    ).not.toContain("Fork Session");
    expect(buttonsOf({ preview: PREVIEW, status: "confirming" })).not.toContain(
      "Fork Session",
    );
  });

  it("keeps Open the fork off, saying why, until the Node lists the new Session", () => {
    const forked: ForkState = {
      receiptId: "receipt_one",
      sessionId: "session_two",
      status: "forked",
    };
    expect(buttonsOf(forked)).toContain(
      "Waiting for the Node to list the new Session",
    );
    expect(buttonsOf(forked)).toMatch(/disabled=""[^>]*>Open the fork/u);
    expect(buttonsOf(forked, ignore)).not.toContain('disabled=""');
  });
});

describe("a fork after the offer ran out, or closed while forking", () => {
  it("sends nothing on an expired offer and asks the Node again", () => {
    const fork: ForkState = { preview: PREVIEW, status: "expired" };
    expect(forkTextOf(fork)).toContain("nothing forked");
    expect(forkTextOf(fork)).toContain("18:45 UTC");
    const html = buttonsOf(fork);
    expect(html).toContain("Ask again");
    expect(html).not.toContain("Fork Session");
  });

  it("never offers a Cancel that pretends to stop a fork on its way", () => {
    const fork: ForkState = { preview: PREVIEW, status: "confirming" };
    const html = buttonsOf(fork);
    expect(html).toContain("Close; the fork goes on");
    expect(html).not.toContain(">Cancel<");
    expect(forkTextOf(fork)).toContain("does not stop the fork");
  });
});

describe("a switch in the fork's dialog", () => {
  const ready: ForkState = {
    preview: {
      sessionId: "session_one",
      target: { executor: "exec-two" },
      validUntil: PREVIEW.validUntil,
    },
    status: "ready",
  };

  it("names where the conversation goes and confirms with Switch Session", () => {
    expect(forkTextOf(ready)).toContain("starts on the executor exec-two");
    expect(buttonsOf(ready)).toContain("Switch Session");
    expect(buttonsOf(ready)).not.toContain("Fork Session");
  });

  it("opens the new Session and says Switched once the Node confirms", () => {
    const done: ForkState = {
      receiptId: "receipt_two",
      sessionId: "session_two",
      status: "forked",
      target: { model: "model-two" },
    };
    expect(forkTextOf(done)).toBe("Switched. Receipt receipt_two.");
    expect(buttonsOf(done, ignore)).toContain("Open the new Session");
  });
});
