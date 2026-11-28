import type { PickerChange, PickerSection, PickerSectionId } from "./rules";

/**
 * The chord that steps each picker field: Alt with the letter, by the
 * key's place on the keyboard (macOS types a symbol for Option and a
 * letter); Shift steps back. Fan-out takes a set, so it has no chord.
 */
const FIELD_KEYS: ReadonlyMap<string, PickerSectionId> = new Map<
  string,
  PickerSectionId
>([
  ["KeyE", "effort"],
  ["KeyH", "machine"],
  ["KeyM", "model"],
  ["KeyP", "permission"],
  ["KeyW", "checkout"],
  ["KeyX", "executor"],
]);

/**
 * Every field chord as a list prints it: the field and its letter, in the
 * map's order. Alt+Shift with the letter steps back, and also reaches the field
 * where the browser keeps Alt with the letter for its own menu (Alt+E and
 * Alt+H open the Edit and Help menus of Firefox on Windows and Linux, and
 * Alt+E the menu of Chrome on Windows).
 */
export const FIELD_CHORDS: readonly {
  readonly field: PickerSectionId;
  readonly letter: string;
}[] = [...FIELD_KEYS].map(([code, field]) => ({
  field,
  letter: code.slice("Key".length),
}));

/** The letter after Alt for a field, for its heading and the trigger's hint. */
export const fieldLetterOf = (id: PickerSectionId): string | undefined =>
  [...FIELD_KEYS].find(([, field]) => field === id)?.[0].slice("Key".length);

/** The part of a key press that decides a field step. */
export type FieldPress = {
  readonly altKey: boolean;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
};

/**
 * The change one chord makes: the field's next item the person can pick
 * after the checked one, wrapping round. None when the chord names no field
 * shown, or the field offers nothing else. A chord never leaves the Maia
 * sandbox: a host mode takes a click and the picker's confirm.
 */
export const fieldStepOf = (
  press: FieldPress,
  sections: readonly PickerSection[],
): PickerChange | undefined => {
  if (!press.altKey || press.ctrlKey || press.metaKey) return undefined;
  const id = FIELD_KEYS.get(press.code);
  const section = sections.find((each) => each.id === id);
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
