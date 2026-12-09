import { useState } from "react";

import { Gauge } from "lucide-react";

import type { SessionRow } from "../..";

const resetTime = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
});

const ACTION =
  "min-h-11 shrink-0 rounded-[var(--radius-control)] px-2 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] aria-pressed:text-[oklch(var(--shell-text-primary))] aria-pressed:font-semibold min-[1100px]:min-h-7";

const BANNER =
  "mb-[var(--shell-composer-gap)] flex w-full flex-wrap items-center justify-between gap-x-2 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]";
const STATUS = "flex min-h-7 flex-wrap items-center gap-x-2";

export type UsageLimitAction = (
  turnId: string,
  action: "at-reset" | "snooze",
  onFailed: (text: string) => void,
) => void;

/**
 * A provider pause, and the two ways to wait for its reset. Without the
 * Node's record of the limit, the Session still reads as paused, so the
 * banner says the reset time is unknown and offers no wait.
 */
export const UsageLimitBanner = ({
  limit,
  onAction,
}: {
  readonly limit?: NonNullable<SessionRow["usageLimit"]>;
  readonly onAction?: UsageLimitAction;
}) => {
  const [failure, setFailure] = useState<string>();
  const change = (turnId: string, action: "at-reset" | "snooze") => {
    setFailure(undefined);
    onAction?.(turnId, action, setFailure);
  };
  return (
    <div aria-label="Usage limit" className={BANNER} role="group">
      <div className={STATUS} role="status">
        <Gauge aria-hidden="true" className="size-4 shrink-0" />
        <span className="font-medium">Usage limit reached</span>
        {limit?.resetAt === undefined ? (
          limit === undefined && (
            <span className="text-[oklch(var(--shell-text-secondary))]">
              Reset time unknown
            </span>
          )
        ) : (
          <time
            className="text-[oklch(var(--shell-text-secondary))]"
            dateTime={limit.resetAt}
          >
            Resets {resetTime.format(new Date(limit.resetAt))}
          </time>
        )}
      </div>
      {onAction === undefined ||
      limit === undefined ||
      (!limit.canResume && limit.resetAt === undefined) ? null : (
        <div className="flex flex-wrap">
          {limit.canResume ? (
            <button
              aria-pressed={!limit.snoozed}
              className={ACTION}
              onClick={() => {
                change(limit.turnId, "at-reset");
              }}
              type="button"
            >
              Resume at reset
            </button>
          ) : null}
          <button
            aria-pressed={limit.snoozed}
            className={ACTION}
            onClick={() => {
              change(limit.turnId, "snooze");
            }}
            type="button"
          >
            Snooze until reset
          </button>
        </div>
      )}
      {failure === undefined ? null : (
        <p className="w-full pb-1" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
};
