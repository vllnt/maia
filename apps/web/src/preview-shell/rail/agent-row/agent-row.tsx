"use client";

import { useLayoutEffect, useRef, useState } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { MoreHorizontal, Pencil, Plus, Settings2, Trash2 } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import type { AgentRow, AgentState } from "../..";
import { AsciiSpinner } from "../../ascii";
import { type AgentMenuAction, useRailActions } from "../state";
import { RailItem, type RailNav } from "../state";
import { handleParentKey, handleRailKey } from "../state";
import { InitialAvatar } from "../state";
import {
  agentFaceOf,
  agentRowTargetOf,
  isActiveTarget,
  type ProjectAgentRow,
} from "../state";
import { LABEL, ROW_BASE, TEXT_DIM, TEXT_STRONG } from "../state";

/** A row under a Project: 4 px shorter than the Project row, its avatar under the Project's name. */
const ROW_AGENT =
  "h-[calc(var(--shell-rail-project-h)-0.25rem)] gap-x-[var(--shell-rail-icon-gap)] pl-[calc(var(--shell-rail-row-pad-l)+var(--shell-rail-project-icon)+var(--shell-rail-icon-gap))] pr-[var(--shell-rail-row-pad-r)]";

/** The quiet tag beside the default Agent's name. */
const TAG =
  "shrink-0 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 text-[0.625rem] leading-[0.875rem] text-[oklch(var(--shell-rail-text-dim))]";

const MENU_ITEM = "gap-x-2 text-[length:var(--shell-fs-row)]";

export const DEFAULT_AGENT_DELETE_NOTE = "The default Agent can't be deleted";

/** The live state an Agent row ends with: the ASCII run while it works, the yellow dot when it needs you, nothing when idle. */
export const AgentLiveMark = ({ state }: { readonly state: AgentState }) => {
  if (state === "working")
    return (
      <AsciiSpinner
        className={cn("shrink-0 text-[length:var(--shell-fs-meta)]", TEXT_DIM)}
        label="Working"
      />
    );
  if (state === "needs-you")
    return (
      <span
        aria-label="Needs you"
        className="h-[var(--shell-rail-mark-dot)] w-[var(--shell-rail-mark-dot)] shrink-0 rounded-full bg-[oklch(var(--status-needs-you))]"
        role="img"
      />
    );
  return null;
};

/**
 * Delete on the default Agent: shown disabled with the reason under it (and
 * as its native tooltip), so the menu says why without a hover.
 */
const LockedDelete = () => (
  <>
    <DropdownMenuItem
      aria-description={DEFAULT_AGENT_DELETE_NOTE}
      className={cn(MENU_ITEM, "data-[disabled]:pointer-events-auto")}
      disabled
      title={DEFAULT_AGENT_DELETE_NOTE}
    >
      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      Delete
    </DropdownMenuItem>
    <p
      aria-hidden="true"
      className="px-2 pb-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-rail-text-dim))]"
    >
      {DEFAULT_AGENT_DELETE_NOTE}
    </p>
  </>
);

type AgentMenuProps = {
  readonly agent: AgentRow;
  readonly isDefault: boolean;
  readonly onCloseFocus: () => void;
  readonly onOpenChange: (open: boolean) => void;
  /** Turns the row into a name field. */
  readonly onRename: () => void;
  readonly open: boolean;
};

const MENU_ICON = {
  "aria-hidden": true,
  className: "h-3.5 w-3.5",
  strokeWidth: 1.5,
} as const;

const MENU_TRIGGER = cn(
  TOUCH_TARGET,
  "absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded opacity-0 hover:bg-[oklch(var(--shell-row-hover))] group-focus-within/agent:opacity-100 group-hover/agent:opacity-100 [@media(pointer:coarse)]:opacity-100",
);

const AgentMenu = ({
  agent,
  isDefault,
  onCloseFocus,
  onOpenChange,
  onRename,
  open,
}: AgentMenuProps) => {
  const { onAgentMenu, onRenameAgent } = useRailActions();
  const chosen = useRef<"action" | "rename" | undefined>(undefined);
  const pick = (action: AgentMenuAction) => () => {
    chosen.current = "action";
    onAgentMenu?.(action, agent);
  };
  return (
    <DropdownMenu onOpenChange={onOpenChange} open={open}>
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden="true"
          className={MENU_TRIGGER}
          tabIndex={-1}
          title={`Actions for ${agent.name}`}
          type="button"
        >
          <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="min-w-44 font-[family-name:var(--shell-font-sans)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const picked = chosen.current;
          chosen.current = undefined;
          if (picked === "rename") onRename();
          else if (picked === undefined) onCloseFocus();
        }}
      >
        {onRenameAgent === undefined ? null : (
          <DropdownMenuItem
            className={MENU_ITEM}
            onSelect={() => {
              chosen.current = "rename";
            }}
          >
            <Pencil {...MENU_ICON} />
            Rename
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={MENU_ITEM} onSelect={pick("settings")}>
          <Settings2 {...MENU_ICON} />
          Settings
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {isDefault ? (
          <LockedDelete />
        ) : (
          <DropdownMenuItem
            className={cn(MENU_ITEM, "text-[oklch(var(--status-failed))]")}
            onSelect={pick("delete")}
          >
            <Trash2 {...MENU_ICON} />
            Delete
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * The name field a row turns into for Rename: Enter or leaving the field
 * keeps the name, Escape keeps the old one.
 */
const RenameField = ({
  agent,
  onDone,
}: {
  readonly agent: AgentRow;
  readonly onDone: () => void;
}) => {
  const { onRenameAgent } = useRailActions();
  const face = agentFaceOf(agent);
  const field = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
  }, []);
  const finish = (name?: string) => {
    if (finished.current) return;
    finished.current = true;
    if (name !== undefined && name.trim() !== "" && name.trim() !== agent.name)
      onRenameAgent?.(agent, name);
    onDone();
  };
  return (
    <li data-rail-agent={agent.id} role="none">
      <div className={cn(ROW_BASE, ROW_AGENT)}>
        <InitialAvatar initial={face.initial} tone={face.tone} />
        <input
          aria-label={`Rename ${agent.name}`}
          className={cn(
            LABEL,
            TEXT_STRONG,
            "min-w-0 flex-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-transparent px-1",
          )}
          defaultValue={agent.name}
          maxLength={128}
          onBlur={(event) => {
            finish(event.currentTarget.value);
          }}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.key === "Process")
              return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            finish(
              event.key === "Enter" ? event.currentTarget.value : undefined,
            );
          }}
          ref={field}
        />
      </div>
    </li>
  );
};

type AgentTreeRowProps = {
  readonly nav: RailNav;
  readonly projectId: string;
  readonly row: ProjectAgentRow;
};

const AgentFace = ({
  agent,
  kind,
}: Pick<ProjectAgentRow, "agent" | "kind">) => {
  const face = agentFaceOf(agent);
  return (
    <>
      <InitialAvatar initial={face.initial} tone={face.tone} />
      <span className={cn(LABEL, TEXT_STRONG, "flex-initial")}>
        {agent.name}
      </span>
      {kind === "default" ? <span className={TAG}>default</span> : null}
      {kind === "workspace" ? (
        <span
          className={cn(
            "shrink-0 text-[length:var(--shell-fs-meta)]",
            TEXT_DIM,
          )}
          title="A Workspace Agent linked to this Project"
        >
          Workspace
        </span>
      ) : null}
      <span className="flex-1" />
      <AgentLiveMark state={face.state} />
    </>
  );
};

/** One Agent under a Project; right-click, Shift+F10, or its menu button opens actions. */
export const AgentTreeRow = ({ nav, projectId, row }: AgentTreeRowProps) => {
  const { agent, kind } = row;
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const focusRow = () => {
    item.current?.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
  };
  if (renaming)
    return (
      <RenameField
        agent={agent}
        onDone={() => {
          setRenaming(false);
          requestAnimationFrame(focusRow);
        }}
      />
    );
  const isDefault = kind === "default";
  const target = agentRowTargetOf(projectId, row);
  return (
    <li
      className="group/agent relative"
      data-rail-agent={agent.id}
      onContextMenu={(event) => {
        event.preventDefault();
        setOpen(true);
      }}
      ref={item}
      role="none"
    >
      <RailItem
        aria-haspopup="menu"
        aria-level={2}
        aria-selected={!isDefault && isActiveTarget(nav.active, target)}
        className={cn(ROW_AGENT, "pr-8")}
        nav={isDefault ? { ...nav, active: undefined } : nav}
        onKeyDown={(event) => {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            setOpen(true);
          } else handleParentKey(event);
        }}
        role="treeitem"
        target={target}
        title={
          isDefault
            ? `Open the ${agent.name} chat, the Project chat`
            : `Chat with ${agent.name}`
        }
      >
        <AgentFace agent={agent} kind={kind} />
      </RailItem>
      <AgentMenu
        agent={agent}
        isDefault={isDefault}
        onCloseFocus={focusRow}
        onOpenChange={setOpen}
        onRename={() => {
          setRenaming(true);
        }}
        open={open}
      />
    </li>
  );
};

/** The row past a folded Project's first Agents: "Show all ‹n›", or "Show fewer" once open. */
export const ShowAllAgentsRow = ({
  onToggle,
  showAll,
  total,
}: {
  readonly onToggle: () => void;
  readonly showAll: boolean;
  /** Every Agent the Project lists. */
  readonly total: number;
}) => (
  <li role="none">
    <button
      aria-expanded={showAll}
      aria-level={2}
      aria-selected={false}
      className={cn(
        ROW_BASE,
        ROW_AGENT,
        TEXT_DIM,
        "hover:text-[oklch(var(--shell-rail-text))]",
      )}
      data-rail-row=""
      onClick={onToggle}
      onKeyDown={(event) => {
        handleParentKey(event);
        if (!event.defaultPrevented) handleRailKey(event);
      }}
      role="treeitem"
      type="button"
    >
      <span className="inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 items-center justify-center">
        <MoreHorizontal
          aria-hidden="true"
          className="h-3 w-3"
          strokeWidth={1.75}
        />
      </span>
      <span className={cn(LABEL)}>
        {showAll ? "Show fewer" : `Show all ${String(total)}`}
      </span>
    </button>
  </li>
);

/** The last row under a Project: "+ New Agent", muted; it opens the create dialog. */
export const AddAgentRow = ({ onOpen }: { readonly onOpen: () => void }) => (
  <li role="none">
    <button
      aria-level={2}
      aria-selected={false}
      className={cn(
        ROW_BASE,
        ROW_AGENT,
        TEXT_DIM,
        "hover:text-[oklch(var(--shell-rail-text))]",
      )}
      data-rail-row=""
      onClick={onOpen}
      onKeyDown={(event) => {
        handleParentKey(event);
        if (!event.defaultPrevented) handleRailKey(event);
      }}
      role="treeitem"
      type="button"
    >
      <span className="inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 items-center justify-center">
        <Plus aria-hidden="true" className="h-3 w-3" strokeWidth={1.75} />
      </span>
      <span className={cn(LABEL)}>New Agent</span>
    </button>
  </li>
);
