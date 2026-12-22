import { cn } from "@vllnt/ui";
import { Globe, RotateCw } from "lucide-react";

import type { BrowserView } from "../..";
import { DIVIDER, META_TEXT, PAD_X } from "../styles";

/**
 * A preview of the Session's dev server: the address bar and an empty frame.
 * The frame stays empty until the Node can serve a preview to the browser.
 */
export const BrowserPane = ({ view }: { readonly view: BrowserView }) => (
  <div className="flex h-full min-h-0 flex-col">
    <div
      className={cn(
        PAD_X,
        DIVIDER,
        "flex h-9 shrink-0 items-center gap-x-2 border-b",
      )}
    >
      <RotateCw
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
        strokeWidth={1.5}
      />
      <output
        aria-label="Address"
        className="flex h-6 min-w-0 flex-1 items-center truncate rounded-[var(--radius-control)] bg-[oklch(var(--shell-composer-bg))] px-2 font-mono text-[12px] text-[oklch(var(--shell-text-secondary))]"
      >
        {view.url}
      </output>
    </div>
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-y-2 p-6 text-center">
      <Globe
        aria-hidden="true"
        className="h-6 w-6 text-[oklch(var(--shell-text-muted))]"
        strokeWidth={1.25}
      />
      <p className={META_TEXT}>
        The preview shows here once the Node serves the Session&apos;s dev
        server.
      </p>
    </div>
  </div>
);
