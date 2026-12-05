import { describe, expect, it } from "vitest";

import { rowsOf, type RowState, settled } from "./state";

const QUEUE = [
  { id: "turn_one", revision: "1", text: "Then the month view" },
  { id: "turn_two", revision: "1", text: "And the year view" },
];

const after = (entries: readonly (readonly [string, RowState])[]) =>
  rowsOf(QUEUE, new Map(entries));

describe("rowsOf", () => {
  it("shows the Node's queue as it reads, with no change on its way", () => {
    expect(after([])).toEqual(QUEUE);
  });

  it("holds a row while its change is on the way, and keeps the Node's words on one it refused", () => {
    expect(
      after([
        ["turn_one", { busy: true }],
        [
          "turn_two",
          { problem: { revision: "1", text: "That message already started." } },
        ],
      ]),
    ).toEqual([
      { ...QUEUE[0], busy: true },
      { ...QUEUE[1], problem: "That message already started." },
    ]);
  });

  it("drops a row sent now or removed before the next read", () => {
    expect(after([["turn_one", { gone: true }]])).toEqual([QUEUE[1]]);
  });

  it("shows an edit's text until a read brings the row's next revision", () => {
    const edited = { revision: "1", text: "Then the week view" };
    expect(after([["turn_one", { edited }]])[0]?.text).toBe(
      "Then the week view",
    );
    expect(
      rowsOf(
        [{ id: "turn_one", revision: "2", text: "Then the week" }],
        new Map([["turn_one", { edited }]]),
      )[0]?.text,
    ).toBe("Then the week");
  });
});

describe("settled", () => {
  const [queued] = QUEUE;
  if (queued === undefined) throw new Error("The queue holds no message.");

  it("sends a sent-now or removed row away, and keeps an edited one with its new text", () => {
    expect(settled({ kind: "promote" }, queued, { status: "done" })).toEqual({
      gone: true,
    });
    expect(settled({ kind: "cancel" }, queued, { status: "done" })).toEqual({
      gone: true,
    });
    expect(
      settled({ kind: "edit", text: "Then the week view" }, queued, {
        status: "done",
      }),
    ).toEqual({ edited: { revision: "1", text: "Then the week view" } });
  });

  it("keeps the Node's words on a row whatever the change it refused", () => {
    expect(
      settled({ kind: "promote" }, queued, {
        status: "failed",
        text: "That message already started.",
      }),
    ).toEqual({
      problem: { revision: "1", text: "That message already started." },
    });
  });

  it("drops the Node's words once a read brings the row's next revision", () => {
    expect(
      rowsOf(
        [{ id: "turn_one", revision: "2", text: "Then the month view" }],
        new Map([
          [
            "turn_one",
            { problem: { revision: "1", text: "The revision is stale." } },
          ],
        ]),
      ),
    ).toEqual([{ id: "turn_one", revision: "2", text: "Then the month view" }]);
  });
});
