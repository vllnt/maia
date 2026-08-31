export const CODEX_APP_SERVER_0_147_SCHEMA_DIGEST =
  "f3dec1e031d99a420b137b903f02196d4325eece57620c925bb7130b25f168d2";

export const CODEX_APP_SERVER_0_147_ORACLE = {
  agentMessageOptional: ["memoryCitation", "phase"],
  agentMessageRequired: ["id", "text", "type"],
  notificationEnvelopeExtra: ["emittedAtMs"],
  peeledCommit: "be6e8eac029b183056b7e4402879f15d2c85f61b",
  schemaDigest: CODEX_APP_SERVER_0_147_SCHEMA_DIGEST,
  tag: "rust-v0.147.0",
  tokenOptional: ["cacheWriteInputTokens"],
  turnOptional: [
    "completedAt",
    "durationMs",
    "error",
    "itemsView",
    "startedAt",
  ],
  turnRequired: ["id", "items", "status"],
  version: "0.147.0",
} as const;

export const officialMinimalTurn = (
  status: "completed" | "failed" | "inProgress" | "interrupted",
) => ({
  id: "0198-turn",
  items: [] as const,
  status,
});

export const officialMinimalAgentMessage = {
  id: "item_01",
  text: "Repository inspected.",
  type: "agentMessage",
} as const;
