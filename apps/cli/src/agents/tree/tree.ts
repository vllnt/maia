import type { TreeFragment } from "../../command-tree/row/index.js";

const agents = () => import("../index.js");

const SPEC =
  "--name <text> --harness <claude-code|codex-cli|maia-agent|pi> --accountable <actor-id> --instruction <text> [--connection <connection-id>] [--model <id>] [--effort <low|medium|high|xhigh|max|ultra>] [--manager <agent-id>] [--home-session <session-id>] [--tools <groups>] [--mcp <servers>]";

/** Versioned Agent definitions of a Project; `maia agent` still runs Maia's coding agent. */
export const AGENTS_TREE: TreeFragment = {
  groups: [
    [
      "agents",
      "Agent definitions of a Project, and the harnesses a machine has.",
    ],
  ],
  leaves: [
    [
      "agents list --project <project-id> [--state <active|disabled>] [--limit <1..100>] [--after <agent-id>]",
      1,
      "agents.list",
      "List a Project's Agent definitions.",
      { run: [agents, "runAgentsList"] },
    ],
    [
      "agents detect",
      1,
      "agents.detect",
      "Detect installed Claude Code and Codex with their user Skills folders.",
      { run: [agents, "runAgentsDetect"] },
    ],
    [
      "agents show <agent-id> [--revision <revision>]",
      1,
      "agents.show",
      "Show an Agent definition at its current or a named revision.",
      { run: [agents, "runAgentsShow"] },
    ],
    [
      `agents create (--project <project-id> ${SPEC} [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)`,
      1,
      ["agents.change.preview", "agents.change.confirm"],
      "Create an Agent definition after a preview.",
      { kind: "two-phase", run: [agents, "runAgentsCreate"] },
    ],
    [
      `agents revise (<agent-id> --expected-revision <revision> ${SPEC} [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)`,
      1,
      ["agents.change.preview", "agents.change.confirm"],
      "Replace an Agent definition with a new revision after a preview.",
      { kind: "two-phase", run: [agents, "runAgentsRevise"] },
    ],
    [
      "agents disable (<agent-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["agents.change.preview", "agents.change.confirm"],
      "Disable an Agent definition for good after a preview.",
      { kind: "two-phase", run: [agents, "runAgentsDisable"] },
    ],
  ],
};
