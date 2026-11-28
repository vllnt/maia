"use client";

import { type KeyboardEvent, useRef } from "react";

import {
  cn,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@vllnt/ui";
import { MoreHorizontal, Pencil, Plus, Settings2, Trash2 } from "lucide-react";

import { AsciiSpinner } from "../ascii";

import { type AgentMenuAction, useRailActions } from "./actions";
import { RailItem, type RailNav } from "./item";
import { handleRailKey } from "./keys";
import { InitialAvatar } from "./marks";
import {
  agentFaceOf,
  agentRowTargetOf,
  isActiveTarget,
  type ProjectAgentRow,
  treeKeyActionOf,
} from "./state";
import { LABEL, ROW_BASE, TEXT_DIM, TEXT_STRONG } from "./styles";

import type { AgentRow, AgentState } from "..";

/** A row under a Project: 4 px shorter than the Project row, its avatar under the Project's name. */
const ROW_AGENT =
  "h-[calc(var(--shell-rail-project-h)-0.25rem)] gap-x-[var(--shell-rail-icon-gap)] pl-[calc(var(--shell-rail-row-pad-l)+var(--shell-rail-project-icon)+var(--shell-rail-icon-gap))] pr-[var(--shell-rail-row-pad-r)]";

/** The quiet tag beside the default Agent's name. */
const TAG =
  "shrink-0 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 text-[0.625rem] leading-[0.875rem] text-[oklch(var(--shell-rail-text-dim))]";

const MENU_ITEM = "gap-x-2 text-[length:var(--shell-fs-row)]";

export const DEFAULT_AGENT_DELETE_NOTE = "The default Agent can't be deleted";

/** Left steps from an Agent back to its Project row. */
const handleAgentKey = (event: KeyboardEvent<HTMLElement>) => {
  if (treeKeyActionOf(event.key, { level: 2 }) !== "parent") return;
  const parent = event.currentTarget
    .closest("[data-rail-project]")
    ?.querySelector<HTMLElement>("[data-rail-project-row]");
  if (parent === null || parent === undefined) return;
  event.preventDefault();
  parent.focus();
};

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
    <ContextMenuItem
      aria-description={DEFAULT_AGENT_DELETE_NOTE}
      className={cn(MENU_ITEM, "data-[disabled]:pointer-events-auto")}
      disabled
      title={DEFAULT_AGENT_DELETE_NOTE}
    >
      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      Delete
    </ContextMenuItem>
    <p
      aria-hidden="true"
      className="px-2 pb-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-rail-text-dim))]"
    >
      {DEFAULT_AGENT_DELETE_NOTE}
    </p>
  </>
);

/** The name field an Agent row shows while a person renames it. */
const focusRenameField = (agentId: string) => {
  document
    .querySelector<HTMLInputElement>(
      `[data-rail-agent="${CSS.escape(agentId)}"] input`,
    )
    ?.focus();
};

/**
 * Rename, Settings and Delete for the Agent row a person right-clicked; the
 * default Agent keeps Delete locked. The Projects tree holds one context menu
 * for all its Agent rows, so one menu root serves the whole tree.
 */
export const AgentMenu = ({
  agent,
  isDefault,
  onRename,
}: {
  readonly agent: AgentRow;
  readonly isDefault: boolean;
  /** Turns the row into a name field. */
  readonly onRename: () => void;
}) => {
  const { onAgentMenu, onRenameAgent } = useRailActions();
  const renaming = useRef(false);
  const pick = (action: AgentMenuAction) => () => {
    onAgentMenu?.(action, agent);
  };
  return (
    <ContextMenuContent
      className="min-w-44 font-[family-name:var(--shell-font-sans)]"
      onCloseAutoFocus={(event) => {
        if (!renaming.current) return;
        // Rename moves focus into the row's name field, once the menu lets go of it.
        renaming.current = false;
        event.preventDefault();
        focusRenameField(agent.id);
      }}
    >
      {onRenameAgent === undefined ? null : (
        <ContextMenuItem
          className={MENU_ITEM}
          onSelect={() => {
            renaming.current = true;
            onRename();
          }}
        >
          <Pencil
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
          />
          Rename
        </ContextMenuItem>
      )}
      <ContextMenuItem className={MENU_ITEM} onSelect={pick("settings")}>
        <Settings2
          aria-hidden="true"
          className="h-3.5 w-3.5"
          strokeWidth={1.5}
        />
        Settings
      </ContextMenuItem>
      <ContextMenuSeparator />
      {isDefault ? (
        <LockedDelete />
      ) : (
        <ContextMenuItem
          className={cn(MENU_ITEM, "text-[oklch(var(--status-failed))]")}
          onSelect={pick("delete")}
        >
          <Trash2
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
          />
          Delete
        </ContextMenuItem>
      )}
    </ContextMenuContent>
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
  const keep = (name: string) => {
    if (name.trim() !== "" && name.trim() !== agent.name)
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
            "min-w-0 flex-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-transparent px-1 outline-none focus-visible:border-[oklch(var(--shell-text-secondary))]",
          )}
          defaultValue={agent.name}
          maxLength={128}
          onBlur={(event) => {
            keep(event.currentTarget.value);
          }}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") keep(event.currentTarget.value);
            if (event.key === "Escape") onDone();
          }}
        />
      </div>
    </li>
  );
};

/**
 * One Agent under a Project: avatar, name, the "default" tag or the quiet
 * "Workspace" mark, and its live state. The default Agent opens the Project
 * chat; the others open their own chat. Right-click or the menu key opens
 * the tree's `AgentMenu`.
 */
export const AgentTreeRow = ({
  nav,
  onRenameDone,
  projectId,
  renaming,
  row,
}: {
  readonly nav: RailNav;
  readonly onRenameDone: () => void;
  readonly projectId: string;
  /** Shows the name field in place of the row. */
  readonly renaming: boolean;
  readonly row: ProjectAgentRow;
}) => {
  const { agent, kind } = row;
  if (renaming) return <RenameField agent={agent} onDone={onRenameDone} />;
  const face = agentFaceOf(agent);
  const isDefault = kind === "default";
  const target = agentRowTargetOf(projectId, row);
  return (
    <li data-rail-agent={agent.id} role="none">
      <RailItem
        aria-level={2}
        aria-selected={!isDefault && isActiveTarget(nav.active, target)}
        className={ROW_AGENT}
        nav={
          isDefault
            ? // The Project row carries the highlight of the Project chat.
              { ...nav, active: undefined }
            : nav
        }
        onKeyDown={handleAgentKey}
        role="treeitem"
        target={target}
        title={
          isDefault
            ? `Open the ${agent.name} chat, the Project chat`
            : `Chat with ${agent.name}`
        }
      >
        <InitialAvatar initial={face.initial} tone={face.tone} />
        <span className={cn(LABEL, TEXT_STRONG, "flex-initial")}>
          {agent.name}
        </span>
        {isDefault ? <span className={TAG}>default</span> : null}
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
      </RailItem>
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
        handleAgentKey(event);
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
        handleAgentKey(event);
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
