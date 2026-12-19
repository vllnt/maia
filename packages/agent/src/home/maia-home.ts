import { join } from "node:path";

import { resolveMaiaHome } from "@maiaos/sdk/config";

export const resolveMaiaAuthPath = (environment: NodeJS.ProcessEnv): string =>
  join(resolveMaiaHome(environment), "auth.json");

/** The agent directory is always `agent` inside the Maia home; no variable moves it. */
export const resolveMaiaAgentDirectory = (
  environment: NodeJS.ProcessEnv,
): string => join(resolveMaiaHome(environment), "agent");
