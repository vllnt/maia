import { CircleAlert, CirclePause, MessageCircleQuestion } from "lucide-react";
import type { ReactNode } from "react";

import { STATE_WORDS } from "../../../../words";
import type { TurnState } from "../../..";
import { AsciiSpinner } from "../../../ascii";

const BASE =
  "flex items-start gap-x-2.5 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)]";

const Line = ({
  children,
  title,
}: {
  readonly children?: ReactNode;
  readonly title: string;
}) => (
  <span className="min-w-0">
    <span className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
      {title}
    </span>
    {children === undefined ? null : (
      <span className="block break-words text-[oklch(var(--shell-text-secondary))]">
        {children}
      </span>
    )}
  </span>
);

/** The Node's own words for a failure, folded: a raw error never stands in for the plain reason above it. */
const NodeWords = ({ words }: { readonly words?: string }) =>
  words === undefined ? null : (
    <details className="mt-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]">
      <summary className="cursor-pointer select-none">
        What the Node said
      </summary>
      <span className="mt-0.5 block break-words">{words}</span>
    </details>
  );

/**
 * What the turn is doing, under the last message: working, a question that
 * awaits an answer, a failure with its short reason, or a pause for usage
 * limits. An idle turn shows nothing.
 */
export const TurnNotice = ({ turn }: { readonly turn: TurnState }) => {
  if (turn.kind === "idle") return null;
  if (turn.kind === "working")
    return (
      <p className={`${BASE} m-0 items-center`} role="status">
        {turn.step === undefined ? (
          <AsciiSpinner label="Thinking" motion="wait" />
        ) : (
          <AsciiSpinner label="Running" motion="run" />
        )}
        <span className="text-[oklch(var(--shell-text-secondary))]">
          {turn.step === undefined ? "Working…" : `Working: ${turn.step}`}
        </span>
      </p>
    );
  if (turn.kind === "question")
    return (
      <div className={BASE} role="status">
        <MessageCircleQuestion
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0 text-[oklch(var(--status-needs-you))]"
          strokeWidth={1.5}
        />
        <Line title="Waiting for your answer">{turn.question}</Line>
      </div>
    );
  if (turn.kind === "failed")
    return (
      <div className={BASE} role="alert">
        <CircleAlert
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0 text-[oklch(var(--status-failed))]"
          strokeWidth={1.5}
        />
        <span className="min-w-0">
          {/* The heading says Failed; the line under it keeps a cause alone. */}
          <Line title={STATE_WORDS.failed}>
            {turn.reason === "" || turn.reason === STATE_WORDS.failed
              ? undefined
              : turn.reason}
          </Line>
          <NodeWords
            {...(turn.detail === undefined ? {} : { words: turn.detail })}
          />
        </span>
      </div>
    );
  return (
    <div className={BASE} role="status">
      <CirclePause
        aria-hidden="true"
        className="mt-0.5 h-4 w-4 shrink-0 text-[oklch(var(--shell-text-muted))]"
        strokeWidth={1.5}
      />
      <Line title="Paused for usage limits">
        {turn.resumes === undefined ? undefined : `Resumes ${turn.resumes}`}
      </Line>
    </div>
  );
};
