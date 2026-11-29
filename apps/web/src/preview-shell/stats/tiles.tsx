import { cn } from "@vllnt/ui";

import { CAPS_TEXT, META_TEXT, MUTED, PRIMARY, SECONDARY } from "../settings";

import type { StatTile } from "./model";

/**
 * The row of headline figures: one bordered strip, a cell per figure, two
 * across in a narrow panel and up to five in a wide one (the panel's width,
 * not the screen's: the right panel stays narrow on a wide screen). A
 * figure of nothing shows `0`, never a blank.
 */
export const StatTiles = ({
  tiles,
}: {
  readonly tiles: readonly StatTile[];
}) => (
  <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[6px] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-divider))] [@container(min-width:30rem)]:grid-cols-3 [@container(min-width:48rem)]:grid-cols-5">
    {tiles.map(({ detail, label, value }) => (
      <div
        className="flex min-w-0 flex-col gap-y-1 bg-[oklch(var(--shell-composer-bg))] px-4 py-3"
        key={label}
      >
        <dt className={cn(CAPS_TEXT, SECONDARY, "truncate")} title={label}>
          {label}
        </dt>
        <dd className={cn("m-0 font-mono text-[22px] leading-7", PRIMARY)}>
          {value}
        </dd>
        {detail === undefined ? null : (
          <dd
            className={cn("m-0 truncate font-mono", META_TEXT, MUTED)}
            title={detail}
          >
            {detail}
          </dd>
        )}
      </div>
    ))}
  </dl>
);
