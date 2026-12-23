import type {
  SessionCreateParameters,
  SessionListParameters,
  SupervisedResumeClaim,
} from "@maiaos/sdk";

export type WaitSessionInput = {
  readonly activities?: readonly string[];
  readonly sessionId: string;
  readonly states?: readonly string[];
  readonly timeoutMilliseconds: number;
};

export type CreateSessionInput = {
  /** An Agent definition: it fixes the harness, Connection, model, effort and instruction. */
  readonly agentId?: SessionCreateParameters["agentId"];
  /** A coding Session: its own worktree from this branch, tag or commit. */
  readonly baseRef?: string;
  /** The new branch of that worktree, `maia/<name>`; the Node names it after the Workspace otherwise. */
  readonly branch?: string;
  readonly commandId?: string;
  readonly connectionId?: string;
  /** Where the Session starts, relative to the Workspace root (or its worktree) or absolute inside the root. */
  readonly cwd?: string;
  readonly definitionRef?: SessionCreateParameters["definitionRef"];
  /** The reasoning effort the vendor executor runs at; the vendor default otherwise. */
  readonly effort?: SessionCreateParameters["effort"];
  /**
   * Alone, the Node picks the account with the most usage left for this
   * kind; with a gateway connection, the executor the gateway serves.
   */
  readonly executor?: SessionCreateParameters["executor"];
  /** The Session's first goal and its definition of done, set with the Session. */
  readonly goal?: SessionCreateParameters["goal"];
  /** Opts the Session out of the Maia sandbox (D-198): it runs as the Node's user in an existing `cwd`. */
  readonly hostAuthority?: SessionCreateParameters["hostAuthority"];
  /** Up to 8 owner/lane/goal labels, shown in every Session list. */
  readonly labels?: SessionCreateParameters["labels"];
  /** Registered MCP servers a Claude Code or Codex Session launches with; the Agent's otherwise. */
  readonly mcpServers?: SessionCreateParameters["mcpServers"];
  /** The Session's model: one the gateway serves, or one the executor's CLI accepts. */
  readonly model?: string;
  /** The vendor permission mode or approval policy of a host-authority Session. */
  readonly permission?: SessionCreateParameters["permission"];
  /** What the Session's own credential reaches; without it the Node picks the role (D-480). */
  readonly role?: SessionCreateParameters["role"];
  /** Otherwise the Session takes the first line of its first turn. */
  readonly title?: string;
  /** The tool groups the Session starts with, beside `core`; the Agent's otherwise. The protocol schema checks each. */
  readonly tools?: SessionCreateParameters["tools"];
  /** Each ended turn of a child queues one turn on this Session naming the child, the turn and its state (SELF-3). */
  readonly wakeOnChildSettle?: SessionCreateParameters["wakeOnChildSettle"];
  readonly workspaceId: string;
};

/** `session.list` parameters; the protocol schema checks each state. */
export type ListSessionsInput = Omit<SessionListParameters, "states"> & {
  readonly states?: readonly string[];
};

export type StartSessionInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** A resume carries the parent claim of a stopped or failed child (D-336), as the SDK's supervised path alone makes it. */
export type ResumeSessionInput = StartSessionInput & {
  readonly parent?: SupervisedResumeClaim;
};

export type SendAttachedSessionMessageInput = {
  readonly body: string;
  readonly commandId?: string;
  readonly recipientSessionId: string;
  readonly subject: string;
};

export type AcknowledgeAttachedSessionDeliveryInput = {
  readonly commandId?: string;
  readonly deliveryId: string;
  readonly expectedMailboxRevision: string;
};
