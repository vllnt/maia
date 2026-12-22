"use client";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogTitle,
} from "@vllnt/ui";

import { PICKER_SHORTCUTS } from "../../frame";
import { COMMANDS, formatShortcut, shortcutGroupsOf } from "../../topbar";

const KEYS =
  "ml-auto shrink-0 font-mono text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";

/**
 * The `?` sheet: every shortcut from the one command table, grouped by area
 * (Navigate, Sessions, Composer, Panes, Inbox) and searchable by name or key.
 */
export const ShortcutsSheet = ({
  isMac,
  newSessionKeys,
  onClose,
  onCloseAutoFocus,
  open,
}: {
  readonly isMac: boolean;
  /** New Session's keys as they work here (`N` in a browser). */
  readonly newSessionKeys: readonly string[];
  readonly onClose: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
  readonly open: boolean;
}) => (
  <Dialog
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
    open={open}
  >
    <DialogContent
      aria-describedby={undefined}
      className="top-[12vh] max-w-xl translate-y-0 overflow-hidden p-0 font-[family-name:var(--shell-font-sans)]"
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogTitle className="sr-only">Keyboard shortcuts</DialogTitle>
      <Command loop>
        <CommandInput placeholder="Search shortcuts" />
        <CommandList className="max-h-[60vh]">
          <CommandEmpty>No shortcut matches.</CommandEmpty>
          {shortcutGroupsOf(COMMANDS, newSessionKeys).map(({ area, rows }) => (
            <CommandGroup heading={area} key={area}>
              {rows.map((row) => {
                const keys = formatShortcut(row.keys, isMac);
                return (
                  <CommandItem
                    key={row.id}
                    value={`${area} ${row.label} ${keys}`}
                  >
                    <span className="min-w-0 truncate">{row.label}</span>
                    <kbd className={KEYS}>{keys}</kbd>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
          <CommandGroup heading={PICKER_SHORTCUTS.title}>
            {PICKER_SHORTCUTS.shortcuts
              .filter(({ keys }) => !isMac || !keys[0]?.startsWith("Alt+"))
              .map(({ action, keys }) => (
                <CommandItem key={action} value={`${action} ${keys.join(" ")}`}>
                  <span className="min-w-0 truncate">{action}</span>
                  <kbd className={KEYS}>{keys.join(" / ")}</kbd>
                </CommandItem>
              ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
);
