"use client";

import { cn } from "@vllnt/ui";
import { ChevronRight, ListTodo } from "lucide-react";

import { asciiBar } from "../../ascii";
import { ShellLink as Link } from "../../navigation";
import { META } from "../items";
import { previewGoalLinksOf } from "../items";
import { useGoalBoard } from "../items";
import { goalCountsOf } from "../model";

/**
 * One compact line for the Project's right panel: an ASCII meter of the
 * tasks done, then the count that run, wait in the backlog and need you,
 * with a link to the Project's full task list.
 */
export const ProjectGoalsLine = ({
  projectId,
  workspaceId,
}: {
  readonly projectId: string;
  readonly workspaceId: string;
}) => {
  const links = previewGoalLinksOf(workspaceId);
  const { state } = useGoalBoard(workspaceId);
  const counts = goalCountsOf(state.goals, projectId, state.sessions);
  const total = counts.backlog + counts.done + counts.inProgress;
  return (
    <Link
      className={cn(
        META,
        "flex h-[var(--shell-rail-session-h)] items-center gap-x-2 rounded-[var(--shell-rail-row-radius)] px-[var(--shell-thread-row-pad-x)] hover:bg-[oklch(var(--shell-row-hover))]",
      )}
      href={links.goals(projectId)}
    >
      <ListTodo
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0"
        strokeWidth={1.5}
      />
      <span className="text-[oklch(var(--shell-text-primary))]">Tasks</span>
      <span
        aria-label={`${String(counts.done)} of ${String(total)} done`}
        className="font-mono leading-none"
        role="img"
      >
        {asciiBar(total === 0 ? 0 : counts.done / total, 6)}
      </span>
      <span className="tabular-nums">{`${String(counts.inProgress)} in progress`}</span>
      <span aria-hidden="true">·</span>
      <span className="tabular-nums">{`${String(counts.backlog)} in backlog`}</span>
      {counts.needsYou === 0 ? null : (
        <span className="tabular-nums text-[oklch(var(--status-needs-you))]">{`· ${String(counts.needsYou)} need you`}</span>
      )}
      <ChevronRight
        aria-hidden="true"
        className="ml-auto h-3.5 w-3.5 shrink-0"
        strokeWidth={1.5}
      />
    </Link>
  );
};
