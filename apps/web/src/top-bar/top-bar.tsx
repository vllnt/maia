"use client";

import { Breadcrumb, Button, cn, useSidebar } from "@vllnt/ui";
import { Menu, PanelRight, Search, SlidersHorizontal } from "lucide-react";

import type { Crumb } from "../navigation";
import { DisabledIconButton, FOCUS } from "../rows";

/** The right pane's toggle: where the pane is now, and what a press does. */
export type PaneToggle = {
  /** Runs on a press of the Menu button: below `lg` the sidebar would open under the pane. */
  readonly onMenu: () => void;
  readonly onToggle: () => void;
  readonly open: boolean;
};

/** The button that opens and closes the right pane, and says whether the pane stands open. */
const PaneButton = ({
  onToggle,
  open,
}: Pick<PaneToggle, "onToggle" | "open">) => (
  <Button
    aria-controls="right-pane"
    aria-expanded={open}
    aria-label="Right pane"
    className={cn("size-7 shrink-0 text-muted-foreground", FOCUS)}
    onClick={onToggle}
    size="icon"
    variant="ghost"
  >
    <PanelRight aria-hidden="true" className="size-4" />
  </Button>
);

/** The button that opens and closes the sidebar below `lg`. */
const MenuButton = ({ onPress }: { readonly onPress?: () => void }) => {
  const { open, setOpen } = useSidebar();
  return (
    <Button
      aria-controls="sidebar"
      aria-expanded={open}
      aria-label="Menu"
      className="size-7 shrink-0 lg:hidden"
      onClick={() => {
        onPress?.();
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
 * The centre pane's 40 px bar, with a 1px hairline under it. The bar is plain
 * markup: the UI package's `TopBar` is a 56 px row with an upper-case,
 * letter-spaced title and a centred slot, and this bar does not fit that shape.
 *
 * Left: the menu button (below `lg`) and the title, the Project's name or
 * `#project › Session`. Right: quiet icons, search and Project settings (off
 * until a later version) and, on a page that has a right pane, its toggle.
 */
export const TopBar = ({
  crumbs,
  pane,
}: {
  readonly crumbs: readonly Crumb[];
  readonly pane?: PaneToggle;
}) => (
  <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-2 font-mono text-xs">
    <div className="flex min-w-0 items-center gap-2">
      <MenuButton {...(pane === undefined ? {} : { onPress: pane.onMenu })} />
      <Breadcrumb
        className="min-w-0 overflow-hidden text-xs text-muted-foreground"
        items={crumbs.map(({ href, label }) => ({ href, label }))}
        separator="chevron"
      />
    </div>
    <div className="flex shrink-0 items-center">
      <DisabledIconButton label="Search">
        <Search aria-hidden="true" className="size-4" />
      </DisabledIconButton>
      <DisabledIconButton label="Project settings">
        <SlidersHorizontal aria-hidden="true" className="size-4" />
      </DisabledIconButton>
      {pane === undefined ? null : <PaneButton {...pane} />}
    </div>
  </header>
);
