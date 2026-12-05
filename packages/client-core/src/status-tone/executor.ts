import type { DetectedExecutor } from "@maiaos/sdk";

import type { StatusWords } from "./tone.js";

/**
 * Where a coding CLI stands with Maia, most blocking first: the one fact a
 * person acts on next. Web and CLI show the same words and tone for it:
 * green for a CLI the Node found, signed in and current; yellow for an
 * update or another fact the person settles; red for a missing CLI, one
 * with no sign-in, or one that cannot start.
 */
export const EXECUTOR_READINESS = {
  "account-off": { label: "Account off", tone: "needs-you" },
  "cannot-start": { label: "Cannot start", tone: "broken" },
  "custom-endpoint": { label: "Needs an endpoint account", tone: "needs-you" },
  "no-account": { label: "No account", tone: "needs-you" },
  "not-approved": { label: "Found, not approved", tone: "needs-you" },
  "not-installed": { label: "Not installed", tone: "broken" },
  ready: { label: "Ready", tone: "ok" },
  "signed-out": { label: "Signed out", tone: "broken" },
  "update-available": { label: "Update available", tone: "needs-you" },
} as const satisfies Readonly<Record<string, StatusWords>>;

export type ExecutorReadiness = keyof typeof EXECUTOR_READINESS;

/** What the Node reported about one vendor CLI, cut to what decides its readiness. */
export type ExecutorFacts = {
  /** The account its Sessions run on, when one exists. */
  readonly account?: {
    /** Enabled and not rate-limited now. */
    readonly usable: boolean;
  };
  /** The Node approved the installed executable. */
  readonly approved: boolean;
  /** The CLI talks to a custom endpoint, which a gateway account serves. */
  readonly customEndpoint: boolean;
  /** The Node found the binary. */
  readonly installed: boolean;
  /** The CLI reports no sign-in, or the vendor refused its account's last read for lack of one. */
  readonly signedOut?: boolean;
  /** The Node says it cannot start the approved CLI now. */
  readonly unavailable?: boolean;
  /** A newer version than the approved one is out, and the person wants to hear of it. */
  readonly updateAvailable?: boolean;
};

/** The one readiness a CLI's facts add up to. */
export const executorReadinessOf = (
  facts: ExecutorFacts,
): ExecutorReadiness => {
  if (!facts.installed) return "not-installed";
  if (!facts.approved) return "not-approved";
  if (facts.unavailable === true) return "cannot-start";
  if (facts.signedOut === true) return "signed-out";
  if (facts.account === undefined)
    return facts.customEndpoint ? "custom-endpoint" : "no-account";
  if (!facts.account.usable) return "account-off";
  if (facts.updateAvailable === true) return "update-available";
  return "ready";
};

/**
 * One CLI's readiness from `connection.detect` (asked with `upkeep` for its
 * update) and the account its Sessions run on, the one mapping web and CLI
 * share. `signedOut` on the account says the vendor refused its last usage
 * read for lack of a login.
 */
export const detectedReadinessOf = (
  found: DetectedExecutor,
  account?: { readonly signedOut?: boolean; readonly usable: boolean },
): ExecutorReadiness =>
  executorReadinessOf({
    ...(account === undefined ? {} : { account: { usable: account.usable } }),
    approved: found.executableApproved,
    customEndpoint: found.auth === "custom-endpoint",
    installed: found.binary.found,
    signedOut: found.auth === "none" || account?.signedOut === true,
    updateAvailable: found.upkeep?.proposal?.kind === "update-available",
  });
