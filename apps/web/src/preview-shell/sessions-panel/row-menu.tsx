"use client";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Archive, Ellipsis, ExternalLink, PanelTop } from "lucide-react";

export type RowMenuProps = {
  /** The row's link; absent turns "Open in new tab" off. */
  readonly href?: string;
  /** Archives the Session behind a 5 s Undo; absent leaves Archive out. */
  readonly onArchive?: () => void;
  readonly onOpen: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
  /** The Session's title, for the button's name. */
  readonly title: string;
};

const ITEM = "gap-x-2 text-[length:var(--shell-fs-row)]";
const ICON = "h-3.5 w-3.5";

/**
 * The "…" button at the end of a row and its menu: Open and Open in new tab,
 * then Archive (with Undo) where the Node can archive. The row opens the
 * same menu on right-click, a long press, the menu key or Shift+F10, so the
 * row holds the menu's open state.
 */
export const RowMenu = ({
  href,
  onArchive,
  onOpen,
  onOpenChange,
  open,
  title,
}: RowMenuProps) => (
  <DropdownMenu onOpenChange={onOpenChange} open={open}>
    <DropdownMenuTrigger asChild>
      <Button
        aria-label={`More for ${title}`}
        className="h-6 w-6 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-composer-border)/0.5)] hover:text-[oklch(var(--shell-text-primary))] data-[state=open]:text-[oklch(var(--shell-text-primary))]"
        size="icon"
        // The list stays one Tab stop: the keyboard opens this menu with the menu key or Shift+F10 on the row.
        tabIndex={-1}
        type="button"
        variant="ghost"
      >
        <Ellipsis aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      className="min-w-52 font-[family-name:var(--shell-font-sans)]"
    >
      <DropdownMenuItem className={ITEM} onSelect={onOpen}>
        <PanelTop aria-hidden="true" className={ICON} strokeWidth={1.5} />
        Open
      </DropdownMenuItem>
      {href === undefined ? (
        <DropdownMenuItem className={ITEM} disabled>
          <ExternalLink aria-hidden="true" className={ICON} strokeWidth={1.5} />
          Open in new tab
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem asChild className={ITEM}>
          <a href={href} rel="noopener noreferrer" target="_blank">
            <ExternalLink
              aria-hidden="true"
              className={ICON}
              strokeWidth={1.5}
            />
            Open in new tab
          </a>
        </DropdownMenuItem>
      )}
      {onArchive === undefined ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem className={ITEM} onSelect={onArchive}>
            <Archive aria-hidden="true" className={ICON} strokeWidth={1.5} />
            Archive
          </DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  </DropdownMenu>
);
