"use client";

import { cn } from "@vllnt/ui";

import { ListRowBody, listRowClass } from "../../../rows";
import type { PickerExecutor } from "../..";
import { AgentFace, ageOf, useGoalBoard } from "../../goals";
import { ShellLink as Link } from "../../navigation";
import { FlowDialog, FlowOutcome } from "../../node-flow";
import type { AgentEntry } from "../model";
import { agentChange } from "../model";
import {
  AgentMenu,
  AgentStateDot,
  agentStatusLabelOf,
  META,
  ScopePill,
} from "../model";
import {
  agentChatHrefOf,
  agentSettingsHrefOf,
  currentGoalOf,
  executorLabelOf,
  scopeLabelOf,
} from "../model";
import { useAgentList } from "../model";

export type ProjectName = { readonly id: string; readonly name: string };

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
export const AgentTableRow = ({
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
