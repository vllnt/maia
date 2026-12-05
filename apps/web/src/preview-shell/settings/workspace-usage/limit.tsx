import { cn } from "@vllnt/ui";

import type { LimitView } from "./view";

import { TONE_TEXT } from "..";
import { Block, META_TEXT, ROW_TEXT, SECONDARY } from "..";
/** The month's limit as a text meter, the figure beside it, and the share that warns the owners. */
export const LimitBlock = ({
  limit,
  seats,
}: {
  readonly limit: LimitView;
  readonly seats: string;
}) => (
  <Block title="Monthly limit">
    <div className="space-y-1.5 px-4 py-3">
      <p className={cn("flex flex-wrap items-baseline gap-x-3", ROW_TEXT)}>
        <span
          aria-hidden="true"
          className={cn("font-mono", TONE_TEXT[limit.tone])}
        >
          {limit.bar}
        </span>
        <span className={TONE_TEXT[limit.tone]}>{limit.figure}</span>
      </p>
      <p className={cn(META_TEXT, SECONDARY)}>{limit.note}</p>
      <p className={cn(META_TEXT, SECONDARY)}>{seats}</p>
    </div>
  </Block>
);
