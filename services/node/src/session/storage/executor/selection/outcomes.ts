import type { Connection } from "@maiaos/protocol";

import { loginState } from "../../../../connection/index.js";
import {
  isVendorExecutor,
  VENDOR_FACTS,
  type VendorExecutorKind,
} from "../../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";

import {
  type ExecutorCandidate,
  type ExecutorExclusion,
  executorExclusion,
  liveWindows,
} from "./windows.js";

/** The earliest moment a limited or exhausted account frees up again. */
const firstRelease = (
  candidates: readonly ExecutorCandidate[],
  now: string,
): string | undefined =>
  candidates
    .flatMap((candidate) => [
      ...(candidate.connection.limitedUntil === null
        ? []
        : [candidate.connection.limitedUntil]),
      ...liveWindows(candidate.connection, now)
        .filter((window) => window.usedPercent >= 100)
        .flatMap((window) =>
          window.resetsAt === undefined ? [] : [window.resetsAt],
        ),
    ])
    .filter((moment) => moment > now)
    .toSorted()[0];

const waitingClears = new Set<ExecutorExclusion>([
  "exhausted",
  "full",
  "limited",
]);

const exclusionText = (
  candidate: ExecutorCandidate,
  reason: ExecutorExclusion | undefined,
): string => {
  if (reason === "full")
    return `full ${String(candidate.live)}/${String(candidate.connection.maxConcurrentSessions)}`;
  return reason === "signed_out" ? "signed out" : (reason ?? "free");
};

const MAX_NAMED_ACCOUNTS = 4;

/** Each account and why it cannot take the Session, so the caller can act on the right one. */
const accountStates = (
  candidates: readonly ExecutorCandidate[],
  reasons: readonly (ExecutorExclusion | undefined)[],
): string => {
  const named = candidates
    .slice(0, MAX_NAMED_ACCOUNTS)
    .map(
      (candidate, index) =>
        `${candidate.connection.name}: ${exclusionText(candidate, reasons[index])}`,
    );
  const more = candidates.length - named.length;
  return [...named, ...(more > 0 ? [`${String(more)} more`] : [])].join(", ");
};

/** Waiting clears at least one account: name each one's state and the next step. */
const saturatedError = (
  kind: VendorExecutorKind,
  candidates: readonly ExecutorCandidate[],
  now: string,
) => {
  const reasons = candidates.map((candidate) =>
    executorExclusion(candidate, now),
  );
  const release = firstRelease(candidates, now);
  const full = reasons.includes("full")
    ? ` Stop a finished Session, add an account with 'maia login ${VENDOR_FACTS[kind].command} --name <name>', or raise a cap with 'maia connection capacity set'.`
    : "";
  return makeSaturatedError(
    "account",
    `Every ${kind} account is busy, limited or used up (${accountStates(candidates, reasons)})${release === undefined ? "" : `; the first frees up at ${release}`}.${full}`,
  );
};

/** The step that adds an account: a host-authority Session needs a system-default one, which 'maia login' does not create. */
const signInStep = (kind: VendorExecutorKind, systemDefault: boolean) =>
  systemDefault
    ? `run 'maia setup' or 'maia connection create --name <name> --harness ${kind} --root system-default' if none exists`
    : `sign one in with 'maia login ${VENDOR_FACTS[kind].command} --name <name>' if none exists`;

/** No account reaches the Project: name the grant that adds one. */
export const missingGrant = (
  kind: VendorExecutorKind,
  projectId: string,
  systemDefault: boolean,
) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No ${systemDefault ? "system-default " : ""}${kind} account is granted to Project ${projectId}, its Workspace or its pool: ${signInStep(kind, systemDefault)}, then run 'maia connection grant set <name> --project ${projectId}'.`,
  );

export const noCandidate = (
  kind: VendorExecutorKind,
  candidates: readonly ExecutorCandidate[],
  now: string,
) => {
  const vendor = VENDOR_FACTS[kind].command;
  const reasons = candidates.map((candidate) =>
    executorExclusion(candidate, now),
  );
  if (
    !reasons.some((reason) => reason !== undefined && waitingClears.has(reason))
  )
    return makeNodeRuntimeError(
      "configuration_invalid",
      `Every ${kind} account is disabled or signed out: sign one in with 'maia login ${vendor} --name <name>', or reread its usage with 'maia connection usage show <name> --refresh'.`,
    );
  return saturatedError(kind, candidates, now);
};

/** An id with no vendor account has none to pick: a gateway account serves it, named with `--connection`. */
export const notVendorError = (kind: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The ${kind} executor has no vendor account to pick: name a gateway account that serves it with '--connection'.`,
  );

export const requireVendor = (kind: string): VendorExecutorKind => {
  if (isVendorExecutor(kind)) return kind;
  throw notVendorError(kind);
};

/** What a Node says of one executor's accounts, with no Project to narrow them. */
export type ExecutorPlacement = {
  /** The accounts that can take a Session now. */
  readonly accounts: number;
  /** Any enabled account's last usage read answered (`signed-in`); else one never read (`unknown`); else none or all refused for lack of a login. */
  readonly login: "signed-in" | "signed-out" | "unknown";
  /** The error a create would fail with; absent when an account can take the Session. */
  readonly refusal?: NodeRuntimeError;
};

export const accountsLogin = (
  connections: readonly Connection[],
): ExecutorPlacement["login"] => {
  const logins = new Set(
    connections
      .filter((connection) => connection.state === "enabled")
      .map(loginState),
  );
  if (logins.has("signed-in")) return "signed-in";
  return logins.has("unknown") ? "unknown" : "signed-out";
};

export const missingAccount = (kind: VendorExecutorKind) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No ${kind} account exists on this node: sign one in with 'maia login ${VENDOR_FACTS[kind].command} --name <name>'.`,
  );
