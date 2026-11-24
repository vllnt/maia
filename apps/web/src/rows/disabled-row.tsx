"use client";

import { type ReactNode, useId } from "react";

import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from "@vllnt/ui";

import { FOCUS } from "./row-styles";

/** Why a row, or an icon, does nothing yet. */
export const LATER_VERSION_HINT = "Arrives in a later version.";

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

/**
 * An icon button whose action a later version builds, with the same
 * `aria-disabled` treatment as `DisabledRow`: it takes focus and hover, shows
 * its hint in a tooltip, and a press does nothing.
 */
export const DisabledIconButton = ({
  children,
  className,
  hint = LATER_VERSION_HINT,
  label,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly hint?: string;
  /** What the button would do, as its accessible name. */
  readonly label: string;
}) => {
  const hintId = useId();
  return (
    <>
      <span className="sr-only" id={hintId}>
        {hint}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            aria-describedby={hintId}
            aria-disabled="true"
            aria-label={label}
            className={cn("size-7 shrink-0 cursor-not-allowed", className)}
            size="icon"
            variant="ghost"
          >
            {children}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
    </>
  );
};
