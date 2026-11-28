import { type KeyboardEvent, useState } from "react";

import {
  type CommandSpec,
  menuOf,
  type MenuPick,
  type MenuPress,
  menuStepOf,
  pickOf,
  type Reach,
  rowOf,
} from "../commands";

import type { KeyPress } from "./send-intent";

export type MenuEffects = {
  readonly onDraftChange: (value: string) => void;
  readonly onSend: (text: string) => void;
};

const NO_ITEMS: readonly CommandSpec[] = [];

/** The part of a key event that the menu and the send key read. */
export const pressOf = (
  event: KeyboardEvent<HTMLTextAreaElement>,
): KeyPress & MenuPress => ({
  ctrlKey: event.ctrlKey,
  isComposing: event.nativeEvent.isComposing,
  key: event.key,
  metaKey: event.metaKey,
  shiftKey: event.shiftKey,
});

const applyPick = (result: MenuPick, effects: MenuEffects) => {
  if (result.kind === "run") effects.onSend(result.text);
  else effects.onDraftChange(result.draft);
};

/**
 * The state of the command menu over the field: the highlighted row and
 * whether the person closed the menu. `onKey` takes the keys the menu owns and
 * reports whether it did, so the field keeps the rest.
 */
export const useCommandMenu = (
  draft: string,
  reach: Reach,
  effects: MenuEffects,
) => {
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<string>();
  const items = closedAt === draft ? NO_ITEMS : menuOf(draft, reach);
  const row = rowOf(active, items.length);
  const pick = (spec: CommandSpec) => {
    applyPick(pickOf(spec), effects);
    setActive(0);
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const step = menuStepOf(pressOf(event), items, row);
    if (step === undefined) return false;
    event.preventDefault();
    if (step.kind === "dismiss") setClosedAt(draft);
    else if (step.kind === "pick") pick(step.spec);
    else setActive(step.row);
    return true;
  };
  const onChange = (value: string) => {
    setActive(0);
    effects.onDraftChange(value);
  };
  return { active: row, items, onChange, onKey, pick };
};
