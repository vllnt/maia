"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Switch } from "@vllnt/ui";
import { GitMerge, Send } from "lucide-react";

import { TOUCH_TARGET } from "../../rows";
import {
  CAPS,
  DIVIDER,
  type DockId,
  FOCUS_RING,
  MERGE,
  META_TEXT,
  MUTED,
  OpenOnGithubLink,
  PAD_X,
  type PrDisplayState,
  PrHeader,
  PRIMARY,
  type PrMenuAction,
  type PrTabId,
  PrTabs,
  ROW_TEXT,
  STATE,
  StatusGlyph,
  useDock,
} from "../dock";
import { type ChangeFlow, FlowDialog, FlowOutcome } from "../node-flow";
import { formatInstant, relativeText, SELECT, TONE_TEXT } from "../settings";
import type { FlowControls, FlowState } from "../skills";

import {
  MERGE_METHODS,
  type MergeFlow,
  type MergeMethod,
  type MergeRequest,
  mergeTargetKey,
  pullRequestMerge,
  type ReviewBook,
  type ReviewRead,
  useSessionReview,
} from "./book";
import { LiveChangesPane, PaneLoading } from "./changes-pane";
import {
  checksToneOf,
  type PrBadge,
  pullRequestRefOf,
  selectedLinkOf,
  stateOf,
} from "./pull-request";

const MAX_LINKS = 5;
const ERROR_TONE = TONE_TEXT.broken;
const ACTION_CLASS = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-8 items-center justify-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] ${PRIMARY} hover:bg-[oklch(var(--shell-row-hover))] disabled:cursor-not-allowed disabled:opacity-50`;
const PRIMARY_CLASS = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-8 items-center justify-center gap-x-1.5 rounded-[var(--radius-control)] bg-[oklch(var(--shell-text-primary))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary)/0.9)] disabled:cursor-not-allowed disabled:opacity-50`;
const INPUT_CLASS = `${FOCUS_RING} h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-canvas))] px-2.5 font-mono text-[length:var(--shell-fs-row)] ${PRIMARY} placeholder:text-[oklch(var(--shell-text-muted))]`;
const BOX_CLASS =
  "rounded-[var(--radius-surface)] border border-[oklch(var(--shell-divider))]";
const SELECT_CLASS = `${SELECT} ${TOUCH_TARGET} h-8 min-w-0 flex-1 text-[length:var(--shell-fs-meta)]`;
const ROW_CLASS = `${META_TEXT} flex flex-wrap items-center gap-x-3 gap-y-1`;
const NOTE_CLASS = `${META_TEXT} ${PAD_X} py-3`;
const ERROR_CLASS = `${META_TEXT} ${ERROR_TONE} mt-1`;
const CODE_BAR = `${PAD_X} ${DIVIDER} flex shrink-0 items-center justify-between gap-2 border-b py-2`;
const CHECKS = {
  failing: "Checks failing",
  passing: "Checks passing",
  pending: "Checks pending",
} as const;
const REVIEW = {
  approved: "Approved",
  ["changes_requested"]: "Changes requested",
  ["review_required"]: "Review required",
} as const;
const METHODS: Readonly<Record<MergeMethod, string>> = {
  merge: "Create merge commit",
  rebase: "Rebase and merge",
  squash: "Squash and merge",
};

type ShipFlow = ChangeFlow<{ readonly sessionId: string }>;
type CardContext = {
  readonly book: ReviewBook;
  readonly merge: MergeFlow;
  readonly pr: PrBadge;
  readonly sessionId: string;
  readonly ship?: ShipFlow;
};

const isBusy = (step: FlowState["step"]) =>
  step === "previewing" || step === "confirming";
const busyOf = (step: FlowState["step"], verb: string, ing: string) => {
  if (step === "previewing") return "Asking the Node…";
  return step === "confirming" ? ing : verb;
};
const shownOf = (
  pr: PrBadge,
):
  | undefined
  | {
      readonly mergeable: keyof typeof MERGE;
      readonly state: PrDisplayState;
    } => {
  if (pr.observation) return pr.observation;
  if (!pr.summary) return;
  return {
    mergeable: pr.summary.mergeable ?? "unknown",
    state:
      pr.summary.draft && pr.summary.state === "open"
        ? "draft"
        : pr.summary.state,
  };
};
const checksOf = (pr: PrBadge) => {
  const counts = pr.observation?.checks;
  if (counts)
    return `${String(counts.passed)} passed, ${String(counts.failed)} failing, ${String(counts.pending)} pending`;
  return pr.summary?.checks ? CHECKS[pr.summary.checks] : undefined;
};
const headerOf = (pr: PrBadge, now?: number) => {
  const shown = shownOf(pr);
  const updatedAt = pr.summary?.updatedAt;
  let updatedLabel: string | undefined;
  if (updatedAt)
    updatedLabel =
      now && now > 0
        ? (relativeText(updatedAt, now) ?? formatInstant(updatedAt))
        : formatInstant(updatedAt);
  return {
    number: pr.number,
    repository: pr.repository,
    ...(shown ? { state: shown.state } : {}),
    ...(pr.summary?.title ? { title: pr.summary.title } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(updatedLabel ? { updatedLabel } : {}),
    url: pr.url,
  };
};
const linkHintOf = (text: string, valid: boolean, hasConnection: boolean) =>
  text.trim() !== "" && !valid
    ? "That is not a pull request: use owner/name#12 or its address."
    : `The Node reads its state and checks${hasConnection ? "" : " through this computer's gh"}; watching stays off until you turn it on.`;

const Alert = ({ text = "" }: { readonly text?: string }) =>
  text ? (
    <p className={ERROR_CLASS} role="alert">
      {text}
    </p>
  ) : null;
const ShipButton = ({
  onShip,
  ship,
}: {
  readonly onShip: () => void;
  readonly ship: ShipFlow;
}) => (
  <button
    className={ACTION_CLASS}
    disabled={isBusy(ship.state.step)}
    onClick={onShip}
    type="button"
  >
    <Send aria-hidden="true" className="h-3.5 w-3.5" />
    {busyOf(ship.state.step, "Ship session", "Shipping…")}
  </button>
);

const ReadFallback = ({
  label,
  read,
  sessionId = "",
}: {
  readonly label: string;
  readonly read?: ReviewRead<readonly PrBadge[]>;
  readonly sessionId?: string;
}) => {
  if (!sessionId)
    return <p className={NOTE_CLASS}>Open a Session to see its {label}.</p>;
  if (!read || read.status === "loading")
    return <PaneLoading label={`Reading the ${label}`} />;
  if (read.status === "none")
    return (
      <p className={NOTE_CLASS}>
        This Session has no worktree of its own, so it has no branch to open a
        pull request from.
      </p>
    );
  return read.status === "failed" ? (
    <p className={NOTE_CLASS}>{read.text}</p>
  ) : null;
};

type LinkProps = { readonly book: ReviewBook; readonly sessionId: string };
const LinkForm = ({ book, sessionId }: LinkProps) => {
  const id = useId();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string>();
  const write = book.writes.get(`link:${sessionId}`);
  const connections = book.connections ?? [];
  const connectionId = picked ?? connections[0]?.id;
  const ref = pullRequestRefOf(text);
  const sending = write?.status === "sending";
  return (
    <form
      aria-label="Link an existing pull request"
      className={`${PAD_X} ${DIVIDER} border-t py-3`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ref || sending) return;
        book.link(sessionId, connectionId, ref);
        setText("");
      }}
    >
      <label className={`${CAPS} block`} htmlFor={id}>
        Link existing pull request
      </label>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
        <input
          aria-describedby={`${id}-hint`}
          className={INPUT_CLASS}
          id={id}
          onChange={(event) => {
            setText(event.target.value);
          }}
          placeholder="owner/name#12 or the pull request's address"
          value={text}
        />
        <button
          className={PRIMARY_CLASS}
          disabled={!ref || sending}
          type="submit"
        >
          {sending ? "Linking…" : "Link"}
        </button>
      </div>
      {connections.length >= 2 ? (
        <select
          aria-label="Code-host connection"
          className={`${SELECT} mt-2 h-8 text-[length:var(--shell-fs-meta)]`}
          onChange={(event) => {
            setPicked(event.target.value);
          }}
          value={connectionId ?? ""}
        >
          {connections.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      ) : null}
      <p className={`${META_TEXT} mt-1.5`} id={`${id}-hint`}>
        {linkHintOf(text, ref !== undefined, connectionId !== undefined)}
      </p>
      <Alert text={write?.status === "failed" ? write.text : ""} />
    </form>
  );
};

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

const TimelineView = ({ pr }: { readonly pr: PrBadge }) => {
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
const SummaryTab = (props: SummaryProps) => {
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

const menuActionsOf = (input: {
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

const CodeTab = ({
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
