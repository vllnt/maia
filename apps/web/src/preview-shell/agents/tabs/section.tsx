"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import { MessageSquare, Plus } from "lucide-react";

import type { PickerExecutor } from "../..";
import { AgentFace, useGoalBoard } from "../../goals";
import { ShellLink as Link } from "../../navigation";
import type { AgentEntry } from "../model";
import { NewAgentSheet } from "../model";
import {
  AgentStateDot,
  agentStatusLabelOf,
  CAPS,
  FOCUS,
  META,
  NAME,
} from "../model";
import {
  agentChatHrefOf,
  currentGoalOf,
  executorLabelOf,
  filterAgents,
} from "../model";
import { useAgentList } from "../model";

export type ProjectAgentsSectionProps = {
  /** The executors the create form offers (the picker's options). */
  readonly executors: readonly PickerExecutor[];
  readonly projectId: string;
  /** The Project's name: the scope a new Agent gets. */
  readonly projectName: string;
  readonly workspaceId: string;
};

const ICON_BUTTON = cn(
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[0.375rem] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))]",
  FOCUS,
);

/** A 54 px row, as the Sessions panel's: face, name over its line (current goal, or executor and model), a Workspace mark, the state dot, Chat. */
const AgentPanelRow = ({
  agent,
  executors,
  workspaceId,
}: {
  readonly agent: AgentEntry;
  readonly executors: readonly PickerExecutor[];
  readonly workspaceId: string;
}) => {
  const { state } = useGoalBoard();
  const goal = currentGoalOf(state.goals, agent.id);
  const setup = [
    executorLabelOf(executors, agent.detail.executor),
    agent.detail.model,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary =
    goal === undefined
      ? `${agentStatusLabelOf(agent)} · ${setup}`
      : `Working on “${goal}”`;
  return (
    <li className="group flex h-[var(--shell-thread-row-h)] items-center gap-x-3 rounded-[var(--shell-rail-row-radius)] px-[var(--shell-thread-row-pad-x)] hover:bg-[oklch(var(--shell-row-hover))]">
      <AgentStateDot agent={agent} />
      <AgentFace agent={agent} />
      <Link
        className={cn("flex min-w-0 flex-1 flex-col", FOCUS)}
        href={agentChatHrefOf(workspaceId, agent.id)}
      >
        <span className="flex min-w-0 items-center gap-x-2">
          <span className={NAME} title={agent.name}>
            {agent.name}
          </span>
          {agent.scope.kind === "workspace" ? (
            <span
              className={cn(
                META,
                "shrink-0 text-[oklch(var(--shell-text-muted))]",
              )}
            >
              Workspace
            </span>
          ) : null}
        </span>
        <span className={cn(META, "truncate")} title={summary}>
          {summary}
        </span>
      </Link>
      <Link
        aria-label={`Chat with ${agent.name}`}
        className={ICON_BUTTON}
        href={agentChatHrefOf(workspaceId, agent.id)}
      >
        <MessageSquare
          aria-hidden="true"
          className="h-3.5 w-3.5"
          strokeWidth={1.5}
        />
      </Link>
    </li>
  );
};

/**
 * A Project's Agents for its right panel, compact: its own Agents and the
 * Workspace Agents linked to it (marked "Workspace"), each opening its chat,
 * with "New Agent" in a drawer.
 */
export const ProjectAgentsSection = ({
  executors,
  projectId,
  projectName,
  workspaceId,
}: ProjectAgentsSectionProps) => {
  const { agents } = useAgentList();
  const [creating, setCreating] = useState(false);
  const shown = filterAgents(agents, { projectId, scope: "all" });
  return (
    <section aria-labelledby={`agents-${projectId}`} className="flex flex-col">
      <div className="flex h-[var(--shell-thread-group-head-h)] items-center gap-x-2 px-[var(--shell-thread-row-pad-x)]">
        <h2 className={cn(CAPS, "flex-1")} id={`agents-${projectId}`}>
          <span>Agents</span>
          <span className="ml-2 tabular-nums text-[oklch(var(--shell-text-muted))]">
            {shown.length}
          </span>
        </h2>
        <button
          aria-label="New Agent"
          className={ICON_BUTTON}
          onClick={() => {
            setCreating(true);
          }}
          type="button"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      </div>
      {shown.length === 0 ? (
        <p className={cn(META, "px-[var(--shell-thread-row-pad-x)] py-2")}>
          No Agents work here yet.
        </p>
      ) : (
        <ul className="flex flex-col">
          {shown.map((agent) => (
            <AgentPanelRow
              agent={agent}
              executors={executors}
              key={agent.id}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
      )}
      <NewAgentSheet
        executors={executors}
        onOpenChange={setCreating}
        open={creating}
        projectId={projectId}
        projects={[{ id: projectId, name: projectName }]}
      />
    </section>
  );
};
