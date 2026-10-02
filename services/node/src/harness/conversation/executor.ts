import type {
  ConversationActivation,
  ConversationRuntimeService,
} from "./scheduler.js";

export type ExecutorKind = "claude-code" | "codex-cli";

/** The account that creation bound to a vendor executor Session. */
export type ExecutorSelection = {
  readonly connectionId: string;
  readonly kind: ExecutorKind;
  /** The model a Session on a gateway Connection fixed at creation. */
  readonly model?: string;
};

export type ExecutorSessionActivationInput = ConversationActivation & {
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
