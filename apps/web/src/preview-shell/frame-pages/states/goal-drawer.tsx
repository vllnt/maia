"use client";

import { Sheet, SheetContent, SheetTitle } from "@vllnt/ui";
import type { ReactNode } from "react";

import { useHistorySteps } from "../../navigation";

/**
 * Escape anywhere in the task's editor (its text, Save, Cancel, Reload)
 * ends the edit first; the next Escape closes the drawer. The sheet asks
 * once it closes, after the editor took the press and left the page, so
 * the press's own target, still inside the editor's form, tells.
 */
const editFirst = (event: KeyboardEvent) => {
  if (
    event.target instanceof Element &&
    event.target.closest("form[aria-label='Edit the task']") !== null
  )
    event.preventDefault();
};

/**
 * A goal's detail as a drawer over the page that opened it. Closing it goes
 * back, so that page's URL returns; a reload of the goal's URL shows its
 * full page instead (`screens/screen-of/goal-backdrop.ts`).
 */
export const GoalDrawer = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => {
  const steps = useHistorySteps();
  return (
    <Sheet
      defaultOpen
      onOpenChange={(open) => {
        if (!open) steps.back();
      }}
    >
      <SheetContent
        aria-describedby={undefined}
        className="w-[min(36rem,92vw)] gap-0 border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-0 sm:max-w-xl"
        onEscapeKeyDown={editFirst}
        side="right"
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
};
