import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Ellipsis } from "lucide-react";

export type ChildMenuProps = {
  readonly onArchive?: (sessionId: string) => void;
  readonly onOpen: () => void;
  readonly onStop?: (sessionId: string) => void;
  readonly sessionId: string;
  readonly title: string;
};

/** The "..." menu of a child row: Open, and Stop and Archive when the app handles them. */
export const ChildMenu = ({
  onArchive,
  onOpen,
  onStop,
  sessionId,
  title,
}: ChildMenuProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        aria-label={`More actions for ${title}`}
        className="ml-1 inline-flex h-[var(--shell-child-row-h)] w-[1.375rem] shrink-0 items-center justify-center rounded-md text-[oklch(var(--shell-text-muted))] outline-none hover:text-[oklch(var(--shell-text-primary))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] data-[state=open]:text-[oklch(var(--shell-text-primary))]"
        type="button"
      >
        <Ellipsis
          aria-hidden="true"
          className="h-3.5 w-3.5"
          strokeWidth={1.5}
        />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-40">
      <DropdownMenuItem onSelect={onOpen}>Open</DropdownMenuItem>
      {onStop === undefined ? null : (
        <DropdownMenuItem
          onSelect={() => {
            onStop(sessionId);
          }}
        >
          Stop
        </DropdownMenuItem>
      )}
      {onArchive === undefined ? null : (
        <DropdownMenuItem
          onSelect={() => {
            onArchive(sessionId);
          }}
        >
          Archive
        </DropdownMenuItem>
      )}
    </DropdownMenuContent>
  </DropdownMenu>
);
