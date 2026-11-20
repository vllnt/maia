import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const resolveMaiaHome = (environment: NodeJS.ProcessEnv): string =>
  resolve(environment.MAIA_HOME ?? join(homedir(), ".maia"));

export const resolveMaiaAuthPath = (environment: NodeJS.ProcessEnv): string =>
  join(resolveMaiaHome(environment), "auth.json");

export const resolveMaiaConfigPath = (environment: NodeJS.ProcessEnv): string =>
  join(resolveMaiaHome(environment), "config.toml");

/** The agent directory is always `agent` inside the Maia home; no variable moves it. */
export const resolveMaiaAgentDirectory = (
  environment: NodeJS.ProcessEnv,
): string => join(resolveMaiaHome(environment), "agent");
