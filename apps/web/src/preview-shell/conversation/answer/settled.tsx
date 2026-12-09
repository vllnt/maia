import type { SettledApproval } from "../..";

const OUTCOMES: Readonly<Record<SettledApproval["outcome"], string>> = {
  answered: "Answered",
  approved: "Approved",
  cancelled: "Cancelled",
  declined: "Declined",
  expired: "Expired",
};

/** The time a request settled, in the reader's own clock: "Dec 7, 10:42 AM". */
export const settledTimeOf = (at: string): string => {
  const time = new Date(at);
  return Number.isNaN(time.getTime())
    ? at
    : time.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
};

/** How a request ended and who ended it: "Declined by You", "Expired". */
export const settledLineOf = ({ by, outcome }: SettledApproval): string =>
  outcome === "expired" || outcome === "cancelled"
    ? OUTCOMES[outcome]
    : `${OUTCOMES[outcome]} by ${by}`;

const META =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/**
 * A request the Session held open, as it stays in the transcript once it
 * settled: how it ended, who decided and when, what it asked (monospace,
 * one line) and the feedback a decline carried.
 */
export const SettledApprovalRow = ({
  approval,
}: {
  readonly approval: SettledApproval;
}) => (
  <section
    aria-label={`Approval ${OUTCOMES[approval.outcome].toLowerCase()}`}
    className="rounded-[var(--shell-bubble-radius)] border border-[oklch(var(--shell-divider))] px-3 py-2"
    data-approval-outcome={approval.outcome}
  >
    <p className={`${META} flex flex-wrap items-center gap-x-1.5`}>
      <span className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
        {settledLineOf(approval)}
      </span>
      <span aria-hidden="true">·</span>
      <time dateTime={approval.at}>{settledTimeOf(approval.at)}</time>
    </p>
    <p
      className="m-0 mt-1 truncate font-mono text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-soft))]"
      title={approval.summary}
    >
      {approval.summary}
    </p>
    {approval.reason === undefined ? null : (
      <p className={`${META} mt-1 whitespace-pre-wrap break-words`}>
        Feedback: {approval.reason}
      </p>
    )}
  </section>
);
