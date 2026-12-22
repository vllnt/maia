"use client";

import {
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { isTextField } from "../../frame";
import type { HomeRow } from "../list";

import { type HomeKey, homeKeyOf, movedTo } from "./keys";

type Actions = {
  readonly onNew: () => void;
  readonly onOpen: (id: string) => void;
};

/** Adds `id` to the selection, or takes it out. */
const flipped = (selected: ReadonlySet<string>, id: string) => {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
};

/** What one Home key does, given the list's state. */
type KeyContext = Actions & {
  readonly count: number;
  readonly focusAt: (index: number) => void;
  /** The row the keys stand on, by index; -1 for none. */
  readonly index: number;
  readonly onSelect: (
    update: (selected: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  readonly rowId?: string;
};

const runKey = (key: HomeKey, context: KeyContext) => {
  const { count, focusAt, index, onNew, onOpen, onSelect, rowId } = context;
  switch (key) {
    case "first":
    case "last":
    case "next":
    case "previous":
      focusAt(movedTo(key, count, index));
      return;
    case "open":
      if (rowId !== undefined) onOpen(rowId);
      return;
    case "select":
      if (rowId !== undefined) onSelect((selected) => flipped(selected, rowId));
      return;
    case "clear":
      onSelect(() => new Set());
      return;
    case "new":
      onNew();
  }
};

/** The Home key of a press on the list; a button keeps Enter (Retry). */
const listKeyOf = (event: KeyboardEvent<HTMLElement>) => {
  const { target } = event;
  const key = homeKeyOf({ ...event, inTextField: isTextField(target) });
  return key === "open" && target instanceof HTMLButtonElement
    ? undefined
    : key;
};

/** Moves the keys and the focus to the row at an index. */
export const focuserOf =
  (
    ordered: readonly HomeRow[],
    links: ReadonlyMap<string, HTMLAnchorElement>,
    setActiveId: (id: string) => void,
  ) =>
  (index: number) => {
    const id = ordered[index]?.session.id;
    if (id === undefined) return;
    setActiveId(id);
    const link = links.get(id);
    if (link !== undefined) {
      link.focus();
      return;
    }
    // A row far from the viewport renders once the keys stand on it
    // (`keep`). A later key may have moved the keys on by then: the row
    // they stand on is the one Tab reaches.
    requestAnimationFrame(() => {
      const late = links.get(id);
      if (late?.tabIndex === 0) late.focus();
    });
  };

/** The list element, focused on arrival unless the person already focused something else. */
const useListFocus = () => {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body)
      list.current?.focus({ preventScroll: true });
  }, []);
  return list;
};

/**
 * Home's keyboard: the row the keys stand on, the selected rows, and the
 * list's key handler (`keys.ts` maps each press).
 */
export const useListKeys = (ordered: readonly HomeRow[], actions: Actions) => {
  const [activeId, setActiveId] = useState<string>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const links = useMemo(() => new Map<string, HTMLAnchorElement>(), []);
  const list = useListFocus();
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const key = listKeyOf(event);
    if (key === undefined) return;
    event.preventDefault();
    const index = ordered.findIndex(({ session }) => session.id === activeId);
    const rowId = ordered[index]?.session.id;
    runKey(key, {
      ...actions,
      count: ordered.length,
      focusAt: focuserOf(ordered, links, setActiveId),
      index,
      onSelect: setSelected,
      ...(rowId === undefined ? {} : { rowId }),
    });
  };
  return {
    activeId,
    handleKeyDown,
    links,
    list,
    selected,
    setActiveId,
    setSelected,
  };
};
