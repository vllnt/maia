import { CliArgumentError } from "../command-line/arguments.js";
import { ConnectionNodeError } from "../connection/index.js";

/** The agent's `MaiaLoginError` uses this name; Maia's own fixed messages reuse it. */
const SAFE_ERROR_NAME = "MaiaLoginError";

/** An error whose fixed message is safe to print. */
export const safeLoginError = (message: string): Error =>
  Object.assign(new Error(message), { name: SAFE_ERROR_NAME });

/**
 * The message a failed sign-in may print: Maia's own refusals and Node
 * errors. Anything else becomes a fixed message, so a vendor's raw error
 * (which can quote a token) never reaches the terminal or JSON.
 */
export const loginFailureMessage = (error: unknown): string => {
  if (error instanceof ConnectionNodeError) return error.error.message;
  if (error instanceof CliArgumentError) return error.message;
  return error instanceof Error && error.name === SAFE_ERROR_NAME
    ? error.message
    : "The sign-in did not complete.";
};
