import type { MaiaConfigDocument } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

export type ConfigurationDocumentRole =
  | "operation"
  | "project-base"
  | "project-include"
  | "project-profile"
  | "user-base"
  | "user-include"
  | "user-profile";

export const verifyConfigurationDocumentRole = (
  document: MaiaConfigDocument,
  role: ConfigurationDocumentRole,
): void => {
  if (document.activeProfile !== undefined && role !== "user-base") {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "Only the user base configuration can select the active profile.",
    );
  }
  if (role === "operation" && document.include !== undefined) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "Operation overrides cannot include configuration files.",
    );
  }
};
