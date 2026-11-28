"use client";

import { type KeyboardEvent, useState } from "react";

import { cn } from "@vllnt/ui";

import { Block, META_TEXT, MUTED, PRIMARY, SECONDARY } from "../settings";

import { figureText } from "./format";
import type { DayBar } from "./model";

/** The bar to show first: the busiest day, or the last when every day is empty. */
const peakIndex = (bars: readonly DayBar[]): number => {
  const top = Math.max(0, ...bars.map(({ value }) => value));
  return top === 0
    ? bars.length - 1
    : bars.findIndex(({ value }) => value === top);
};

/** How far a key moves the picked day: one step, or to either end. */
const stepOf = (
  key: string,
  index: number,
  last: number,
): number | undefined => {
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, index - 1);
    case "ArrowRight":
      return Math.min(last, index + 1);
    case "End":
      return last;
    case "Home":
      return 0;
    default:
      return undefined;
  }
};

const BAR_ROW =
  "flex h-32 items-end gap-[2px] border-b border-[oklch(var(--shell-divider))] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-secondary))]";

/** The columns: one slot per day, the picked one at full ink. */
const Columns = ({
  bars,
  index,
  onPick,
}: {
  readonly bars: readonly DayBar[];
  readonly index: number;
  readonly onPick: (position: number) => void;
}) => {
  const top = Math.max(0, ...bars.map(({ value }) => value));
  return bars.map((bar, position) => (
    <div
      className="flex h-full min-w-0 flex-1 items-end justify-center"
      key={bar.date}
      onPointerEnter={() => {
        onPick(position);
      }}
    >
      {bar.value === 0 ? null : (
        <div
          className={cn(
            "w-full max-w-6 rounded-t-[4px] bg-[oklch(var(--shell-text-primary))]",
            position === index ? "opacity-100" : "opacity-70",
          )}
          style={{ height: `${String(Math.max(2, (bar.value / top) * 100))}%` }}
        />
      )}
    </div>
  ));
};

/** Every day's value as a table, for a screen reader. */
const DayTable = ({
  bars,
  title,
}: {
  readonly bars: readonly DayBar[];
  readonly title: string;
}) => (
  <table className="sr-only">
    <caption>{title}</caption>
    <tbody>
      {bars.map((bar) => (
        <tr key={bar.date}>
          <th scope="row">{bar.label}</th>
          <td>{bar.readout}</td>
        </tr>
      ))}
    </tbody>
  </table>
);

/**
 * One column per day from a shared baseline, in the primary ink: one series,
 * so no legend; the title names it. Hovering, or the arrow keys on the chart
 * (a slider over the days), picks a day, and the line under the chart reads
 * it out; a table holds every value for a screen reader. An empty day keeps
 * its slot and draws nothing.
 */
export const DayBars = ({
  bars,
  caption,
  title,
}: {
  readonly bars: readonly DayBar[];
  readonly caption: string;
  readonly title: string;
}) => {
  const [picked, setPicked] = useState<number | undefined>();
  const index = picked ?? peakIndex(bars);
  const shown = bars[index];
  const readout = shown === undefined ? "" : `${shown.label}: ${shown.readout}`;
  const onKey = (event: KeyboardEvent) => {
    const next = stepOf(event.key, index, bars.length - 1);
    if (next === undefined) return;
    event.preventDefault();
    setPicked(next);
  };
  return (
    <Block title={title}>
      <figure className="m-0 space-y-2 px-4 py-3">
        <span className={cn("font-mono tabular-nums", META_TEXT, MUTED)}>
          {figureText(Math.max(0, ...bars.map(({ value }) => value)))}
        </span>
        <div
          aria-label={title}
          aria-valuemax={bars.length - 1}
          aria-valuemin={0}
          aria-valuenow={index}
          aria-valuetext={readout}
          className={BAR_ROW}
          onKeyDown={onKey}
          onPointerLeave={() => {
            setPicked(undefined);
          }}
          role="slider"
          tabIndex={0}
        >
          <Columns bars={bars} index={index} onPick={setPicked} />
        </div>
        <div className={cn("flex justify-between font-mono", META_TEXT, MUTED)}>
          <span>{bars[0]?.label}</span>
          <span>{bars.at(-1)?.label}</span>
        </div>
        <p
          aria-hidden="true"
          className={cn("m-0 font-mono", META_TEXT, PRIMARY)}
        >
          {readout}
        </p>
        <figcaption className={cn(META_TEXT, SECONDARY)}>{caption}</figcaption>
        <DayTable bars={bars} title={title} />
      </figure>
    </Block>
  );
};
