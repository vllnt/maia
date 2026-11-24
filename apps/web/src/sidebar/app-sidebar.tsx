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

import { AGENTS_ROW, OPERATIONS } from "../navigation";
import type { NodeStatusView } from "../node-status";
import { Scrim } from "../overlay";
import type { ProjectSummary } from "../projects";
import { DisabledRow } from "../rows";
import type { SessionEntry } from "../session-state";

import { THEME_DICTIONARY } from "./copy";
import { ProjectsSection } from "./projects-section";

/** The look of a sidebar group's name: small, muted, upper case, mono. */
const GROUP_TITLE =
  "text-[11px] font-normal uppercase tracking-wider text-muted-foreground";

/** The connected Node: a health dot and its name, or why there is none. */
const NodeRow = ({ node }: { readonly node: NodeStatusView }) => (
  <div
    aria-label={`Node status: ${node.label}`}
    className="flex items-center gap-2 px-2 py-1"
    role="status"
  >
    <span
      aria-hidden="true"
      className={statusDotVariants({ tone: node.tone })}
    />
    <span className="min-w-0 truncate text-foreground">{node.text}</span>
  </div>
);

/** The room for the usage meters of a later slice: nothing renders in it yet. */
const UsageMeters = () => null;

/** The bottom of the sidebar: the Node, the rows that wait for a later version, and the account. */
const SidebarFooter = ({
  node,
  onSignOut,
}: {
  readonly node: NodeStatusView;
  readonly onSignOut: () => void;
}) => (
  <div className="shrink-0 space-y-1 border-t border-border p-2">
    <section aria-labelledby="nodes-heading">
      <h2 className={cn(GROUP_TITLE, "pl-1")} id="nodes-heading">
        Nodes
      </h2>
      <NodeRow node={node} />
    </section>
    <DisabledRow>{AGENTS_ROW}</DisabledRow>
    <DisabledRow>Settings</DisabledRow>
    <UsageMeters />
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

/**
 * The sidebar: the PROJECTS tree, the operations that have no screen yet, and
 * at the bottom the Node, "Your agents", "Settings", the usage meters' room
 * and the account row. From `lg` up it sits beside the page; below that it
 * covers the page, under the top bar, until its toggle or a tap beside it
 * closes it.
 */
export const AppSidebar = ({
  activeId,
  focusedId,
  node,
  now,
  onSignOut,
  projects,
  sessions,
}: {
  readonly activeId?: string;
  readonly focusedId?: string;
  readonly node: NodeStatusView;
  /** The clock at the last read of the Sessions, in milliseconds. */
  readonly now: number;
  readonly onSignOut: () => void;
  readonly projects: readonly ProjectSummary[];
  readonly sessions: ReadonlyMap<string, readonly SessionEntry[]>;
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
            projects={projects}
            sessions={sessions}
          />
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
        </nav>
        <SidebarFooter node={node} onSignOut={onSignOut} />
      </aside>
    </>
  );
};
