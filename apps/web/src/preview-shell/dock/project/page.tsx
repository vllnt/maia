import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { META_TEXT, PAD_X } from "../panes";

/**
 * The Project's Page tab in one column: the view the frame passes, or a
 * short note on a page with no Project whose page it could show.
 */
export const PagePane = ({ content }: { readonly content?: ReactNode }) => (
  <div className="h-full min-h-0 overflow-y-auto overscroll-contain">
    {content ?? (
      <p className={cn(META_TEXT, PAD_X, "pt-3")}>
        Open a Project to see the page its people and agents keep.
      </p>
    )}
  </div>
);
