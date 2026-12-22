"use client";

import { cn } from "@vllnt/ui";

import { ListRowBody, listRowClass } from "../../../rows";
import { STATE_WORDS } from "../../../words";
import { AsciiSpinner } from "../../ascii";
import { usePreviewStore } from "../../frame";
import { sessionPath } from "../../mentions";
import { ShellLink } from "../../navigation";
import { CAPS } from "../../people";
import { SessionHoverCard } from "../../session-card";
import { SessionMarks } from "../../session-marks";

import { runningOf } from "./queue";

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
                className={listRowClass({ twoLines: true })}
                href={sessionPath(workspaceId, session.id, projectId)}
              >
                <ListRowBody
                  lead={<SessionMarks session={session} />}
                  status={<AsciiSpinner label={STATE_WORDS.working} />}
                  subtitle={[projectName(projectId), session.statusLine]
                    .filter((part) => part !== undefined && part !== "")
                    .join(" · ")}
                  title={session.title}
                  titleText={session.title}
                />
              </ShellLink>
            </SessionHoverCard>
          </li>
        ))}
      </ul>
    </section>
  );
};
