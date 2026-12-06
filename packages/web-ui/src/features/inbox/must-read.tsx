import { useEffect, useMemo } from "react";

import type {
  InboxItem,
  InboxSettleResult,
  InboxShowResult,
  LocalNodeClient,
} from "@maiaos/sdk";

import {
  busyText,
  type CommandCall,
  type CommandFailure,
  type CommandHandle,
  type CommandState,
  useCommand,
} from "../../command/index.js";
import { readOnce, useHost } from "../../host/index.js";
import {
  FaultNotice,
  type Loaded,
  Loading,
  useLoaded,
} from "../../records/index.js";
import { Meta, Moment } from "../../screens/index.js";

import { useFocusWhen } from "./focus.js";
import { nameOf, type SessionLabels } from "./session-labels.js";

/** What the Inbox calls a text a Session posted for its person (MUSTREAD-1). */
export const MUST_READ_LABEL = "Must read";

/** The Session a must-read item names: the Node requires one for the kind. */
const askerOf = ({ sessionId }: InboxItem): string => sessionId ?? "";

/** One unread text in the Inbox list: its title, the Session that posted it and when. */
export const MustReadRow = ({
  focus,
  item,
  labels,
  onSelect,
  selected,
}: {
  readonly focus: boolean;
  readonly item: InboxItem;
  readonly labels: SessionLabels;
  readonly onSelect: (item: InboxItem) => void;
  readonly selected: boolean;
}) => {
  const row = useFocusWhen<HTMLButtonElement>(focus);
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        className="inbox-row"
        onClick={() => {
          onSelect(item);
        }}
        ref={row}
        type="button"
      >
        <span className="inbox-row-head">
          <span className="inbox-row-kind">{MUST_READ_LABEL}</span>
          <span className="inbox-state" data-state="pending">
            Unread
          </span>
        </span>
        <span className="inbox-row-summary">{item.title}</span>
        <span className="inbox-row-fact">
          From {nameOf(labels, askerOf(item))}
        </span>
        <span className="inbox-row-fact">
          Posted <Moment iso={item.createdAt} />
        </span>
      </button>
    </li>
  );
};

/**
 * The SDK call that marks a text read (`inbox.settle`) at the revision the
 * person read, under the command's ID: a retry sends the same ID, so the Node
 * records it once.
 */
export const settleRun =
  (client: LocalNodeClient) =>
  (
    { itemId, revision }: Pick<InboxItem, "itemId" | "revision">,
    { commandId, options }: CommandCall,
  ): Promise<InboxSettleResult> =>
    client.settleInboxItem(
      { commandId, expectedRevision: revision, itemId },
      options,
    );

const failureText = (failure: CommandFailure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "This text is gone or has changed on the Node, so it was not marked read. Go back to the Inbox and open it again.";
    case "denied":
      return "This session may not mark Inbox items read on this Node.";
    case "offline":
      return "The Node did not answer. Retry sends the same mark again, and the Node records it once.";
    case "invalid":
    case "unavailable":
    case "unknown":
      return failure.code === "approval_closed"
        ? "This text was already marked read."
        : "The Node could not mark this text read.";
  }
};

/** What the last Mark read came to, in the words a person reads. */
export const settleText = (state: CommandState<InboxSettleResult>): string => {
  switch (state.status) {
    case "done":
      return "Marked read. The Inbox no longer lists it.";
    case "failed":
      return failureText(state);
    case "idle":
      return "";
    case "running":
      return "Marking it read…";
  }
};

/** The item's Markdown as the Node holds it (`inbox.show`), shown as text, never as HTML. */
const TextView = ({ shown }: { readonly shown: Loaded<InboxShowResult> }) => {
  if (shown.status === "loading") return <Loading what="text" />;
  if (shown.status !== "ready")
    return (
      <FaultNotice
        fault={shown.status}
        unavailable="The Node must serve inbox.show."
      />
    );
  return (
    <section aria-label="The text to read">
      <pre className="inbox-request inbox-text">{shown.value.markdown}</pre>
    </section>
  );
};

/** Mark read, Retry after a mark the Node did not answer, and what the last mark came to. */
export const MarkRead = ({
  item,
  ready,
  settle,
}: {
  /** The item as the person read it: Mark read settles this revision. */
  readonly item: InboxItem;
  /** Whether the person has the text in front of them. */
  readonly ready: boolean;
  readonly settle: CommandHandle<InboxItem, InboxSettleResult>;
}) => {
  const { state } = settle;
  const lost = state.status === "failed" && state.reason === "offline";
  /** A mark that cannot succeed at this revision: the item changed, or someone already read it. */
  const closed =
    state.status === "failed" &&
    (state.reason === "conflict" ||
      ("code" in state && state.code === "approval_closed"));
  return (
    <div className="inbox-answer">
      <div className="inbox-actions">
        <button
          disabled={
            !ready ||
            closed ||
            state.status === "running" ||
            state.status === "done"
          }
          onClick={() => {
            if (lost) settle.retry();
            else settle.start(item);
          }}
          type="button"
        >
          {lost ? "Retry Mark read" : "Mark read"}
        </button>
      </div>
      <p className="inbox-status" data-status={state.status} role="status">
        {settleText(state)}
      </p>
    </div>
  );
};

/**
 * One must-read item: its title, the Session that posted it and when, and its
 * text. Mark read settles it at the revision read; `onSettled` then reads the
 * list again.
 */
export const MustReadDetail = ({
  focusHeading = false,
  item,
  labels,
  onSettled,
}: {
  readonly focusHeading?: boolean;
  readonly item: InboxItem;
  readonly labels: SessionLabels;
  readonly onSettled: () => void;
}) => {
  const { client } = useHost();
  const heading = useFocusWhen<HTMLHeadingElement>(focusHeading);
  const shown = useLoaded(
    useMemo(
      () =>
        readOnce((options) =>
          client.showInboxItem({ itemId: item.itemId }, options),
        ),
      [client, item.itemId],
    ),
  );
  const settle = useCommand(settleRun(client));
  const settled = settle.state;
  useEffect(() => {
    if (
      settled.status === "done" ||
      (settled.status === "failed" && settled.reason !== "offline")
    )
      onSettled();
  }, [onSettled, settled]);
  const read = shown.status === "ready" ? shown.value.item : item;
  return (
    <section aria-label={MUST_READ_LABEL} className="inbox-detail">
      <header className="inbox-header">
        <h2 ref={heading} tabIndex={-1}>
          {read.title}
        </h2>
        <p className="inbox-row-kind">{MUST_READ_LABEL}</p>
      </header>
      <Meta
        items={[
          ["From", nameOf(labels, askerOf(read))],
          ["Posted", <Moment iso={read.createdAt} key="posted" />],
        ]}
      />
      <TextView shown={shown} />
      <MarkRead item={read} ready={shown.status === "ready"} settle={settle} />
    </section>
  );
};
