import { useEffect, useState } from "react";

import type { Approval, InboxItem } from "@maiaos/sdk";

import type { Fault } from "../../../host/index.js";
import { FaultNotice, Loading } from "../../../records/index.js";
import { Heading, Moment } from "../../../screens/index.js";
import { useFocusWhen } from "../decision/index.js";
import { ApprovalDetail } from "../detail/index.js";
import { MUST_READ_LABEL, MustReadDetail } from "../detail/index.js";
import { NotificationPrompt } from "../notifications/index.js";
import { PROPOSAL_LABEL, ProposalDetail } from "../proposal/index.js";
import {
  askersOf,
  nameOf,
  type SessionLabels,
  useSessionLabels,
} from "../session-labels/index.js";
import { kindLabel, STATUS_LABEL } from "../session-labels/index.js";

import {
  type ApprovalsSnapshot,
  type ApprovalsState,
  INBOX_POLL_SECONDS,
} from "./use-approvals.js";
import { useWatch } from "./watch.js";

const STALE_TEXT: Readonly<Record<Fault, string>> = {
  denied: "The Node refused the latest read, so this list may be out of date.",
  not_found: "The Node no longer holds this list, so it may be out of date.",
  offline:
    "The Node did not answer the latest read, so this list may be out of date.",
  unavailable: "The Node no longer serves this list, so it may be out of date.",
};

/**
 * What a person opens from the Inbox: a request to answer, or an Inbox item:
 * a text to read (`must_read`) or a bot's proposal to decide (`confirmation`).
 */
type Opened = { readonly approval: Approval } | { readonly item: InboxItem };

const idOf = (opened: Opened): string =>
  "approval" in opened ? opened.approval.approvalId : opened.item.itemId;

const atOf = (opened: Opened): string =>
  "approval" in opened ? opened.approval.createdAt : opened.item.createdAt;

/** The requests, the texts to read and the bots' proposals, newest first. */
const rowsOf = ({
  items,
  mustRead,
  proposals,
}: Pick<
  ApprovalsSnapshot,
  "items" | "mustRead" | "proposals"
>): readonly Opened[] =>
  [
    ...items.map((approval) => ({ approval })),
    ...[...mustRead, ...proposals].map((item) => ({ item })),
  ].toSorted((left, right) => atOf(right).localeCompare(atOf(left)));

/** What a row shows of an Inbox item: a bot's proposal names the bot, a text its Session. */
const itemWordsOf = (item: InboxItem, labels: SessionLabels) =>
  item.kind === "confirmation"
    ? {
        at: "Proposed",
        from: item.botName ?? "A bot",
        kind: PROPOSAL_LABEL,
        state: "pending",
        status: "Waiting",
        summary: "An operation waits for your approval.",
      }
    : {
        at: "Posted",
        from: nameOf(labels, item.sessionId ?? ""),
        kind: MUST_READ_LABEL,
        state: "pending",
        status: "Unread",
        summary: item.title,
      };

/** What a row shows of a request, a text or a proposal: its kind, state, words, who and when. */
const wordsOf = (opened: Opened, labels: SessionLabels) =>
  "approval" in opened
    ? {
        at: "Asked",
        from: `${nameOf(labels, opened.approval.sessionId)} (${opened.approval.executor})`,
        kind: kindLabel(opened.approval.kind),
        state: opened.approval.status,
        status: STATUS_LABEL[opened.approval.status],
        summary: opened.approval.summary,
      }
    : itemWordsOf(opened.item, labels);

const Row = ({
  focus,
  labels,
  onSelect,
  opened,
  selected,
}: {
  readonly focus: boolean;
  readonly labels: SessionLabels;
  readonly onSelect: (opened: Opened) => void;
  readonly opened: Opened;
  readonly selected: boolean;
}) => {
  const row = useFocusWhen<HTMLButtonElement>(focus);
  const words = wordsOf(opened, labels);
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        className="inbox-row"
        onClick={() => {
          onSelect(opened);
        }}
        ref={row}
        type="button"
      >
        <span className="inbox-row-head">
          <span className="inbox-row-kind">{words.kind}</span>
          <span className="inbox-state" data-state={words.state}>
            {words.status}
          </span>
        </span>
        <span className="inbox-row-summary">{words.summary}</span>
        <span className="inbox-row-fact">From {words.from}</span>
        <span className="inbox-row-fact">
          {words.at} <Moment iso={atOf(opened)} />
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
        The Node did not list the texts to read or the proposals of bots, so
        some may be missing.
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
  const rows = rowsOf(state.value);
  return (
    <>
      <Notices state={state.value} />
      {rows.length === 0 ? (
        <p className="empty">Nothing waiting.</p>
      ) : (
        <ul aria-label="Requests waiting" className="inbox-list">
          {rows.map((row) => (
            <Row
              focus={idOf(row) === focusId}
              key={idOf(row)}
              labels={labels}
              onSelect={onSelect}
              opened={row}
              selected={idOf(row) === selectedId}
            />
          ))}
        </ul>
      )}
    </>
  );
};

const NOTHING: readonly Opened[] = [];

/** The Sessions the rows name, so each shows its title: a proposal names a bot, not a Session. */
const askersOfRows = (rows: readonly Opened[]): readonly string[] =>
  askersOf(
    rows.flatMap((row) => {
      if ("approval" in row) return [row.approval];
      const { kind, sessionId } = row.item;
      return kind === "must_read" && sessionId !== undefined
        ? [{ sessionId }]
        : [];
    }),
  );

/** The Inbox item a person opened: a bot's proposal, or a text to read. */
const ItemView = ({
  item,
  labels,
  onChanged,
}: {
  readonly item: InboxItem;
  readonly labels: SessionLabels;
  readonly onChanged: () => void;
}) =>
  item.kind === "confirmation" ? (
    <ProposalDetail focusHeading itemId={item.itemId} onDecided={onChanged} />
  ) : (
    <MustReadDetail
      focusHeading
      item={item}
      labels={labels}
      onSettled={onChanged}
    />
  );

/** The request, text or proposal a person opened, after the way back to the list. */
const OpenedView = ({
  labels,
  onBack,
  onChanged,
  opened,
}: {
  readonly labels: SessionLabels;
  readonly onBack: () => void;
  /** Reads the list again: after an answer, a decision or a mark. */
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
      <ItemView
        item={opened.item}
        key={idOf(opened)}
        labels={labels}
        onChanged={onChanged}
      />
    )}
  </>
);

/**
 * The Inbox screen: what the workers of the Node wait on a person for, the
 * operations bots outside it propose, and the texts its Sessions posted for
 * them to read, newest first, and a way to read and answer, decide or mark
 * read each. The panel's `InboxWatch` reads the
 * list and opens the request a notification names.
 */
export const InboxScreen = () => {
  const { refresh, requested, settleRequest, state } = useWatch();
  const [opened, setOpened] = useState<Opened | undefined>();
  const [returnedId, setReturnedId] = useState<string | undefined>();
  const listed = state.status === "ready" ? rowsOf(state.value) : NOTHING;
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
        summary={`What the workers of this Node wait on a person for, what bots propose to it, and what its Sessions posted to read, read again every ${String(INBOX_POLL_SECONDS)} seconds.`}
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
