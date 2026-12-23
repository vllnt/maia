import { describe, expect, it } from "vitest";

import { fieldStepOf, pickerColumnOf } from "./field-keys";
import { NEW_CHOICE, sectionsOf } from "./testing/offers-fixture";

const chord = (code: string, shiftKey = false) => ({
  altKey: true,
  code,
  ctrlKey: false,
  metaKey: false,
  shiftKey,
});

describe("field keys", () => {
  it("steps a field to its next item, wrapping, and back with Shift", () => {
    const sections = sectionsOf(NEW_CHOICE);
    expect(fieldStepOf(chord("KeyW"), sections)).toEqual({
      kind: "checkout",
      value: "worktree",
    });
    expect(fieldStepOf(chord("KeyW", true), sections)).toEqual({
      kind: "checkout",
      value: "worktree",
    });
    expect(
      fieldStepOf(
        chord("KeyW"),
        sectionsOf({ ...NEW_CHOICE, checkout: "worktree" }),
      ),
    ).toEqual({ kind: "checkout", value: "local" });
  });

  it("opens with Alt+M or Alt+Shift+E and leaves browser or text input chords alone", () => {
    const sections = sectionsOf(NEW_CHOICE);
    expect(pickerColumnOf(chord("KeyM"))).toBe("model");
    expect(pickerColumnOf(chord("KeyE", true))).toBe("effort");
    expect(pickerColumnOf(chord("KeyE"))).toBeUndefined();
    expect(pickerColumnOf(chord("KeyX"))).toBeUndefined();
    [{ altGraph: true }, { composing: true }, { mac: true }].forEach(
      (guard) => {
        expect(pickerColumnOf({ ...chord("KeyM"), ...guard })).toBeUndefined();
        expect(
          fieldStepOf({ ...chord("KeyW"), ...guard }, sections),
        ).toBeUndefined();
      },
    );
    expect(pickerColumnOf({ ...chord("KeyM"), metaKey: true })).toBeUndefined();
    expect(pickerColumnOf({ ...chord("KeyE"), altKey: false })).toBeUndefined();
    expect(fieldStepOf(chord("KeyM"), sections)).toBeUndefined();
    expect(fieldStepOf(chord("KeyE"), sections)).toBeUndefined();
  });

  it("skips what cannot be picked and ignores other chords", () => {
    expect(fieldStepOf(chord("KeyX"), sectionsOf(NEW_CHOICE))).toEqual({
      kind: "executor",
      value: "gateway",
    });
    expect(
      fieldStepOf({ ...chord("KeyE"), altKey: false }, sectionsOf(NEW_CHOICE)),
    ).toBeUndefined();
    expect(
      fieldStepOf({ ...chord("KeyE"), metaKey: true }, sectionsOf(NEW_CHOICE)),
    ).toBeUndefined();
    expect(fieldStepOf(chord("KeyQ"), sectionsOf(NEW_CHOICE))).toBeUndefined();
  });
});
