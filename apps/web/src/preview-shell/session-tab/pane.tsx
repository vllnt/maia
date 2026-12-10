"use client";

import { type ReactNode, useId, useState } from "react";

import { cn } from "@vllnt/ui";

import { useMeterVisibility } from "../../browser-store";
import {
  FOCUS_RING,
  HomeSection as Section,
  META_TEXT,
  PAD_X,
  StatusGlyph,
  useDock,
} from "../dock";
import { useNodeSwitch } from "../node-switch";
import { useRowPullRequests } from "../review";
import { Fact, PullRequestLine, useNodeName } from "../session-card";
import {
  type FleetHost,
  HostIdentity,
  ResourceMeters,
  useFleetHealth,
} from "../settings/machines";

import { BackgroundJobs } from "./background-section";
import { ContextMeter } from "./context-meter";
import {
  earlierPageOf,
  type SessionTab,
  sessionTabOf,
  type SessionTabReading,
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

type RelatedNode = {
  readonly id: string;
  readonly name?: string | undefined;
  readonly role: string;
};

const relatedNodesOf = (
  hosts: readonly FleetHost[],
  primaryId: string | undefined,
  remoteChildren: SessionTabReading["remoteChildren"],
): readonly RelatedNode[] => {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const seen = new Set(primaryId ? [primaryId] : []);
  const items: RelatedNode[] = [];
  (remoteChildren ?? []).forEach((child) => {
    if (seen.has(child.node)) return;
    seen.add(child.node);
    const matched = byId.get(child.node);
    items.push({ id: child.node, name: matched?.name, role: "Runner" });
  });
  hosts.forEach((host) => {
    if (seen.has(host.id)) return;
    seen.add(host.id);
    items.push({ id: host.id, name: host.name, role: "Connected" });
  });
  return items;
};

/** Selected Session's Node identity, live resource meters, capacity, and connected/runner Nodes. */
const NodeSection = ({
  lines,
  nodeName,
  remoteChildren,
}: {
  readonly lines: readonly TabLine[];
  readonly nodeName?: string | undefined;
  readonly remoteChildren?: SessionTabReading["remoteChildren"];
}) => {
  const fleet = useFleetHealth();
  const switchKey = useNodeSwitch()?.current.key;
  const visible = useMeterVisibility();
  const hosts = fleet?.hosts ?? [];
  const primary =
    switchKey === undefined
      ? hosts[0]
      : (hosts.find(({ id }) => id === switchKey) ?? hosts[0]);
  const hostId = switchKey ?? primary?.id;
  const hostName = nodeName?.trim() || primary?.name?.trim() || undefined;
  const facts = lines.filter(([label]) => label !== "Name");
  const related = relatedNodesOf(hosts, hostId, remoteChildren);
  const showMeters = visible === "on" && fleet !== undefined;
  if (
    !hostName &&
    !hostId &&
    facts.length === 0 &&
    related.length === 0 &&
    !showMeters
  )
    return null;
  const identity = <HostIdentity id={hostId} name={hostName} />;
  return (
    <Section title="Node">
      {showMeters ? (
        <ResourceMeters className={PAD_X} header={identity} hostId={hostId} />
      ) : hostName || hostId ? (
        <div className={cn(LIST, "py-0.5")}>{identity}</div>
      ) : null}
      {facts.length > 0 ? <Lines lines={facts} /> : null}
      {related.length > 0 ? (
        <div
          className={cn(
            LIST,
            "mt-1.5 border-t border-[oklch(var(--shell-divider))] pt-1.5",
          )}
        >
          <p className="mb-1 text-[oklch(var(--shell-text-muted))]">
            Related nodes
          </p>
          <ul className="space-y-1">
            {related.map((item) => (
              <li
                className="flex min-w-0 items-center justify-between gap-2"
                key={item.id}
              >
                <HostIdentity id={item.id} name={item.name} />
                <span className="shrink-0 text-[oklch(var(--shell-text-muted))]">
                  {item.role}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Section>
  );
};

/** The tab's sections, each left out when empty; Changes and Pull request open their own panes. */
const TabView = ({
  background,
  context,
  nodeSection,
  sessionId,
  tab: { branch, changes, details, lineage, pullRequests },
  worktree,
}: {
  readonly background: ReactNode;
  readonly context: ReactNode;
  readonly nodeSection: ReactNode;
  readonly sessionId: string;
  readonly tab: SessionTab;
  readonly worktree: ReactNode;
}) => {
  const dock = useDock();
  const visible = useMeterVisibility();
  const open = (pane: "changes" | "pullRequest") => () => {
    dock.open(pane);
  };
  const showDetails = details.length > 0 || visible === "on";
  return (
    <div className="h-full overflow-y-auto pb-4">
      {nodeSection}
      {showDetails ? (
        <Section title="Details">
          {details.length > 0 ? <Lines lines={details} /> : null}
          {context}
        </Section>
      ) : null}
      <Branch lines={branch} sessionId={sessionId} />
      {changes.length === 0 ? null : (
        <Section
          action={<Button label="Open Changes" onClick={open("changes")} />}
          title="Changes"
        >
          <Lines lines={changes} />
        </Section>
      )}
      {worktree}
      {pullRequests.length === 0 ? null : (
        <Section
          action={
            <Button label="Open Pull request" onClick={open("pullRequest")} />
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
    </div>
  );
};

const LiveTab = ({ sessionId }: { readonly sessionId: string }) => {
  const read = useSessionTabRead(sessionId);
  const node = useNodeName();
  const prs = useRowPullRequests([sessionId])?.get(sessionId);
  if (read.status === "ready") {
    const path = read.value.worktreePath;
    const tab = sessionTabOf(read.value, node, prs);
    return (
      <TabView
        background={
          <BackgroundJobs
            background={read.value.background}
            now={read.value.now}
            stopJob={read.stopJob}
          />
        }
        context={<ContextMeter breakdown={read.value.contextBreakdown} />}
        nodeSection={
          <NodeSection
            lines={tab.node}
            nodeName={node}
            remoteChildren={read.value.remoteChildren}
          />
        }
        sessionId={sessionId}
        tab={tab}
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
