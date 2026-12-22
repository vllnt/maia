"use client";

import { type ReactNode, useState } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronDown, Plus } from "lucide-react";

import { ListRowBody, listRowClass } from "../../../rows";
import type { PickerExecutor } from "../..";
import { AgentFace, ageOf, useGoalBoard } from "../../goals";
import { ShellLink as Link } from "../../navigation";
import { FlowDialog, FlowOutcome } from "../../node-flow";
import type { AgentEntry, AgentScopeFilter } from "../model";
import { agentChange } from "../model";
import { NewAgentSheet } from "../model";
import {
  AgentMenu,
  AgentStateDot,
  agentStatusLabelOf,
  BUTTON,
  CAPS,
  META,
  PRIMARY,
  ScopePill,
} from "../model";
import {
  agentChatHrefOf,
  agentSettingsHrefOf,
  currentGoalOf,
  executorLabelOf,
  filterAgents,
  scopeCountsOf,
  scopeLabelOf,
} from "../model";
import { useAgentList } from "../model";

type ProjectName = { readonly id: string; readonly name: string };

export type WorkspaceAgentsProps = {
  /** The executors the create form offers (the picker's options). */
  readonly executors: readonly PickerExecutor[];
  /** The shell's buttons for the start of the header (the rail drawer's opener below `md`). */
  readonly headerStart?: ReactNode;
  /** The MCP servers the Node registered, which the create form offers. */
  readonly mcpServers?: readonly string[];
  readonly projects: readonly ProjectName[];
  readonly workspaceId: string;
};

const CHIPS: readonly (readonly [AgentScopeFilter, string])[] = [
  ["all", "All"],
  ["workspace", "Workspace"],
  ["project", "Project"],
];

const ScopeChips = ({
  counts,
  onChange,
  value,
}: {
  readonly counts: Readonly<Record<AgentScopeFilter, number>>;
  readonly onChange: (value: AgentScopeFilter) => void;
  readonly value: AgentScopeFilter;
}) => (
  <div aria-label="Scope" className="flex gap-1" role="radiogroup">
    {CHIPS.map(([id, label]) => (
      <button
        aria-checked={value === id}
        className={cn(
          BUTTON,
          "h-7 border-transparent text-[oklch(var(--shell-text-secondary))]",
          value === id &&
            "border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]",
        )}
        key={id}
        onClick={() => {
          onChange(id);
        }}
        role="radio"
        type="button"
      >
        {label}
        <span className="tabular-nums text-[oklch(var(--shell-text-muted))]">
          {counts[id]}
        </span>
      </button>
    ))}
  </div>
);

type RowProps = {
  readonly agent: AgentEntry;
  readonly executors: readonly PickerExecutor[];
  readonly projects: readonly ProjectName[];
  readonly workspaceId: string;
};

const LastRun = ({ agent }: { readonly agent: AgentEntry }) => {
  const { now } = useAgentList();
  return (
    <span
      className={cn(
        META,
        "hidden w-16 shrink-0 text-right tabular-nums [@container(min-width:44rem)]:block",
      )}
    >
      <span className="sr-only">Last run: </span>
      {agent.detail.lastRunAt === undefined
        ? "Never"
        : `${ageOf(agent.detail.lastRunAt, now)} ago`}
    </span>
  );
};

/** A row's scope, state, and executor with model, each shown as the row widens. */
const RowFacts = ({
  agent,
  executors,
  projects,
}: Pick<RowProps, "agent" | "executors" | "projects">) => {
  const setup = [
    executorLabelOf(executors, agent.detail.executor),
    agent.detail.model,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <span className="hidden w-28 shrink-0 [@container(min-width:30rem)]:block">
        <ScopePill
          label={scopeLabelOf(agent.scope, projects)}
          workspace={agent.scope.kind === "workspace"}
        />
      </span>
      <span
        className={cn(
          META,
          "hidden w-24 shrink-0 truncate [@container(min-width:38rem)]:block",
        )}
      >
        {agentStatusLabelOf(agent)}
      </span>
      <span
        className={cn(
          META,
          "hidden w-40 shrink-0 truncate [@container(min-width:52rem)]:block",
        )}
        title={setup}
      >
        {setup}
      </span>
    </>
  );
};

/**
 * The line under a row's name: its instruction or current goal; below 30rem,
 * where the scope and state columns leave, its scope and state instead, so
 * a phone still tells the rows apart (UI-AUDIT W19).
 */
const RowLine = ({ agent, projects }: Pick<RowProps, "agent" | "projects">) => {
  const { state } = useGoalBoard();
  const goal = currentGoalOf(state.goals, agent.id);
  return (
    <>
      <span className="[@container(min-width:30rem)]:hidden">
        {scopeLabelOf(agent.scope, projects)} · {agentStatusLabelOf(agent)}
      </span>
      <span className="hidden [@container(min-width:30rem)]:inline">
        {goal === undefined ? agent.detail.instruction : `Working on “${goal}”`}
      </span>
    </>
  );
};

/**
 * One row of the list: state, face, the name over its instruction, then
 * scope, state, executor and model, last run and the menu as the row
 * widens. The name's link covers the row; the menu sits above it. The
 * Node's answer to a Disable asked here shows under the row, outside the
 * link, so its details open and never clip.
 */
const AgentTableRow = ({
  agent,
  executors,
  projects,
  workspaceId,
}: RowProps) => {
  const disable = agentChange.useChange();
  const answered =
    disable.state.step === "done" || disable.state.step === "failed";
  return (
    <li>
      <div
        className={cn(
          listRowClass({ twoLines: true }),
          "relative has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-inset has-[a:focus-visible]:ring-ring",
        )}
      >
        <ListRowBody
          end={
            <>
              <RowFacts
                agent={agent}
                executors={executors}
                projects={projects}
              />
              <LastRun agent={agent} />
              <span className="relative z-10 flex">
                <AgentMenu
                  agent={agent}
                  chatHref={agentChatHrefOf(workspaceId, agent.id)}
                  {...(agent.detail.enabled
                    ? {
                        onDisable: () => {
                          disable.ask({ agentId: agent.id, kind: "disable" });
                        },
                      }
                    : {})}
                  settingsHref={agentSettingsHrefOf(workspaceId, agent.id)}
                />
              </span>
              <FlowDialog controls={disable} label="Disable" />
            </>
          }
          icon={<AgentFace agent={agent} />}
          status={<AgentStateDot agent={agent} />}
          subtitle={<RowLine agent={agent} projects={projects} />}
          title={
            <Link
              className="outline-none after:absolute after:inset-0"
              href={agentChatHrefOf(workspaceId, agent.id)}
            >
              {agent.name}
            </Link>
          }
          titleText={agent.name}
        />
      </div>
      {answered ? (
        <FlowOutcome
          className="px-[var(--shell-thread-row-pad-x)] pb-2"
          state={disable.state}
        />
      ) : null}
    </li>
  );
};

const useAgentsPage = () => {
  const { agents } = useAgentList();
  const [scope, setScope] = useState<AgentScopeFilter>("all");
  const [projectId, setProjectId] = useState<string>();
  const [creating, setCreating] = useState(false);
  return {
    agents,
    creating,
    projectId,
    scope,
    setCreating,
    setProjectId,
    setScope,
    shown: filterAgents(agents, { projectId, scope }),
  };
};

type Page = ReturnType<typeof useAgentsPage>;

const AgentsHeader = ({
  headerStart,
  onNew,
}: {
  readonly headerStart?: ReactNode;
  readonly onNew: () => void;
}) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-thread-pad-x)]">
    {headerStart}
    <h1
      className="flex-1 text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]"
      id="agents-title"
    >
      Agents
    </h1>
    <button className={PRIMARY} onClick={onNew} type="button">
      <Plus aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      New Agent
    </button>
  </header>
);

const AgentRows = ({
  executors,
  page,
  projects,
  workspaceId,
}: Pick<WorkspaceAgentsProps, "executors" | "projects" | "workspaceId"> & {
  readonly page: Page;
}) =>
  page.shown.length === 0 ? (
    <p className={cn(META, "py-10 text-center")}>
      No Agents here yet. An Agent is a teammate you chat with and can give
      Routines.
    </p>
  ) : (
    <>
      <ColumnLabels />
      <ul aria-label="Agents" className="flex flex-col">
        {page.shown.map((agent) => (
          <AgentTableRow
            agent={agent}
            executors={executors}
            key={agent.id}
            projects={projects}
            workspaceId={workspaceId}
          />
        ))}
      </ul>
    </>
  );

/**
 * The column names over the rows, each shown at the width its column
 * appears, so "Never" reads as the last run. Screen readers get each
 * cell's own words instead.
 */
const ColumnLabels = () => (
  <div
    aria-hidden="true"
    className={cn(
      CAPS,
      "flex items-center gap-x-[var(--shell-thread-col-gap)] px-[var(--shell-thread-row-pad-x)] pb-1 pt-3",
    )}
  >
    <span className="w-[var(--shell-thread-dot)] shrink-0" />
    <span className="w-[var(--shell-rail-project-icon)] shrink-0" />
    <span className="min-w-[8rem] flex-1">Agent</span>
    <span className="hidden w-28 shrink-0 [@container(min-width:30rem)]:block">
      Scope
    </span>
    <span className="hidden w-24 shrink-0 [@container(min-width:38rem)]:block">
      State
    </span>
    <span className="hidden w-40 shrink-0 [@container(min-width:52rem)]:block">
      Runs on
    </span>
    <span className="hidden w-16 shrink-0 text-right [@container(min-width:44rem)]:block">
      Last run
    </span>
    <span className="w-7 shrink-0 [@media(pointer:coarse)]:w-11" />
  </div>
);

/** "New Agent" from the Workspace page: in the Project the filter names, else the first. */
const CreateAgent = ({
  executors,
  mcpServers,
  page,
  projects,
}: {
  readonly executors: readonly PickerExecutor[];
  readonly mcpServers?: readonly string[];
  readonly page: Page;
  readonly projects: readonly ProjectName[];
}) => {
  const handleOpenChange = page.setCreating;
  return (
    <NewAgentSheet
      executors={executors}
      {...(mcpServers === undefined ? {} : { mcpServers })}
      onOpenChange={handleOpenChange}
      open={page.creating}
      {...(page.projectId === undefined ? {} : { projectId: page.projectId })}
      projects={projects}
    />
  );
};

/**
 * Every Agent of the Workspace, both kinds, as a table: scope chips and a
 * Project filter, a menu per row (Disable… through the Node's preview and
 * a confirmation) and "New Agent".
 */
export const WorkspaceAgents = ({
  executors,
  headerStart,
  mcpServers,
  projects,
  workspaceId,
}: WorkspaceAgentsProps) => {
  const page = useAgentsPage();
  const handleScope = page.setScope;
  const handleProject = page.setProjectId;
  return (
    <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]">
      <AgentsHeader
        headerStart={headerStart}
        onNew={() => {
          page.setCreating(true);
        }}
      />
      <div className="flex flex-wrap items-center gap-2 px-3 pt-3 md:px-[var(--shell-thread-pad-x)]">
        <ScopeChips
          counts={scopeCountsOf(page.agents)}
          onChange={handleScope}
          value={page.scope}
        />
        <ProjectFilter
          onChange={handleProject}
          projects={projects}
          value={page.projectId}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 [container-type:inline-size] md:px-[var(--shell-thread-pad-x)]">
        <AgentRows
          executors={executors}
          page={page}
          projects={projects}
          workspaceId={workspaceId}
        />
      </div>
      <CreateAgent
        executors={executors}
        {...(mcpServers === undefined ? {} : { mcpServers })}
        page={page}
        projects={projects}
      />
    </div>
  );
};

const ProjectFilter = ({
  onChange,
  projects,
  value,
}: {
  readonly onChange: (projectId?: string) => void;
  readonly projects: readonly ProjectName[];
  readonly value?: string;
}) => (
  <DropdownMenu>
    {/* A filter beside the tabs, not a fourth tab: it names what it filters and opens a list. */}
    <DropdownMenuTrigger className={cn(BUTTON, "ml-auto")}>
      <span className="text-[oklch(var(--shell-text-secondary))]">
        Project:
      </span>
      {projects.find(({ id }) => id === value)?.name ?? "Any"}
      <ChevronDown
        aria-hidden="true"
        className="h-3.5 w-3.5"
        strokeWidth={1.5}
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      <DropdownMenuItem
        onSelect={() => {
          onChange();
        }}
      >
        Any Project
      </DropdownMenuItem>
      {projects.map((project) => (
        <DropdownMenuItem
          key={project.id}
          onSelect={() => {
            onChange(project.id);
          }}
        >
          {project.name}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);
