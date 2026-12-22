"use client";

import { useState } from "react";

import {
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@vllnt/ui";
import { Check } from "lucide-react";

import { STATE_WORDS } from "../../../words";
import type { Principal, PrincipalKind, WorkspaceRole } from "../model";
import { PrincipalAvatar } from "../model";
import { groupByKind, principalMatches } from "../model";

import { toggleSelected } from "./selection";

const GROUP_LABEL: Readonly<Record<PrincipalKind, string>> = {
  agent: "Agents",
  person: "People",
  team: "Teams",
};

const ROLE_LABEL: Readonly<Record<WorkspaceRole, string>> = {
  admin: "Admin",
  guest: "Guest",
  member: "Member",
  owner: "Owner",
  viewer: "Viewer",
};

export const CAPS =
  "text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-muted))]";

const META =
  "truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** The quiet second line of a picker row: role and title for a person, the state for an Agent, the size for a Team. */
export const secondLineOf = (principal: Principal) => {
  if (principal.kind === "agent") {
    if (principal.agentState === "working") return STATE_WORDS.working;
    return principal.agentState === "needs-you"
      ? STATE_WORDS.needsYou
      : STATE_WORDS.ready;
  }
  if (principal.kind === "team")
    return [
      `${String(principal.memberIds?.length ?? 0)} members`,
      principal.title,
    ]
      .filter((part) => part !== undefined)
      .join(" · ");
  const role =
    principal.role === undefined ? undefined : ROLE_LABEL[principal.role];
  return [role, principal.title]
    .filter((part) => part !== undefined)
    .join(" · ");
};

export type PrincipalListProps = {
  /** The principal kinds on offer; absent offers all three. */
  readonly kinds?: readonly PrincipalKind[];
  readonly label: string;
  readonly multiple?: boolean;
  readonly onChange: (ids: readonly string[]) => void;
  /** A single-select choice closes the surface around the list. */
  readonly onClose?: () => void;
  readonly principals: readonly Principal[];
  readonly selected: readonly string[];
};

const Row = ({
  onChoose,
  principal,
  selected,
}: {
  readonly onChoose: (principal: Principal) => void;
  readonly principal: Principal;
  readonly selected: boolean;
}) => (
  <CommandItem
    aria-selected={selected}
    className="h-10 gap-x-2.5 rounded-[var(--radius-control)] px-2 data-[selected=true]:bg-[oklch(var(--shell-rail-row-active))]"
    onSelect={() => {
      onChoose(principal);
    }}
    value={principal.id}
  >
    <PrincipalAvatar
      presence={principal.kind === "person"}
      principal={principal}
      size="md"
    />
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]">
        {principal.name}
      </span>
      <span className={META}>{secondLineOf(principal)}</span>
    </span>
    <Check
      aria-hidden="true"
      className={cn(
        "h-3.5 w-3.5 shrink-0",
        selected ? "opacity-100" : "opacity-0",
      )}
    />
  </CommandItem>
);

/**
 * The picker's body: a search field over People, Agents and Teams in
 * groups with counts. Arrow keys move and Enter chooses (the library's
 * command list); a multi-select list stays open while the person ticks rows.
 */
export const PrincipalList = ({
  kinds,
  label,
  multiple = true,
  onChange,
  onClose,
  principals,
  selected,
}: PrincipalListProps) => {
  const [query, setQuery] = useState("");
  const offered =
    kinds === undefined
      ? principals
      : principals.filter((principal) => kinds.includes(principal.kind));
  const choose = (principal: Principal) => {
    onChange(toggleSelected(selected, principal.id, multiple));
    if (!multiple) onClose?.();
  };
  return (
    <Command
      className="flex min-h-0 flex-col bg-transparent"
      label={label}
      shouldFilter={false}
    >
      <CommandInput
        onValueChange={setQuery}
        placeholder="Search people, Agents, Teams…"
        value={query}
      />
      <CommandList className="max-h-none min-h-0 flex-1 p-1">
        <CommandEmpty className={cn(META, "px-2 py-3")}>
          No one matches “{query}”.
        </CommandEmpty>
        {groupByKind(principalMatches(query, offered)).map((group) => (
          <CommandGroup
            heading={
              <span className={cn(CAPS, "flex justify-between")}>
                <span>{GROUP_LABEL[group.kind]}</span>
                <span className="tabular-nums">{group.principals.length}</span>
              </span>
            }
            key={group.kind}
          >
            {group.principals.map((principal) => (
              <Row
                key={principal.id}
                onChoose={choose}
                principal={principal}
                selected={selected.includes(principal.id)}
              />
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <p
        className={cn(
          META,
          "border-t border-[oklch(var(--shell-divider))] px-3 py-2",
        )}
      >
        {multiple ? `${String(selected.length)} selected` : "Enter to choose"}
      </p>
    </Command>
  );
};
