import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const resolveMaiaHome = (environment: NodeJS.ProcessEnv): string =>
  resolve(environment.MAIA_HOME ?? join(homedir(), ".maia"));

export const resolveMaiaConfigPath = (environment: NodeJS.ProcessEnv): string =>
  join(resolveMaiaHome(environment), "config.toml");

/** The profile a command runs when neither `--profile` nor `MAIA_PROFILE` names one. */
export const DEFAULT_PROFILE = "default";

/** A named profile's own `config.toml`: `profiles/<name>/config.toml` in the Maia home. */
export const resolveProfileConfigPath = (
  environment: NodeJS.ProcessEnv,
  profile: string,
): string =>
  join(resolveMaiaHome(environment), "profiles", profile, "config.toml");
