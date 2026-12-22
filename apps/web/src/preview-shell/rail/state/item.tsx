import { cn } from "@vllnt/ui";
import type { HTMLAttributes, KeyboardEvent, ReactNode } from "react";

import { ShellLink as Link } from "../../navigation";

import { handleRailKey } from "./keys";
import { isActiveTarget, type RailTarget } from "./state";
import { ROW_ACTIVE, ROW_BASE } from "./styles";

/**
 * How rail rows lead somewhere: the page the centre shows, and either a route
 * per target (rows render links, so middle-click and prefetch work) or a
 * callback (rows render buttons).
 */
export type RailNav = {
  readonly active?: RailTarget;
  readonly hrefOf?: (target: RailTarget) => string;
  readonly onNavigate?: (target: RailTarget) => void;
};

/**
 * What a row may add to its element: tree roles and states, data
 * attributes, and a key handler that runs before the rail's arrows.
 */
type RowExtras = Omit<
  HTMLAttributes<HTMLElement>,
  "children" | "className" | "onKeyDown" | "title"
> & {
  /** Runs first; when it calls `preventDefault`, the rail's arrows skip the key. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
};

/** One rail row: a link when the nav has routes, else a button; highlighted when active. */
export const RailItem = ({
  children,
  className,
  nav,
  onCurrent,
  onKeyDown,
  target,
  title,
  ...extras
}: RowExtras & {
  readonly children: ReactNode;
  readonly className: string;
  readonly nav: RailNav;
  readonly onCurrent?: () => void;
  readonly target: RailTarget;
  readonly title?: string;
}) => {
  const active = isActiveTarget(nav.active, target);
  const props = {
    "aria-current": active ? ("page" as const) : undefined,
    ...extras,
    className: cn(ROW_BASE, className, active && ROW_ACTIVE),
    "data-rail-row": "",
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      onKeyDown?.(event);
      if (!event.defaultPrevented) handleRailKey(event);
    },
    title,
  };
  // A link moves on its own; calling `onNavigate` too would add the address twice, a step Back that changes nothing.
  return nav.hrefOf === undefined ? (
    <button
      {...props}
      onClick={() => {
        nav.onNavigate?.(target);
      }}
      type="button"
    >
      {children}
    </button>
  ) : (
    <Link {...props} href={nav.hrefOf(target)} onCurrent={onCurrent}>
      {children}
    </Link>
  );
};
