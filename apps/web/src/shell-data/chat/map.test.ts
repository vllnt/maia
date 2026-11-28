import { describe, expect, it } from "vitest";

import {
  changedPathsOf,
  forkedOf,
  type ForkPreview,
  forkViewOf,
  hasExpired,
  placementRefusalOf,
} from "./map";

/** A placement with room: one Session of four, one account signed in. */
const ROOM = {
  capacity: { activeSessions: 1, maximumActiveSessions: 4 },
  executor: { accounts: 1, id: "exec-one", registered: true },
  login: "signed-in",
  ready: true,
} as const;

const SENTENCE = "Disk free 3% is below the 5% a new Session needs.";

describe("placementRefusalOf", () => {
  it("refuses nothing while the Node has room", () => {
    expect(placementRefusalOf(ROOM)).toBeUndefined();
  });

  it("names the refusal from the figures and keeps the Node's sentence as it came", () => {
    const refused = { ...ROOM, ready: false, reason: SENTENCE };
    expect(placementRefusalOf(refused)).toEqual({
      reason: SENTENCE,
      text: "This machine cannot start a Session with that executor now.",
    });
    expect(
      placementRefusalOf({
        ...refused,
        capacity: { activeSessions: 4, maximumActiveSessions: 4 },
      })?.text,
    ).toBe("This machine already runs 4 Sessions, its limit.");
    expect(
      placementRefusalOf({
        ...refused,
        executor: { ...ROOM.executor, accounts: 0 },
      })?.text,
    ).toBe("No account of that executor has signed in on this machine.");
    expect(
      placementRefusalOf({
        ...refused,
        executor: { ...ROOM.executor, registered: false },
      })?.text,
    ).toBe("This machine does not run that executor.");
  });
});

const PREVIEW: ForkPreview = {
  commandId: "command_one",
  expectedRevision: "4",
  inputDigest: "a".repeat(64),
  method: "session.fork.preview",
  path: "context-handoff",
  proof: "b".repeat(43),
  sessionId: "session_one",
  turnId: "turn_three",
  validUntil: "2026-11-26T18:45:00.000Z",
};

describe("changedPathsOf", () => {
  it("links each changed file under its current path, a rename under its new one", () => {
    expect(
      changedPathsOf({
        files: [
          { path: "src/a.ts", status: "modified" },
          { path: "src/b.ts", previousPath: "src/old.ts", status: "renamed" },
        ],
      }),
    ).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("forkViewOf", () => {
  it("shows the turn, the expiry and the checkpoint, never the proof", () => {
    expect(forkViewOf(PREVIEW)).toEqual({
      sessionId: "session_one",
      turnId: "turn_three",
      validUntil: "2026-11-26T18:45:00.000Z",
    });
    expect(
      forkViewOf({ ...PREVIEW, checkpoint: "c".repeat(40) }),
    ).toMatchObject({ checkpoint: "c".repeat(40) });
  });
});

describe("forkedOf", () => {
  it("names the new Session and the receipt", () => {
    expect(
      forkedOf({
        receipt: { receiptId: "receipt_one" },
        session: { id: "session_two" },
      }),
    ).toEqual({
      receiptId: "receipt_one",
      sessionId: "session_two",
      status: "forked",
    });
  });
});

describe("hasExpired", () => {
  const until = Date.parse(PREVIEW.validUntil);

  it("holds the offer before its end and drops it from the end on", () => {
    expect(hasExpired(PREVIEW, until - 1)).toBe(false);
    expect(hasExpired(PREVIEW, until)).toBe(true);
  });
});
