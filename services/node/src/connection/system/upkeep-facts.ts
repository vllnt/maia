import type { ConnectionExecutor, DetectedExecutor } from "@maiaos/protocol";

import type {
  UpdatePolicyState,
  VendorIntegration,
} from "../../runtime/process/resource/integration-authorization/index.js";

import type { Availability } from "./availability.js";

type Upkeep = NonNullable<DetectedExecutor["upkeep"]>;
type Approval = "approve" | "approved" | "unavailable";

/** The facts detection gathers about one CLI. */
export type UpkeepFacts = {
  /** Whether the installed build matches the approved one. */
  readonly approval: Approval;
  /** The registry's last answers for every CLI. */
  readonly available: Availability;
  readonly binary: DetectedExecutor["binary"];
  readonly executor: ConnectionExecutor;
  /** The active authorization's policy; absent while the CLI has no approval. */
  readonly state?: UpdatePolicyState;
};

/** The vendor's own command that installs its newest build; Maia never runs it. */
const UPDATE_COMMAND = {
  ["claude-code"]: "claude update",
  ["codex-cli"]: "codex update",
} as const satisfies Record<ConnectionExecutor, string>;

/**
 * The whole SemVer 2.0.0 grammar: no leading zeros in a number or a numeric
 * prerelease identifier, no empty identifier, nothing after the build. Build
 * metadata carries no precedence, so the pattern skips it.
 */
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const NUMERIC = /^\d+$/u;

const parsed = (version: string) => {
  const match = VERSION.exec(version);
  return match === null
    ? undefined
    : {
        core: match.slice(1, 4),
        prerelease: match[4]?.split(".") ?? [],
      };
};

/** 1 when `left` ranks higher, -1 when lower, 0 when equal. */
const order = (left: number | string, right: number | string): number =>
  Number(left > right) - Number(left < right);

/** Validated digits carry no leading zero, so more digits mean a bigger number; equal lengths compare as text. */
const compareDigits = (left: string, right: string): number =>
  order(left.length, right.length) || order(left, right);

/** Numbers rank by value and below text; text ranks by character. */
const compareIdentifier = (left: string, right: string): number => {
  const leftNumeric = NUMERIC.test(left);
  const rightNumeric = NUMERIC.test(right);
  if (leftNumeric && rightNumeric) return compareDigits(left, right);
  return leftNumeric === rightNumeric
    ? order(left, right)
    : order(Number(rightNumeric), Number(leftNumeric));
};

/** A release outranks its prereleases; a longer list outranks its own prefix. */
const comparePrerelease = (
  left: readonly string[],
  right: readonly string[],
): number => {
  const release = order(Number(left.length === 0), Number(right.length === 0));
  if (release !== 0 || left.length === 0) return release;
  const differing = left
    .map((identifier, index) =>
      right[index] === undefined
        ? 1
        : compareIdentifier(identifier, right[index]),
    )
    .find((result) => result !== 0);
  return differing ?? order(left.length, right.length);
};

/** Whether `candidate` outranks `installed` by semantic version precedence; an unreadable version is never newer. */
export const isNewer = (candidate: string, installed: string): boolean => {
  const next = parsed(candidate);
  const current = parsed(installed);
  if (next === undefined || current === undefined) return false;
  const core = next.core
    .map((part, index) => compareDigits(part, current.core[index] ?? "0"))
    .find((result) => result !== 0);
  return (core ?? comparePrerelease(next.prerelease, current.prerelease)) > 0;
};

export const integrationOf = (
  executor: ConnectionExecutor,
): VendorIntegration => (executor === "codex-cli" ? "codex" : "claude-code");

const installedVersion = ({ binary }: UpkeepFacts): string | undefined =>
  binary.found ? binary.version : undefined;

/**
 * Whether the approved build starts. Detection runs the installed build, so a
 * match proves it; a replaced build says nothing about the approved one,
 * which can survive an update.
 */
const approvedOf = (facts: UpkeepFacts): NonNullable<Upkeep["approved"]> => {
  const version = installedVersion(facts);
  return facts.approval === "approved" && version !== undefined
    ? { launchable: "yes", version }
    : { launchable: "unknown" };
};

/** The next step for a person to take, if there is one. */
const proposalOf = (facts: UpkeepFacts): Upkeep["proposal"] => {
  if (facts.state === undefined) return undefined;
  if (facts.approval === "approve")
    return {
      command: `maia integration plan ${integrationOf(facts.executor)}`,
      kind: "approve-installed",
    };
  const installed = installedVersion(facts);
  const newest = facts.available[facts.executor];
  return facts.approval === "approved" &&
    newest !== undefined &&
    installed !== undefined &&
    isNewer(newest.version, installed)
    ? { command: UPDATE_COMMAND[facts.executor], kind: "update-available" }
    : undefined;
};

/**
 * The separate facts about keeping one installed CLI current. A CLI that is
 * not found has none; one that is not approved has no approved build and no
 * proposal; policy `off` keeps the facts and drops the proposal.
 */
export const upkeepOf = (facts: UpkeepFacts): undefined | Upkeep => {
  if (!facts.binary.found) return undefined;
  const policy = facts.state?.policy === "off" ? "off" : "notify";
  const proposal = policy === "notify" ? proposalOf(facts) : undefined;
  const available = facts.available[facts.executor];
  return {
    ...(facts.state === undefined ? {} : { approved: approvedOf(facts) }),
    ...(available === undefined ? {} : { available }),
    policy,
    ...(proposal === undefined ? {} : { proposal }),
  };
};
