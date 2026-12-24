import type { ConnectionExecutor, DetectedExecutor } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";

import { VENDOR_FACTS } from "../../../harness/registry/index.js";
import type {
  UpdatePolicyState,
  VendorIntegration,
} from "../../../runtime/process/resource/integration-authorization/index.js";
import { isNewer } from "../../version/index.js";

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

export const integrationOf = (
  executor: ConnectionExecutor,
): VendorIntegration =>
  executor === EXECUTOR_IDS.codex ? "codex" : EXECUTOR_IDS.claudeCode;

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
    ? {
        command: VENDOR_FACTS[facts.executor].updateCommand,
        kind: "update-available",
      }
    : undefined;
};

/**
 * The separate facts about keeping one installed CLI current. A CLI that is
 * not found has none; one that is not approved has no approved build and no
 * proposal; policy `off` keeps the facts and drops the proposal.
 */
export const upkeepOf = (facts: UpkeepFacts): undefined | Upkeep => {
  if (!facts.binary.found) return undefined;
  const stored = facts.state?.policy;
  const policy = stored === "auto" || stored === "off" ? stored : "notify";
  const proposal = policy === "off" ? undefined : proposalOf(facts);
  const available = facts.available[facts.executor];
  return {
    ...(facts.state === undefined ? {} : { approved: approvedOf(facts) }),
    ...(available === undefined ? {} : { available }),
    policy,
    ...(proposal === undefined ? {} : { proposal }),
  };
};
