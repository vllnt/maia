import { cn } from "@vllnt/ui";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

import { ShellLink as Link } from "../../navigation";
import { type SectionEntry, SETTINGS_HREF } from "../catalog";
import {
  FOCUS,
  MEDIUM,
  META_TEXT,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../catalog";

/**
 * A section's page: the way back to the list on a phone (the sidebar lists
 * the sections from `md` up), its title as the
 * page heading, its purpose, then its blocks.
 */
export const SectionPage = ({
  children,
  entry,
}: {
  readonly children: ReactNode;
  readonly entry: SectionEntry;
}) => (
  <div>
    <Link
      className={cn(
        "-ml-2 mb-3 inline-flex h-9 items-center gap-x-1 rounded-[var(--shell-rail-row-radius)] px-2 md:hidden",
        ROW_TEXT,
        MEDIUM,
        PRIMARY,
        FOCUS,
        "hover:bg-[oklch(var(--shell-row-hover))]",
      )}
      href={SETTINGS_HREF}
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      All settings
    </Link>
    <h1
      className={cn(
        "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)]",
        PRIMARY,
      )}
    >
      {entry.title}
    </h1>
    <p className={cn("mt-0.5", META_TEXT, SECONDARY)}>{entry.description}</p>
    <div className="mt-6 space-y-6">{children}</div>
  </div>
);
