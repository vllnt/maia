"use client";

import { useCallback } from "react";

import {
  Button,
  cn,
  statusDotVariants,
  ThemeToggle,
  useSidebar,
} from "@vllnt/ui";
import { LogOut } from "lucide-react";
import Link from "next/link";

import { AGENTS_ROW, OPERATIONS } from "../navigation";
import type { Opening } from "../new-session";
import type { NodeStatusView } from "../node-status";
import { Scrim } from "../overlay";
import type { ProjectSummary } from "../projects";
import { DisabledRow, FOCUS, ROW } from "../rows";
import type { SessionEntry } from "../session-state";
import { type UsageDisplay, UsageMeters } from "../usage";

import { THEME_DICTIONARY } from "./copy";
import { ProjectsSection } from "./projects-section";

/** The look of a sidebar group's name: small, muted, upper case, mono. */
const GROUP_TITLE =
  "text-[11px] font-normal uppercase tracking-wider text-muted-foreground";

/** What the Node row shows of the Updates page: whether the page is open, and the Node's version when the updater recorded one. */
type UpdatesLink = {
  readonly current: boolean;
  readonly version?: string;
};

const NO_UPDATES: UpdatesLink = { current: false };

/**
 * The connected Node: a health dot, its name and, when the updater recorded
 * one, its version in muted mono, or why there is no Node. The row is a link
 * to the Updates page, and its status stays announced as before.
 */
const NodeRow = ({
  node,
  updates: { current, version },
}: {
  readonly node: NodeStatusView;
  readonly updates: UpdatesLink;
}) => (
  <div aria-label={`Node status: ${node.label}`} role="status">
    <Link
      aria-current={current ? "page" : undefined}
      className={cn(
        ROW,
        FOCUS,
        "gap-2 px-2 py-1",
        current && "bg-accent text-foreground",
      )}
      href="/updates"
    >
      <span
        aria-hidden="true"
        className={statusDotVariants({ tone: node.tone })}
      />
      <span className="min-w-0 truncate text-foreground">{node.text}</span>
      {version === undefined ? null : (
        <span
          className="ml-auto shrink-0 pl-2 font-mono text-muted-foreground"
          data-testid="node-version"
        >
          {version}
        </span>
      )}
      <span className="sr-only">: open updates</span>
    </Link>
  </div>
);

const NO_USAGE: readonly UsageDisplay[] = [];

/** The usage the Node reports, under its own heading; with none, the slot renders nothing at all. */
const UsageSlot = ({ usage }: { readonly usage: readonly UsageDisplay[] }) =>
  usage.length === 0 ? null : (
    <section aria-labelledby="usage-heading" data-testid="usage">
      <h2 className={cn(GROUP_TITLE, "pl-1")} id="usage-heading">
        Usage
      </h2>
      <UsageMeters usage={usage} />
    </section>
  );

/** The bottom of the sidebar: the Node, the rows that wait for a later version, the usage and the account. */
const SidebarFooter = ({
  node,
  onSignOut,
  updates,
  usage,
}: {
  readonly node: NodeStatusView;
  readonly onSignOut: () => void;
  readonly updates: UpdatesLink;
  readonly usage: readonly UsageDisplay[];
}) => (
  <div className="shrink-0 space-y-1 border-t border-border p-2">
    <section aria-labelledby="nodes-heading">
      <h2 className={cn(GROUP_TITLE, "pl-1")} id="nodes-heading">
        Nodes
      </h2>
      <NodeRow node={node} updates={updates} />
    </section>
    <DisabledRow>{AGENTS_ROW}</DisabledRow>
    <DisabledRow>Settings</DisabledRow>
    <UsageSlot usage={usage} />
    <div className="flex items-center gap-1 pl-2">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        Account
      </span>
      {/* The toggle takes no `className`, so the wrapper sizes its button like the icon buttons around it. */}
      <span className="[&_button]:size-7 [&_button]:border-transparent [&_button]:bg-transparent">
        <ThemeToggle dict={THEME_DICTIONARY} />
      </span>
      <Button
        aria-label="Sign out"
        className="size-7 shrink-0"
        onClick={onSignOut}
        size="icon"
        variant="ghost"
      >
        <LogOut aria-hidden="true" className="size-4" />
      </Button>
    </div>
  </div>
);

/** The operations that have no screen yet, as rows that wait for a later version. */
const OperationsSection = () => (
  <section aria-labelledby="operations-heading">
    <h2 className={cn(GROUP_TITLE, "pl-1")} id="operations-heading">
      Operations
    </h2>
    <ul>
      {OPERATIONS.map((operation) => (
        <li key={operation}>
          <DisabledRow>{operation}</DisabledRow>
        </li>
      ))}
    </ul>
  </section>
);

/**
 * The sidebar: the PROJECTS tree, the operations that have no screen yet, and
 * at the bottom the Node, "Your agents", "Settings", the usage meters and the
 * account row. From `lg` up it sits beside the page; below that it covers the
 * page, under the top bar, until its toggle or a tap beside it closes it.
 */
export const AppSidebar = ({
  activeId,
  focusedId,
  node,
  now,
  onNewSession,
  onSignOut,
  projects,
  sessions,
  updates = NO_UPDATES,
  usage = NO_USAGE,
}: {
  readonly activeId?: string;
  readonly focusedId?: string;
  readonly node: NodeStatusView;
  /** The clock at the last read of the Sessions, in milliseconds. */
  readonly now: number;
  /** Opens the New Session dialog from a "+" button. */
  readonly onNewSession: (opening: Opening) => void;
  readonly onSignOut: () => void;
  /** Absent until the Node's first answer. */
  readonly projects?: readonly ProjectSummary[];
  readonly sessions: ReadonlyMap<string, readonly SessionEntry[]>;
  /** What the Node row shows of the Updates page it opens. */
  readonly updates?: UpdatesLink;
  readonly usage?: readonly UsageDisplay[];
}) => {
  const { open, setOpen } = useSidebar();
  const close = useCallback(() => {
    setOpen(false);
  }, [setOpen]);
  return (
    <>
      {open ? <Scrim name="sidebar" onClose={close} /> : null}
      <aside
        aria-label="Sidebar"
        className={cn(
          "fixed bottom-0 left-0 top-10 z-30 w-60 flex-col border-r border-border bg-sidebar font-mono text-xs lg:static lg:z-auto lg:flex lg:shrink-0",
          open ? "flex" : "hidden",
        )}
        id="sidebar"
      >
        <nav
          aria-label="Maia"
          className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2"
        >
          <ProjectsSection
            activeId={activeId}
            focusedId={focusedId}
            now={now}
            onNavigate={close}
            onNewSession={onNewSession}
            {...(projects === undefined ? {} : { projects })}
            sessions={sessions}
          />
          <OperationsSection />
        </nav>
        <SidebarFooter
          node={node}
          onSignOut={onSignOut}
          updates={updates}
          usage={usage}
        />
      </aside>
    </>
  );
};
