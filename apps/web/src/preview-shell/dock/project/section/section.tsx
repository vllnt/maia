import { cn } from "@vllnt/ui";
import type { ReactNode, Ref } from "react";

import { CAPS, MUTED, PAD_X } from "../../panes";

/** One section of Home: the reference's small caps heading with its count and an action, then its rows. */
export const HomeSection = ({
  action,
  children,
  count,
  id,
  ref,
  title,
}: {
  /** A control at the end of the heading, such as "New Routine". */
  readonly action?: ReactNode;
  readonly children: ReactNode;
  /** A number, or `1000+` when the Node holds more than the pages read; none for a section that counts nothing. */
  readonly count?: number | string;
  /** The anchor an address names (`#routines`). */
  readonly id?: string;
  readonly ref?: Ref<HTMLElement>;
  readonly title: string;
}) => (
  <section
    aria-label={title}
    className="scroll-mt-2 pt-[var(--shell-thread-group-gap)]"
    id={id}
    ref={ref}
  >
    <div
      className={cn(
        PAD_X,
        "flex h-[var(--shell-thread-group-head-h)] items-center gap-x-2",
      )}
    >
      <h3 className={cn(CAPS, "flex items-center gap-x-2")}>
        {title}
        <span className={cn(MUTED, "tabular-nums")}>{count}</span>
      </h3>
      {action === undefined ? null : (
        <span className="ml-auto shrink-0">{action}</span>
      )}
    </div>
    {children}
  </section>
);
