import type { PiRpcRuntimeService } from "../pi-rpc/session-launch.js";

import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "./service.js";

const legacyActivation = (input: PiManagedSessionActivationInput) => {
  const {
    activationAttemptId: ignoredAttemptId,
    provider: ignoredProvider,
    workingDirectory: ignoredWorkingDirectory,
    ...activation
  } = input;
  return activation;
};

export const adaptLegacyPiRpcRuntime = (
  runtime: PiRpcRuntimeService,
): PiManagedRuntimeService => ({
  activateSession: (input) => runtime.activateSession(legacyActivation(input)),
  interruptRunningTurn: runtime.interruptRunningTurn,
  wakeSession: runtime.wakeSession,
});
