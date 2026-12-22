import type { ReactNode } from "react";

import { ShellLink as Link } from "../../navigation";

/*
 * Stand-ins for the views other builders write (the New Session step, the
 * Agents and Routines lists). Each takes
 * the props its route passes, so swapping in the real view is a one-line
 * change in the route.
 */

const PAGE =
  "flex h-full min-h-0 flex-col overflow-y-auto bg-[oklch(var(--shell-canvas))] px-[var(--shell-chat-pad-x)] py-6";
const HEADING =
  "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]";
const LINE =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const ROW =
  "flex h-[var(--shell-rail-project-h)] items-center gap-x-3 rounded-[var(--shell-rail-row-radius)] px-3 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))]";

export type LinkRow = {
  readonly href: string;
  readonly id: string;
  /** A quiet note on the right: a schedule, a scope. */
  readonly note?: string;
  readonly title: string;
};

/** A titled page with a line of text and an optional list of links. */
export const ViewPlaceholder = ({
  before,
  children,
  line,
  rows = [],
  title,
}: {
  /** Shown between the title and the line, as New Session's Node field. */
  readonly before?: ReactNode;
  readonly children?: ReactNode;
  readonly line: string;
  readonly rows?: readonly LinkRow[];
  readonly title: string;
}) => (
  <section aria-label={title} className={PAGE}>
    <h1 className={HEADING}>{title}</h1>
    {before}
    <p className={LINE}>{line}</p>
    {rows.length === 0 ? null : (
      <ul className="mt-4 flex flex-col">
        {rows.map((row) => (
          <li key={row.id}>
            <Link className={ROW} href={row.href}>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              {row.note === undefined ? null : (
                <span className={LINE}>{row.note}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    )}
    {children}
  </section>
);
