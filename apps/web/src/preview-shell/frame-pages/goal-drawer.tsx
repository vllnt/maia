"use client";

import { Sheet, SheetContent, SheetTitle } from "@vllnt/ui";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/**
 * A goal's detail as a drawer over the list that opened it (the
 * intercepted route). Closing it goes back, so the list's URL returns; a
 * reload of the goal's URL shows its full page instead.
 */
export const GoalDrawer = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => {
  const router = useRouter();
  return (
    <Sheet
      defaultOpen
      onOpenChange={(open) => {
        if (!open) router.back();
      }}
    >
      <SheetContent
        aria-describedby={undefined}
        className="w-[min(36rem,92vw)] gap-0 border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-0 sm:max-w-xl"
        side="right"
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
};
