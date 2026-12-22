"use client";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { MoreHorizontal } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import { STATE_WORDS } from "../../../words";
import type { AgentState } from "../..";
import { AsciiSpinner } from "../../ascii";
import { ShellLink as Link } from "../../navigation";

import type { AgentEntry } from "./model";

export const NAME =
  "truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]";
export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
export const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]";
export const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
export const BUTTON = cn(
  "inline-flex h-7 shrink-0 items-center gap-x-1.5 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-50",
  FOCUS,
);
export const PRIMARY = cn(
  BUTTON,
  "border-transparent bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
);

const STATE_LABELS: Readonly<Record<"disabled" | AgentState, string>> = {
  disabled: "Disabled",
  idle: STATE_WORDS.ready,
  "needs-you": STATE_WORDS.needsYou,
  working: STATE_WORDS.working,
};

/** What the state dot says: Disabled wins over the home Session's state. */
export const agentStatusOf = (agent: AgentEntry): "disabled" | AgentState =>
  agent.detail.enabled ? (agent.state ?? "idle") : "disabled";

export const agentStatusLabelOf = (agent: AgentEntry) =>
  STATE_LABELS[agentStatusOf(agent)];

/** The 8 px state mark: yellow needs you, a ring idle, the running motion working, a dash disabled. */
export const AgentStateDot = ({ agent }: { readonly agent: AgentEntry }) => {
  const status = agentStatusOf(agent);
  if (status === "working")
    return (
      <span className="inline-flex w-2 shrink-0 items-center justify-center text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        <AsciiSpinner label={STATE_LABELS[status]} motion="run" />
      </span>
    );
  return (
    <span
      aria-label={STATE_LABELS[status]}
      className={cn(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        status === "needs-you" && "bg-[oklch(var(--status-needs-you))]",
        status === "idle" &&
          "border-[1.5px] border-[oklch(var(--status-ring))]",
        status === "disabled" &&
          "h-[1.5px] rounded-none bg-[oklch(var(--shell-text-muted))]",
      )}
      role="img"
      title={STATE_LABELS[status]}
    />
  );
};

/** `Workspace` outlined in the primary text, a Project's name on a grey fill; scope carries no colour. */
export const ScopePill = ({
  label,
  workspace,
}: {
  readonly label: string;
  readonly workspace: boolean;
}) => (
  <span
    className={cn(
      "inline-flex h-5 max-w-full shrink-0 items-center truncate rounded-full px-2 text-[length:var(--shell-fs-meta)] leading-none",
      workspace
        ? "border border-[oklch(var(--shell-text-muted))] text-[oklch(var(--shell-text-primary))]"
        : "bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-secondary))]",
    )}
    title={label}
  >
    {label}
  </span>
);

export type AgentMenuActions = {
  readonly chatHref: string;
  /** Asks the Node to disable the Agent for good; absent for a disabled Agent. */
  readonly onDisable?: () => void;
  readonly settingsHref: string;
};

/**
 * The row's `…` menu: Open chat, Settings, and Disable… while the Agent is
 * active. Disable goes through the Node's preview and a confirmation; the
 * Node has no archive, copy or re-enable for an Agent, so none shows.
 */
export const AgentMenu = ({
  agent,
  chatHref,
  onDisable,
  settingsHref,
}: AgentMenuActions & { readonly agent: AgentEntry }) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      aria-label={`More for ${agent.name}`}
      className={cn(
        "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[0.4375rem] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]",
        TOUCH_TARGET,
        FOCUS,
      )}
    >
      <MoreHorizontal
        aria-hidden="true"
        className="h-4 w-4"
        strokeWidth={1.5}
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem asChild>
        <Link href={chatHref}>Open chat</Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link href={settingsHref}>Settings</Link>
      </DropdownMenuItem>
      {onDisable === undefined ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onDisable}>Disable…</DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  </DropdownMenu>
);
