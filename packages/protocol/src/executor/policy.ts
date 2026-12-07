/**
 * The executor ids. This file and the Node's executor registry spell them;
 * every other module imports one of these names, so the harness-literal lint
 * (docs/contributing/effect.mdx#harness-literals) stays at zero. The ids sit in a scope of
 * their own because approval, connection, session and a dozen more scopes
 * name them, and none of them may import another's private file.
 */
export const EXECUTOR_IDS = {
  antigravity: "antigravity",
  claudeCode: "claude-code",
  codex: "codex-cli",
  grokCli: "grok-cli",
  maiaAgent: "maia-agent",
  pi: "pi",
} as const;

/** The vendor CLIs Maia launches as executors. */
export const VENDOR_EXECUTOR_IDS = [
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
] as const;

export type VendorExecutorId = (typeof VENDOR_EXECUTOR_IDS)[number];

const vendorExecutorIds: readonly string[] = VENDOR_EXECUTOR_IDS;

/** Whether an executor is a vendor CLI, whose own launch configuration carries registered MCP servers. */
export const isVendorExecutorId = (id: string): id is VendorExecutorId =>
  vendorExecutorIds.includes(id);

/** The executors whose workers raise requests for a person: the vendor CLIs, the Pi RPC executors' questions and the ACP agents' permission requests. */
export const APPROVAL_EXECUTOR_IDS = [
  ...VENDOR_EXECUTOR_IDS,
  EXECUTOR_IDS.antigravity,
  EXECUTOR_IDS.grokCli,
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
] as const;

/**
 * What an executor can declare: the Node's registry holds one boolean per name
 * (services/node/src/harness/registry), and a refused request names the one
 * the executor lacks.
 */
export const EXECUTOR_CAPABILITIES = [
  "approvals",
  "attachments",
  "contextHandoff",
  "fork",
  "interrupt",
  "planMode",
  "policyEnforcement",
  "queue",
  "resume",
  "steer",
  "streaming",
  "toolsAndMcp",
  "turnStart",
] as const;

export type ExecutorCapability = (typeof EXECUTOR_CAPABILITIES)[number];
