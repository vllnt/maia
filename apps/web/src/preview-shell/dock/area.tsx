"use client";

import { Fragment, type ReactNode } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Ellipsis,
  Maximize2,
  Minimize2,
  Plus,
  Wrench,
  X,
} from "lucide-react";

import { CliOnly } from "../node-flow";

import { paneActionsOf } from "./actions";
import { DOCK_LABEL, PANE_INFO } from "./catalog";
import type { AgentView, HomeRoutines, PanelTools } from "./data";
import { useDock } from "./host";
import {
  type DockId,
  dockOf,
  otherDock,
  PANE_KINDS,
  type PaneKind,
} from "./layout";
import {
  BrowserPane,
  ChangesPane,
  ChecksPane,
  FilesPane,
  LogsPane,
  META_TEXT,
  PAD_X,
  PullRequestPane,
  TerminalPane,
} from "./panes";
import {
  AutomationPane,
  GithubPane,
  HomePane,
  PagePane,
  SettingsPane,
  UsagePane,
} from "./project";
import { DockTabs, panelIdOf, tabIdOf } from "./tabs";

const ICON_BUTTON =
  "h-11 w-11 shrink-0 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] md:h-[var(--shell-header-btn)] md:w-[var(--shell-header-btn)]";
const GLYPH = "h-[var(--shell-header-icon)] w-[var(--shell-header-icon)]";

/**
 * The "+" menu: every pane, with a check on the open ones; a closed pane
 * opens in this dock, an open one shows in the dock that holds it.
 */
const AddMenu = ({
  dock,
  onOpenElsewhere,
}: {
  readonly dock: DockId;
  readonly onOpenElsewhere?: () => void;
}) => {
  const api = useDock();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label="Open a pane"
          className={ICON_BUTTON}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Plus aria-hidden="true" className={GLYPH} strokeWidth={1.5} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Open a pane</DropdownMenuLabel>
        {PANE_KINDS.map((pane) => {
          const { icon: Icon, label } = PANE_INFO[pane];
          const openIn = dockOf(api.layout, pane);
          return (
            <DropdownMenuItem
              key={pane}
              onSelect={() => {
                api.open(pane, openIn ?? dock);
                if (openIn !== undefined && openIn !== dock)
                  onOpenElsewhere?.();
              }}
            >
              <Icon
                aria-hidden="true"
                className="mr-2 h-3.5 w-3.5"
                strokeWidth={1.5}
              />
              <span className="flex-1">{label}</span>
              {openIn === undefined ? null : (
                <Check
                  aria-label="open"
                  className="ml-3 h-3.5 w-3.5"
                  strokeWidth={1.5}
                />
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** One row of the right dock's Tools menu, as the frame's command table names it. */
export type ToolsMenuRow = {
  readonly disabled?: boolean;
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
  /** The shortcut as the person's platform prints it; empty for none. */
  readonly shortcut: string;
};

/** The Tools menu: the tools, then the layout commands. */
export type ToolsMenuRows = {
  readonly layout: readonly ToolsMenuRow[];
  readonly tools: readonly ToolsMenuRow[];
};

const MenuRows = ({ rows }: { readonly rows: readonly ToolsMenuRow[] }) =>
  rows.map((row) => (
    <DropdownMenuItem
      {...(row.disabled === true ? { disabled: true } : {})}
      key={row.id}
      onSelect={() => {
        row.run();
      }}
    >
      <span className="flex-1">{row.label}</span>
      {row.shortcut === "" ? null : (
        <DropdownMenuShortcut className="ml-6">
          {row.shortcut}
        </DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  ));

/**
 * The right dock's Tools menu: each tool opens or focuses its pane; then
 * maximize and the two panels. A phone keeps its header's room for the tabs:
 * "+" opens every pane there, as Maximize hides there too.
 */
const ToolsMenu = ({ rows }: { readonly rows: ToolsMenuRows }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button
        aria-label="Tools"
        className={cn(ICON_BUTTON, "max-md:hidden")}
        size="icon"
        type="button"
        variant="ghost"
      >
        <Wrench aria-hidden="true" className={GLYPH} strokeWidth={1.5} />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuLabel>Tools</DropdownMenuLabel>
      <MenuRows rows={rows.tools} />
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Layout</DropdownMenuLabel>
      <MenuRows rows={rows.layout} />
    </DropdownMenuContent>
  </DropdownMenu>
);

/** The active tab's actions, for people who do not right-click. */
const MoreMenu = ({ pane }: { readonly pane: PaneKind }) => {
  const api = useDock();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`${PANE_INFO[pane].label} actions`}
          className={ICON_BUTTON}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Ellipsis aria-hidden="true" className={GLYPH} strokeWidth={1.5} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{PANE_INFO[pane].label}</DropdownMenuLabel>
        {paneActionsOf(api.layout, pane).map((action) => (
          <Fragment key={action.id}>
            {action.id === "close" ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              disabled={action.disabled}
              onSelect={() => {
                api.apply(action.apply);
              }}
            >
              {action.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Maximize or restore, and fold the dock. */
const SizeButtons = ({ dock }: { readonly dock: DockId }) => {
  const api = useDock();
  const maximized = api.layout.maximized === dock;
  const MaximizeGlyph = maximized ? Minimize2 : Maximize2;
  return (
    <>
      <Button
        aria-label={maximized ? "Restore panel size" : "Maximize panel"}
        aria-pressed={maximized}
        className={cn(ICON_BUTTON, "max-md:hidden")}
        onClick={() => {
          api.toggleMaximized(dock);
        }}
        size="icon"
        type="button"
        variant="ghost"
      >
        <MaximizeGlyph aria-hidden="true" className={GLYPH} strokeWidth={1.5} />
      </Button>
      <Button
        aria-label={`Hide ${DOCK_LABEL[dock].toLowerCase()}`}
        className={ICON_BUTTON}
        onClick={() => {
          api.setCollapsed(dock, true);
        }}
        size="icon"
        type="button"
        variant="ghost"
      >
        {dock === "bottom" ? (
          <ChevronDown aria-hidden="true" className={GLYPH} strokeWidth={1.5} />
        ) : (
          <X
            aria-hidden="true"
            className="h-[18px] w-[18px]"
            strokeWidth={1.5}
          />
        )}
      </Button>
    </>
  );
};

/** On a phone with both docks open, brings the other dock's sheet to the front. */
const SwitchButton = ({
  dock,
  onSwitch,
}: {
  readonly dock: DockId;
  readonly onSwitch: () => void;
}) => (
  <Button
    aria-label={`Show the ${DOCK_LABEL[otherDock(dock)].toLowerCase()}`}
    className={cn(ICON_BUTTON, "md:hidden")}
    onClick={onSwitch}
    size="icon"
    type="button"
    variant="ghost"
  >
    <ArrowLeftRight aria-hidden="true" className={GLYPH} strokeWidth={1.5} />
  </Button>
);

export type DockAreaProps = {
  /** The Chat link of an Agent row on Home, such as the Agent's chat route. */
  readonly agentHref?: (id: string) => string;
  /** Home's Agents: the frame's `project.agents`, as the rail lists them under the Project. */
  readonly agents?: readonly AgentView[];
  readonly className?: string;
  readonly dock: DockId;
  /** What the GitHub tab shows: the Project's pull requests and issues; absent shows a note. */
  readonly github?: ReactNode;
  /** Home's goals line: the goals view's `ProjectGoalsLine` for the Project; absent hides it. */
  readonly goals?: ReactNode;
  /** "+" showed a pane that lives in the other dock: a drawer covering that dock closes. */
  readonly onOpenElsewhere?: () => void;
  /** On a phone with both docks open: show the other dock's sheet instead (one sheet at a time). */
  readonly onSwitch?: () => void;
  /** What the Page pane shows: the Project's page component. */
  readonly page?: ReactNode;
  /** Home's Routines: every Routine of the Project on a Project's page, and where they lead. */
  readonly routines?: HomeRoutines;
  /** What the Session tab shows: the focused Session's Node, branch, changes, pull requests and lineage. */
  readonly session?: ReactNode;
  /** The Sessions at the top of Home: the frame's `SessionsPanel` for the Project in view. */
  readonly sessions: ReactNode;
  /** What the Settings pane shows: the Project settings component, in one column. */
  readonly settings?: ReactNode;
  /** Tool panes the frame draws itself, such as the live Changes and Pull request panes; each one given wins over `tools`. */
  readonly toolPanes?: Partial<Record<ToolPane, ReactNode>>;
  /** The tool panes' data: the frame's `data.panelTools`; absent shows each tool pane empty. */
  readonly tools?: PanelTools;
  /** The right dock's Tools menu, from the frame's command table; absent shows none. */
  readonly toolsMenu?: ToolsMenuRows;
  /** What the Usage pane shows: the usage of the Session, Agent or Project in view. */
  readonly usage?: ReactNode;
};

type ToolPane = Exclude<
  PaneKind,
  "automation" | "github" | "home" | "page" | "session" | "settings" | "usage"
>;
type OfferedPane = Exclude<ToolPane, "terminal">;

/** What the Node would need to fill each tool pane, in plain words. */
const NOT_OFFERED: Readonly<Record<OfferedPane, string>> = {
  browser: "a way to open the ports a Session serves",
  changes: "the changes of the Session's working copy",
  checks: "the checks of the Session's pull request",
  files: "a list and a read of the Session's files",
  linkedPullRequests: "the pull requests linked to the Session",
  logs: "the Session's and the Node's log lines",
  pullRequest: "the Session's pull request and its state",
};

/**
 * The Node keeps terminals per working copy (`terminal.*`, paired), but the
 * pane does not open one yet: it names the CLI line that does.
 */
const TERMINAL_CLI = (
  <CliOnly
    className={cn(PAD_X, "pt-3")}
    command="maia terminal list --workspace <workspace-id>"
    missing="The terminal is not in the browser yet."
  />
);

const ToolBody = ({
  dock,
  pane,
  tools,
}: {
  readonly dock: DockId;
  readonly pane: ToolPane;
  readonly tools: PanelTools;
}) => {
  switch (pane) {
    case "browser":
      return <BrowserPane view={tools.browser} />;

    case "changes":
      return <ChangesPane dock={dock} files={tools.changes} />;

    case "checks":
      return <ChecksPane runs={tools.runs} />;

    case "files":
      return <FilesPane dock={dock} view={tools.files} />;

    case "logs":
      return <LogsPane lines={tools.logs} streaming={tools.logsStreaming} />;

    case "linkedPullRequests":
    case "pullRequest":
      return <PullRequestPane view={tools.pullRequest} />;

    case "terminal":
      return <TerminalPane view={tools.terminal} />;
  }
};

type BodyProps = Omit<DockAreaProps, "className"> & {
  readonly pane: PaneKind;
};

const PaneBody = ({
  agentHref,
  agents,
  dock,
  github,
  goals,
  page,
  pane,
  routines,
  session,
  sessions,
  settings,
  toolPanes,
  tools,
  usage,
}: BodyProps) => {
  if (pane === "home") return <HomePane goals={goals} sessions={sessions} />;
  if (pane === "automation")
    return (
      <AutomationPane
        agentHref={agentHref}
        agents={agents}
        routines={routines}
      />
    );
  if (pane === "github") return <GithubPane content={github} />;
  if (pane === "page") return <PagePane content={page} />;
  if (pane === "settings") return <SettingsPane content={settings} />;
  if (pane === "usage") return <UsagePane content={usage} />;
  if (pane === "session") return session;
  const given = toolPanes?.[pane];
  if (given !== undefined) return given;
  if (tools !== undefined)
    return <ToolBody dock={dock} pane={pane} tools={tools} />;
  if (pane === "terminal") return TERMINAL_CLI;
  return (
    <p className={cn(META_TEXT, PAD_X, "pt-3")} data-testid="pane-not-offered">
      This Node does not offer this pane to a browser yet: it needs{" "}
      {NOT_OFFERED[pane]}.
    </p>
  );
};

/**
 * One dock: its tabs, the "+" and actions menus, maximize and fold, then the
 * active pane. It renders nothing while folded or empty, so the frame
 * collapses the space it holds. Below `md` it covers the screen as a sheet.
 */
export const DockArea = ({
  className,
  onOpenElsewhere,
  onSwitch,
  toolsMenu,
  ...props
}: DockAreaProps) => {
  const api = useDock();
  const { dock, tools } = props;
  const { active } = api.layout[dock];
  if (!api.isOpen(dock) || active === undefined) return null;
  return (
    <section
      aria-label={DOCK_LABEL[dock]}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-[oklch(var(--shell-canvas))] text-[oklch(var(--shell-text-primary))] max-md:fixed max-md:inset-0 max-md:z-50",
        className,
      )}
    >
      <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-0.5 border-b border-[oklch(var(--shell-divider))] pl-[var(--shell-header-pad-x)] pr-0.5 md:pr-2.5">
        <DockTabs dock={dock} tools={tools} />
        {onSwitch === undefined ? null : (
          <SwitchButton dock={dock} onSwitch={onSwitch} />
        )}
        {toolsMenu === undefined ? null : <ToolsMenu rows={toolsMenu} />}
        <AddMenu
          dock={dock}
          {...(onOpenElsewhere === undefined ? {} : { onOpenElsewhere })}
        />
        <MoreMenu pane={active} />
        <SizeButtons dock={dock} />
      </header>
      <div
        aria-labelledby={tabIdOf(active)}
        className="min-h-0 flex-1"
        id={panelIdOf(dock)}
        role="tabpanel"
      >
        <PaneBody {...props} pane={active} />
      </div>
    </section>
  );
};
