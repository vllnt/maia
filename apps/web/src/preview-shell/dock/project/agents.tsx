import { cn } from "@vllnt/ui";
import { MessageCircle } from "lucide-react";

import { STATE_WORDS } from "../../../words";
import { AsciiSpinner } from "../../ascii";
import {
  FOCUS_RING,
  HOVER,
  META_TEXT,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
} from "../panes";

import { HomeSection } from "./section";

import type { AgentView } from "..";

type AgentState = NonNullable<AgentView["state"]>;

const STATE: Readonly<
  Record<AgentState, { readonly dot: string; readonly words: string }>
> = {
  idle: {
    dot: "border-[1.5px] border-[oklch(var(--status-ring))]",
    words: STATE_WORDS.ready,
  },
  "needs-you": {
    dot: "bg-[oklch(var(--status-needs-you))]",
    words: STATE_WORDS.needsYou,
  },
  working: { dot: "", words: STATE_WORDS.working },
};

type Waiting = NonNullable<AgentView["waiting"]>;

/** A waiting reason's colour: yellow while it waits on the person, red once it broke. */
const TONE: Readonly<
  Record<Waiting["tone"], { readonly dot: string; readonly text: string }>
> = {
  failed: {
    dot: "bg-[oklch(var(--status-failed))]",
    text: "text-[oklch(var(--status-failed-text))]",
  },
  "needs-you": {
    dot: STATE["needs-you"].dot,
    text: "text-[oklch(var(--status-needs-you))]",
  },
};

/** The state mark: a dot when still, red for a broken home Session, text motion while the Agent works. The row's hidden words name the state once. */
const StateMark = ({ agent }: { readonly agent: AgentView }) => {
  const state = agent.state ?? "idle";
  return state === "working" ? (
    <span aria-hidden="true" className="inline-flex shrink-0">
      <AsciiSpinner
        className="w-[var(--shell-thread-dot)] text-center text-[13px] text-[oklch(var(--shell-text-primary))]"
        label={STATE[state].words}
        motion="run"
      />
    </span>
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        "h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0 rounded-full",
        agent.waiting === undefined
          ? STATE[state].dot
          : TONE[agent.waiting.tone].dot,
      )}
    />
  );
};

const SCOPE_WORDS: Readonly<Record<AgentView["scope"]["kind"], string>> = {
  project: "This Project",
  workspace: "Workspace",
};

/** The Agent's chat; "Answer" when its home Session waits on the person, since the chat is where they answer. */
const ChatLink = ({
  agent,
  href,
}: {
  readonly agent: AgentView;
  readonly href: string;
}) => {
  const verb = agent.waiting === undefined ? "Chat" : "Answer";
  return (
    <a
      aria-label={`${verb} ${agent.waiting === undefined ? "with " : ""}${agent.name}`}
      className={cn(
        FOCUS_RING,
        "inline-flex h-7 shrink-0 items-center gap-x-1.5 rounded-[var(--radius-control)] px-2 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-composer-bg))] hover:text-[oklch(var(--shell-text-primary))]",
      )}
      href={href}
    >
      <MessageCircle
        aria-hidden="true"
        className="h-3.5 w-3.5"
        strokeWidth={1.5}
      />
      {verb}
    </a>
  );
};

/** The Agent's scope, or why its home Session waits on the person, in the tone of that wait. */
const AgentAside = ({ agent }: { readonly agent: AgentView }) =>
  agent.waiting === undefined ? (
    <span className={cn(META_TEXT, "shrink-0")}>
      {SCOPE_WORDS[agent.scope.kind]}
    </span>
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        META_TEXT,
        TONE[agent.waiting.tone].text,
        "min-w-0 max-w-[45%] shrink truncate",
      )}
      title={agent.waiting.line}
    >
      {agent.waiting.line}
    </span>
  );

const AgentLine = ({
  agent,
  href,
}: {
  readonly agent: AgentView;
  readonly href?: string;
}) => (
  <li
    className={cn(
      HOVER,
      "flex h-[36px] items-center gap-x-3 rounded-[var(--radius-control)] px-[var(--shell-thread-row-pad-x)]",
    )}
  >
    <StateMark agent={agent} />
    <span
      className={cn(
        ROW_TEXT,
        PRIMARY,
        "min-w-0 flex-1 truncate font-[var(--shell-fw-medium)]",
      )}
      title={agent.name}
    >
      {agent.name}
    </span>
    {/* Beside the cut-off name, not in it: inside, it sits past the name's end, off the window. */}
    <span className="sr-only">
      , {agent.waiting?.line ?? STATE[agent.state ?? "idle"].words}
    </span>
    <AgentAside agent={agent} />
    {href === undefined ? null : <ChatLink agent={agent} href={href} />}
  </li>
);

/**
 * The Project's Agents on Home, both kinds, each with its state dot and a
 * Chat link. An Agent whose home Session waits on the person says why, yellow while it waits and red once it broke, and its link
 * reads Answer: one press opens the chat where they answer.
 */
export const AgentsSection = ({
  agentHref,
  agents,
}: {
  readonly agentHref?: (id: string) => string;
  readonly agents: readonly AgentView[];
}) => (
  <HomeSection count={agents.length} title="Agents">
    {agents.length === 0 ? (
      <p className={cn(META_TEXT, PAD_X)}>No Agents in this Project yet.</p>
    ) : (
      <ul className={PAD_X}>
        {agents.map((agent) => (
          <AgentLine
            agent={agent}
            href={agentHref?.(agent.id)}
            key={agent.id}
          />
        ))}
      </ul>
    )}
  </HomeSection>
);
