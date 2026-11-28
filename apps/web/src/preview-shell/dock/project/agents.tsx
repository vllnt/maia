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

/** The state mark: a dot when still, text motion while the Agent works. The row's hidden words name the state once. */
const StateMark = ({ state }: { readonly state: AgentState }) =>
  state === "working" ? (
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
        STATE[state].dot,
      )}
    />
  );

const SCOPE_WORDS: Readonly<Record<AgentView["scope"]["kind"], string>> = {
  project: "This Project",
  workspace: "Workspace",
};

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
    <StateMark state={agent.state ?? "idle"} />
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
    <span className="sr-only">, {STATE[agent.state ?? "idle"].words}</span>
    <span className={cn(META_TEXT, "shrink-0")}>
      {SCOPE_WORDS[agent.scope.kind]}
    </span>
    {href === undefined ? null : (
      <a
        aria-label={`Chat with ${agent.name}`}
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
        Chat
      </a>
    )}
  </li>
);

/** The Project's Agents on Home, both kinds, each with its state dot and a Chat link. */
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
