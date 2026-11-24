"use client";

import {
  Breadcrumb,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useSidebar,
} from "@vllnt/ui";
import { Ellipsis, Menu, PanelRight } from "lucide-react";

import type { Crumb } from "../navigation";

import { SESSION_ACTIONS } from "./copy";
import { FOCUS } from "./row-styles";

/** The overflow menu of the Session: its actions wait for the Sessions slice, so every item is off. */
const SessionMenu = () => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button
        aria-label="Session actions"
        className="size-7 shrink-0"
        size="icon"
        variant="ghost"
      >
        <Ellipsis aria-hidden="true" className="size-4" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="font-mono text-xs">
      {SESSION_ACTIONS.map((action) => (
        <DropdownMenuItem disabled key={action}>
          {action}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** The button that opens and closes the sidebar below `lg`. */
const MenuButton = () => {
  const { open, setOpen } = useSidebar();
  return (
    <Button
      aria-controls="sidebar"
      aria-expanded={open}
      aria-label="Menu"
      className="size-7 shrink-0 lg:hidden"
      onClick={() => {
        setOpen(!open);
      }}
      size="icon"
      variant="ghost"
    >
      <Menu aria-hidden="true" className="size-4" />
    </Button>
  );
};

/**
 * The top bar is plain markup: the UI package's `TopBar` is a 56 px row with
 * an upper-case, letter-spaced title and a centred slot, and a 40 px
 * breadcrumb row does not fit that shape.
 *
 * Left: the menu button (below `lg`), the breadcrumb, the branch badge (none
 * while the branch is unknown) and the overflow menu. Right: the toggle of
 * the inspector.
 */
export const ShellTopBar = ({
  branch,
  crumbs,
  inspectorOpen,
  onToggleInspector,
}: {
  readonly branch?: string;
  readonly crumbs: readonly Crumb[];
  readonly inspectorOpen: boolean;
  readonly onToggleInspector: () => void;
}) => (
  <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-2 font-mono text-xs">
    <div className="flex min-w-0 items-center gap-2">
      <MenuButton />
      <Breadcrumb
        className="min-w-0 overflow-hidden text-xs text-muted-foreground"
        items={crumbs.map(({ href, label }) => ({ href, label }))}
        separator="slash"
      />
      {branch === undefined ? null : (
        <code className="code-pill shrink-0 text-muted-foreground">
          {branch}
        </code>
      )}
      <SessionMenu />
    </div>
    <Button
      aria-controls="inspector"
      aria-expanded={inspectorOpen}
      aria-label="Inspector"
      className={cn("size-7 shrink-0 text-muted-foreground", FOCUS)}
      onClick={onToggleInspector}
      size="icon"
      variant="ghost"
    >
      <PanelRight aria-hidden="true" className="size-4" />
    </Button>
  </header>
);
