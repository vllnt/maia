import { useEffect, useState } from "react";

import type { Approval, InboxItem } from "@maiaos/sdk";

import type { Fault } from "../../host/index.js";
import { FaultNotice, Loading } from "../../records/index.js";
import { Heading, Moment } from "../../screens/index.js";

import { ApprovalDetail } from "./detail.js";
import { useFocusWhen } from "./focus.js";
import { MustReadDetail, MustReadRow } from "./must-read.js";
import { NotificationPrompt } from "./notifications/index.js";
import {
  askersOf,
  nameOf,
  type SessionLabels,
  useSessionLabels,
} from "./session-labels.js";
import {
  type ApprovalsSnapshot,
  type ApprovalsState,
  INBOX_POLL_SECONDS,
} from "./use-approvals.js";
import { useWatch } from "./watch.js";
import { kindLabel, STATUS_LABEL } from "./words.js";

const STALE_TEXT: Readonly<Record<Fault, string>> = {
  denied: "The Node refused the latest read, so this list may be out of date.",
  not_found: "The Node no longer holds this list, so it may be out of date.",
  offline:
    "The Node did not answer the latest read, so this list may be out of date.",
  unavailable: "The Node no longer serves this list, so it may be out of date.",
};

/** What a person opens from the Inbox: a request to answer, or a text to read. */
type Opened = { readonly approval: Approval } | { readonly item: InboxItem };

const idOf = (opened: Opened): string =>
  "approval" in opened ? opened.approval.approvalId : opened.item.itemId;

const atOf = (opened: Opened): string =>
  "approval" in opened ? opened.approval.createdAt : opened.item.createdAt;

/** The requests and the texts to read, newest first. */
const rowsOf = (
  items: readonly Approval[],
  mustRead: readonly InboxItem[],
): readonly Opened[] =>
  [
    ...items.map((approval) => ({ approval })),
    ...mustRead.map((item) => ({ item })),
  ].toSorted((left, right) => atOf(right).localeCompare(atOf(left)));

const ApprovalRow = ({
  approval,
  focus,
  labels,
  onSelect,
  selected,
}: {
  readonly approval: Approval;
  readonly focus: boolean;
  readonly labels: SessionLabels;
  readonly onSelect: (opened: Opened) => void;
  readonly selected: boolean;
}) => {
  const row = useFocusWhen<HTMLButtonElement>(focus);
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        className="inbox-row"
        onClick={() => {
          onSelect({ approval });
        }}
        ref={row}
        type="button"
      >
        <span className="inbox-row-head">
          <span className="inbox-row-kind">{kindLabel(approval.kind)}</span>
          <span className="inbox-state" data-state={approval.status}>
            {STATUS_LABEL[approval.status]}
          </span>
        </span>
        <span className="inbox-row-summary">{approval.summary}</span>
        <span className="inbox-row-fact">
          From {nameOf(labels, approval.sessionId)} ({approval.executor})
        </span>
        <span className="inbox-row-fact">
          Asked <Moment iso={approval.createdAt} />
        </span>
      </button>
    </li>
  );
};

/** Why the list may be out of date or short: a failed read, missing texts, a full page. */
const Notices = ({
  state: { stale, textsFault, truncated },
}: {
  readonly state: ApprovalsSnapshot;
}) => (
  <>
    {stale === undefined ? null : (
      <p className="notice" data-state="offline" role="status">
        {STALE_TEXT[stale]}
      </p>
    )}
    {textsFault === undefined ? null : (
      <p className="notice" data-state="offline" role="status">
        The Node did not list the texts to read, so some may be missing.
      </p>
    )}
    {truncated ? (
      <p className="notice" data-state="truncated" role="status">
        The Node may hold more requests or texts than this list shows.
      </p>
    ) : null}
  </>
);

/**
 * The requests and must-read texts of a state, newest first: a list of
 * buttons, an empty state, or why there is none. The row of `focusId` takes
 * focus, for the person who came back to the list from that request.
 */
export const ApprovalListView = ({
  focusId,
  labels,
  onSelect,
  selectedId,
  state,
}: {
  readonly focusId?: string;
  readonly labels: SessionLabels;
  readonly onSelect: (opened: Opened) => void;
  readonly selectedId?: string;
  readonly state: ApprovalsState;
}) => {
  if (state.status === "loading") return <Loading what="requests" />;
  if (state.status !== "ready")
    return (
      <FaultNotice
        fault={state.status}
        unavailable="The Node must serve approval.list."
      />
    );
  const { items, mustRead } = state.value;
  const rows = rowsOf(items, mustRead);
  return (
    <>
      <Notices state={state.value} />
      {rows.length === 0 ? (
        <p className="empty">Nothing waiting.</p>
      ) : (
        <ul aria-label="Requests waiting" className="inbox-list">
          {rows.map((row) =>
            "approval" in row ? (
              <ApprovalRow
                approval={row.approval}
                focus={idOf(row) === focusId}
                key={idOf(row)}
                labels={labels}
                onSelect={onSelect}
                selected={idOf(row) === selectedId}
              />
            ) : (
              <MustReadRow
                focus={idOf(row) === focusId}
                item={row.item}
                key={idOf(row)}
                labels={labels}
                onSelect={(item) => {
                  onSelect({ item });
                }}
                selected={idOf(row) === selectedId}
              />
            ),
          )}
        </ul>
      )}
    </>
  );
};

const NOTHING: readonly Opened[] = [];

/** The Sessions the rows name, so each shows its title. */
const askersOfRows = (rows: readonly Opened[]): readonly string[] =>
  askersOf(
    rows.map((row) =>
      "approval" in row
        ? row.approval
        : { sessionId: row.item.sessionId ?? "" },
    ),
  );

/** The request or text a person opened, after the way back to the list. */
const OpenedView = ({
  labels,
  onBack,
  onChanged,
  opened,
}: {
  readonly labels: SessionLabels;
  readonly onBack: () => void;
  /** Reads the list again: after an answer or a mark. */
  readonly onChanged: () => void;
  readonly opened: Opened;
}) => (
  <>
    <button className="inbox-back" onClick={onBack} type="button">
      Back to Inbox
    </button>
    {"approval" in opened ? (
      <ApprovalDetail
        approvalId={opened.approval.approvalId}
        focusHeading
        key={idOf(opened)}
        labels={labels}
        onAnswered={onChanged}
      />
    ) : (
      <MustReadDetail
        focusHeading
        item={opened.item}
        key={idOf(opened)}
        labels={labels}
        onSettled={onChanged}
      />
    )}
  </>
);

/**
 * The Inbox screen: what the workers of the Node wait on a person for, and
 * the texts its Sessions posted for them to read, newest first, and a way to
 * read and answer or mark read each. The panel's `InboxWatch` reads the
 * list and opens the request a notification names.
 */
export const InboxScreen = () => {
  const { refresh, requested, settleRequest, state } = useWatch();
  const [opened, setOpened] = useState<Opened | undefined>();
  const [returnedId, setReturnedId] = useState<string | undefined>();
  const listed =
    state.status === "ready"
      ? rowsOf(state.value.items, state.value.mustRead)
      : NOTHING;
  const openedApproval =
    opened !== undefined && "approval" in opened ? opened.approval : undefined;
  if (requested !== undefined && requested !== openedApproval) {
    setReturnedId(undefined);
    setOpened({ approval: requested });
  }
  useEffect(() => {
    if (requested !== undefined) settleRequest();
  }, [requested, settleRequest]);
  const labels = useSessionLabels(
    askersOfRows(opened === undefined ? listed : [...listed, opened]),
  );
  return (
    <>
      <Heading
        summary={`What the workers of this Node wait on a person for, and what its Sessions posted to read, read again every ${String(INBOX_POLL_SECONDS)} seconds.`}
        title="Inbox"
      />
      <NotificationPrompt />
      <div
        className="inbox-layout"
        data-view={opened === undefined ? "list" : "detail"}
      >
        <div className="inbox-list-pane">
          <ApprovalListView
            labels={labels}
            onSelect={(row) => {
              setReturnedId(undefined);
              setOpened(row);
            }}
            state={state}
            {...(returnedId === undefined ? {} : { focusId: returnedId })}
            {...(opened === undefined ? {} : { selectedId: idOf(opened) })}
          />
        </div>
        <div className="inbox-detail-pane">
          {opened === undefined ? (
            <p className="empty">Choose a request to read it.</p>
          ) : (
            <OpenedView
              labels={labels}
              onBack={() => {
                setReturnedId(idOf(opened));
                setOpened(undefined);
              }}
              onChanged={refresh}
              opened={opened}
            />
          )}
        </div>
      </div>
    </>
  );
};
