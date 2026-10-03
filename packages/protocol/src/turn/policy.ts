export const MAX_TURN_INPUT_BYTES = 16 * 1024;
export const MAX_TURN_RESPONSE_BYTES = 32 * 1024;
/** Turns one wait may watch. */
export const MAX_TURN_WAIT_IDS = 16;
/**
 * The longest a single wait holds a request. It stays below the SDK's
 * 5-second Node API request deadline, past which a client reports the outcome
 * unknown, and it bounds how long a wait keeps one of the Node's bounded request
 * permits (6 for operator and coordinator requests, 4 for Session
 * credentials). A longer wait needs a per-operation deadline and its own
 * admission pool first; until then callers repeat the wait.
 */
export const MAX_TURN_WAIT_MILLISECONDS = 4000;
