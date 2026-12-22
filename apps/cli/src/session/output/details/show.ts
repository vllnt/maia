import type { SessionInboxCheckResult, SessionShowResult } from "@maiaos/sdk";

import { cell, labelCells, tab } from "../../../command-line/emit/index.js";
import type { ChildStop } from "../../spawn/index.js";

export type CliSessionInboxCheckDelivery = {
  readonly attemptCount: number;
  readonly deliveryId: string;
  readonly firstCheckedAt?: string;
  readonly lastCheckedAt?: string;
  readonly mailboxId: string;
  readonly message: SessionInboxCheckResult["deliveries"][number]["message"];
  readonly sequence: string;
};

/**
 * What a sandboxed executor Session may change: a Session created without
 * `--base` has no worktree and reads without writing, so its turns complete
 * without an edit. A host-authority or agent Session shows none.
 */
export const accessLabel = (session: {
  readonly containment?: "none";
  readonly executor?: unknown;
  readonly worktree?: unknown;
}): string | undefined => {
  if (session.executor === undefined || session.containment !== undefined)
    return undefined;
  return session.worktree === undefined
    ? "read-only (no worktree: create with --base to write)"
    : "write (own worktree)";
};

/** The prompt a Session waits on: what it asks, and how `session answer` replies. */
export const formatPrompt = (
  prompt: SessionShowResult["session"]["prompt"],
): string =>
  prompt === undefined
    ? ""
    : `prompt: ${prompt.approvalId}\t${prompt.kind}\texpires=${prompt.expiresAt}\n${(
        prompt.summary ?? ""
      )
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n")}\n${(prompt.options ?? [])
        .map((option) => `  ${option.optionId}\t${option.label}\n`)
        .join("")}`;

/** One Session's identity, state and failure; `session show` and `session wait` print it. */
/** One child on another Node, as the parent's Node records it: linked with the state its Node last reported, or orphaned since an instant (D-SPAWN), and marked when that Node cannot read the child's Node to wake its parent. */
export const formatRemoteChild = ({
  node,
  observedState,
  orphanedAt,
  sessionId,
  state,
  unreachable,
}: NonNullable<SessionShowResult["remoteChildren"]>[number]): string =>
  `${tab([
    "child",
    node,
    sessionId,
    state === "orphaned"
      ? `orphaned since ${orphanedAt ?? "-"}`
      : (observedState ?? state),
    ...(unreachable === true
      ? [`no parent wake: this Node cannot read Node ${node}`]
      : []),
  ])}\n`;

/** What a Session runs on: its harness, the model and effort it names, and the tool groups and MCP servers it started with. */
export const runFields = ({
  executor,
  mcpServers,
  tools,
}: SessionShowResult["session"]): [string, string | undefined][] => [
  ["harness", executor?.kind],
  ["model", executor?.model],
  ["effort", executor?.effort],
  ["tools", tools === undefined ? undefined : tools.join(",") || "core only"],
  [
    "mcp",
    mcpServers === undefined ? undefined : mcpServers.join(",") || "none",
  ],
];

export const usageLimitFields = (
  limit: SessionShowResult["session"]["usageLimit"],
): [string, string | undefined][] =>
  limit === undefined
    ? []
    : [
        ["usage-limit", "Usage limit reached"],
        ["usage-limit-reset", limit.resetAt],
        ["usage-limit-snoozed", limit.snoozed ? "yes" : undefined],
      ];

export const sessionLabels = (session: SessionShowResult["session"]) =>
  session.labels === undefined ? undefined : labelCells(session.labels);

const tok = (n: number) => {
  if (n >= 1e6) return `${String(Math.round(n / 1e5) / 10)}m`;
  return n >= 1e3 ? `${String(Math.round(n / 100) / 10)}k` : String(n);
};
const ctxTag = (k: string) =>
  k === "other" ? "unattributed" : k.replace("_", " ");
export const formatContext = (b: SessionShowResult["contextBreakdown"]) => {
  if (!b) return;
  const [t, w] = [b.totalTokens, b.windowTokens];
  const est = b.basis === "estimated" ? `~${tok(t)} est.` : tok(t);
  const pct = w ? ` (${String(Math.round((t / w) * 100))}%)` : "";
  const head = w ? `${tok(t)} / ${tok(w)}${pct}` : est;
  const parts = b.segments
    .filter((s) => s.tokens > 0)
    .map(
      (s) =>
        `${ctxTag(s.kind)} ${w ? `${String(Math.round(s.percent))}%` : tok(s.tokens)}`,
    );
  if (b.compacted) parts.push("compacted");
  if (b.overestimated) parts.push("normalized");
  return parts.length > 0 ? `${head} (${parts.join(", ")})` : head;
};

/** One child that `session stop --children` reached: its Node and state, or the reason it has not stopped. */
export const formatChildStop = ({
  error,
  node,
  orphanedAt,
  sessionId,
  state,
}: ChildStop): string =>
  `${tab([
    "child",
    node,
    sessionId ?? "-",
    error === undefined
      ? (state ?? "-")
      : `${orphanedAt === undefined ? "not stopped" : `orphaned since ${orphanedAt}`}: ${cell(error.message)}`,
  ])}\n`;
