import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { META_TEXT, PAD_X } from "../../panes";

/**
 * The Project's GitHub tab in one column: the view the frame passes, or a
 * short note on a page with no Project to read the repository of.
 */
export const GithubPane = ({ content }: { readonly content?: ReactNode }) => (
  <div className="h-full min-h-0 overflow-y-auto overscroll-contain pb-3">
    {content ?? (
      <p className={cn(META_TEXT, PAD_X, "pt-3")}>
        Open a Project to see the pull requests and issues of its repository.
      </p>
    )}
  </div>
);
