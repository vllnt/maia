import { cn } from "@vllnt/ui";

import { AsciiSpinner } from "../../../ascii";
import type { LogLine } from "../..";
import { META_TEXT, MONO, MUTED, PAD_X } from "../styles";

const LEVEL_TONE: Readonly<Record<LogLine["level"], string>> = {
  debug: "text-[oklch(var(--shell-text-muted))]",
  error: "text-[oklch(var(--status-failed))]",
  info: "text-[oklch(var(--status-unread))]",
  warn: "text-[oklch(var(--status-needs-you))]",
};

/** The live mark under the newest line while lines still arrive. */
const StreamingMark = () => (
  <div className={cn(META_TEXT, "flex items-center gap-x-2 pt-1")}>
    <AsciiSpinner label="Streaming" motion="run" />
    <span aria-hidden="true">streaming</span>
  </div>
);

/** The Session's log, oldest first: time, level, source and text, one line each. */
export const LogsPane = ({
  lines,
  streaming = false,
}: {
  readonly lines: readonly LogLine[];
  readonly streaming?: boolean;
}) => (
  <div
    aria-label="Logs"
    className={cn(MONO, PAD_X, "h-full min-h-0 overflow-auto py-2")}
    role="log"
  >
    {lines.map((line) => (
      <div className="flex gap-x-3 whitespace-pre" key={line.id}>
        <span className={cn(MUTED, "shrink-0 tabular-nums")}>{line.at}</span>
        <span className={cn("w-11 shrink-0 uppercase", LEVEL_TONE[line.level])}>
          {line.level}
        </span>
        <span className={cn(MUTED, "w-16 shrink-0 truncate")}>
          {line.source}
        </span>
        <span
          className={
            line.level === "error" || line.level === "warn"
              ? LEVEL_TONE[line.level]
              : "text-[oklch(var(--shell-text-soft))]"
          }
        >
          {line.text}
        </span>
      </div>
    ))}
    {streaming ? <StreamingMark /> : null}
  </div>
);
