import { EXECUTOR_IDS } from "@maiaos/protocol";

import type { AcpEntry } from "../../harness/acp-entry/index.js";

/**
 * grok-cli serves ACP as `grok agent --no-leader stdio`, never with an
 * auto-approve flag, so its permission requests reach a person. After
 * `initialize` it reads its own cached sign-in when asked to authenticate
 * with `cached_token`, headless. It takes input into a running turn through
 * its `_x.ai/interject` extension. No signed-in host has shown a session
 * mode that keeps it from changing anything yet, so it declares none and
 * runs no Session until a recorded run names one.
 */
export const GROK_CLI_ACP_ENTRY: AcpEntry = Object.freeze({
  authentication: Object.freeze({
    meta: Object.freeze({ headless: true }),
    methodId: "cached_token",
  }),
  command: "grok",
  id: EXECUTOR_IDS.grokCli,
  label: "Grok",
  ownerKind: "grok-cli-session",
  readMode: "unenforced",
  resume: true,
  serverArguments: Object.freeze(["agent", "--no-leader", "stdio"]),
  signInStep: "run 'grok login' in a terminal on the Node's machine",
  steer: Object.freeze({ method: "_x.ai/interject" }),
});
