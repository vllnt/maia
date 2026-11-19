import {
  type AgentRecord,
  VENDOR_EXECUTOR_IDS,
  type VendorExecutorId,
} from "@maiaos/protocol";

import { isVendorExecutor } from "../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/**
 * The vendor harness an Agent's Sessions start on. Maia's own runtimes
 * (`maia-agent`, `pi`) cannot start a Session yet, so a Session create and a
 * routine create refuse them alike.
 */
export const sessionHarness = (agent: AgentRecord): VendorExecutorId => {
  const { harness } = agent.spec;
  if (isVendorExecutor(harness)) return harness;
  throw makeNodeRuntimeError(
    "configuration_invalid",
    `A ${harness} Agent cannot start a Session yet: use a ${VENDOR_EXECUTOR_IDS.join(" or ")} Agent.`,
  );
};
