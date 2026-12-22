"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import { ArrowLeft } from "lucide-react";

import type { PickerExecutor, SessionRow } from "../..";
import { AgentFace } from "../../goals";
import { ShellLink as Link } from "../../navigation";
import { CliOnly, FlowButton } from "../../node-flow";
import { RoutineList, RunHistory, useRoutineBoard } from "../../routines";
import { settingsHref } from "../../topbar";
import { UsageOf } from "../../usage-slot";
import type { AgentEntry } from "../model";
import { agentChange, agentCliOf } from "../model";
import {
  AgentStateDot,
  agentStatusLabelOf,
  BUTTON,
  FOCUS,
  META,
  ScopePill,
} from "../model";
import {
  agentChatHrefOf,
  executorLabelOf,
  MAX_AGENT_NAME_CHARACTERS,
  scopeLabelOf,
} from "../model";
import { useAgentList } from "../model";

import { AGENT_SETTINGS_TABS, type AgentSettingsTab } from "./tabs";

export type AgentSettingsProps = {
  readonly agentId: string;
  readonly executors: readonly PickerExecutor[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The Sessions the Agent started (children of its home Session), newest first. */
  readonly sessions: readonly SessionRow[];
  /** The part the address names (`?tab=`); the sidebar lists the parts. */
  readonly tab: AgentSettingsTab;
  readonly workspaceId: string;
};

const Header = ({
  agent,
  workspaceId,
}: {
  readonly agent: AgentEntry;
  readonly workspaceId: string;
}) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-thread-pad-x)]">
    <Link
      aria-label={`Back to the chat with ${agent.name}`}
      back
      className={cn(BUTTON, "w-7 justify-center border-transparent px-0")}
      href={agentChatHrefOf(workspaceId, agent.id)}
    >
      <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
    </Link>
    <AgentFace agent={agent} />
    <h1
      className="min-w-0 truncate text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]"
      title={agent.name}
    >
      {agent.name}
    </h1>
    <span className={cn(META, "flex items-center gap-x-1.5")}>
      <AgentStateDot agent={agent} />
      {agentStatusLabelOf(agent)}
    </span>
  </header>
);

const FIELD_LABEL =
  "text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]";
const INPUT = cn(
  "h-9 min-w-0 flex-1 rounded-[0.5rem] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]",
  FOCUS,
);

/** Active, or disabled for good; Disable goes through the Node's preview and a confirmation. */
const StateControl = ({ agent }: { readonly agent: AgentEntry }) => {
  const disable = agentChange.useChange();
  if (!agent.detail.enabled)
    return (
      <p className={META}>
        Disabled for good: it neither answers nor runs. The Node keeps a
        disabled Agent disabled; create a new one to bring it back.
      </p>
    );
  return (
    <div className="flex flex-wrap items-start gap-3">
      <span className={cn(META, "pt-1")}>
        Active: it answers and its Routines run.
      </span>
      <FlowButton
        controls={disable}
        label="Disable…"
        onAsk={() => {
          disable.ask({ agentId: agent.id, kind: "disable" });
        }}
      />
    </div>
  );
};

/** The name, renamed through the Node's preview and a confirmation. */
const NameField = ({ agent }: { readonly agent: AgentEntry }) => {
  const rename = agentChange.useChange();
  const [name, setName] = useState(agent.name);
  const trimmed = name.trim();
  const invalid = trimmed === "" || trimmed.length > MAX_AGENT_NAME_CHARACTERS;
  return (
    <div className="flex flex-col gap-y-1.5">
      <label className={FIELD_LABEL} htmlFor={`agent-name-${agent.id}`}>
        Name
      </label>
      <div className="flex flex-wrap items-start gap-2">
        <input
          className={INPUT}
          id={`agent-name-${agent.id}`}
          maxLength={MAX_AGENT_NAME_CHARACTERS}
          onChange={(event) => {
            setName(event.target.value);
          }}
          value={name}
        />
        <FlowButton
          controls={rename}
          disabled={invalid || trimmed === agent.name}
          label="Rename…"
          onAsk={() => {
            rename.ask({ agentId: agent.id, kind: "rename", name: trimmed });
          }}
        />
      </div>
    </div>
  );
};

/** One line of the Agent's spec, as the Node holds it. */
const SpecLine = ({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) => (
  <div className="flex gap-x-3">
    <dt className={cn(FIELD_LABEL, "w-24 shrink-0")}>{label}</dt>
    <dd className="min-w-0 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] [overflow-wrap:anywhere]">
      {value}
    </dd>
  </div>
);

/**
 * The Agent's configuration: its state and Disable, its name with Rename,
 * then what it runs on and its instruction as the Node holds them. The
 * instruction has one editor, in Settings › Rules and instructions, with its
 * preview and receipt; executor, model and effort change from the CLI.
 */
const Configuration = ({
  agent,
  executors,
  projects,
}: {
  readonly agent: AgentEntry;
  readonly executors: readonly PickerExecutor[];
  readonly projects: AgentSettingsProps["projects"];
}) => (
  <div className="flex max-w-2xl flex-col gap-y-5">
    <StateControl agent={agent} />
    <div className="flex items-center gap-x-2">
      <span className={META}>Works in</span>
      <ScopePill
        label={scopeLabelOf(agent.scope, projects)}
        workspace={agent.scope.kind === "workspace"}
      />
    </div>
    <NameField agent={agent} key={agent.name} />
    <dl className="flex flex-col gap-y-2">
      <SpecLine
        label="Executor"
        value={executorLabelOf(executors, agent.detail.executor)}
      />
      <SpecLine
        label="Model"
        value={agent.detail.model ?? "Executor default"}
      />
      <SpecLine
        label="Effort"
        value={agent.detail.effort ?? "Executor default"}
      />
    </dl>
    <CliOnly
      command={agentCliOf.revise(agent.id)}
      missing="Executor, model and effort are not changed from this page."
    />
    <div className="flex flex-col gap-y-1.5">
      <span className={FIELD_LABEL}>Instruction</span>
      <p className="whitespace-pre-wrap rounded-[0.5rem] border border-[oklch(var(--shell-divider))] p-3 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]">
        {agent.detail.instruction}
      </p>
      <Link className={cn(BUTTON, "w-fit")} href={settingsHref("instructions")}>
        Edit in Rules and instructions (Agent level)
      </Link>
    </div>
    <p className={META}>{`Created by ${agent.detail.createdBy}.`}</p>
  </div>
);

const Activity = ({
  sessions,
}: {
  readonly sessions: readonly SessionRow[];
}) =>
  sessions.length === 0 ? (
    <p className={cn(META, "py-6")}>It has not started a Session yet.</p>
  ) : (
    <ul aria-label="Sessions it started" className="flex flex-col">
      {sessions.map((session) => (
        <li
          className="flex h-11 items-center gap-x-3 px-[var(--shell-thread-row-pad-x)]"
          key={session.id}
        >
          <span
            className="min-w-0 flex-1 truncate text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]"
            title={session.title}
          >
            {session.title}
          </span>
          <span className={cn(META, "truncate")} title={session.statusLine}>
            {session.statusLine}
          </span>
          <span className={cn(META, "w-16 shrink-0 text-right tabular-nums")}>
            {session.when}
          </span>
        </li>
      ))}
    </ul>
  );

/** The Agent's Routines, then their run history. */
const AgentRoutines = ({
  agent,
  projects,
  workspaceId,
}: {
  readonly agent: AgentEntry;
  readonly projects: AgentSettingsProps["projects"];
  readonly workspaceId: string;
}) => {
  const { board } = useRoutineBoard();
  const routines = board.routines.filter(
    (routine) => routine.agentId === agent.id,
  );
  return (
    <div className="flex flex-col gap-y-6">
      <RoutineList
        agents={[agent]}
        compact
        projects={projects}
        routines={routines}
        workspaceId={workspaceId}
      />
      {routines.length === 0 ? null : (
        <RunHistory routineIds={routines.map(({ id }) => id)} />
      )}
    </div>
  );
};

/**
 * An Agent's settings page: Configuration (state with Disable, scope, name
 * with Rename, what it runs on and its instruction), its Routines (with
 * their run history) and the Sessions it started. Every change goes through
 * the Node's preview, a confirmation and its receipt.
 */
export const AgentSettings = ({
  agentId,
  executors,
  projects,
  sessions,
  tab,
  workspaceId,
}: AgentSettingsProps) => {
  const { agents } = useAgentList();
  const agent = agents.find(({ id }) => id === agentId);
  if (agent === undefined)
    return <p className={cn(META, "p-6")}>This Agent no longer exists.</p>;
  return (
    <section
      aria-label={`${agent.name} settings`}
      className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]"
    >
      <Header agent={agent} workspaceId={workspaceId} />
      <div
        aria-label={AGENT_SETTINGS_TABS.find(({ id }) => id === tab)?.label}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-5 md:px-[var(--shell-thread-pad-x)]"
        role="region"
      >
        {tab === "configuration" ? (
          <Configuration
            agent={agent}
            executors={executors}
            projects={projects}
          />
        ) : null}
        {tab === "routines" ? (
          <AgentRoutines
            agent={agent}
            projects={projects}
            workspaceId={workspaceId}
          />
        ) : null}
        {tab === "activity" ? <Activity sessions={sessions} /> : null}
        {tab === "usage" ? (
          <UsageOf level={{ agentId: agent.id, kind: "agent" }} />
        ) : null}
      </div>
    </section>
  );
};
