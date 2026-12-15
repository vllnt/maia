import {
  type ConnectionListResult,
  type DetectedExecutor,
  EXECUTOR_IDS,
} from "@maiaos/sdk";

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

/** An account as much as a CLI's status reads of it (`connection.list`). */
export type ExecutorAccount = Pick<
  ConnectionListResult["items"][number],
  | "configRoot"
  | "connectionId"
  | "executor"
  | "limitedUntil"
  | "state"
  | "usage"
>;

/**
 * The account a new Session of the CLI runs on, as the Node picks it: its
 * system default, else its first enabled account, else its first.
 */
export const executorAccountOf = <TAccount extends ExecutorAccount>(
  found: {
    readonly connection?: { readonly connectionId: string };
    readonly executor: string;
  },
  accounts: readonly TAccount[],
): TAccount | undefined => {
  const own = accounts.filter(({ executor }) => executor === found.executor);
  return (
    own.find(
      ({ connectionId }) => connectionId === found.connection?.connectionId,
    ) ??
    own.find(({ state }) => state === "enabled") ??
    own[0]
  );
};

/**
 * One CLI's readiness from `connection.detect` (asked with `upkeep` for its
 * update) and the account `executorAccountOf` picks: the one mapping web and
 * CLI share. The CLI's own sign-in, which detection reads, belongs to a
 * system-default account; an account `maia login` set up keeps its own. A
 * refused usage read for lack of a login marks either one signed out.
 */
export const detectedReadinessOf = (
  found: DetectedExecutor,
  account: ExecutorAccount | undefined,
  now: number,
): ExecutorReadiness =>
  executorReadinessOf({
    ...(account === undefined
      ? {}
      : {
          account: {
            usable:
              account.state === "enabled" &&
              !(Date.parse(account.limitedUntil ?? "") > now),
          },
        }),
    approved: found.executableApproved,
    customEndpoint: found.auth === "custom-endpoint",
    installed: found.binary.found,
    signedOut:
      account?.usage?.unavailable?.reason === "signed_out" ||
      (found.auth === "none" &&
        (account === undefined ||
          account.configRoot.kind === "system-default")),
    updateAvailable: found.upkeep?.proposal?.kind === "update-available",
  });

/**
 * A CLI's own sign-in and its status check, the step a person takes when
 * the CLI reports no sign-in or Maia cannot read it: a browser sign-in
 * needs a person.
 */
export const EXECUTOR_SIGN_IN = {
  [EXECUTOR_IDS.claudeCode]: {
    login: "claude auth login",
    status: "claude auth status",
  },
  [EXECUTOR_IDS.codex]: { login: "codex login", status: "codex login status" },
} as const satisfies Readonly<
  Record<DetectedExecutor["executor"], { login: string; status: string }>
>;
