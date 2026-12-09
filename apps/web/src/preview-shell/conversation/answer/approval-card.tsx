"use client";

import {
  type KeyboardEvent,
  type SyntheticEvent,
  useRef,
  useState,
} from "react";

import { Button } from "@vllnt/ui";

import { rowOfKey } from "./answer";
import type { ApprovalRequestKind, RequestReply } from "./request";

export type ApprovalCardProps = {
  /** Who asks, by name: the agent that holds the request open, or the bot that proposes an operation. */
  readonly asker?: string;
  /** The words on the decline button: "Decline" unless a surface names it otherwise. */
  readonly declineLabel?: string;
  /** The reason the Node gave: the rule that fired. Its first line is the risk note; the disclosure shows the whole text. */
  readonly detail?: string;
  /** Offers "Always" when the executor can apply an approval to the rest of the Session. */
  readonly forSession: boolean;
  /** The operation's input in full, such as a bot proposal's JSON. */
  readonly input?: string;
  readonly onReply: (reply: RequestReply) => void;
  /** The kind of request, for the disclosure. */
  readonly requestKind?: ApprovalRequestKind;
  /** The exact command, change, tool call or operation. */
  readonly summary: string;
};

type Choice = {
  readonly label: string;
  readonly reply: RequestReply;
  readonly variant: "default" | "ghost" | "outline";
};

/** The decisions on offer, in key order: approve, always (when the executor offers it), decline. */
export const approvalChoicesOf = (
  forSession: boolean,
  declineLabel = "Decline",
): readonly Choice[] => [
  {
    label: "Approve",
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
  { label: declineLabel, reply: { kind: "deny" }, variant: "ghost" },
];

const KINDS: Readonly<Record<ApprovalRequestKind, string>> = {
  command: "to run a command",
  file_change: "to change files",
  operation: "to run an operation",
  tool: "to call a tool",
};

/** The risk note: the first line of the rule that fired; none without a reason. */
export const riskNoteOf = (detail?: string): string | undefined => {
  const first = detail?.trim().split("\n")[0]?.trim();
  return first === undefined || first === "" ? undefined : first;
};

/** Who asks for what, in the disclosure: "Claude Code asks to run a command." */
export const askedLineOf = (
  asker?: string,
  requestKind?: ApprovalRequestKind,
): string =>
  `${asker ?? "The agent"} asks ${requestKind === undefined ? "for your approval" : KINDS[requestKind]}.`;

const NUMBER =
  "ml-1.5 text-[length:var(--shell-fs-meta)] tabular-nums opacity-60";
const META =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
/** The exact request and its input as plain monospace inside the card: the card is the one box. */
const CODE =
  "m-0 mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-primary))]";

/** An input of three lines or fewer shows open; a longer one folds. */
const OPEN_INPUT_LINES = 3;

/** The call's exact input, folded under "Input" when long. */
const InputBlock = ({ input }: { readonly input: string }) => {
  const [open, setOpen] = useState(
    () => input.split("\n").length <= OPEN_INPUT_LINES,
  );
  return (
    <details
      className={`${META} mt-2`}
      onToggle={(event: SyntheticEvent<HTMLDetailsElement>) => {
        setOpen(event.currentTarget.open);
      }}
      open={open}
    >
      <summary className="cursor-pointer select-none rounded-[var(--radius-control)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]">
        Input
      </summary>
      <pre aria-label="Input" className={CODE}>
        {input}
      </pre>
    </details>
  );
};

/** The disclosure that says why the person decides: the whole rule, who asks and the kind of request. */
const WhyAsked = ({
  asker,
  detail,
  requestKind,
}: Pick<ApprovalCardProps, "asker" | "detail" | "requestKind">) => (
  <details className={`${META} mt-2`}>
    <summary className="cursor-pointer select-none rounded-[var(--radius-control)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]">
      Why am I being asked this?
    </summary>
    <p className={`${META} mt-1.5`}>{askedLineOf(asker, requestKind)}</p>
    <p className={`${META} mt-1 whitespace-pre-wrap break-words`}>
      {detail === undefined || detail.trim() === ""
        ? "The Node named no rule for this request."
        : `The rule that fired: ${detail.trim()}`}
    </p>
  </details>
);

type ChoicesProps = Pick<
  ApprovalCardProps,
  "declineLabel" | "forSession" | "onReply"
>;

/**
 * The decisions as buttons. A number key moves to its decision while focus
 * sits on a decision and Enter sends it, so no key decides by itself.
 */
const Choices = ({ declineLabel, forSession, onReply }: ChoicesProps) => {
  const choices = approvalChoicesOf(forSession, declineLabel);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const moveByNumber = (event: KeyboardEvent<HTMLElement>) => {
    const row = rowOfKey(event.key, choices.length);
    if (row === undefined) return;
    event.preventDefault();
    buttons.current[row]?.focus();
  };
  return (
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
  );
};

/**
 * A request for approval, decided in place: "Waiting for approval", the
 * exact command, change, tool call or operation in monospace (and its input,
 * when it has one), the rule that fired as one muted line, then Approve,
 * Always in this Session (when the executor offers it) and Decline, and a
 * disclosure that says why the person decides. It answers nothing from
 * outside the card.
 */
export const ApprovalCard = ({
  asker,
  detail,
  input,
  requestKind,
  summary,
  ...choices
}: ApprovalCardProps) => {
  const risk = riskNoteOf(detail);
  return (
    <section
      aria-label="Approval"
      className="rounded-[var(--shell-bubble-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-3"
    >
      <p className="m-0 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]">
        Waiting for approval
      </p>
      <pre aria-label="Request" className={CODE}>
        {summary}
      </pre>
      {input === undefined ? null : <InputBlock input={input} />}
      {risk === undefined ? null : (
        <p
          className={`${META} mt-2 truncate text-[oklch(var(--shell-text-muted))]`}
          data-risk-note=""
          title={risk}
        >
          {risk}
        </p>
      )}
      <Choices {...choices} />
      <WhyAsked
        {...(asker === undefined ? {} : { asker })}
        {...(detail === undefined ? {} : { detail })}
        {...(requestKind === undefined ? {} : { requestKind })}
      />
    </section>
  );
};
