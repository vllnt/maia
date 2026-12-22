import { type KeyboardEvent, useState } from "react";

import type { HarnessCommands } from "../../../chat-tools";
import {
  type MenuItem,
  menuOf,
  type MenuPick,
  type MenuPress,
  menuStepOf,
  pickOf,
  type Reach,
  rowOf,
} from "../../commands";
import type { KeyPress } from "../send-intent";

export type MenuEffects = {
  readonly onDraftChange: (value: string) => void;
  readonly onSend: (text: string) => void;
};

/** What the menu lists: Maia's commands in reach, then the Session executor's. */
export type MenuSource = {
  readonly harness?: HarnessCommands | undefined;
  readonly reach: Reach;
};

const NO_ITEMS: readonly MenuItem[] = [];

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

/** Runs or completes a picked row, then tells `after` whether it ran; a refused row takes no pick. */
export const pickWith =
  (effects: MenuEffects, after: (ran: boolean) => void) => (item: MenuItem) => {
    const picked = pickOf(item);
    if (picked === undefined) return;
    applyPick(picked, effects);
    after(picked.kind === "run");
  };

/**
 * The state of the command menu over the field: the highlighted row and
 * whether the person closed it, or ran a row, at this draft (a run keeps
 * its line until the Node takes it, and the shut menu never covers its
 * Run). `onKey` takes the keys the menu owns and reports whether it did,
 * so the field keeps the rest. A refused executor command's row takes the
 * key and does nothing.
 */
export const useCommandMenu = (
  draft: string,
  { harness, reach }: MenuSource,
  effects: MenuEffects,
) => {
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<string>();
  const items = closedAt === draft ? NO_ITEMS : menuOf(draft, reach, harness);
  const row = rowOf(active, items.length);
  const pick = pickWith(effects, (ran) => {
    setActive(0);
    if (ran) setClosedAt(draft);
  });
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const step = menuStepOf(pressOf(event), items, row);
    if (step === undefined) return false;
    event.preventDefault();
    if (step.kind === "dismiss") setClosedAt(draft);
    else if (step.kind === "pick") pick(step.item);
    else setActive(step.row);
    return true;
  };
  const onChange = (value: string) => {
    setActive(0);
    effects.onDraftChange(value);
  };
  return { active: row, items, onChange, onKey, pick };
};
