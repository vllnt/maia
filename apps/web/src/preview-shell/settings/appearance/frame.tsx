"use client";

import { cn, ThemeProvider } from "@vllnt/ui";
import type { ReactNode } from "react";

import { useShellSegments } from "../../navigation";
import { frameOf } from "../catalog";
import { CAPS_TEXT, FOCUS, PRIMARY, SECONDARY } from "../catalog";

import { SettingsNav } from "./nav";
import { useDensity } from "./use-density";

const CAPS = cn("px-[var(--shell-rail-row-pad-l)]", CAPS_TEXT);
const MAIN_ID = "settings-main";

/**
 * The Settings layout, drawn inside the shell's centre pane, which is already
 * the page's main landmark. The sidebar lists the sections, so the section
 * the address names takes the whole centre. On a phone the sidebar is a
 * drawer: there the Settings address shows the list of sections as a page,
 * and a section page links back to it (`SectionPage`), like iOS Settings.
 */
export const SettingsFrame = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  // The segment under `settings`: a section, `machines`, or none.
  const [scope, section] = useShellSegments();
  const { inSection } = frameOf(scope === "settings" ? section : undefined);
  const density = useDensity();
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
      <div
        className={cn(
          "group/settings flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]",
          PRIMARY,
        )}
        data-density={density}
      >
        <a
          className={cn(
            "sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-[oklch(var(--shell-bubble-bg))] focus:px-3 focus:py-2",
            FOCUS,
          )}
          href={`#${MAIN_ID}`}
        >
          Skip to the section
        </a>
        {inSection ? null : (
          <div className="flex min-h-0 flex-col gap-y-3 overflow-y-auto p-3 md:hidden">
            <h1 className={cn(CAPS, SECONDARY)}>Settings</h1>
            <SettingsNav />
          </div>
        )}
        <section
          aria-label="Settings section"
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 outline-none md:block md:px-8 md:py-8",
            inSection ? "block" : "hidden",
          )}
          id={MAIN_ID}
          tabIndex={-1}
        >
          <div className="mx-auto w-full max-w-[44rem]">{children}</div>
        </section>
      </div>
    </ThemeProvider>
  );
};
