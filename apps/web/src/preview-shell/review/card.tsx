"use client";

import { useId, useState } from "react";

import { Send } from "lucide-react";

import { TOUCH_TARGET } from "../../rows";
import {
  CAPS,
  DIVIDER,
  FOCUS_RING,
  type MERGE,
  META_TEXT,
  PAD_X,
  type PrDisplayState,
  PRIMARY,
} from "../dock";
import type { ChangeFlow } from "../node-flow";
import { formatInstant, relativeText, SELECT, TONE_TEXT } from "../settings";
import type { FlowState } from "../skills";

import type { MergeFlow, MergeMethod, ReviewBook, ReviewRead } from "./book";
import { PaneLoading } from "./changes-pane";
import { type PrBadge, pullRequestRefOf } from "./pull-request";

const ERROR_TONE = TONE_TEXT.broken;

export const ACTION_CLASS = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-8 items-center justify-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] ${PRIMARY} hover:bg-[oklch(var(--shell-row-hover))] disabled:cursor-not-allowed disabled:opacity-50`;

export const PRIMARY_CLASS = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-8 items-center justify-center gap-x-1.5 rounded-[var(--radius-control)] bg-[oklch(var(--shell-text-primary))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary)/0.9)] disabled:cursor-not-allowed disabled:opacity-50`;

const INPUT_CLASS = `${FOCUS_RING} h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-canvas))] px-2.5 font-mono text-[length:var(--shell-fs-row)] ${PRIMARY} placeholder:text-[oklch(var(--shell-text-muted))]`;

export const BOX_CLASS =
  "rounded-[var(--radius-surface)] border border-[oklch(var(--shell-divider))]";

export const SELECT_CLASS = `${SELECT} ${TOUCH_TARGET} h-8 min-w-0 flex-1 text-[length:var(--shell-fs-meta)]`;

export const ROW_CLASS = `${META_TEXT} flex flex-wrap items-center gap-x-3 gap-y-1`;

export const NOTE_CLASS = `${META_TEXT} ${PAD_X} py-3`;

export const ERROR_CLASS = `${META_TEXT} ${ERROR_TONE} mt-1`;

export const CODE_BAR = `${PAD_X} ${DIVIDER} flex shrink-0 items-center justify-between gap-2 border-b py-2`;

const CHECKS = {
  failing: "Checks failing",
  passing: "Checks passing",
  pending: "Checks pending",
} as const;

export const REVIEW = {
  approved: "Approved",
  ["changes_requested"]: "Changes requested",
  ["review_required"]: "Review required",
} as const;

export const METHODS: Readonly<Record<MergeMethod, string>> = {
  merge: "Create merge commit",
  rebase: "Rebase and merge",
  squash: "Squash and merge",
};

export type ShipFlow = ChangeFlow<{ readonly sessionId: string }>;

export type CardContext = {
  readonly book: ReviewBook;
  readonly merge: MergeFlow;
  readonly pr: PrBadge;
  readonly sessionId: string;
  readonly ship?: ShipFlow;
};

export const isBusy = (step: FlowState["step"]) =>
  step === "previewing" || step === "confirming";

export const busyOf = (step: FlowState["step"], verb: string, ing: string) => {
  if (step === "previewing") return "Asking the Node…";
  return step === "confirming" ? ing : verb;
};

export const shownOf = (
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

export const checksOf = (pr: PrBadge) => {
  const counts = pr.observation?.checks;
  if (counts)
    return `${String(counts.passed)} passed, ${String(counts.failed)} failing, ${String(counts.pending)} pending`;
  return pr.summary?.checks ? CHECKS[pr.summary.checks] : undefined;
};

export const headerOf = (pr: PrBadge, now?: number) => {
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

export const Alert = ({ text = "" }: { readonly text?: string }) =>
  text ? (
    <p className={ERROR_CLASS} role="alert">
      {text}
    </p>
  ) : null;

export const ShipButton = ({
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

export const ReadFallback = ({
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

export const LinkForm = ({ book, sessionId }: LinkProps) => {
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
