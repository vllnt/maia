import { cn } from "@vllnt/ui";

import { asciiBar } from "../ascii";
import {
  Block,
  CAPS_TEXT,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";

import { shareText } from "./format";
import type { Breakdown } from "./model";

const CELL = "px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap";

/**
 * One breakdown as a small table: the name, its figures, and its share as a
 * text bar. The table scrolls sideways on a phone rather than wrap a figure.
 */
export const BreakdownTable = ({
  breakdown,
}: {
  readonly breakdown: Breakdown;
}) => (
  <Block count={breakdown.lines.length} title={breakdown.title}>
    {breakdown.lines.length === 0 ? (
      <p className={cn("m-0 px-4 py-3", ROW_TEXT, SECONDARY)}>
        {breakdown.empty}
      </p>
    ) : (
      <div className="overflow-x-auto">
        <table className={cn("w-full border-collapse", ROW_TEXT)}>
          <thead>
            <tr className="border-b border-[oklch(var(--shell-divider))]">
              <th
                className={cn("px-4 py-2 text-left", CAPS_TEXT, SECONDARY)}
                scope="col"
              >
                {breakdown.keyLabel}
              </th>
              {breakdown.columns.map((column) => (
                <th
                  className={cn(CELL, CAPS_TEXT, SECONDARY)}
                  key={column}
                  scope="col"
                >
                  {column}
                </th>
              ))}
              <th className={cn(CELL, CAPS_TEXT, SECONDARY)} scope="col">
                Share
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[oklch(var(--shell-divider))]">
            {breakdown.lines.map((line) => (
              <tr key={line.key}>
                <th
                  className={cn(
                    "max-w-[16rem] truncate px-4 py-2 text-left font-mono font-normal",
                    PRIMARY,
                  )}
                  scope="row"
                  title={line.name}
                >
                  {line.name}
                </th>
                {line.cells.map((cell, index) => (
                  <td
                    className={cn(CELL, PRIMARY)}
                    key={breakdown.columns[index] ?? index}
                  >
                    {cell}
                  </td>
                ))}
                <td className={cn(CELL, META_TEXT, MUTED)}>
                  <span aria-hidden="true">{asciiBar(line.share, 8)} </span>
                  {shareText(line.share)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Block>
);
