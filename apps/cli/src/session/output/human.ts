import type {
  AgentPermissionConfirmResult,
  AgentPermissionPreviewResult,
  SessionArchiveResult,
  SessionCreateResult,
  SessionDiffResult,
  SessionEventsListResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionListResult,
  SessionMessageSendResult,
  SessionObserveResult,
  SessionShowResult,
  SessionStartResult,
} from "@maiaos/sdk";

import {
  cell,
  type CliIo,
  fields,
  formatRows,
  labelCells,
  tab,
  withPrunedHistory,
  writeNodeResult,
} from "../../command-line/index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import type { ChildStop } from "../spawn/index.js";

import { formatSessionDiff } from "./diff.js";
import { formatFailure, formatSessionEvents } from "./failure.js";
import { formatHeldTasks } from "./held.js";
import { formatSessionObservation } from "./observe.js";
import {
  activityLabel,
  type CliSessionTasksResult,
  formatSessionList,
  formatSessionTasks,
} from "./tasks.js";

type CliSessionInboxCheckDelivery = {
  readonly attemptCount: number;
  readonly deliveryId: string;
  readonly firstCheckedAt?: string;
  readonly lastCheckedAt?: string;
  readonly mailboxId: string;
  readonly message: SessionInboxCheckResult["deliveries"][number]["message"];
  readonly sequence: string;
};

export type CliSessionResult =
  | {
      readonly command: "session.agent-permission.confirm";
      readonly result: AgentPermissionConfirmResult;
    }
  | {
      readonly command: "session.agent-permission.preview";
      readonly result: AgentPermissionPreviewResult;
    }
  | {
      readonly command: "session.archive";
      readonly result: {
        readonly archive?: SessionArchiveResult["archive"];
        readonly delivery: SessionArchiveResult["delivery"];
        readonly receipt: SessionArchiveResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: SessionArchiveResult["session"]["state"];
      };
    }
  | {
      readonly command: "session.create";
      readonly result: {
        readonly containment?: SessionCreateResult["session"]["containment"];
        readonly delivery: SessionCreateResult["delivery"];
        readonly executor?: SessionCreateResult["session"]["executor"];
        readonly permission?: SessionCreateResult["session"]["permission"];
        readonly receipt: SessionCreateResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: SessionCreateResult["session"]["state"];
        readonly title?: string;
        readonly workspaceId: string;
        readonly workspaceRevision: string;
        readonly worktree?: SessionCreateResult["session"]["worktree"];
      };
    }
  | {
      readonly command: "session.create.tasks";
      readonly result: CliSessionTasksResult;
    }
  | { readonly command: "session.diff"; readonly result: SessionDiffResult }
  | {
      readonly command: "session.events.list";
      readonly result: SessionEventsListResult;
    }
  | {
      readonly command: "session.inbox.ack";
      readonly result: {
        readonly delivery: SessionInboxAckResult["delivery"];
        readonly deliveryRecord: {
          readonly acknowledgedAt: string;
          readonly acknowledgingSessionId: string;
          readonly deliveryId: string;
          readonly mailboxId: string;
          readonly messageId: string;
          readonly sequence: string;
        };
        readonly mailboxId: string;
        readonly mailboxRevision: string;
        readonly receipt: SessionInboxAckResult["receipt"];
      };
    }
  | {
      readonly command: "session.inbox.check";
      readonly result: {
        readonly count: number;
        readonly deliveries: readonly CliSessionInboxCheckDelivery[];
        readonly mailboxId: string;
        readonly mailboxRevision: string;
      };
    }
  | { readonly command: "session.list"; readonly result: SessionListResult }
  | {
      readonly command: "session.message.send";
      readonly result: {
        readonly delivery: SessionMessageSendResult["delivery"];
        readonly deliveryId: string;
        readonly mailboxId: string;
        readonly message: Omit<
          SessionMessageSendResult["message"],
          "body" | "schemaVersion" | "subject"
        >;
        readonly receipt: SessionMessageSendResult["receipt"];
        readonly sequence: string;
      };
    }
  | {
      readonly command: "session.observe";
      readonly result: SessionObserveResult;
    }
  | {
      readonly command: "session.reconcile";
      readonly result: {
        /** Each orphaned child on another Node: reconciled with its Node's state, or still orphaned. */
        readonly children: readonly ChildStop[];
        readonly sessionId: string;
      };
    }
  | {
      readonly command: "session.resume" | "session.start" | "session.stop";
      readonly result: {
        /** What `session stop --children` did to each child, or why it could not. */
        readonly children?: readonly ChildStop[];
        readonly delivery: SessionStartResult["delivery"];
        readonly receipt: SessionStartResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: SessionStartResult["session"]["state"];
      };
    }
  | { readonly command: "session.show"; readonly result: SessionShowResult };

const formatSessionInbox = (
  deliveries: Extract<
    CliSessionResult,
    { readonly command: "session.inbox.check" }
  >["result"]["deliveries"],
): string =>
  formatRows(
    deliveries,
    (delivery) =>
      `${delivery.deliveryId}\t${delivery.sequence}\t${cell(delivery.message.senderSessionId)}\t${cell(delivery.message.subject)}\t${cell(delivery.message.body)}`,
  );

/**
 * What a sandboxed executor Session may change: a Session created without
 * `--base` has no worktree and reads without writing, so its turns complete
 * without an edit. A host-authority or agent Session shows none.
 */
const accessLabel = (session: {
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

/** The new Session, its account, and the worktree branch of a coding Session. */
const formatSessionCreation = (
  result: Extract<
    CliSessionResult,
    { readonly command: "session.create" }
  >["result"],
): string =>
  `${fields([
    ["session", result.sessionId],
    ["account", result.executor?.connectionId],
    ["containment", result.containment],
    ["access", accessLabel(result)],
    ["permission", result.permission],
    [
      "workspace",
      result.worktree === undefined ? undefined : result.workspaceId,
    ],
    ["branch", result.worktree?.branch],
  ])}next: maia session start ${result.sessionId} --expected-revision ${result.revision}\n`;

const formatArchive = ({
  archive,
  revision,
  sessionId,
  state,
}: Extract<
  CliSessionResult,
  { readonly command: "session.archive" }
>["result"]): string => {
  const kept =
    archive === undefined
      ? ["no worktree to keep"]
      : [archive.branch, archive.snapshot, `prune after ${archive.pruneAfter}`];
  return `${tab([sessionId, state, revision, ...kept])}\n`;
};

const formatCodingSession = (
  result: Extract<
    CliSessionResult,
    {
      readonly command:
        | "session.archive"
        | "session.create"
        | "session.create.tasks"
        | "session.diff";
    }
  >,
): string => {
  if (result.command === "session.create")
    return formatSessionCreation(result.result);
  if (result.command === "session.create.tasks")
    return formatSessionTasks(result.result);
  if (result.command === "session.diff")
    return formatSessionDiff(result.result);
  return formatArchive(result.result);
};

const formatAgentPermission = (
  result: Extract<
    CliSessionResult,
    {
      readonly command:
        "session.agent-permission.confirm" | "session.agent-permission.preview";
    }
  >,
): string =>
  result.command === "session.agent-permission.preview"
    ? `${result.result.sessionId}\t${result.result.expiresAt}\n`
    : `${result.result.receipt.receiptId}\t${result.result.delivery}\n`;

/** The prompt a Session waits on: what it asks, and how `session answer` replies. */
const formatPrompt = (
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
const formatRemoteChild = ({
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
const runFields = ({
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

const usageLimitFields = (
  limit: SessionShowResult["session"]["usageLimit"],
): [string, string | undefined][] =>
  limit === undefined
    ? []
    : [
        ["usage-limit", "Usage limit reached"],
        ["usage-limit-reset", limit.resetAt],
        ["usage-limit-snoozed", limit.snoozed ? "yes" : undefined],
      ];

const sessionLabels = (session: SessionShowResult["session"]) =>
  session.labels === undefined ? undefined : labelCells(session.labels);

const tok = (n: number) => {
  if (n >= 1e6) return `${String(Math.round(n / 1e5) / 10)}m`;
  return n >= 1e3 ? `${String(Math.round(n / 100) / 10)}k` : String(n);
};
const ctxTag = (k: string) =>
  k === "other" ? "unattributed" : k.replace("_", " ");
const formatContext = (b: SessionShowResult["contextBreakdown"]) => {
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

export const formatSessionShow = ({
  contextBreakdown,
  remoteChildren = [],
  session,
}: Pick<
  SessionShowResult,
  "contextBreakdown" | "remoteChildren" | "session"
>): string =>
  `${fields([
    ["session", session.id],
    ["state", session.state],
    ["status", session.status],
    [
      "activity",
      session.activity === undefined ? undefined : activityLabel(session),
    ],
    ["latest-turn", session.latestTurnState],
    ["revision", session.revision],
    ["project", session.projectId],
    ["workspace", session.workspaceId],
    ...runFields(session),
    ["context", formatContext(contextBreakdown)],
    ["containment", session.containment],
    ["access", accessLabel(session)],
    ["permission", session.permission],
    ["labels", sessionLabels(session)],
    ["updated", session.updatedAt],
    ["held-tasks", session.heldTaskCount?.toString()],
    ...usageLimitFields(session.usageLimit),
  ])}${formatHeldTasks([session])}${formatPrompt(session.prompt)}${formatFailure(session.failure)}${formatFailure(session.recovery, "recovering")}${remoteChildren.map(formatRemoteChild).join("")}`;

/** One child that `session stop --children` reached: its Node and state, or the reason it has not stopped. */
const formatChildStop = ({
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

/** A started, stopped or resumed Session; one still starting names how to wait for it. */
const formatLifecycle = ({
  children = [],
  revision,
  sessionId,
  state,
}: Extract<
  CliSessionResult,
  { readonly command: "session.resume" | "session.start" | "session.stop" }
>["result"]): string =>
  `${fields([
    ["session", sessionId],
    ["state", state],
    ["revision", revision],
  ])}${children.map(formatChildStop).join("")}${state === "starting" ? `next: maia session wait ${sessionId} --until running returns once it runs\n` : ""}`;

type SessionResultOf<TCommand extends CliSessionResult["command"]> = Extract<
  CliSessionResult,
  { readonly command: TCommand }
>["result"];

const formatSessions = (result: SessionResultOf<"session.list">): string =>
  result.items.length === 0 ? "No Sessions.\n" : formatSessionList(result);

const formatInboxAck = ({
  delivery,
  deliveryRecord,
  mailboxRevision,
}: SessionResultOf<"session.inbox.ack">): string =>
  `${tab([deliveryRecord.deliveryId, delivery, mailboxRevision])}\n`;

const formatMessageSend = ({
  delivery,
  deliveryId,
  sequence,
}: SessionResultOf<"session.message.send">): string =>
  `${tab([deliveryId, delivery, sequence])}\n`;

const formatEventsPage = ({
  items,
  oldestRetainedCursor,
}: SessionResultOf<"session.events.list">): string =>
  withPrunedHistory(
    formatSessionEvents(items),
    oldestRetainedCursor !== undefined,
  );

/** A parent Session: its record and children on other Nodes, or their reconciliation. */
const formatParent = (
  result: Extract<
    CliSessionResult,
    { readonly command: "session.reconcile" | "session.show" }
  >,
): string =>
  result.command === "session.show"
    ? formatSessionShow(result.result)
    : formatReconcile(result.result);

/** An inbox read or its acknowledgement. */
const formatInbox = (
  result: Extract<
    CliSessionResult,
    { readonly command: "session.inbox.ack" | "session.inbox.check" }
  >,
): string =>
  result.command === "session.inbox.ack"
    ? formatInboxAck(result.result)
    : formatSessionInbox(result.result.deliveries);

/** A reconciliation: each Session it stopped, reconciled or could not, or that it found none. */
const formatReconcile = ({
  children,
  sessionId,
}: SessionResultOf<"session.reconcile">): string =>
  children.length === 0
    ? `Nothing to reconcile below ${sessionId}.\n`
    : children.map(formatChildStop).join("");

/** Each Session result as a person reads it, with the next command where one follows. */
export const formatSessionResult = (result: CliSessionResult): string => {
  switch (result.command) {
    case "session.agent-permission.confirm":
    case "session.agent-permission.preview":
      return formatAgentPermission(result);
    case "session.archive":
    case "session.create":
    case "session.create.tasks":
    case "session.diff":
      return formatCodingSession(result);
    case "session.events.list":
      return formatEventsPage(result.result);
    case "session.inbox.ack":
    case "session.inbox.check":
      return formatInbox(result);
    case "session.list":
      return formatSessions(result.result);
    case "session.message.send":
      return formatMessageSend(result.result);
    case "session.observe":
      return formatSessionObservation(result.result);
    case "session.reconcile":
    case "session.show":
      return formatParent(result);
    case "session.resume":
    case "session.start":
    case "session.stop":
      return formatLifecycle(result.result);
  }
};

/** Writes one Session leaf's result: JSON, or the text above. */
export const writeSessionResult = <TValue>(
  result: CliNodeResult<TValue>,
  context: { readonly io: CliIo; readonly json: boolean },
  map: (value: TValue) => CliSessionResult,
): number =>
  writeNodeResult(result, context, {
    toResult: map,
    toText: formatSessionResult,
  });
