"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronDown } from "lucide-react";

import type { Machine } from "../..";
import { asciiBar } from "../../ascii";
import { MachineDot } from "../marks";
export type MachineChipProps = {
  readonly machine: Machine;
};

/** Moving a Session to another machine: the CLI's, until the browser may call it. */
const MOVE_CLI = "maia session move <session-id> --to-node <name>";

const CHIP =
  "inline-flex h-6 min-w-0 max-w-[10rem] shrink-0 items-center gap-x-1.5 rounded-full border border-[oklch(var(--shell-divider))] px-2 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))]";

/** The machine the Session runs on, as a chip in its header: name and status dot, with a menu that names its load and the CLI line that moves it. */
export const MachineChip = ({ machine }: MachineChipProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        aria-label={`Runs on ${machine.name}, ${machine.online ? "online" : "offline"}. Machine menu`}
        className={CHIP}
        type="button"
      >
        <MachineDot online={machine.online} />
        <span className="min-w-0 truncate">{machine.name}</span>
        <ChevronDown
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))]"
          strokeWidth={1.5}
        />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-64">
      <DropdownMenuLabel className="font-normal text-[length:var(--shell-fs-meta)] text-muted-foreground">
        {machine.online ? "Online" : "Offline"} · {asciiBar(machine.load)}{" "}
        {Math.round(machine.load * 100)}%
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="font-normal text-[length:var(--shell-fs-meta)] text-muted-foreground [overflow-wrap:anywhere]">
        Moving a Session is not in the browser yet. Use the CLI:{" "}
        <code className="code-pill">{MOVE_CLI}</code>
      </DropdownMenuLabel>
    </DropdownMenuContent>
  </DropdownMenu>
);
