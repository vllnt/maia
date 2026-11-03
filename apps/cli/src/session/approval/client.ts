import {
  type ApprovalListParameters,
  approvalListParametersSchema,
  type ApprovalRespondParameters,
  approvalRespondParametersSchema,
  type ApprovalShowParameters,
  approvalShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../../local-node/index.js";

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeApprovalClient = (node: CliNodeOperations) => ({
  listApprovals: (input: ApprovalListParameters) =>
    node.runValidatedNodeOperation(
      input,
      approvalListParametersSchema,
      (client, parameters, options) =>
        client.listApprovals(parameters, options),
    ),
  /**
   * A decision carries its command id, so an unknown outcome names what to
   * reconcile. `asCoordinator` sends it as the coordinator principal, which
   * the Project's grant admits (D-199).
   */
  respondToApproval: (
    input: ApprovalRespondParameters,
    asCoordinator = false,
  ) =>
    (asCoordinator ? node.asCoordinator() : node).runValidatedNodeOperation(
      input,
      approvalRespondParametersSchema,
      (client, parameters, options) =>
        client.respondToApproval(parameters, options),
      { commandId: input.commandId },
    ),
  showApproval: (input: ApprovalShowParameters, asCoordinator = false) =>
    (asCoordinator ? node.asCoordinator() : node).runValidatedNodeOperation(
      input,
      approvalShowParametersSchema,
      (client, parameters, options) => client.showApproval(parameters, options),
    ),
});
export type ApprovalCliDependencies = ReturnType<typeof makeApprovalClient>;
