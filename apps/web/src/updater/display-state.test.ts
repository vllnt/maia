import { describe, expect, it } from "vitest";

import { DISPLAY_KINDS, type DisplayKind, displayState } from "./display-state";
import type { RecordedNode, UpdaterRecord } from "./records";

const recorded = (fields: Partial<RecordedNode> = {}): RecordedNode => ({
  name: "here",
  paused: false,
  state: "recorded",
  ...fields,
});

/** One record for each state; the test below fails when a kind has none. */
const SAMPLES: readonly (readonly [DisplayKind, UpdaterRecord])[] = [
  ["failed", recorded({ failed: "0.3.0" })],
  [
    "held",
    recorded({ failed: "0.3.0", heldReason: "0.3.0 would migrate the data." }),
  ],
  ["idle", recorded()],
  ["installing", recorded({ installing: "0.4.0" })],
  ["paused", recorded({ paused: true, pauseReason: "release freeze" })],
  ["repair", recorded({ repair: "The update failed at the swap." })],
  ["rollback-requested", recorded({ rollbackRequested: true })],
  ["unknown", { reason: "Two records match this Node.", state: "unknown" }],
  ["watching", recorded({ watching: "0.4.0" })],
];

const sample = (kind: DisplayKind): UpdaterRecord =>
  SAMPLES.find(([name]) => name === kind)?.[1] ?? recorded();

describe("the state a record shows as", () => {
  it("has a sample for every kind the page names, and none more", () => {
    expect(SAMPLES.map(([kind]) => kind).toSorted()).toStrictEqual(
      DISPLAY_KINDS.toSorted(),
    );
  });

  it.each(SAMPLES)("shows the %s sample as %s", (kind, record) => {
    expect(displayState(record).kind).toBe(kind);
  });

  it("is total: every kind has a label and a tone", () => {
    SAMPLES.forEach(([, record]) => {
      const { label, tone } = displayState(record);
      expect(label.length).toBeGreaterThan(0);
      expect(["danger", "neutral", "success", "warning"]).toContain(tone);
    });
  });

  it("names the version in the label of an install, a watch and a failed version", () => {
    expect(displayState(sample("installing")).label).toBe("Installing 0.4.0");
    expect(displayState(sample("watching")).label).toBe("Watching 0.4.0");
    expect(displayState(sample("failed")).label).toBe("Failed 0.3.0");
  });

  it("carries the Node's own words for a repair and for an unknown state", () => {
    expect(displayState(sample("repair")).detail).toBe(
      "The update failed at the swap.",
    );
    expect(displayState(sample("unknown")).detail).toBe(
      "Two records match this Node.",
    );
  });

  it("shows a pause with its reason when nothing else is pending", () => {
    expect(displayState(sample("paused"))).toStrictEqual({
      detail: "release freeze",
      kind: "paused",
      label: "Paused",
      tone: "warning",
    });
    expect(displayState(recorded({ paused: true }))).toStrictEqual({
      kind: "paused",
      label: "Paused",
      tone: "warning",
    });
  });

  it("ranks the states: repair, install, rollback, failed, watching", () => {
    const everything = recorded({
      failed: "0.3.0",
      installing: "0.4.0",
      repair: "Needs a person.",
      rollbackRequested: true,
      watching: "0.4.0",
    });
    const { repair: _repair, ...noRepair } = everything;
    const { installing: _installing, ...noInstall } = noRepair;
    const { rollbackRequested: _rollback, ...noRollback } = noInstall;
    const { failed: _failed, ...noFailed } = noRollback;
    expect(
      [everything, noRepair, noInstall, noRollback, noFailed].map(
        (record) => displayState(record).kind,
      ),
    ).toStrictEqual([
      "repair",
      "installing",
      "rollback-requested",
      "failed",
      "watching",
    ]);
  });

  it("keeps a pause beside a stronger state as a note, with its reason", () => {
    const state = displayState(
      recorded({
        paused: true,
        pauseReason: "release freeze",
        watching: "0.4.0",
      }),
    );
    expect(state.kind).toBe("watching");
    expect(state.pauseNote).toBe("Updates are paused: release freeze");
    expect(
      displayState(recorded({ paused: true, repair: "Needs a person." }))
        .pauseNote,
    ).toBe("Updates are paused.");
  });

  it("adds no note while updates run", () => {
    expect(displayState(sample("watching")).pauseNote).toBeUndefined();
    expect(displayState(sample("idle")).pauseNote).toBeUndefined();
  });
});
