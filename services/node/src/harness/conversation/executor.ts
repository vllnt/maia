import type { McpServerSpec, Session, SessionRole } from "@maiaos/protocol";

import type { LaunchDirectory } from "../../runtime/start-directory/index.js";
import type {
  ExecutorRegistration as Registration,
  ExecutorRegistry as Registry,
} from "../registry/index.js";

import type {
  ConversationActivation,
  ConversationRuntimeService,
} from "./scheduler.js";

/** A registered executor id; the executor registry decides which ids exist. */
export type ExecutorKind = NonNullable<Session["executor"]>["kind"];

/** A reasoning effort a Session fixed at creation; the vendor receives it unchanged. */
export type ExecutorEffort = NonNullable<
  NonNullable<Session["executor"]>["effort"]
>;

/** The account that creation bound to a vendor executor Session. */
export type ExecutorSelection = {
  readonly connectionId: string;
  readonly effort?: ExecutorEffort;
  /** The instruction of the Agent revision the Session started from. */
  readonly instruction?: string;
  readonly kind: ExecutorKind;
  /** The registered MCP servers the Session selected, still active at this launch. */
  readonly mcpServers?: readonly McpServerSpec[];
  /** The model a Session on a gateway Connection fixed at creation. */
  readonly model?: string;
};

/**
 * `write` is a coding Session: the worker may write inside its own worktree
 * and nowhere else; `read` keeps Maia's reading worker profile.
 */
export type ExecutorSessionActivationInput = ConversationActivation & {
  readonly access: "read" | "write";
  readonly executor: ExecutorSelection;
  /**
   * Present for a host-authority Session (D-198): the harness runs as the
   * Node's user in `workingDirectory` with no Maia sandbox, and `permission`
   * is the vendor permission mode or approval policy the caller passed.
   */
  readonly hostAuthority?: { readonly permission?: string };
  /**
   * The labelled Project instructions the launch carries in the executor's
   * system or developer instructions, ahead of the Agent's instruction; none
   * when the Session's Project has none.
   */
  readonly projectInstructions?: string;
  /** An absent role is a worker. */
  readonly role?: SessionRole;
  /** The profile's runtime directory; the Session's temporary folder sits beside it. */
  readonly runtimeDirectory: string;
  /**
   * Where the runtime starts, already resolved inside `workingDirectory`; the
   * sandbox and the worktree stay rooted at `workingDirectory`.
   */
  readonly startDirectory?: LaunchDirectory;
};

/**
 * Maia's worker MCP server goes to every executor Session, host-authority
 * ones included, with the Session's own credential, whatever its access or
 * role (D-480): the role table bounds the tools it lists. The worker Skill
 * describes the sandbox, so it goes to sandboxed Sessions alone.
 */
export const injectsWorkerSkill = (
  activation: Pick<ExecutorSessionActivationInput, "hostAuthority">,
): boolean => activation.hostAuthority === undefined;

export type ExecutorRuntimeService =
  ConversationRuntimeService<ExecutorSessionActivationInput>;

export type ExecutorRegistration = Registration<ExecutorRuntimeService>;
export type ExecutorRegistry = Registry<ExecutorRuntimeService>;
