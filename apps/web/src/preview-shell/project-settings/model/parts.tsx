import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { TOUCH_TARGET } from "../../../rows";

export const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
export const NAME =
  "truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]";
export const ERROR =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-failed))]";
export const FIELD = cn(
  "w-full rounded-[0.5rem] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] placeholder:text-[oklch(var(--shell-text-placeholder))]",
  FOCUS,
);
export const BUTTON = cn(
  "inline-flex h-7 shrink-0 items-center gap-x-1.5 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);
export const PRIMARY = cn(
  BUTTON,
  "border-transparent bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
);
/** A row's icon button, such as a file's Remove: 44 px on a touch screen (UI-AUDIT 26). */
export const ICON_BUTTON = cn(
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[0.375rem] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))]",
  TOUCH_TARGET,
  FOCUS,
);

/** A settings section of the right panel: caps title, an optional count or action on its line, then its body. */
export const Section = ({
  action,
  children,
  id,
  title,
}: {
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly id: string;
  readonly title: string;
}) => (
  <section
    aria-labelledby={id}
    className="flex flex-col gap-y-2 border-b border-[oklch(var(--shell-divider))] px-[var(--shell-header-pad-x)] py-4 last:border-b-0"
  >
    <div className="flex min-h-6 items-center gap-x-2">
      <h3
        className="flex-1 text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]"
        id={id}
      >
        {title}
      </h3>
      {action}
    </div>
    {children}
  </section>
);
