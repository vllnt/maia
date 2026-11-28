"use client";

import { type KeyboardEvent, useRef } from "react";

import { Button } from "@vllnt/ui";

import { rowOfKey } from "./answer";
import type { RequestReply } from "./request";

export type ApprovalCardProps = {
  readonly detail?: string;
  /** Offers "Always" when the executor can apply an approval to the rest of the Session. */
  readonly forSession: boolean;
  readonly onReply: (reply: RequestReply) => void;
  readonly summary: string;
};

type Choice = {
  readonly label: string;
  readonly reply: RequestReply;
  readonly variant: "default" | "ghost" | "outline";
};

/** The decisions on offer, in key order: once, always (when the executor offers it), deny. */
export const approvalChoicesOf = (forSession: boolean): readonly Choice[] => [
  {
    label: "Approve once",
    reply: { forSession: false, kind: "approve" },
    variant: "default",
  },
  ...(forSession
    ? [
        {
          label: "Always in this Session",
          reply: { forSession: true, kind: "approve" },
          variant: "outline",
        } as const,
      ]
    : []),
  { label: "Deny", reply: { kind: "deny" }, variant: "ghost" },
];

const NUMBER =
  "ml-1.5 text-[length:var(--shell-fs-meta)] tabular-nums opacity-60";

/**
 * A worker's request for approval, decided in place: the exact command,
 * change or tool call, then Approve once, Always in this Session (when the
 * executor offers it) and Deny. A number key moves to its decision while
 * focus sits on a decision and Enter sends it, so no key decides by itself. It
 * answers nothing from outside the card.
 */
export const ApprovalCard = ({
  detail,
  forSession,
  onReply,
  summary,
}: ApprovalCardProps) => {
  const choices = approvalChoicesOf(forSession);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const moveByNumber = (event: KeyboardEvent<HTMLElement>) => {
    const row = rowOfKey(event.key, choices.length);
    if (row === undefined) return;
    event.preventDefault();
    buttons.current[row]?.focus();
  };
  return (
    <section
      aria-label="Approval"
      className="rounded-[var(--shell-bubble-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-3"
    >
      <p className="m-0 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]">
        Waiting for your approval
      </p>
      <pre className="m-0 mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-control)] bg-[oklch(var(--shell-bubble-bg))] p-2 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-primary))]">
        {summary}
      </pre>
      {detail === undefined ? null : (
        <p className="m-0 mt-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
          {detail}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {choices.map(({ label, reply, variant }, index) => (
          <Button
            data-approval-choice=""
            key={label}
            onClick={() => {
              onReply(reply);
            }}
            onKeyDown={moveByNumber}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            size="sm"
            type="button"
            variant={variant}
          >
            {label}
            <span aria-hidden="true" className={NUMBER}>
              {index + 1}
            </span>
          </Button>
        ))}
      </div>
    </section>
  );
};
