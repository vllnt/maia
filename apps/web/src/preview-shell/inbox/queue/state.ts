"use client";

import { useEffect, useState } from "react";

import type { SessionRow } from "../..";
import { isTextField, onWindowKeyDown, usePreviewStore } from "../../frame";
import { listedSessionOf } from "../../session-card";
import type { InboxFilter, InboxItem } from "../model";
import {
  clampActive,
  inboxKeyOf,
  inboxViewOf,
  type TriageAction,
  triageItem,
} from "../model";

import type { Change } from "./detail";
import { inboxItemsOf } from "./queue";

/**
 * The items with the read marks the person set on this page: the frame's
 * waiting Sessions. Read and unread are the viewer's own marks; a Session
 * that stops waiting, or the person archives, leaves.
 */
const useItems = (workspaceId: string) => {
  const { data } = usePreviewStore();
  const [read, setRead] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const items = inboxItemsOf(data, workspaceId).map((item) => {
    const unread = read.get(item.id);
    return unread === undefined ? item : { ...item, unread };
  });
  const triage = (id: string, action: TriageAction) => {
    const [next] = triageItem(
      items.filter((item) => item.id === id),
      { action, id },
    );
    if (next === undefined) return;
    setRead((current) => new Map(current).set(id, next.unread));
  };
  return { items, triage };
};

/** The Inbox's state: the items, the tab, the active row and the phone's open detail. */
export const useInbox = (workspaceId: string, initialFilter: InboxFilter) => {
  const { items, triage } = useItems(workspaceId);
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  const [active, setActive] = useState(0);
  const [phoneDetail, setPhoneDetail] = useState(false);
  const view = inboxViewOf(items, filter);
  const index = clampActive(active, view.length);
  const choose = (next: InboxFilter) => {
    setFilter(next);
    setActive(0);
    setPhoneDetail(false);
  };
  return {
    act: triage,
    choose,
    current: view[index],
    filter,
    index,
    items,
    phoneDetail,
    setActive,
    setPhoneDetail,
    view,
  };
};

export type Inbox = ReturnType<typeof useInbox>;

/** What one triage key does to the Inbox. */
const runKey = (
  inbox: Inbox,
  action: NonNullable<ReturnType<typeof inboxKeyOf>>,
  {
    change,
    open,
  }: { readonly change: Change; readonly open: (item: InboxItem) => void },
) => {
  const { current, index, view } = inbox;
  if (current === undefined) return;
  switch (action) {
    case "next":
    case "previous": {
      const step = action === "next" ? 1 : -1;
      inbox.setActive(clampActive(index + step, view.length));
      return;
    }
    case "open":
      open(current);
      return;

    case "toggle-unread":
      inbox.act(current.id, "toggle-unread");
      return;

    case "archive":
    case "done":
    case "snooze":
      change(current, action);
      return;
  }
};

/** Whether a key press starts on a button or link that is not an Inbox row: Enter stays that control's own. */
const onControl = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("a, button, [role=menuitem]") !== null &&
  target.closest("[data-inbox-row]") === null;

/** j/k move, u unread, Enter opens, d done, h snooze, e archive: outside text fields, without modifiers. */
export const useTriageKeys = (
  inbox: Inbox,
  open: (item: InboxItem) => void,
  change: Change,
) => {
  useEffect(
    () =>
      onWindowKeyDown((event) => {
        const action = inboxKeyOf({
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          key: event.key,
          metaKey: event.metaKey,
          typing: isTextField(event.target),
        });
        if (action === undefined || inbox.current === undefined) return;
        if (action === "open" && onControl(event.target)) return;
        event.preventDefault();
        runKey(inbox, action, { change, open });
      }),
    [change, inbox, open],
  );
};

/** The Session an item names, as a prop, when the page lists it. */
export const sessionPropertyOf = (
  data: Parameters<typeof listedSessionOf>[0],
  { place }: InboxItem,
): { readonly session?: SessionRow } => {
  const session =
    place.sessionId === undefined
      ? undefined
      : listedSessionOf(data, place.sessionId);
  return session === undefined ? {} : { session };
};
