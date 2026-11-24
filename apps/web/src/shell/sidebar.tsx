"use client";

import { type ReactNode, useCallback, useState } from "react";

import {
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  statusDotVariants,
  ThemeToggle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useSidebar,
} from "@vllnt/ui";
import { ChevronRight, LogOut, Plus } from "lucide-react";
import Link from "next/link";

import { AGENTS_ROW, OPERATIONS, type SidebarProject } from "../navigation";
import type { NodeStatusView } from "../node-status";

import { NEW_SESSION_HINT, THEME_DICTIONARY } from "./copy";
import { DisabledRow } from "./disabled-row";
import { ProjectRows } from "./project-rows";
import { FOCUS } from "./row-styles";

/** A set of ids a person toggles one at a time, such as the folded Projects. */
const useToggled = () => {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((id: string) => {
    setIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  return [ids, toggle] as const;
};

/** A group of the sidebar: a small muted lowercase label with a quiet chevron that folds it. */
const Group = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => (
  <Collapsible defaultOpen>
    <CollapsibleTrigger
      className={cn(
        "group flex w-full items-center gap-1 rounded-md px-1 py-1 text-[11px] text-muted-foreground hover:text-foreground",
        FOCUS,
      )}
    >
      <ChevronRight
        aria-hidden="true"
        className="size-3 transition-transform group-data-[state=open]:rotate-90"
      />
      {title}
    </CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>
);

/**
 * The header's switcher: the active Project over the Node it works on, and a
 * menu of the Projects, each a real link. (The UI package's own
 * `WorkspaceSwitcher` is a row of pills for a handful of entries.)
 */
const ProjectSwitcher = ({
  onNavigate,
  projects,
  subtitle,
  title,
}: {
  readonly onNavigate: () => void;
  readonly projects: readonly SidebarProject[];
  readonly subtitle: string;
  readonly title: string;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        className={cn(
          "flex min-w-0 flex-1 flex-col items-start rounded-md px-2 py-0.5 text-left hover:bg-accent",
          FOCUS,
        )}
        type="button"
      >
        <span className="w-full truncate text-xs text-foreground">{title}</span>
        <span className="w-full truncate text-[11px] text-muted-foreground">
          {subtitle}
        </span>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="font-mono text-xs">
      <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
        projects
      </DropdownMenuLabel>
      {projects.length === 0 ? (
        <DropdownMenuItem disabled>No Projects</DropdownMenuItem>
      ) : (
        projects.map(({ current, href, id, slug }) => (
          <DropdownMenuItem asChild key={id}>
            <Link
              aria-current={current ? "true" : undefined}
              href={href}
              onClick={onNavigate}
            >
              # {slug}
            </Link>
          </DropdownMenuItem>
        ))
      )}
    </DropdownMenuContent>
  </DropdownMenu>
);

/**
 * "New Session" waits for a later slice. It uses `aria-disabled` and not
 * `disabled`: a `disabled` button takes neither focus nor hover, so its
 * tooltip would stay out of reach of the keyboard and the pointer. It has no
 * click handler, so a press does nothing.
 */
const NewSession = () => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        aria-disabled="true"
        aria-label="New Session"
        className="size-7 shrink-0 cursor-not-allowed"
        size="icon"
        variant="ghost"
      >
        <Plus aria-hidden="true" className="size-4" />
      </Button>
    </TooltipTrigger>
    <TooltipContent>{NEW_SESSION_HINT}</TooltipContent>
  </Tooltip>
);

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

/** The projects and operations groups: each Project folds, widens and navigates on its own. */
const SidebarGroups = ({
  onNavigate,
  projects,
}: {
  readonly onNavigate: () => void;
  readonly projects: readonly SidebarProject[];
}) => {
  const [folded, fold] = useToggled();
  const [widened, widen] = useToggled();
  return (
    <nav
      aria-label="Maia"
      className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2"
    >
      <Group title="projects">
        <ul>
          {projects.map((project) => (
            <ProjectRows
              collapsed={folded.has(project.id)}
              expanded={widened.has(project.id)}
              key={project.id}
              onExpand={() => {
                widen(project.id);
              }}
              onNavigate={onNavigate}
              onToggle={() => {
                fold(project.id);
              }}
              project={project}
            />
          ))}
        </ul>
      </Group>
      <Group title="operations">
        <ul>
          {OPERATIONS.map((operation) => (
            <li key={operation}>
              <DisabledRow>{operation}</DisabledRow>
            </li>
          ))}
        </ul>
      </Group>
    </nav>
  );
};

/** The footer, under a hairline: the agents row (no screen yet), then the account row with the theme toggle. */
const SidebarFooter = ({ onSignOut }: { readonly onSignOut: () => void }) => (
  <div className="shrink-0 space-y-1 border-t border-border p-2">
    <DisabledRow>{AGENTS_ROW}</DisabledRow>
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
 * The sidebar: a header with the Project switcher and "+", the groups
 * (projects with their Sessions, operations), the Node, and the footer.
 * From `lg` up it sits beside the page; below that it covers the page, under
 * the top bar, until its toggle or a tap beside it closes it.
 */
export const AppSidebar = ({
  node,
  onSignOut,
  projects,
  title,
}: {
  readonly node: NodeStatusView;
  readonly onSignOut: () => void;
  readonly projects: readonly SidebarProject[];
  /** The active Project's name, or why there is none. */
  readonly title: string;
}) => {
  const { open, setOpen } = useSidebar();
  const close = useCallback(() => {
    setOpen(false);
  }, [setOpen]);
  return (
    <>
      {open ? (
        <button
          aria-hidden="true"
          className="fixed inset-x-0 bottom-0 top-10 z-20 bg-background/80 lg:hidden"
          data-scrim="sidebar"
          onClick={close}
          tabIndex={-1}
          type="button"
        />
      ) : null}
      <aside
        aria-label="Sidebar"
        className={cn(
          "fixed bottom-0 left-0 top-10 z-30 w-60 flex-col border-r border-border bg-sidebar font-mono text-xs lg:static lg:z-auto lg:flex lg:shrink-0",
          open ? "flex" : "hidden",
        )}
        id="sidebar"
      >
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
          <ProjectSwitcher
            onNavigate={close}
            projects={projects}
            subtitle={node.text}
            title={title}
          />
          <NewSession />
        </div>
        <SidebarGroups onNavigate={close} projects={projects} />
        <div className="shrink-0 px-2 pb-1">
          <Group title="nodes">
            <NodeRow node={node} />
          </Group>
        </div>
        <SidebarFooter onSignOut={onSignOut} />
      </aside>
    </>
  );
};
