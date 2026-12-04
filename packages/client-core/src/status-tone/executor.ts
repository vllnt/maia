import type { StatusWords } from "./tone.js";

/** Where a coding CLI stands with Maia; `EXECUTOR_READINESS` holds its words and tone. */
export type ExecutorReadiness =
  | "account-off"
  | "cannot-start"
  | "custom-endpoint"
  | "no-account"
  | "not-approved"
  | "not-installed"
  | "ready"
  | "signed-out"
  | "update-available";

/**
 * Where a coding CLI stands with Maia, most blocking first: the one fact a
 * person acts on next. Web and CLI show the same words and tone for it.
 */
export const EXECUTOR_READINESS: Readonly<
  Record<ExecutorReadiness, StatusWords>
> = {
  "account-off": { label: "Account off", tone: "needs-you" },
  "cannot-start": { label: "Cannot start", tone: "broken" },
  "custom-endpoint": { label: "Needs an endpoint account", tone: "needs-you" },
  "no-account": { label: "No account", tone: "needs-you" },
  "not-approved": { label: "Found, not approved", tone: "needs-you" },
  "not-installed": { label: "Not installed", tone: "off" },
  ready: { label: "Ready", tone: "ok" },
  "signed-out": { label: "Signed out", tone: "needs-you" },
  "update-available": { label: "Update available", tone: "needs-you" },
};

/** What the Node reported about one vendor CLI, cut to what decides its readiness. */
export type ExecutorFacts = {
  /** The account its Sessions run on, when one exists. */
  readonly account?: {
    /** The vendor refused the account's last read for lack of a login. */
    readonly signedOut?: boolean;
    /** Enabled and not rate-limited now. */
    readonly usable: boolean;
  };
  /** The Node approved the installed executable. */
  readonly approved: boolean;
  /** The CLI talks to a custom endpoint, which a gateway account serves. */
  readonly customEndpoint: boolean;
  /** The Node found the binary. */
  readonly installed: boolean;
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
  if (facts.account === undefined)
    return facts.customEndpoint ? "custom-endpoint" : "no-account";
  if (facts.account.signedOut === true) return "signed-out";
  if (!facts.account.usable) return "account-off";
  if (facts.updateAvailable === true) return "update-available";
  return "ready";
};
