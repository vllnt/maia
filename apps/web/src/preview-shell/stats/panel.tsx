import { cn } from "@vllnt/ui";

import { META_TEXT, MUTED, Notice } from "../settings";
import { Segmented } from "../settings/report";

import { BreakdownTable } from "./breakdown";
import { DayBars } from "./day-bars";
import type { StatsView, StatsWindow } from "./model";
import { StatTiles } from "./tiles";

/**
 * A usage panel: the window choice, the headline figures, a chart per day
 * and the breakdowns, with where the figures come from at the foot. The page
 * owns the window and reads the figures for it.
 */
export const StatsPanel = ({
  onWindow,
  view,
  window,
  windows,
}: {
  readonly onWindow: (id: string) => void;
  readonly view: StatsView;
  readonly window: string;
  readonly windows: readonly StatsWindow[];
}) => (
  <div className="space-y-6 [container-type:inline-size]">
    <Segmented
      label="Window"
      onChange={onWindow}
      options={windows.map(({ id, label }) => ({ label, value: id }))}
      value={window}
    />
    <StatTiles tiles={view.tiles} />
    {view.floor === undefined ? null : <Notice>{view.floor}</Notice>}
    {view.days === undefined ? null : (
      <DayBars
        bars={view.days.bars}
        caption={view.days.caption}
        title={view.days.title}
      />
    )}
    {view.breakdowns.map((breakdown) => (
      <BreakdownTable breakdown={breakdown} key={breakdown.id} />
    ))}
    <p className={cn("m-0 px-1", META_TEXT, MUTED)}>{view.source}</p>
  </div>
);
