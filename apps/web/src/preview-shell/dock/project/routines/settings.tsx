import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { META_TEXT, PAD_X, PRIMARY, ROW_TEXT } from "../../panes";

/**
 * The Project's settings in one column: the Settings component the frame
 * passes, or a short note until it does.
 */
export const SettingsPane = ({ content }: { readonly content?: ReactNode }) => (
  <div className="h-full min-h-0 overflow-y-auto pb-3">
    {content ?? (
      <div className={cn(PAD_X, "pt-[var(--shell-thread-group-gap)]")}>
        <p className={cn(ROW_TEXT, PRIMARY, "font-[var(--shell-fw-medium)]")}>
          Project settings
        </p>
        <p className={cn(META_TEXT, "mt-1")}>
          The Project&apos;s name, instructions, Agents and defaults show here.
        </p>
      </div>
    )}
  </div>
);
