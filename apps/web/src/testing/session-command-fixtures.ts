import {
  failedWith,
  fakePage,
  type Sent,
  sessionRecord,
  succeeded,
} from "./fake-page";

const AT = "2026-12-03T08:00:00.000Z";

/** When every preview of these fixtures stops holding: far ahead of the wall clock, so a test that moves no clock confirms in time. */
export const VALID_UNTIL = "2999-01-01T00:00:30.000Z";

export const SESSION = "session_one";

/** The revision `session.show` answers, which a preview names. */
export const SESSION_REVISION = "9";

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;

/** The operation one request called. */
export const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));

/** The parameters one request carried. */
export const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

/** The requests a page sent for `method`, by their parameters. */
export const sentOf = (page: { readonly sent: Sent[] }, method: string) =>
  page.sent.filter((sent) => methodOf(sent) === method).map(parametersOf);

/** Claude Code's commands at the harness version a Session reported, then a Project's own. */
export const CLAUDE_LIST = {
  commands: [
    { class: "mutating", name: "compact" },
    { class: "mutating", name: "goal" },
    { class: "read-only", name: "review" },
    {
      class: "refused",
      name: "login",
      operation: "connection.login.start",
      reason: "login",
    },
    { class: "refused", name: "mcp", reason: "mcp-servers" },
    { class: "refused", name: "permissions", reason: "permissions" },
    { class: "refused", name: "add-dir", reason: "working-directory" },
    { class: "custom", description: "Deploy the docs", name: "deploy-docs" },
  ],
  executor: "claude-code",
  harnessVersion: "2.1.302",
  method: "session.command.list",
  sessionId: SESSION,
  transport: "agent-sdk",
};

/** The receipt of the turn a confirmed command queued. */
const receiptOf = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "9",
  method: "turn.send",
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "turn_command", type: "turn" },
  updatedAt: AT,
});

/** How the fake Node answers: the class each preview seals, and the failures it gives. */
export type CommandNode = {
  /** The class each command's preview names; the list's when absent. */
  readonly classes?: Readonly<Record<string, "mutating" | "read-only">>;
  /** The Node refuses `session.command.confirm` with this code and message. */
  readonly confirmFails?: { readonly code: string; readonly message: string };
  /** `session.command.list` answers with this failure. */
  readonly listFails?: boolean;
  /** The Node refuses `session.command.preview` with this code and message. */
  readonly previewFails?: { readonly code: string; readonly message: string };
};

const classOf = (node: CommandNode, command: string) =>
  node.classes?.[command] ??
  (CLAUDE_LIST.commands.find(({ name }) => name === command)?.class ===
  "read-only"
    ? "read-only"
    : "mutating");

const preview = (sent: Sent, node: CommandNode) => {
  const parameters = parametersOf(sent);
  return succeeded(sent, {
    ...parameters,
    class: classOf(node, String(parameters.command)),
    inputDigest: "a".repeat(64),
    method: "session.command.preview",
    proof: "b".repeat(43),
    validUntil: VALID_UNTIL,
  });
};

const confirmed = (sent: Sent, node: CommandNode) => {
  const parameters = parametersOf(sent);
  const command = String(parameters.command);
  const text =
    parameters.arguments === undefined
      ? `/${command}`
      : `/${command} ${String(parameters.arguments)}`;
  return succeeded(sent, {
    class: classOf(node, command),
    delivery: "new",
    method: "session.command.confirm",
    receipt: receiptOf(String(parameters.commandId)),
    turn: {
      createdAt: AT,
      id: "turn_command",
      input: { text, type: "text" },
      revision: "1",
      schemaVersion: 1,
      sessionId: SESSION,
      sessionRevision: SESSION_REVISION,
      state: "queued",
      updatedAt: AT,
    },
  });
};

const answerOf = (sent: Sent, node: CommandNode): Response => {
  const method = methodOf(sent);
  if (method === "session.show")
    return succeeded(sent, {
      method,
      session: sessionRecord(SESSION, { revision: SESSION_REVISION }),
    });
  if (method === "session.command.list")
    return node.listFails === true
      ? failedWith(sent, { code: "storage_unavailable", message: "No." }, 503)
      : succeeded(sent, CLAUDE_LIST);
  if (method === "session.command.preview")
    return node.previewFails === undefined
      ? preview(sent, node)
      : failedWith(sent, node.previewFails);
  if (method === "session.command.confirm")
    return node.confirmFails === undefined
      ? confirmed(sent, node)
      : failedWith(sent, node.confirmFails);
  return failedWith(sent, { code: "unknown_method", message: method }, 404);
};

/** A page over a Node whose Session runs Claude Code, answering as `node` says. */
export const commandNodePage = (node: CommandNode = {}) =>
  fakePage((sent) => answerOf(sent, node));
