import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** The process environment, or a copy of it that a test controls. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** The exit code of a program that starts without the configuration it needs (`EX_CONFIG`). */
export const EXIT_CONFIG = 78;

const MINIMUM_PORT = 1024;
const MAXIMUM_PORT = 65_535;

/**
 * The folder that holds the serving state: `MAIA_WEB_STATE`, or `.maia/web-state`
 * in the home folder. `deploy/maia-web@.service` names the default, because a
 * unit cannot read this variable.
 */
export const stateRoot = (environment: Environment): string | undefined => {
  const root =
    environment.MAIA_WEB_STATE ?? join(homedir(), ".maia", "web-state");
  return isAbsolute(root) ? root : undefined;
};

/**
 * The Node's loopback port from `MAIA_WEB_NODE_PORT`, or none when the
 * variable is missing or holds no port from 1024 to 65535. The Node keeps one port across
 * restarts once it has one (see the README's serving model), and the proxy
 * takes it from configuration instead of guessing it.
 */
export const nodePortOf = (environment: Environment): number | undefined => {
  const text = environment.MAIA_WEB_NODE_PORT ?? "";
  if (!/^[1-9]\d{3,4}$/u.test(text)) return undefined;
  const port = Number(text);
  return port >= MINIMUM_PORT && port <= MAXIMUM_PORT ? port : undefined;
};
