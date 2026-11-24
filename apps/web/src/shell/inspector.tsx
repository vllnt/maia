import { cn, RightDock } from "@vllnt/ui";

import { INSPECTOR_EMPTY, INSPECTOR_SECTIONS } from "./copy";

/**
 * The inspector: a panel on the right of the page, shut until the top bar's
 * toggle opens it. From `lg` up it sits beside the page; below that it covers
 * the right of the page, under the top bar. Each section says "Select a
 * Session" until the Sessions slice gives it something to show.
 */
export const Inspector = ({ open }: { readonly open: boolean }) => (
  <RightDock
    aria-label="Inspector"
    className={cn(
      "fixed bottom-0 right-0 top-10 z-30 h-auto w-72 font-mono text-xs lg:static lg:z-auto",
      open ? "flex" : "hidden",
    )}
    id="inspector"
    title="Inspector"
  >
    <div className="space-y-4">
      {INSPECTOR_SECTIONS.map((section) => (
        <section key={section}>
          <h3 className="text-[11px] font-normal text-muted-foreground">
            {section}
          </h3>
          <p className="mt-1 text-muted-foreground">{INSPECTOR_EMPTY}</p>
        </section>
      ))}
    </div>
  </RightDock>
);
