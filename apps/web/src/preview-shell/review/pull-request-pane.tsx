"use client";

import { useEffect, useRef, useState } from "react";

import {
  DIVIDER,
  type DockId,
  META_TEXT,
  MUTED,
  OpenOnGithubLink,
  PAD_X,
  PrHeader,
  PRIMARY,
  type PrTabId,
  PrTabs,
  ROW_TEXT,
  STATE,
} from "../dock";
import { FlowDialog, FlowOutcome } from "../node-flow";
import type { FlowControls, FlowState } from "../skills";

import {
  type MergeMethod,
  type MergeRequest,
  mergeTargetKey,
  pullRequestMerge,
  type ReviewBook,
  useSessionReview,
} from "./book";
import {
  type CardContext,
  headerOf,
  LinkForm,
  NOTE_CLASS,
  ReadFallback,
  ROW_CLASS,
  ShipButton,
  type ShipFlow,
  shownOf,
} from "./card";
import { type PrBadge, selectedLinkOf } from "./pull-request";
import { CodeTab, menuActionsOf, SummaryTab, TimelineView } from "./tabs";

const MAX_LINKS = 5;

type ActiveProps = {
  readonly context: CardContext;
  readonly dock: DockId;
  readonly method: MergeMethod;
  readonly now?: number;
  readonly onAskMerge: (request: MergeRequest) => void;
  readonly onMethod: (value: MergeMethod) => void;
  readonly onSelectLink: (linkId: string) => void;
  readonly onShip: () => void;
  readonly prs: readonly PrBadge[];
};

const FILL_SHEET = "flex min-h-0 flex-1 flex-col";

const FOLLOW_ROWS = "flex flex-col";

/**
 * One linked pull request: header, tabs and the link form. Code fills the
 * sheet and scrolls its own list; Summary and Timeline keep their height,
 * so the form follows their rows and the sheet scrolls, never laying the
 * form over them in a short window.
 */
const ActivePullRequest = (props: ActiveProps) => {
  const { book, merge, pr, sessionId } = props.context;
  const [tab, setTab] = useState<PrTabId>("summary");
  const canMerge = shownOf(pr)?.state === "open";
  const target = { number: pr.number, repository: pr.repository, sessionId };
  const pending = merge.hasPending(target);
  const handleAskMerge = () => {
    setTab("summary");
    props.onAskMerge({
      ...(pr.observation?.headSha
        ? { expectedHeadRevision: pr.observation.headSha }
        : {}),
      mergeMethod: props.method,
      ...target,
    });
  };
  const handleReconcile = () => {
    setTab("summary");
    merge.reconcile(target);
  };
  const handleShip = () => {
    setTab("summary");
    props.onShip();
  };
  return (
    <article
      aria-label={`Pull request #${String(pr.number)}`}
      className={tab === "code" ? FILL_SHEET : FOLLOW_ROWS}
    >
      <PrHeader
        actions={menuActionsOf({
          canMerge,
          context: props.context,
          onMerge: handleAskMerge,
          onReconcile: handleReconcile,
          onShip: handleShip,
          pending,
        })}
        activeLinkId={pr.linkId}
        data={headerOf(pr, props.now)}
        links={props.prs.map((item) => ({
          id: item.linkId,
          number: item.number,
        }))}
        onSelectLink={props.onSelectLink}
      />
      <PrTabs active={tab} onSelect={setTab}>
        {tab === "summary" ? (
          <SummaryTab
            canMerge={canMerge}
            context={props.context}
            method={props.method}
            onAskMerge={handleAskMerge}
            onMethod={props.onMethod}
            onReconcile={handleReconcile}
            onShip={handleShip}
            pending={pending}
          />
        ) : null}
        {tab === "timeline" ? <TimelineView pr={pr} /> : null}
        {tab === "code" ? (
          <CodeTab dock={props.dock} sessionId={sessionId} />
        ) : null}
      </PrTabs>
      {props.prs.length < MAX_LINKS ? (
        <LinkForm book={book} sessionId={sessionId} />
      ) : null}
    </article>
  );
};

const useRefreshOnDone = (state: FlowState, refresh?: () => void) => {
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (state.step === "done" && seen.current !== state.text) {
      seen.current = state.text;
      refresh?.();
    }
  }, [refresh, state]);
};

const IDLE_STATE: FlowState = { step: "idle" };

const NOOP = () => {
  // Stale confirmation targets cannot confirm.
};

const useGuardedDialog = (
  flow: FlowControls | undefined,
  activeKey: string | undefined,
  askedKey: string | undefined,
): FlowControls | undefined => {
  const live =
    flow?.state.step === "previewing" || flow?.state.step === "review";
  const valid = activeKey !== undefined && askedKey === activeKey;
  useEffect(() => {
    if (flow && live && !valid) flow.onCancel();
  }, [flow, live, valid]);
  if (!flow) return;
  return live && !valid
    ? { ...flow, onConfirm: NOOP, state: IDLE_STATE }
    : flow;
};

const EmptyPullRequests = ({
  book,
  onShip,
  sessionId,
  ship,
}: {
  readonly book: ReviewBook;
  readonly onShip: () => void;
  readonly sessionId: string;
  readonly ship?: ShipFlow;
}) => (
  <>
    <div className={`${PAD_X} py-3`}>
      <p className={META_TEXT}>
        No pull request links to this Session yet. Ship this Session to open a
        pull request, or link an existing one below.
      </p>
      {ship ? (
        <div className="mt-3">
          <ShipButton onShip={onShip} ship={ship} />
          <FlowOutcome className="mt-1.5" state={ship.state} />
        </div>
      ) : null}
    </div>
    <LinkForm book={book} sessionId={sessionId} />
  </>
);

const activeKeyOf = (
  activePr: PrBadge | undefined,
  sessionId: string | undefined,
  method: MergeMethod,
) =>
  activePr && sessionId
    ? mergeTargetKey({
        ...(activePr.observation?.headSha
          ? { headSha: activePr.observation.headSha }
          : {}),
        linkId: activePr.linkId,
        method,
        sessionId,
      })
    : undefined;

type LivePullRequestProps = {
  readonly dock?: DockId;
  readonly now?: number;
  readonly sessionId?: string;
  readonly ship?: ShipFlow;
};

export const LivePullRequestPane = ({
  dock = "right",
  now,
  sessionId,
  ship,
}: LivePullRequestProps) => {
  const { book, review } = useSessionReview(sessionId);
  const merge = pullRequestMerge.useChange();
  const [selectedId, setSelectedId] = useState<string>();
  const [method, setMethod] = useState<MergeMethod>("squash");
  const [mergeKey, setMergeKey] = useState<string>();
  const [shipKey, setShipKey] = useState<string>();
  const read = review?.pullRequests;
  const ready = book && sessionId && read?.status === "ready";
  const activePr = ready ? selectedLinkOf(read.value, selectedId) : undefined;
  const activeKey = activeKeyOf(activePr, sessionId, method);
  const mergeDialog = useGuardedDialog(merge, activeKey, mergeKey);
  const shipDialog = useGuardedDialog(ship, sessionId, shipKey);
  useRefreshOnDone(merge.state, book?.refresh);
  useRefreshOnDone(ship?.state ?? IDLE_STATE, book?.refresh);
  if (!ready)
    return (
      <ReadFallback
        label="pull request"
        {...(read ? { read } : {})}
        sessionId={sessionId ?? ""}
      />
    );
  const handleAskMerge = (request: MergeRequest) => {
    setMergeKey(activeKey);
    merge.ask(request);
  };
  const handleShip = () => {
    setShipKey(sessionId);
    ship?.ask({ sessionId });
  };
  const context = activePr
    ? { book, merge, pr: activePr, sessionId, ...(ship ? { ship } : {}) }
    : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto pb-3">
      {context ? (
        <ActivePullRequest
          context={context}
          dock={dock}
          method={method}
          {...(now === undefined ? {} : { now })}
          onAskMerge={handleAskMerge}
          onMethod={setMethod}
          onSelectLink={setSelectedId}
          onShip={handleShip}
          prs={read.value}
        />
      ) : (
        <EmptyPullRequests
          book={book}
          onShip={handleShip}
          sessionId={sessionId}
          {...(ship ? { ship } : {})}
        />
      )}
      {mergeDialog ? <FlowDialog controls={mergeDialog} label="Merge" /> : null}
      {shipDialog ? <FlowDialog controls={shipDialog} label="Ship" /> : null}
    </div>
  );
};

export const LiveLinkedPullRequestsPane = ({
  sessionId,
}: {
  readonly sessionId?: string;
}) => {
  const read = useSessionReview(sessionId).review?.pullRequests;
  if (!sessionId || read?.status !== "ready")
    return (
      <ReadFallback
        label="linked pull requests"
        {...(read ? { read } : {})}
        sessionId={sessionId ?? ""}
      />
    );
  if (read.value.length === 0)
    return (
      <p className={NOTE_CLASS}>No pull request links to this Session yet.</p>
    );
  return (
    <ul
      aria-label="Linked pull requests"
      className="h-full min-h-0 overflow-y-auto"
    >
      {read.value.map((pr) => {
        const shown = shownOf(pr);
        const state = shown ? STATE[shown.state] : undefined;
        return (
          <li className={`${PAD_X} ${DIVIDER} border-b py-2.5`} key={pr.linkId}>
            <h2
              className={`${PRIMARY} truncate font-mono text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)]`}
            >
              {pr.repository} <span className={MUTED}>#{pr.number}</span>
            </h2>
            {pr.summary ? (
              <p className={`${ROW_TEXT} ${PRIMARY} mt-1 break-words`}>
                {pr.summary.title}
              </p>
            ) : null}
            <div className={`${ROW_CLASS} mt-1.5`}>
              {state ? <span className={state.tone}>{state.label}</span> : null}
              <OpenOnGithubLink url={pr.url} />
            </div>
          </li>
        );
      })}
    </ul>
  );
};
