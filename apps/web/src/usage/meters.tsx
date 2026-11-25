import { Meter } from "@vllnt/ui";

import type { MeterRow, UsageDisplay } from "./display";

/**
 * One window: its length, a hairline bar, the Node's figure and, when the
 * Node gave one, when it resets. The meter names the row to a screen reader
 * with its value, so the visible words repeat nothing to it.
 */
const WindowRow = ({ row }: { readonly row: MeterRow }) => (
  <li
    className="col-span-full grid grid-cols-subgrid items-center"
    data-testid="usage-window"
  >
    <span
      aria-hidden="true"
      className="max-w-14 truncate text-muted-foreground"
      title={row.label}
    >
      {row.label}
    </span>
    {/* The meter's track is `h-2 rounded-full bg-secondary`; the app's hairline replaces all three. */}
    <Meter
      className="h-px rounded-none bg-border"
      label={row.title}
      value={row.percent}
      valueText={row.spoken}
      variant="secondary"
    />
    <span
      aria-hidden="true"
      className="text-right tabular-nums text-muted-foreground"
      data-testid="usage-figure"
    >
      {row.figure}
    </span>
    {row.reset === undefined ? null : (
      <time
        aria-hidden="true"
        className="text-right tabular-nums text-muted-foreground"
        data-testid="usage-reset"
        dateTime={row.reset.at}
        title={row.reset.spoken}
      >
        {row.reset.text}
      </time>
    )}
  </li>
);

/** One account: its name, then a meter per window or the Node's word for why it has none. */
const Account = ({ display }: { readonly display: UsageDisplay }) => (
  <li className="px-2 py-1" data-testid="usage-account">
    <p className="truncate text-foreground" title={display.name}>
      {display.name}
    </p>
    {display.kind === "meters" ? (
      <ul className="mt-1 grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1">
        {display.rows.map((row) => (
          <WindowRow key={row.id} row={row} />
        ))}
      </ul>
    ) : (
      <p className="line-clamp-2 text-muted-foreground" title={display.text}>
        {display.text}
      </p>
    )}
  </li>
);

/** The accounts the Node reports usage for, one block each. The sidebar owns the frame and the heading. */
export const UsageMeters = ({
  usage,
}: {
  readonly usage: readonly UsageDisplay[];
}) => (
  <ul>
    {usage.map((display) => (
      <Account display={display} key={display.connectionId} />
    ))}
  </ul>
);
