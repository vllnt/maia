/**
 * Variables every test that starts the built Node passes. The Node reads the
 * host's live load, memory and disk before it admits a Session, so on a busy
 * machine it would refuse a test's Session as saturated. The refusal itself is
 * proven against a fake host in `session/admission/gate.test.ts`.
 */
export const builtNodeHeadroomEnvironment = {
  ["MAIA_NODE_HEADROOM_ENABLED"]: "false",
} as const;
