import type { AgentRecord } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/**
 * The vendor harness an Agent's Sessions start on. Maia's own runtimes
 * (`maia-agent`, `pi`) cannot start a Session yet, so a Session create and a
 * routine create refuse them alike.
 */
export const sessionHarness = (
  agent: AgentRecord,
): "claude-code" | "codex-cli" => {
  const { harness } = agent.spec;
  if (harness === "claude-code" || harness === "codex-cli") return harness;
  throw makeNodeRuntimeError(
    "configuration_invalid",
    `A ${harness} Agent cannot start a Session yet: use a claude-code or codex-cli Agent.`,
  );
};
