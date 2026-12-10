"use client";

import { type ReactNode, useId, useState } from "react";

import { cn } from "@vllnt/ui";

import {
  FOCUS_RING,
  HomeSection as Section,
  META_TEXT,
  PAD_X,
  StatusGlyph,
  useDock,
} from "../dock";
import { useRowPullRequests } from "../review";
import { Fact, PullRequestLine, useNodeName } from "../session-card";
import { ResourceMeters } from "../settings/machines";

import { BackgroundJobs } from "./background-section";
import {
  earlierPageOf,
  type SessionTab,
  sessionTabOf,
  type TabLine,
} from "./model";
import { sessionShip, ShipButton, ShipOutcome } from "./ship";
import { useSessionTabRead } from "./slot";
import { Worktree } from "./worktree";

const LIST = cn(META_TEXT, PAD_X);

/** Labelled lines: a fact and its value, or a sub-session's age and title. */
const Lines = ({ lines }: { readonly lines: readonly TabLine[] }) => (
  <dl className={cn(LIST, "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3")}>
    {lines.map(([label, value], index) => (
      <Fact key={`${String(index)}${label}`} label={label} value={value} />
    ))}
  </dl>
);

const Button = ({
  label,
  onClick,
  pages = 1,
  shows,
  to = 0,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly pages?: number;
  /** The id of the list the button opens and closes, and whether that list shows. */
  readonly shows?: readonly [id: string, open: boolean];
  readonly to?: number;
}) => (
  <button
    aria-controls={shows?.[0]}
    aria-expanded={shows?.[1]}
    className={cn(
      META_TEXT,
      FOCUS_RING,
      "min-h-11 hover:underline disabled:opacity-50 md:min-h-0",
    )}
    disabled={to < 0 || to >= pages}
    onClick={onClick}
    type="button"
  >
    {label}
  </button>
);

/** The running sub-sessions, then "N earlier", which opens the earlier ones a page at a time with Newer and Older. */
const Lineage = ({
  lineage: { earlier, more, running },
}: {
  readonly lineage: SessionTab["lineage"];
}) => {
  const [asked, setAsked] = useState<number>();
  const id = useId();
  const { page, pages, rows } = earlierPageOf(earlier, asked ?? 0);
  const label = `${String(earlier.length)}${more ? "+" : ""} earlier`;
  return running.length + earlier.length === 0 ? null : (
    <Section
      action={
        earlier.length > 0 && (
          <Button
            label={label}
            onClick={() => {
              setAsked(asked === undefined ? 0 : undefined);
            }}
            shows={[id, asked !== undefined]}
          />
        )
      }
      title="Sub-sessions"
    >
      <Lines lines={running} />
      <div hidden={asked === undefined} id={id}>
        <Lines lines={rows} />
        {pages === 1 ? null : (
          <nav
            aria-label="Earlier sub-sessions"
            className={cn(LIST, "flex items-center gap-x-3")}
          >
            {`Page ${String(page + 1)} of ${String(pages)}`}
            {(
              [
                ["Newer", page - 1],
                ["Older", page + 1],
              ] as const
            ).map(([turn, to]) => (
              <Button
                key={turn}
                label={turn}
                onClick={() => {
                  setAsked(to);
                }}
                pages={pages}
                to={to}
              />
            ))}
          </nav>
        )}
      </div>
    </Section>
  );
};

/** The coding Session's branch, with Ship: commit, push and open or update its pull request after a preview. */
const Branch = ({
  lines,
  sessionId,
}: {
  readonly lines: readonly TabLine[];
  readonly sessionId: string;
}) => {
  const flow = sessionShip.useChange();
  return lines.length === 0 ? null : (
    <Section
      action={
        <ShipButton
          className={cn(
            FOCUS_RING,
            "min-h-11 hover:underline disabled:opacity-50 md:min-h-0",
          )}
          flow={flow}
          sessionId={sessionId}
        />
      }
      title="Branch"
    >
      <Lines lines={lines} />
      <ShipOutcome flow={flow} />
    </Section>
  );
};

/** The tab's sections, each left out when empty; Changes and Pull request open their own panes. */
const TabView = ({
  background,
  sessionId,
  tab: { branch, changes, details, lineage, node, pullRequests },
  worktree,
}: {
  readonly background: ReactNode;
  readonly sessionId: string;
  readonly tab: SessionTab;
  readonly worktree: ReactNode;
}) => {
  const dock = useDock();
  return (
    <div className="h-full overflow-y-auto pb-4">
      {(
        [
          ["Node", node],
          ["Details", details],
        ] as const
      ).map(([title, lines]) =>
        lines.length === 0 ? null : (
          <Section key={title} title={title}>
            <Lines lines={lines} />
          </Section>
        ),
      )}
      <Branch lines={branch} sessionId={sessionId} />
      {changes.length === 0 ? null : (
        <Section
          action={
            <Button
              label="Open Changes"
              onClick={() => {
                dock.open("changes");
              }}
            />
          }
          title="Changes"
        >
          <Lines lines={changes} />
        </Section>
      )}
      {worktree}
      {pullRequests.length === 0 ? null : (
        <Section
          action={
            <Button
              label="Open Pull request"
              onClick={() => {
                dock.open("pullRequest");
              }}
            />
          }
          title="Pull requests"
        >
          <ul className={LIST}>
            {pullRequests.map((pr) => (
              <PullRequestLine key={pr.url} pr={pr}>
                {pr.checks ? <StatusGlyph status={pr.checks} /> : null}
              </PullRequestLine>
            ))}
          </ul>
        </Section>
      )}
      {background}
      <Lineage lineage={lineage} />
      <ResourceMeters className={PAD_X} />
    </div>
  );
};

const LiveTab = ({ sessionId }: { readonly sessionId: string }) => {
  const read = useSessionTabRead(sessionId);
  const node = useNodeName();
  const prs = useRowPullRequests([sessionId])?.get(sessionId);
  if (read.status === "ready") {
    const path = read.value.worktreePath;
    return (
      <TabView
        background={
          <BackgroundJobs
            background={read.value.background}
            now={read.value.now}
            stopJob={read.stopJob}
          />
        }
        sessionId={sessionId}
        tab={sessionTabOf(read.value, node, prs)}
        worktree={
          path === undefined ? null : (
            <Worktree
              key={sessionId}
              node={node ?? ""}
              path={path}
              read={read}
              sessionId={sessionId}
            />
          )
        }
      />
    );
  }
  return (
    <p className={cn(LIST, "py-3")}>
      {read.status === "failed" ? read.text : "Reading the Session…"}
    </p>
  );
};

/** The Session tab: the focused Session's Node, branch, changes, pull requests, background jobs and sub-sessions, read while it shows. */
export const SessionPane = ({ sessionId }: { readonly sessionId?: string }) =>
  sessionId === undefined ? (
    <p className={cn(LIST, "py-3")}>
      Open a Session to see its Node, branch and pull requests.
    </p>
  ) : (
    <LiveTab key={sessionId} sessionId={sessionId} />
  );
