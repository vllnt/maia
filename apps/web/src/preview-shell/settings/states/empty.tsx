import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { MEDIUM, PRIMARY, ROW_TEXT, SECONDARY } from "..";

/**
 * The one empty state: what will appear here, one sentence, and at most one
 * action. It keeps the chrome of the list around it and brings no picture.
 */
export const EmptyState = ({
  action,
  children,
  title,
}: {
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly title: string;
}) => (
  <div className="mx-auto flex max-w-[22.5rem] flex-col items-center gap-y-3 px-4 py-8 text-center">
    <p
      className={cn(
        "text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)]",
        MEDIUM,
        PRIMARY,
      )}
    >
      {title}
    </p>
    <p className={cn("-mt-1.5", ROW_TEXT, SECONDARY)}>{children}</p>
    {action}
  </div>
);
