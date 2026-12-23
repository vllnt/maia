"use client";

import { cn } from "@vllnt/ui";
import { CircleDashed } from "lucide-react";

import { MISSING } from "./model";

const OPENS = /^[$/]\S*$/u;

/**
 * Whether a draft asks for the Skills section: a line that starts with `$`
 * (Skills alone, the Codex convention) or `/` (beside the commands) and has
 * no space yet.
 */
export const opensSkills = (draft: string): boolean => OPENS.test(draft);

/**
 * The Skills section over the composer, in the flow above the field so the
 * command menu still floats over it. It lists the Skills the Node reports
 * for the Session; no operation reports them yet (SK-8), so it says so and
 * names the operation instead of inventing a list.
 */
export const ComposerSkills = ({ draft }: { readonly draft: string }) =>
  opensSkills(draft) ? (
    <section
      aria-label="Skills"
      className="rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 py-2"
    >
      <h2 className="text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]">
        Skills
      </h2>
      <p
        className={cn(
          "mt-1 flex min-h-11 items-center gap-x-1.5 sm:min-h-0",
          "text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-muted))]",
        )}
        role="status"
      >
        <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0">{MISSING.composerSkills.text}</span>
      </p>
    </section>
  ) : null;
