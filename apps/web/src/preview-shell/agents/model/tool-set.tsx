"use client";

import { isVendorExecutorId } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { TOOL_GROUPS } from "../../conversation";

import type { AgentDraft } from "./model";
import { FOCUS, META } from "./parts";

export const LABEL =
  "text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]";

const CHIP = cn(
  "rounded-md border border-[oklch(var(--shell-composer-border))] px-2 py-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] aria-pressed:bg-[oklch(var(--shell-row-hover))] aria-pressed:font-[var(--shell-fw-semibold)] aria-pressed:text-[oklch(var(--shell-text-primary))]",
  FOCUS,
);

/** One value of a set, or the set without it; an empty set leaves the draft. */
const toggled = (
  draft: AgentDraft,
  key: "mcpServers" | "tools",
  value: string,
): AgentDraft => {
  const { [key]: before = [], ...rest } = draft;
  const after = before.includes(value)
    ? before.filter((each) => each !== value)
    : [...before, value];
  return after.length === 0 ? rest : { ...rest, [key]: after };
};

/** A labelled row of toggle chips, one per value; none when there is nothing to pick. */
const Chips = ({
  chosen = [],
  hint,
  label,
  onToggle,
  values,
}: {
  readonly chosen?: readonly string[];
  readonly hint: string;
  readonly label: string;
  readonly onToggle: (value: string) => void;
  readonly values: readonly string[];
}) =>
  values.length === 0 ? null : (
    <fieldset className="flex flex-col gap-y-1.5">
      <legend className={LABEL}>{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {values.map((value) => (
          <button
            aria-pressed={chosen.includes(value)}
            className={CHIP}
            key={value}
            onClick={() => {
              onToggle(value);
            }}
            type="button"
          >
            {value}
          </button>
        ))}
      </div>
      <span className={META}>{hint}</span>
    </fieldset>
  );

/**
 * The tool groups and MCP servers the Agent's Sessions start with; the rest
 * stay loadable on demand. MCP servers show for Claude Code and Codex alone.
 */
export const ToolSetFields = ({
  draft,
  mcpServers,
  onChange,
}: {
  readonly draft: AgentDraft;
  readonly mcpServers: readonly string[];
  readonly onChange: (draft: AgentDraft) => void;
}) => (
  <>
    <Chips
      {...(draft.tools === undefined ? {} : { chosen: draft.tools })}
      hint="None picked: the Node's own set."
      label="Tools"
      onToggle={(value) => {
        onChange(toggled(draft, "tools", value));
      }}
      values={TOOL_GROUPS}
    />
    <Chips
      {...(draft.mcpServers === undefined ? {} : { chosen: draft.mcpServers })}
      hint="Claude Code and Codex only."
      label="MCP servers"
      onToggle={(value) => {
        onChange(toggled(draft, "mcpServers", value));
      }}
      values={isVendorExecutorId(draft.executor) ? mcpServers : []}
    />
  </>
);
