import type { MaiaFeatureOperationMethod } from "@maiaos/protocol/feature-registry";

/**
 * Operations the web sends on the Desktop's page of its own machine's Node
 * alone (`HostPage.secretEntry`), never from a browser session: the Desktop
 * projects them and hides the value in its own sheet, and the paired
 * surface never will (D-356). Each names the one source file that may send
 * it; every other page names the CLI command instead.
 */
export const SURFACE_DESKTOP_ONLY: Readonly<
  Partial<Record<MaiaFeatureOperationMethod, string>>
> = {
  ["secret.set.confirm"]: "shell-data/secret/commands.ts",
  ["secret.set.preview"]: "shell-data/secret/commands.ts",
};
