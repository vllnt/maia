import { EXECUTOR_IDS } from "@maiaos/protocol";

import type {
  ProcessLaunchAuthorization,
  ProcessOwnerKind,
  VendorLaunchAuthorization,
} from "../../contract/index.js";
import {
  VENDOR_INTEGRATIONS,
  type VendorIntegration,
  vendorIntegrationDescriptor,
} from "../../integration-authorization/index.js";

/**
 * Vendor CLIs (Codex, Claude Code) launch under a human-approved integration
 * authorization. A new vendor adds its owner kinds to the storage registry and
 * its launch-authorization slot below.
 */
export const vendorLaunchIntegrations: readonly VendorIntegration[] =
  Object.freeze(VENDOR_INTEGRATIONS.map(({ integration }) => integration));

export const vendorOwnerKinds = (
  integration: VendorIntegration,
): readonly ProcessOwnerKind[] =>
  vendorIntegrationDescriptor(integration).ownerKinds;

/** Names the vendor integration whose authorization governs this owner kind. */
export const vendorIntegrationForOwner = (
  ownerKind: ProcessOwnerKind,
): undefined | VendorIntegration =>
  vendorLaunchIntegrations.find((integration) =>
    vendorOwnerKinds(integration).includes(ownerKind),
  );

export const vendorLaunchAuthorization = (
  authorization: ProcessLaunchAuthorization | undefined,
  integration: VendorIntegration,
): undefined | VendorLaunchAuthorization => {
  switch (integration) {
    case EXECUTOR_IDS.antigravity:
      return authorization?.antigravity;
    case EXECUTOR_IDS.claudeCode:
      return authorization?.claudeCode;
    case "codex":
      return authorization?.codex;
    case EXECUTOR_IDS.grokCli:
      return authorization?.grokCli;
    case EXECUTOR_IDS.maiaAgent:
      return authorization?.maiaAgent;
    case EXECUTOR_IDS.pi:
      return authorization?.pi;
  }
};

export const vendorLaunchAuthorizationGrant = (
  integration: VendorIntegration,
  authorization: VendorLaunchAuthorization,
): ProcessLaunchAuthorization => {
  const frozen = Object.freeze(authorization);
  switch (integration) {
    case EXECUTOR_IDS.antigravity:
      return Object.freeze({ antigravity: frozen });
    case EXECUTOR_IDS.claudeCode:
      return Object.freeze({ claudeCode: frozen });
    case "codex":
      return Object.freeze({ codex: frozen });
    case EXECUTOR_IDS.grokCli:
      return Object.freeze({ grokCli: frozen });
    case EXECUTOR_IDS.maiaAgent:
      return Object.freeze({ maiaAgent: frozen });
    case EXECUTOR_IDS.pi:
      return Object.freeze({ pi: frozen });
  }
};

export const suppliedVendorLaunchAuthorizations = (
  authorization: ProcessLaunchAuthorization | undefined,
): readonly VendorLaunchAuthorization[] =>
  vendorLaunchIntegrations.flatMap((integration) => {
    const supplied = vendorLaunchAuthorization(authorization, integration);
    return supplied === undefined ? [] : [supplied];
  });
