"use client";

import { Skeleton } from "@vllnt/ui";

import { HostProvider } from "../host";

import { SignInGate } from "./gate";

/** What the server render and the hydration pass show: the sign-in card's place. */
const Starting = () => (
  <main
    aria-busy="true"
    aria-label="Starting"
    className="mx-auto flex min-h-dvh w-full max-w-md items-center p-4"
  >
    <Skeleton className="h-40 w-full" />
  </main>
);

/**
 * A path on this origin: one leading `/`, then no second `/` at once, and no
 * backslash, tab or newline anywhere. Browsers read a backslash as `/` and drop
 * tabs and newlines before they parse, so `/\t/host` would reach `//host`.
 */
const SAME_ORIGIN_PATH = /^\/(?![/\\])[^\\\t\n\r]*$/u;

/**
 * Where the way back leads: `to` when `to` names a path on this origin, else
 * the root. A scheme (`https:`, `javascript:`), a host (`//host`) or a backslash
 * never leaves the page for another origin.
 */
export const returnPathOf = (to: string): string =>
  SAME_ORIGIN_PATH.test(to) ? to : "/";

/** Signed in: the way back to the page that sent the person here. */
const SignedIn = ({ to }: { readonly to: string }) => (
  <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center gap-y-3 p-4 text-center">
    <p>This page is signed in to the Node.</p>
    <a
      className="underline"
      data-testid="sign-in-return"
      href={returnPathOf(to)}
    >
      Open Maia
    </a>
  </main>
);

/**
 * A page whose one job is signing in: the notice and the field that takes the link
 * `maia panel open` printed, then the way back to `to` once the Node signed
 * the page in.
 */
export const SignInAndReturn = ({ to }: { readonly to: string }) => (
  <HostProvider fallback={<Starting />}>
    <SignInGate>
      <SignedIn to={to} />
    </SignInGate>
  </HostProvider>
);
