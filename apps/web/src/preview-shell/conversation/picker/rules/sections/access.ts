import { isVendorExecutorId } from "@maiaos/protocol";

import {
  permissionLabel,
  type PickerChange,
  type PickerChoice,
  type PickerExecutorOffer,
  type PickerItem,
  type PickerOffer,
  type PickerPhase,
  type PickerSection,
  SANDBOX,
  TOOL_GROUPS,
} from "../offer";

const SANDBOX_LABEL = "Maia sandbox";
const HOST_NOTE = "Leaves the sandbox: runs as you on this machine";

/** Why a worktree Session offers no vendor mode: `session.create` takes no host authority with a worktree. */
const SANDBOX_ONLY = "A worktree Session runs in the Maia sandbox";

/**
 * The item a pick would leave the Maia sandbox for: a permission mode run
 * with host authority, picked while the Session still keeps the sandbox.
 * The picker asks before it applies one; any other pick applies at once.
 */
export const sandboxExitOf = (
  change: PickerChange,
  sections: readonly PickerSection[],
): PickerItem | undefined => {
  if (change.kind !== "permission") return undefined;
  const items = sections.find(({ id }) => id === "permission")?.items ?? [];
  const outside = items.some(
    ({ checked, leavesSandbox }) => checked && leavesSandbox === true,
  );
  const item = items.find(({ value }) => value === change.value);
  return outside || item?.leavesSandbox !== true ? undefined : item;
};

/** A permission item: the Maia sandbox, or a vendor mode run with host authority, which a worktree Session cannot take. */
const permissionItem = (
  value: string,
  checked: boolean,
  worktree: boolean,
): PickerItem => {
  const host = value !== SANDBOX;
  return {
    checked,
    disabled: host && worktree,
    label: host ? permissionLabel(value) : SANDBOX_LABEL,
    ...(host ? { reason: worktree ? SANDBOX_ONLY : HOST_NOTE } : {}),
    ...(host && !worktree ? { leavesSandbox: true as const } : {}),
    value,
  };
};

/** How a new Session asks before it acts: the Maia sandbox, or one of the executor's vendor modes; a started Session shows none. */
export const permissionSection = (
  executor: PickerExecutorOffer | undefined,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  const modes = executor?.permissions ?? [];
  if (phase === "started" || modes.length === 0) return undefined;
  const current = choice.permission ?? SANDBOX;
  return {
    id: "permission",
    items: [SANDBOX, ...modes].map((value) =>
      permissionItem(value, value === current, choice.checkout === "worktree"),
    ),
    label: "Permission",
  };
};

/** A section that takes a set: each value checked while the choice holds it. */
const setSection = (
  id: "mcp" | "tools",
  input: {
    readonly chosen?: readonly string[];
    readonly disabled?: boolean;
    readonly label: string;
    readonly note: string;
    readonly values: readonly string[];
  },
): PickerSection => {
  const chosen = new Set(input.chosen);
  return {
    id,
    items: input.values.map((value) => ({
      checked: chosen.has(value),
      disabled: input.disabled ?? false,
      label: value,
      value,
    })),
    label: input.label,
    note: input.note,
  };
};

/** The MCP servers a new Claude Code or Codex Session can start with, when the Node registered some. */
export const mcpSection = (
  options: PickerOffer,
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined => {
  const host =
    choice.permission !== undefined && choice.checkout !== "worktree";
  return phase === "started" ||
    !isVendorExecutorId(choice.executor) ||
    (options.mcpServers ?? []).length === 0
    ? undefined
    : setSection("mcp", {
        disabled: host,
        ...(choice.mcpServers === undefined
          ? {}
          : { chosen: choice.mcpServers }),
        label: "MCP servers",
        note: host
          ? "MCP servers need the Maia sandbox"
          : "Claude Code and Codex only",
        values: options.mcpServers ?? [],
      });
};

/** The tool groups a new Session starts with. */
export const toolsSection = (
  choice: PickerChoice,
  phase: PickerPhase,
): PickerSection | undefined =>
  phase === "started"
    ? undefined
    : setSection("tools", {
        ...(choice.tools === undefined ? {} : { chosen: choice.tools }),
        label: "Tools",
        note: "None picked: the Node's own set",
        values: TOOL_GROUPS,
      });
