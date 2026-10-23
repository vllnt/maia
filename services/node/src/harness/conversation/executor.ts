import type { Session } from "@maiaos/protocol";

import type {
  ConversationActivation,
  ConversationRuntimeService,
} from "./scheduler.js";

export type ExecutorKind = "claude-code" | "codex-cli";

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
};

export type ExecutorRuntimeService =
  ConversationRuntimeService<ExecutorSessionActivationInput>;

/**
 * Registry of enabled vendor executor runtimes. Adding a vendor means adding
 * one adapter that opens a SessionConversation and one entry here.
 */
export type ExecutorRuntimes = (
  kind: ExecutorKind,
) => ExecutorRuntimeService | undefined;
