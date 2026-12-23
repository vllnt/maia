"use client";

import { useId } from "react";

import { Switch } from "@vllnt/ui";
import { GitMerge } from "lucide-react";

import {
  CAPS,
  type DockId,
  MERGE,
  META_TEXT,
  OpenOnGithubLink,
  PAD_X,
  PRIMARY,
  type PrMenuAction,
  ROW_TEXT,
  StatusGlyph,
  useDock,
} from "../dock";
import { FlowOutcome } from "../node-flow";
import { formatInstant } from "../settings";

import {
  MERGE_METHODS,
  type MergeFlow,
  type MergeMethod,
  type ReviewBook,
} from "./book";
import {
  ACTION_CLASS,
  Alert,
  BOX_CLASS,
  busyOf,
  type CardContext,
  checksOf,
  CODE_BAR,
  ERROR_CLASS,
  isBusy,
  METHODS,
  PRIMARY_CLASS,
  REVIEW,
  ROW_CLASS,
  SELECT_CLASS,
  ShipButton,
  shownOf,
} from "./card";
import { LiveChangesPane } from "./changes-pane";
import { checksToneOf, type PrBadge, stateOf } from "./pull-request";

const StatusBlock = ({
  book,
  pr,
}: {
  readonly book: ReviewBook;
  readonly pr: PrBadge;
}) => {
  const id = useId();
  const shown = shownOf(pr);
  const merge = shown ? MERGE[shown.mergeable] : undefined;
  const tone = checksToneOf(pr);
  const checks = checksOf(pr);
  const open = stateOf(pr) === "open";
  const watchWrite = book.writes.get(`watch:${pr.linkId}`);
  let hint = "The Node watches open pull requests alone.";
  if (pr.watching)
    hint =
      "The Node wakes this Session when checks fail or an allowed reviewer comments.";
  else if (open)
    hint = "Off: the Session hears nothing until you send a message.";
  return (
    <>
      <div className={ROW_CLASS}>
        {!shown && !pr.summaryError ? (
          <span>Not read yet: the Node polls the code host.</span>
        ) : null}
        {shown &&
        merge &&
        (shown.state === "open" || shown.state === "draft") ? (
          <span className={merge.tone}>{merge.label}</span>
        ) : null}
        {checks ? (
          <span className="inline-flex items-center gap-x-1">
            {tone ? <StatusGlyph status={tone} /> : null}
            {checks}
          </span>
        ) : null}
        {pr.summary?.review ? <span>{REVIEW[pr.summary.review]}</span> : null}
      </div>
      {[pr.summaryError, pr.pollError].filter(Boolean).map((text) => (
        <p className={ERROR_CLASS} key={text}>
          {text}
        </p>
      ))}
      <div className="mt-3 flex items-center justify-between gap-x-3">
        <label
          className={`${ROW_TEXT} ${PRIMARY} font-[var(--shell-fw-medium)]`}
          htmlFor={id}
        >
          Watch CI and fix
        </label>
        <Switch
          aria-describedby={`${id}-line`}
          checked={pr.watching}
          disabled={!open && !pr.watching}
          id={id}
          onCheckedChange={(watching) => {
            book.setWatching(pr, watching);
          }}
        />
      </div>
      <p className={`${META_TEXT} mt-1`} id={`${id}-line`}>
        {hint}
      </p>
      <Alert text={watchWrite?.status === "failed" ? watchWrite.text : ""} />
    </>
  );
};

export const TimelineView = ({ pr }: { readonly pr: PrBadge }) => {
  const checks = checksOf(pr);
  const detail = pr.observation
    ? `Head ${pr.observation.headSha.slice(0, 7)} · ${formatInstant(pr.observation.observedAt)}`
    : "";
  const updates = [
    checks ? `Checks: ${checks}${detail ? ` (${detail})` : ""}` : "",
    pr.summary?.review ? REVIEW[pr.summary.review] : "",
    pr.summaryError ?? "",
    pr.pollError ?? "",
  ].filter(Boolean);
  return (
    <div className={`${PAD_X} space-y-3 py-3`}>
      {updates.length === 0 ? (
        <p className={META_TEXT}>
          No status updates recorded from the code host yet.
        </p>
      ) : (
        <ul
          aria-label="Pull request status updates"
          className={`divide-y divide-[oklch(var(--shell-divider))] ${BOX_CLASS}`}
        >
          {updates.map((line) => (
            <li className={`${ROW_TEXT} ${PRIMARY} px-3 py-2`} key={line}>
              {line}
            </li>
          ))}
        </ul>
      )}
      <p className={META_TEXT}>
        Review comments, commits, and discussion threads open on GitHub.
      </p>
      <OpenOnGithubLink label="Open conversation on GitHub" url={pr.url} />
    </div>
  );
};

const PendingMergeBanner = ({
  busy,
  onReconcile,
}: {
  readonly busy: boolean;
  readonly onReconcile: () => void;
}) => (
  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
    <p className={META_TEXT}>
      A previous merge confirmation did not answer. Reconcile its receipt
      without starting a new merge.
    </p>
    <button
      className={PRIMARY_CLASS}
      disabled={busy}
      onClick={onReconcile}
      type="button"
    >
      <GitMerge aria-hidden="true" className="h-3.5 w-3.5" />
      {busy ? "Checking…" : "Check merge outcome"}
    </button>
  </div>
);

const MergeSection = ({
  canMerge,
  merge,
  method,
  onAskMerge,
  onMethod,
  onReconcile,
  pending,
}: {
  readonly canMerge: boolean;
  readonly merge: MergeFlow;
  readonly method: MergeMethod;
  readonly onAskMerge: () => void;
  readonly onMethod: (value: MergeMethod) => void;
  readonly onReconcile: () => void;
  readonly pending: boolean;
}) => {
  const busy = isBusy(merge.state.step);
  const blocked = !canMerge || busy;
  return (
    <section
      aria-label="Merge pull request"
      className={`${BOX_CLASS} mt-3 p-3`}
    >
      {pending ? (
        <PendingMergeBanner busy={busy} onReconcile={onReconcile} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Merge method"
          className={SELECT_CLASS}
          disabled={blocked}
          onChange={(event) => {
            onMethod(event.target.value as MergeMethod);
          }}
          value={method}
        >
          {MERGE_METHODS.map((value) => (
            <option key={value} value={value}>
              {METHODS[value]}
            </option>
          ))}
        </select>
        <button
          className={PRIMARY_CLASS}
          disabled={blocked}
          onClick={onAskMerge}
          type="button"
        >
          <GitMerge aria-hidden="true" className="h-3.5 w-3.5" />
          {busyOf(merge.state.step, "Merge", "Merging…")}
        </button>
      </div>
      <FlowOutcome className="mt-2" state={merge.state} />
    </section>
  );
};

type SummaryProps = {
  readonly canMerge: boolean;
  readonly context: CardContext;
  readonly method: MergeMethod;
  readonly onAskMerge: () => void;
  readonly onMethod: (value: MergeMethod) => void;
  readonly onReconcile: () => void;
  readonly onShip: () => void;
  readonly pending: boolean;
};

export const SummaryTab = (props: SummaryProps) => {
  const { book, merge, pr, ship } = props.context;
  const unlinked = book.writes.get(`unlink:${pr.linkId}`);
  return (
    <div className={`${PAD_X} py-3`}>
      <StatusBlock book={book} pr={pr} />
      <MergeSection
        canMerge={props.canMerge}
        merge={merge}
        method={props.method}
        onAskMerge={props.onAskMerge}
        onMethod={props.onMethod}
        onReconcile={props.onReconcile}
        pending={props.pending}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {ship ? <ShipButton onShip={props.onShip} ship={ship} /> : null}
        <OpenOnGithubLink url={pr.url} />
        <button
          aria-label={`Unlink pull request #${String(pr.number)}`}
          className={ACTION_CLASS}
          disabled={unlinked?.status === "sending"}
          onClick={() => {
            book.unlink(pr);
          }}
          type="button"
        >
          {unlinked?.status === "sending" ? "Unlinking…" : "Unlink"}
        </button>
      </div>
      {ship ? <FlowOutcome className="mt-1.5" state={ship.state} /> : null}
      <Alert text={unlinked?.status === "failed" ? unlinked.text : ""} />
    </div>
  );
};

export const menuActionsOf = (input: {
  readonly canMerge: boolean;
  readonly context: CardContext;
  readonly onMerge: () => void;
  readonly onReconcile: () => void;
  readonly onShip: () => void;
  readonly pending: boolean;
}): readonly PrMenuAction[] => {
  const { book, merge, pr, ship } = input.context;
  const unlinking =
    book.writes.get(`unlink:${pr.linkId}`)?.status === "sending";
  return [
    { label: "Refresh", onSelect: book.refresh },
    input.pending
      ? {
          disabled: isBusy(merge.state.step),
          label: "Check merge outcome",
          onSelect: input.onReconcile,
        }
      : {
          disabled: !input.canMerge || isBusy(merge.state.step),
          label: "Merge",
          onSelect: input.onMerge,
        },
    ...(ship
      ? [
          {
            disabled: isBusy(ship.state.step),
            label: "Ship",
            onSelect: input.onShip,
          },
        ]
      : []),
    {
      disabled: unlinking,
      label: unlinking ? "Unlinking…" : "Unlink",
      onSelect: () => {
        book.unlink(pr);
      },
    },
  ];
};

export const CodeTab = ({
  dock,
  sessionId,
}: {
  readonly dock: DockId;
  readonly sessionId: string;
}) => {
  const dockApi = useDock();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={CODE_BAR}>
        <h3 className={CAPS}>Session changes</h3>
        <button
          className={ACTION_CLASS}
          onClick={() => {
            dockApi.open("changes");
          }}
          type="button"
        >
          Open Changes pane
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <LiveChangesPane dock={dock} sessionId={sessionId} />
      </div>
    </div>
  );
};
