import { cn } from "@vllnt/ui";

import { PrincipalAvatar } from "../../people";

import type { Measure } from "./model";
import { detailOf, headlineOf, type RowView, totalsOf } from "./view";

import {
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "..";

const Name = ({ row }: { readonly row: RowView }) => (
  <span className="inline-flex min-w-0 items-center gap-x-2">
    {row.principal === undefined ? null : (
      <PrincipalAvatar principal={row.principal} />
    )}
    <span className={cn("break-words", ROW_TEXT, MEDIUM, PRIMARY)}>
      {row.name}
    </span>
  </span>
);

const Line = ({
  measure,
  row,
}: {
  readonly measure: Measure;
  readonly row: RowView;
}) => (
  <Item>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <Name row={row} />
      <span className={cn("tabular-nums", ROW_TEXT, MEDIUM, PRIMARY)}>
        {headlineOf(row, measure)}
      </span>
    </div>
    <p className={cn("mt-1", META_TEXT, SECONDARY)}>{detailOf(row, measure)}</p>
    <p
      className={cn(
        "mt-1 flex flex-wrap items-baseline gap-x-2",
        META_TEXT,
        MUTED,
      )}
    >
      <span aria-hidden="true" className={cn("font-mono", SECONDARY)}>
        {row.bar}
      </span>
      <span>{`${row.percent} of the total · Last active ${row.lastActive}`}</span>
    </p>
  </Item>
);

/** One breakdown as a list, biggest first by the measure, with the total at the end. */
export const UsageLines = ({
  measure,
  rows,
}: {
  readonly measure: Measure;
  readonly rows: readonly RowView[];
}) => {
  const total = totalsOf(rows);
  return (
    <ItemList>
      {rows.map((row) => (
        <Line key={row.id} measure={measure} row={row} />
      ))}
      <Item>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>Total</span>
          <span className={cn("tabular-nums", ROW_TEXT, MEDIUM, PRIMARY)}>
            {headlineOf(total, measure)}
          </span>
        </div>
        <p className={cn("mt-1", META_TEXT, SECONDARY)}>
          {detailOf(total, measure)}
        </p>
      </Item>
    </ItemList>
  );
};
