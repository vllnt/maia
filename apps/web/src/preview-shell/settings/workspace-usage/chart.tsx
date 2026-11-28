import { cn } from "@vllnt/ui";

import { sparkline } from "./view";

import { Block, META_TEXT, PRIMARY, SECONDARY } from "..";

/** A bar per day in text, one block as tall as its day. The line under the chart says what the blocks hold. */
export const DailyChart = ({
  caption,
  title,
  values,
}: {
  readonly caption: string;
  readonly title: string;
  readonly values: readonly number[];
}) => (
  <Block title={title}>
    <figure className="m-0 space-y-2 px-4 py-3">
      <pre
        aria-hidden="true"
        className={cn(
          "m-0 overflow-x-auto font-mono text-[20px] leading-none",
          PRIMARY,
        )}
      >
        {sparkline(values)}
      </pre>
      <figcaption className={cn(META_TEXT, SECONDARY)}>{caption}</figcaption>
    </figure>
  </Block>
);
