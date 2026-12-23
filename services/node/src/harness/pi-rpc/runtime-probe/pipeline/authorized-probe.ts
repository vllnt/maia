import { Effect } from "effect";

import { launchArtifactFromAuthorization } from "./artifact.js";
import { launchAuthorization, launchPlan, launchRequest } from "./launch.js";
import { issueAndDispatchPiRpcProbePermit, probeIdentity } from "./permit.js";
import type { AuthorizedProbeInput } from "./probe-contract.js";

export const prepareAuthorizedProbe = Effect.fn("PiRpcRuntimeProbe.prepare")(
  function* (input: AuthorizedProbeInput) {
    const identity = probeIdentity(input.commandId, input.authorization);
    const plan = launchPlan(
      launchArtifactFromAuthorization(input.authorization),
      identity,
      input.nodePrivateRoot,
    );
    const lifecycle = yield* issueAndDispatchPiRpcProbePermit({
      application: input.application,
      authorization: input.authorization,
      identity,
      scopeCommandId: input.commandId,
    });
    return {
      authorization: launchAuthorization({
        authorization: input.authorization,
        lifecycle,
        plan,
        request: launchRequest(input.commandId, plan),
        selectedPiExecutablePath: input.selectedPiExecutablePath,
      }),
      lifecycle,
      plan,
    };
  },
);
