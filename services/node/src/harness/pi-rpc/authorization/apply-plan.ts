import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  type PiRpcPlanRow,
  readPiRpcPlanRow,
  requirePiRpcIdentifier,
} from "./records/index.js";

/**
 * The stored plan an apply turns into an authorization: present, inside its
 * validity window, and made on the Node.js release this Node runs on.
 */
export const requireApplyPlan = (
  database: Parameters<typeof readPiRpcPlanRow>[0],
  planId: string,
  recordedAtMs: number,
): PiRpcPlanRow => {
  const plan = readPiRpcPlanRow(
    database,
    requirePiRpcIdentifier(planId, "The Pi RPC plan identifier"),
  );
  if (plan === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Pi RPC integration plan was not found.",
    );
  if (recordedAtMs < plan.createdAtMs || recordedAtMs >= plan.expiresAtMs)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC integration plan is expired or temporally invalid.",
      true,
    );
  // A plan an earlier release stored names the Node.js it ran on; a plan
  // becomes an authorization when it names the Node.js this release runs on.
  if (plan.interpreterVersion !== "24.24.0")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC integration plan names another Node.js version; plan again.",
      true,
    );
  return plan;
};
