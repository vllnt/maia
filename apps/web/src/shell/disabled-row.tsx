"use client";

import { type ReactNode, useId } from "react";

import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@vllnt/ui";

import { LATER_VERSION_HINT } from "./copy";
import { FOCUS } from "./row-styles";

/**
 * A row of the sidebar whose screen a later version builds. It uses
 * `aria-disabled` and not `disabled`: a `disabled` button takes neither focus
 * nor hover, so its tooltip would stay out of reach of the keyboard and the
 * pointer. It has no click handler and no link, so a press does nothing and
 * no route can 404. The hint is also its description, so a screen reader
 * says it without the tooltip.
 */
export const DisabledRow = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) => {
  const hint = useId();
  return (
    <>
      <span className="sr-only" id={hint}>
        {LATER_VERSION_HINT}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            aria-describedby={hint}
            aria-disabled="true"
            className={cn(
              "flex w-full cursor-not-allowed items-center gap-2 rounded-md px-2 py-1 text-left text-muted-foreground",
              FOCUS,
              className,
            )}
            type="button"
          >
            {children}
          </button>
        </TooltipTrigger>
        <TooltipContent>{LATER_VERSION_HINT}</TooltipContent>
      </Tooltip>
    </>
  );
};
