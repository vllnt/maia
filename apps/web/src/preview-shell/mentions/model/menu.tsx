import { cn } from "@vllnt/ui";

import { CAPS, PrincipalAvatar } from "../../people";

import { MENTION_GLYPHS } from "./chip";
import type { MentionGroup, MentionTarget } from "./model";

/** The results in list order, for arrow-key moves (`moveActive` from people). */
export const flatTargetsOf = (groups: readonly MentionGroup[]) =>
  groups.flatMap(({ targets }) => targets);

/**
 * The `@` / `#` / `~` results under the composer: caps groups with counts,
 * one row per target. The composer owns the caret, the active row and the
 * position; this list renders them.
 */
export const MentionMenu = ({
  activeId,
  groups,
  id,
  onChoose,
}: {
  readonly activeId?: string;
  readonly groups: readonly MentionGroup[];
  /** The listbox id the composer's `aria-controls` names; options are `${id}-${target.id}`. */
  readonly id: string;
  readonly onChoose: (target: MentionTarget) => void;
}) => (
  <div
    aria-label="Mention"
    className="max-h-80 w-80 overflow-y-auto rounded-[var(--radius-surface)] border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-1"
    id={id}
    role="listbox"
  >
    {groups.length === 0 ? (
      <p className="px-2 py-3 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        Nothing you can see matches.
      </p>
    ) : null}
    {groups.map((group) => (
      <div aria-label={group.label} key={group.kind} role="group">
        <div className={cn(CAPS, "flex h-7 items-center justify-between px-2")}>
          <span>{group.label}</span>
          <span className="tabular-nums">{group.targets.length}</span>
        </div>
        {group.targets.map((target) => (
          <div
            aria-selected={target.id === activeId}
            className={cn(
              "flex h-9 cursor-pointer items-center gap-x-2 rounded-[var(--radius-control)] px-2",
              target.id === activeId
                ? "bg-[oklch(var(--shell-rail-row-active))]"
                : "hover:bg-[oklch(var(--shell-row-hover))]",
            )}
            id={`${id}-${target.id}`}
            key={`${target.kind}-${target.id}`}
            onMouseDown={(event) => {
              event.preventDefault();
              onChoose(target);
            }}
            role="option"
            tabIndex={-1}
          >
            {target.principal === undefined ? (
              <span
                aria-hidden="true"
                className="inline-flex w-[1.125rem] shrink-0 justify-center text-[oklch(var(--shell-text-muted))]"
              >
                {MENTION_GLYPHS[target.kind]}
              </span>
            ) : (
              <PrincipalAvatar principal={target.principal} />
            )}
            <span className="min-w-0 flex-1 truncate text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]">
              {target.label}
            </span>
            {target.where === undefined ? null : (
              <span className="max-w-[45%] truncate text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-muted))]">
                {target.where}
              </span>
            )}
          </div>
        ))}
      </div>
    ))}
  </div>
);
