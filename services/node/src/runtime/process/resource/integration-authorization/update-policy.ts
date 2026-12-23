import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../errors/index.js";

import type { VendorIntegration } from "./records/index.js";

/** What Node does when a newer vendor build exists, as the active authorization holds it. */
export type UpdatePolicyState = {
  readonly authorizationRevision: number;
  readonly policy: string;
  readonly policyRevision: number;
};

/**
 * The policy of the active authorization; none while the integration has no
 * active one. A later apply carries it forward, and a remove ends it.
 */
export const readUpdatePolicy = (
  database: DatabaseSync,
  integration: VendorIntegration,
): undefined | UpdatePolicyState =>
  database
    .prepare(
      `SELECT authorization_revision AS authorizationRevision,
              update_policy AS policy,
              update_policy_revision AS policyRevision
       FROM integration_authorization_revisions
       WHERE integration = ? AND state = 'active'`,
    )
    .get(integration) as undefined | UpdatePolicyState;

const policyChanged = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The integration authorization or its update policy changed since it was read.",
    true,
  );

/**
 * Sets the policy when the active authorization and its policy revision are
 * still the ones the caller read; any other change fails with a retryable
 * conflict. The caller owns the transaction, so a receipt commits with it.
 */
export const setUpdatePolicy = (
  database: DatabaseSync,
  input: {
    readonly authorizationRevision: number;
    readonly expectedPolicyRevision: number;
    readonly integration: VendorIntegration;
    readonly policy: string;
  },
): UpdatePolicyState => {
  const changed = database
    .prepare(
      `UPDATE integration_authorization_revisions
       SET update_policy = ?, update_policy_revision = update_policy_revision + 1
       WHERE integration = ? AND state = 'active'
         AND authorization_revision = ? AND update_policy_revision = ?`,
    )
    .run(
      input.policy,
      input.integration,
      input.authorizationRevision,
      input.expectedPolicyRevision,
    ).changes;
  const updated = readUpdatePolicy(database, input.integration);
  if (Number(changed) !== 1 || updated === undefined) throw policyChanged();
  return updated;
};

/** Gives the revision that replaces another the policy and policy revision of the one it replaces. */
export const carryUpdatePolicy = (
  database: DatabaseSync,
  revisions: { readonly from: number; readonly to: number },
): void => {
  database
    .prepare(
      `UPDATE integration_authorization_revisions
       SET (update_policy, update_policy_revision) = (
         SELECT update_policy, update_policy_revision
         FROM integration_authorization_revisions WHERE authorization_revision = ?)
       WHERE authorization_revision = ?`,
    )
    .run(revisions.from, revisions.to);
};
