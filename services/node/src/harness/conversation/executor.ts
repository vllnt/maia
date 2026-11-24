import type { Session, SessionRole } from "@maiaos/protocol";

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
 * Maia's worker MCP server and Skill go to a coding Session and to an
 * orchestrator, whatever its access; the sandbox still follows `access`. A
 * host-authority Session gets none: it holds no Session credential for them.
 */
export const injectsWorkerTools = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "access" | "hostAuthority" | "role"
  >,
): boolean =>
  activation.hostAuthority === undefined &&
  (activation.access === "write" || activation.role === "orchestrator");

export type ExecutorRuntimeService =
  ConversationRuntimeService<ExecutorSessionActivationInput>;

export type ExecutorRegistration = Registration<ExecutorRuntimeService>;
export type ExecutorRegistry = Registry<ExecutorRuntimeService>;
