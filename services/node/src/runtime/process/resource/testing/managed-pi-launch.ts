import { fileURLToPath } from "node:url";

import type {
  ManagedPiLaunchAuthorization,
  ProcessResourceLaunchRequest,
} from "../contract/index.js";
import { inspectManagedPiWorkerArtifact } from "../launch/index.js";

/**
 * The managed Pi worker's own artifact and the exact launch it authorizes,
 * built on `base`: what a managed Pi Session hands the process manager.
 */
export const managedPiLaunch = (
  base: ProcessResourceLaunchRequest,
): ManagedPiLaunchAuthorization => {
  const artifact = inspectManagedPiWorkerArtifact({
    entryPath: fileURLToPath(
      import.meta.resolve("@maiaos/agent/managed-worker"),
    ),
  });
  return {
    artifact,
    launchRequest: {
      ...base,
      arguments_: [artifact.entryPath],
      environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
      executable: artifact.interpreterPath,
      owner: {
        commandId: "command_managed_pi_01",
        kind: "pi-managed-session",
        sessionId: "session_managed_pi_01",
        workspaceId: "workspace_01",
      },
      standardInput: "pipe",
    },
  };
};
