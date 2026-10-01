import type { MaiaAgentProvider, MaiaProviderAuthType } from "@maiaos/agent";

import {
  describeConnection,
  type RedactedConnection,
} from "../../connection/output/index.js";

/** Everything `maia login` signs in: Node worker accounts and the Maia agent's model providers. */
export type CliLoginListResult = {
  readonly accounts: readonly RedactedConnection[];
  /** Signed-in model providers; `availableProviders` names the others. */
  readonly agentProviders: readonly MaiaAgentProvider[];
  readonly availableProviders: readonly string[];
  readonly command: "login.list";
};

export const isLoginListResult = (result: {
  readonly command: string;
}): result is CliLoginListResult => result.command === "login.list";

const authLabel = (type: MaiaProviderAuthType): string =>
  type === "oauth" ? "subscription" : "API key";

/** `Vercel AI Gateway (vercel-ai-gateway)  API key  signed in with API key`. */
export const describeAgentProvider = (provider: MaiaAgentProvider): string =>
  [
    `${provider.name} (${provider.id})`,
    provider.authTypes.map(authLabel).join(" or "),
    ...(provider.stored === undefined
      ? []
      : [`signed in with ${authLabel(provider.stored)}`]),
  ].join("  ");

export const formatAccounts = (
  accounts: readonly RedactedConnection[],
): string =>
  accounts.length === 0
    ? "Worker accounts: none yet.\n"
    : `Worker accounts (Maia Node)\n${accounts
        .map((account) => `  ${describeConnection(account)}\n`)
        .join("")}`;

export const formatSignedInProviders = (
  providers: readonly MaiaAgentProvider[],
): string => {
  const signedIn = providers.filter((item) => item.stored !== undefined);
  return signedIn.length === 0
    ? "Maia agent model providers: none signed in.\n"
    : `Maia agent model providers (one credential each)\n${signedIn
        .map((provider) => `  ${describeAgentProvider(provider)}\n`)
        .join("")}`;
};

export const formatLoginList = (result: CliLoginListResult): string =>
  [
    formatAccounts(result.accounts),
    formatSignedInProviders(result.agentProviders),
    result.availableProviders.length === 0
      ? ""
      : `Other model providers: ${result.availableProviders.join(", ")}\n`,
  ].join("");
