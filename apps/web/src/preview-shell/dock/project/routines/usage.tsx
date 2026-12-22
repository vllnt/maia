import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { META_TEXT, PAD_X } from "../../panes";

/**
 * The usage of what the page shows, in one column: the usage view the frame
 * passes, or a short note on a page with nothing to count.
 */
export const UsagePane = ({ content }: { readonly content?: ReactNode }) => (
  <div className={cn("h-full min-h-0 overflow-y-auto pb-3", PAD_X, "pt-3")}>
    {content ?? (
      <p className={META_TEXT}>
        Open a Workspace, a Project, a Session or an Agent to see the tokens it
        used.
      </p>
    )}
  </div>
);
