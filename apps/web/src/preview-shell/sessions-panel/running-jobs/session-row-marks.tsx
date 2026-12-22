import { Badge } from "@vllnt/ui";

import { STATE_WORDS } from "../../../words";
import { AsciiSpinner } from "../../ascii";
import { TONE_TEXT } from "../../settings";

import type { RowDot } from "./session-row";

const BOX = "h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0";
const DOT = `block ${BOX}`;

/**
 * The status mark of a row: a filled yellow dot (needs you), the ASCII
 * spinner (working), a hollow ring (idle and unread), a filled green dot
 * (done) or a small red triangle (failed), so the shape says the state as well
 * as the colour. The spinner stays neutral: colour is for a status.
 */
export const StatusDot = ({ dot }: { readonly dot: RowDot }) => {
  switch (dot) {
    case "attention":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} rounded-full bg-current ${TONE_TEXT["needs-you"]}`}
        />
      );

    case "done":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} rounded-full bg-current ${TONE_TEXT.ok}`}
        />
      );

    case "failed":
      return (
        <svg
          aria-hidden="true"
          className={`${DOT} ${TONE_TEXT.broken}`}
          fill="currentColor"
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth={1}
          viewBox="0 0 8 8"
        >
          <path d="M4 1.1 7 6.9H1z" />
        </svg>
      );

    case "running":
      return (
        <span
          aria-hidden="true"
          className={`flex min-w-max items-center justify-center ${BOX} text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]`}
        >
          <AsciiSpinner label={STATE_WORDS.working} motion="run" />
        </span>
      );

    case "open":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} rounded-full border-[1.5px] border-current ${TONE_TEXT.off}`}
        />
      );
  }
};

/**
 * The word beside the cause of a failed Session, on @vllnt/ui's danger
 * tint: the list says "Failed" in words, not by colour alone. The text
 * keeps the foreground role, since red text on its own red tint falls
 * below 4.5:1 at this size.
 */
export const ErrorPill = () => (
  <Badge className="shrink-0" size="inline" tone="danger-tint">
    {STATE_WORDS.failed}
  </Badge>
);
