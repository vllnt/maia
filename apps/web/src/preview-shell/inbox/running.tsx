"use client";

import { cn } from "@vllnt/ui";

import { STATE_WORDS } from "../../words";
import { AsciiSpinner } from "../ascii";
import { usePreviewStore } from "../frame";
import { sessionPath } from "../mentions";
import { ShellLink } from "../navigation";
import { CAPS } from "../people";
import { SessionHoverCard } from "../session-card";
import { SessionMarks } from "../session-marks";

import { runningOf } from "./queue";

const META =
  "truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/**
 * The Inbox's Working section: the Sessions a turn runs in, under the
 * items that wait on the person. They need no one yet, so no counter takes them and
 * the triage keys pass them by; a row opens its Session.
 */
export const RunningSessions = ({
  workspaceId,
}: {
  readonly workspaceId: string;
}) => {
  const { data } = usePreviewStore();
  const running = runningOf(data);
  if (running.length === 0) return null;
  const projectName = (id?: string) =>
    data.projects.find((project) => project.id === id)?.name;
  return (
    <section
      aria-label={STATE_WORDS.working}
      className="border-t border-[oklch(var(--shell-divider))]"
    >
      <h2 className={cn(CAPS, "flex h-9 items-center gap-x-2 px-4")}>
        {STATE_WORDS.working}
        <span className="tabular-nums">{running.length}</span>
      </h2>
      <ul>
        {running.map(({ projectId, session }) => (
          <li key={session.id}>
            <SessionHoverCard session={session}>
              <ShellLink
                className="flex h-12 items-center gap-x-2.5 px-3 hover:bg-[oklch(var(--shell-row-hover))] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[oklch(var(--status-unread))]"
                href={sessionPath(workspaceId, session.id, projectId)}
              >
                <span className="flex w-2 shrink-0 justify-center">
                  <AsciiSpinner label={STATE_WORDS.working} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-x-1.5">
                    <SessionMarks session={session} />
                    <span className="truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]">
                      {session.title}
                    </span>
                  </span>
                  <span className={META}>
                    {[projectName(projectId), session.statusLine]
                      .filter((part) => part !== undefined && part !== "")
                      .join(" · ")}
                  </span>
                </span>
              </ShellLink>
            </SessionHoverCard>
          </li>
        ))}
      </ul>
    </section>
  );
};
