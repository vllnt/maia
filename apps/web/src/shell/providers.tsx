"use client";

import { Skeleton, ThemeProvider, TooltipProvider } from "@vllnt/ui";
import type { ReactNode } from "react";

import { HostProvider } from "../host";
import { ProjectScope } from "../projects";
import { SessionsScope } from "../sessions";
import { SignInGate } from "../sign-in";
import { UpdatesScope } from "../updater";

/** What the server render and the hydration pass show: the page has no window to connect yet. */
const Starting = () => (
  <main
    aria-busy="true"
    aria-label="Starting"
    className="mx-auto w-full max-w-md p-4"
  >
    <Skeleton className="h-10 w-full" />
  </main>
);

/**
 * Everything the app stands on, outermost first: the theme (dark until a
 * person picks another), tooltips, the
 * page's connection to the Node, the sign-in gate, the Project the page
 * works in, the Sessions it follows and the updater's state it follows.
 * Nothing below the gate renders without a session.
 */
export const Providers = ({ children }: { readonly children: ReactNode }) => (
  <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
    <TooltipProvider>
      <HostProvider fallback={<Starting />}>
        <SignInGate>
          <ProjectScope>
            <SessionsScope>
              <UpdatesScope>{children}</UpdatesScope>
            </SessionsScope>
          </ProjectScope>
        </SignInGate>
      </HostProvider>
    </TooltipProvider>
  </ThemeProvider>
);
