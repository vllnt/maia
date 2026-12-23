import { FIELD_CHORDS } from "../../../frame";

import type { PickerChange, PickerSection } from "./offer";

export type PickerColumn = "effort" | "model";

/** The part of a key press that decides a field step. */
export type FieldPress = {
  readonly altGraph?: boolean;
  readonly altKey: boolean;
  readonly code: string;
  readonly composing?: boolean;
  readonly ctrlKey: boolean;
  readonly mac?: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
};

const chordOf = (press: FieldPress) =>
  press.altKey &&
  !press.ctrlKey &&
  !press.metaKey &&
  press.mac !== true &&
  press.altGraph !== true &&
  press.composing !== true
    ? FIELD_CHORDS.find(
        ({ letter, shiftOnly }) =>
          press.code === `Key${letter}` &&
          (shiftOnly !== true || press.shiftKey),
      )
    : undefined;

export const pickerColumnOf = (press: FieldPress): PickerColumn | undefined => {
  const field = chordOf(press)?.field;
  return field === "effort" || field === "model" ? field : undefined;
};

/** A field step skips disabled choices and never leaves the sandbox. */
export const fieldStepOf = (
  press: FieldPress,
  sections: readonly PickerSection[],
): PickerChange | undefined => {
  const chord = chordOf(press);
  if (chord === undefined || chord.opens === true) return undefined;
  const section = sections.find(({ id }) => id === chord.field);
  const open =
    section?.items.filter(
      ({ checked, disabled, leavesSandbox }) =>
        !disabled && (checked || leavesSandbox !== true),
    ) ?? [];
  if (section === undefined || open.length === 0) return undefined;
  const at = open.findIndex(({ checked }) => checked);
  const step = press.shiftKey ? -1 : 1;
  const index =
    at === -1 ? (step > 0 ? 0 : open.length - 1) : at + step + open.length;
  const next = open[index % open.length];
  return next === undefined || next.checked
    ? undefined
    : { kind: section.id, value: next.value };
};
