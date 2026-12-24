import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../..";

import {
  draftAfter,
  editedOf,
  isSending,
  landedOf,
  type Outgoing,
  outgoingOf,
  pendingOf,
  restoresDraft,
  type SendOutcome,
  settledOf,
  unshadowed,
  withOutbox,
} from "./outbox";

const person = (id: string, text: string): ConversationMessage => ({
  id,
  kind: "person",
  text,
});

const retry = () => {
  // Retry's own work is the shell's: here it has to be there, nothing more.
};

const FAILED: SendOutcome = { retry, status: "failed", text: "Busy." };
const STARTED: SendOutcome = { delivery: "started", status: "accepted" };

describe("a message on its way", () => {
  it("shows as sending until the Node answers, never as sent", () => {
    const shown = withOutbox([], [outgoingOf("out:1", "Fix it", [])]);
    expect(shown).toEqual([
      {
        delivery: { status: "sending" },
        id: "out:1",
        kind: "person",
        text: "Fix it",
      },
    ]);
  });

  it.each([STARTED, FAILED])(
    "holds the composer during a background start with outcome $status",
    (outcome) => {
      const outgoing = {
        ...outgoingOf("out:1", "Fix it", []),
        background: true,
      } as const;
      expect(isSending([outgoing])).toBe(true);
      expect(withOutbox([], [outgoing])).toEqual([]);
      expect(settledOf(outgoing, outcome)).toBeUndefined();
    },
  );

  it("stays as Not sent with the Node's words and a Retry when refused", () => {
    const failed = settledOf(outgoingOf("out:1", "Fix it", []), FAILED);
    expect(failed?.status).toBe("failed");
    expect(failed?.retry).toBe(retry);
    expect(withOutbox([], failed === undefined ? [] : [failed])[0]).toEqual({
      delivery: { status: "failed", text: "Busy." },
      id: "out:1",
      kind: "person",
      text: "Fix it",
    });
  });

  it("goes back to sending on Retry and settles again on the next answer", () => {
    const failed = settledOf(outgoingOf("out:1", "Fix it", []), FAILED);
    if (failed === undefined) throw new Error("A refusal keeps the bubble.");
    const again = settledOf({ ...failed, status: "sending" }, STARTED);
    expect(again).toEqual({
      id: "out:1",
      seen: 0,
      status: "accepted",
      text: "Fix it",
    });
  });
});

describe("reconciling with the transcript", () => {
  it("shows an accepted message once: the bubble leaves when the transcript holds it", () => {
    const accepted = settledOf(outgoingOf("out:1", "Fix it", []), STARTED);
    const outbox = accepted === undefined ? [] : [accepted];
    expect(withOutbox([], outbox)).toHaveLength(1);
    const read = [person("msg-0", "Fix it")];
    expect(withOutbox(read, outbox)).toEqual(read);
  });

  it("keeps a repeat of an earlier message until the transcript holds the new one", () => {
    const earlier = [person("msg-0", "Run the tests")];
    const accepted = settledOf(
      outgoingOf("out:1", "Run the tests", earlier),
      STARTED,
    );
    const outbox = accepted === undefined ? [] : [accepted];
    expect(withOutbox(earlier, outbox)).toHaveLength(2);
    expect(
      withOutbox([...earlier, person("msg-3", "Run the tests")], outbox),
    ).toHaveLength(2);
  });

  it("keeps a message to a resuming Session as Resuming… in place of its queue row, and clears the composer", () => {
    const outcome: SendOutcome = {
      delivery: "resuming",
      status: "accepted",
      turnId: "turn_resumed",
    };
    const resuming = settledOf(outgoingOf("out:1", "Go on", []), outcome);
    const outbox = resuming === undefined ? [] : [resuming];
    expect(withOutbox([], outbox)).toMatchObject([
      { delivery: { status: "resuming" }, text: "Go on" },
    ]);
    const rows = [
      { id: "turn_resumed", text: "Go on" },
      { id: "turn_other", text: "Other" },
    ];
    expect(unshadowed(rows, outbox)).toEqual([rows[1]]);
    expect(draftAfter("Go on", "Go on", outcome)).toBe("");
    expect(restoresDraft("Go on", "Go on", outcome)).toBe(false);
    expect(withOutbox([person("msg-1", "Go on")], outbox)).toHaveLength(1);
  });

  it("drops a queued message at once: the queue over the composer lists it", () => {
    expect(
      settledOf(outgoingOf("out:1", "Later", []), {
        delivery: "queued",
        status: "accepted",
      }),
    ).toBeUndefined();
  });

  it("keeps later queue messages with the same text or prefix visible after a resume", () => {
    const resuming = {
      ...outgoingOf("out:1", "Continue.", []),
      status: "resuming" as const,
      turnId: "turn_resumed",
    };
    const rows = [
      { id: "turn_resumed", text: "Continue." },
      { id: "turn_later", text: "Continue." },
      { id: "turn_prefix", text: "Continue" },
    ];
    expect(unshadowed(rows, [resuming])).toEqual(rows.slice(1));
    expect(
      unshadowed(
        rows.slice(1),
        pendingOf([resuming], [person("msg-1", "Continue.")]),
      ),
    ).toEqual(rows.slice(1));
  });
});

describe("the composer's text around a send", () => {
  it("keeps the text while sending, and clears it once the Node accepts it", () => {
    expect(draftAfter("Fix it", "Fix it", STARTED)).toBe("");
    expect(isSending([outgoingOf("out:1", "Fix it", [])])).toBe(true);
    expect(isSending([])).toBe(false);
  });

  it("keeps newer text the person typed meanwhile", () => {
    expect(draftAfter("Next idea", "Fix it", STARTED)).toBe("Next idea");
    expect(draftAfter("Next idea", "Fix it", FAILED)).toBe("Next idea");
  });

  it("puts the refused text back when the field was emptied", () => {
    expect(draftAfter("", "Fix it", FAILED)).toBe("Fix it");
    expect(draftAfter("Fix it", "Fix it", FAILED)).toBe("Fix it");
  });

  it("says the refused text is back in the composer only when it is", () => {
    expect(restoresDraft("", "Fix it", FAILED)).toBe(true);
    expect(restoresDraft("Fix it", "Fix it", FAILED)).toBe(true);
    expect(restoresDraft("Next idea", "Fix it", FAILED)).toBe(false);
    expect(restoresDraft("Fix it", "Fix it", STARTED)).toBe(false);
  });

  it("carries where the text is and an unanswered send onto the bubble, and drops both once accepted", () => {
    const failed = settledOf(
      outgoingOf("out:1", "Fix it", []),
      { ...FAILED, unanswered: true },
      true,
    );
    expect(withOutbox([], failed === undefined ? [] : [failed])[0]).toEqual({
      delivery: {
        restored: true,
        status: "failed",
        text: "Busy.",
        unanswered: true,
      },
      id: "out:1",
      kind: "person",
      text: "Fix it",
    });
    if (failed === undefined) throw new Error("A refusal keeps the bubble.");
    expect(settledOf({ ...failed, status: "sending" }, STARTED)).toEqual({
      id: "out:1",
      seen: 0,
      status: "accepted",
      text: "Fix it",
    });
  });
});

const unansweredOf = (text: string, restored: boolean): Outgoing[] => {
  const bubble = settledOf(
    outgoingOf("out:1", text, []),
    { ...FAILED, unanswered: true },
    restored,
  );
  return bubble === undefined ? [] : [bubble];
};

describe("a send the client gave up on and the Node took", () => {
  it("leaves once the transcript holds its text, so no Not sent bubble outlives the message", () => {
    const outbox = unansweredOf("Fix it", true);
    expect(withOutbox([], outbox)).toHaveLength(1);
    const read = [person("msg-1", "Fix it")];
    expect(withOutbox(read, outbox)).toEqual(read);
  });

  it("keeps a refusal as Not sent with its Retry, even when the transcript holds its text", () => {
    const refused = settledOf(outgoingOf("out:1", "Fix it", []), FAILED, true);
    const outbox = refused === undefined ? [] : [refused];
    const read = [person("msg-1", "Fix it")];
    expect(withOutbox(read, outbox)).toHaveLength(2);
    expect(pendingOf(outbox, read)).toEqual([refused]);
  });

  it("lands once the transcript holds the text, and only where the text went back in the composer", () => {
    const read = [person("msg-1", "Fix it")];
    expect(landedOf(unansweredOf("Fix it", true), [])).toEqual([]);
    expect(landedOf(unansweredOf("Fix it", true), read)).toEqual(
      unansweredOf("Fix it", true),
    );
    expect(landedOf(unansweredOf("Fix it", false), read)).toEqual([]);
    const refused = settledOf(outgoingOf("out:1", "Fix it", []), FAILED, true);
    expect(landedOf(refused === undefined ? [] : [refused], read)).toEqual([]);
  });

  it("does not land while a Retry of it is on its way", () => {
    const [bubble] = unansweredOf("Fix it", true);
    if (bubble === undefined)
      throw new Error("An unanswered send keeps its bubble.");
    const retrying: Outgoing[] = [{ ...bubble, status: "sending" }];
    expect(landedOf(retrying, [person("msg-1", "Fix it")])).toEqual([]);
  });

  it("clears the text it put back in the composer unless the person changed it", () => {
    const [landed] = landedOf(unansweredOf("Fix it", true), [
      person("msg-1", "Fix it"),
    ]);
    if (landed === undefined) throw new Error("The transcript holds the text.");
    expect(draftAfter("Fix it", landed.text, STARTED)).toBe("");
    expect(draftAfter("Fix it, then run the tests", landed.text, STARTED)).toBe(
      "Fix it, then run the tests",
    );
  });

  it("never lands a bubble once the person has typed in the composer, even the same words again", () => {
    const read = [person("msg-1", "Fix it")];
    const [bubble] = unansweredOf("Fix it", true);
    if (bubble === undefined)
      throw new Error("An unanswered send keeps its bubble.");
    const typed: Outgoing[] = [{ ...bubble, edited: true }];
    expect(landedOf(typed, read)).toEqual([]);
    // The transcript holds the message, so the bubble leaves all the same.
    expect(withOutbox(read, typed)).toEqual(read);
  });

  it("marks the put-back text as typed over once the person types, and only that", () => {
    const untouched = unansweredOf("Fix it", true);
    const typed = editedOf(untouched);
    expect(typed).toEqual([{ ...untouched[0], edited: true }]);
    expect(landedOf(typed, [person("msg-1", "Fix it")])).toEqual([]);
    expect(editedOf(typed)).toBe(typed);
    const elsewhere = unansweredOf("Fix it", false);
    expect(editedOf(elsewhere)).toBe(elsewhere);
    expect(editedOf([])).toEqual([]);
  });

  it("starts clean when the same bubble settles again after a Retry", () => {
    const [typed] = editedOf(unansweredOf("Fix it", true));
    if (typed === undefined)
      throw new Error("An unanswered send keeps its bubble.");
    const again = settledOf(
      { ...typed, status: "sending" },
      { ...FAILED, unanswered: true },
      true,
    );
    expect(again).not.toHaveProperty("edited");
    expect(landedOf(again === undefined ? [] : [again], [])).toEqual([]);
    expect(
      landedOf(again === undefined ? [] : [again], [person("msg-1", "Fix it")]),
    ).toHaveLength(1);
  });
});
