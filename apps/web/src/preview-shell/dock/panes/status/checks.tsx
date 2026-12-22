"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import { ChevronRight } from "lucide-react";

import type { CheckRun } from "../..";
import {
  FOCUS_RING,
  HOVER,
  META_TEXT,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
} from "../styles";

import { StatusGlyph } from "./status";
import { checkLineOf, checkSummaryOf } from "./summary";
import { toggledIn } from "./tree";

const RunRow = ({
  onToggle,
  open,
  run,
}: {
  readonly onToggle: (id: string) => void;
  readonly open: boolean;
  readonly run: CheckRun;
}) => (
  <li>
    <button
      aria-expanded={open}
      className={cn(
        ROW_TEXT,
        HOVER,
        FOCUS_RING,
        "flex h-[44px] w-full items-center gap-x-2.5 rounded-[var(--radius-control)] px-2.5 text-left",
      )}
      onClick={() => {
        onToggle(run.id);
      }}
      type="button"
    >
      <ChevronRight
        aria-hidden="true"
        className={cn(
          "h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))] transition-transform",
          open ? "rotate-90" : undefined,
        )}
        strokeWidth={1.75}
      />
      <StatusGlyph status={run.status} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn(PRIMARY, "truncate font-[var(--shell-fw-medium)]")}>
          {run.name}{" "}
          <span className="font-mono text-[12px] font-normal">
            {run.branch}
          </span>
        </span>
        <span className={cn(META_TEXT, "truncate")}>
          {checkLineOf(checkSummaryOf(run.jobs))}
        </span>
      </span>
      <span className={cn(META_TEXT, "tabular-nums")}>{run.age} ago</span>
    </button>
    {open ? (
      <ul aria-label={`${run.name} jobs`} className="pb-1 pl-[46px] pr-2.5">
        {run.jobs.map((job) => (
          <li
            className={cn(ROW_TEXT, "flex h-[26px] items-center gap-x-2")}
            key={job.id}
          >
            <StatusGlyph status={job.status} />
            <span className={cn(PRIMARY, "min-w-0 flex-1 truncate")}>
              {job.name}
            </span>
            <span className={cn(META_TEXT, "tabular-nums")}>
              {job.duration ?? ""}
            </span>
          </li>
        ))}
      </ul>
    ) : null}
  </li>
);

/** The CI runs of the Session's branch, newest first; a run unfolds into its jobs. */
export const ChecksPane = ({
  runs,
}: {
  readonly runs: readonly CheckRun[];
}) => {
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(runs.slice(0, 1).map(({ id }) => id)),
  );
  if (runs.length === 0)
    return (
      <p className={cn(META_TEXT, PAD_X, "py-3")}>
        No CI runs for this branch yet.
      </p>
    );
  return (
    <ul className="h-full min-h-0 overflow-y-auto px-2 py-2">
      {runs.map((run) => (
        <RunRow
          key={run.id}
          onToggle={(id) => {
            setOpen((ids) => toggledIn(ids, id));
          }}
          open={open.has(run.id)}
          run={run}
        />
      ))}
    </ul>
  );
};
