import { useEffect, useState } from "react";

import type { Approval } from "@maiaos/sdk";

import type { Fault } from "../../host/index.js";
import { FaultNotice, Loading } from "../../records/index.js";
import { Heading, Moment } from "../../screens/index.js";

import { ApprovalDetail } from "./detail.js";
import { useFocusWhen } from "./focus.js";
import { NotificationPrompt } from "./notifications/index.js";
import {
  askersOf,
  nameOf,
  type SessionLabels,
  useSessionLabels,
} from "./session-labels.js";
import {
  type ApprovalsState,
  INBOX_LIMIT,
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
  readonly onSelect: (approval: Approval) => void;
  readonly selected: boolean;
}) => {
  const row = useFocusWhen<HTMLButtonElement>(focus);
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        className="inbox-row"
        onClick={() => {
          onSelect(approval);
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

/**
 * The requests of a state, newest first as the Node sent them: a list of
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
  readonly onSelect: (approval: Approval) => void;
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
  const { items, stale, truncated } = state.value;
  return (
    <>
      {stale === undefined ? null : (
        <p className="notice" data-state="offline" role="status">
          {STALE_TEXT[stale]}
        </p>
      )}
      {truncated ? (
        <p className="notice" data-state="truncated" role="status">
          Showing the newest {INBOX_LIMIT} requests. The Node may hold more.
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="empty">Nothing waiting.</p>
      ) : (
        <ul aria-label="Requests waiting" className="inbox-list">
          {items.map((approval) => (
            <ApprovalRow
              approval={approval}
              focus={approval.approvalId === focusId}
              key={approval.approvalId}
              labels={labels}
              onSelect={onSelect}
              selected={approval.approvalId === selectedId}
            />
          ))}
        </ul>
      )}
    </>
  );
};

const NOTHING: readonly Approval[] = [];

/**
 * The Inbox screen: what the workers of the Node wait on a person for, newest
 * first, and a way to read and answer each. The panel's `InboxWatch` reads the
 * list and opens the request a notification names.
 */
export const InboxScreen = () => {
  const { refresh, requested, settleRequest, state } = useWatch();
  const [opened, setOpened] = useState<Approval | undefined>();
  const [returnedId, setReturnedId] = useState<string | undefined>();
  const listed = state.status === "ready" ? state.value.items : NOTHING;
  if (requested !== undefined && requested !== opened) {
    setReturnedId(undefined);
    setOpened(requested);
  }
  useEffect(() => {
    if (requested !== undefined) settleRequest();
  }, [requested, settleRequest]);
  const labels = useSessionLabels(
    askersOf(opened === undefined ? listed : [...listed, opened]),
  );
  return (
    <>
      <Heading
        summary={`What the workers of this Node wait on a person for, read again every ${String(INBOX_POLL_SECONDS)} seconds.`}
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
            onSelect={(approval) => {
              setReturnedId(undefined);
              setOpened(approval);
            }}
            state={state}
            {...(returnedId === undefined ? {} : { focusId: returnedId })}
            {...(opened === undefined ? {} : { selectedId: opened.approvalId })}
          />
        </div>
        <div className="inbox-detail-pane">
          {opened === undefined ? (
            <p className="empty">Choose a request to read it.</p>
          ) : (
            <>
              <button
                className="inbox-back"
                onClick={() => {
                  setReturnedId(opened.approvalId);
                  setOpened(undefined);
                }}
                type="button"
              >
                Back to Inbox
              </button>
              <ApprovalDetail
                approvalId={opened.approvalId}
                focusHeading
                key={opened.approvalId}
                labels={labels}
                onAnswered={refresh}
              />
            </>
          )}
        </div>
      </div>
    </>
  );
};
