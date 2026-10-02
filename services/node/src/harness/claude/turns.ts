import type { HookCallback, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  ConversationActivityTracker,
  type ConversationSettlement,
} from "../conversation/index.js";

import type { ClaudeItemStream } from "./items.js";
import { activityKind, rejectedUntil, turnOutcome } from "./messages.js";
import {
  editPathChain,
  guardToolUse,
  type Realpath,
  type ToolDecision,
} from "./policy.js";
import { PromptQueue } from "./prompt-queue.js";

export type ClaudeGuardInput = {
  readonly access: "read" | "write";
  readonly realpath: Realpath;
  /**
   * Whether an edit through these paths, outermost first, could land outside
   * the worktree through a link.
   */
  readonly unsafeLink: (paths: readonly string[]) => Effect.Effect<boolean>;
  readonly worktree: string;
};

/** A guard that cannot decide refuses the call. */
const deniedOnFailure: ToolDecision = {
  allowed: false,
  reason: "Maia could not check this call, so it is refused.",
};

/** An allowed call continues, with Maia's rewritten input when it has one. */
const allowedHookOutput = (
  decision: Extract<ToolDecision, { readonly allowed: true }>,
) =>
  decision.updatedInput === undefined
    ? { continue: true }
    : {
        hookSpecificOutput: {
          hookEventName: "PreToolUse" as const,
          permissionDecision: "allow" as const,
          updatedInput: { ...decision.updatedInput },
        },
      };

type ActiveTurn = {
  readonly deferred: Deferred.Deferred<
    ConversationSettlement,
    NodeRuntimeError
  >;
  interrupted: boolean;
  limited: boolean;
  readonly requestId: string;
};

const turnFailure = (reason: "error" | "interrupted" | "limited") => {
  if (reason === "limited")
    return makeNodeRuntimeError(
      "saturated",
      "The Claude account reached its usage limit.",
      true,
    );
  return makeNodeRuntimeError(
    "transport_failed",
    reason === "interrupted"
      ? "The Claude turn was interrupted."
      : "The Claude turn ended with an error.",
  );
};

/**
 * Turn state for one Claude conversation: one user prompt at a time, each
 * settled by Claude's result message, plus the activity `session observe`
 * reports. Content leaves this object as the settled answer and, when the
 * Node streams the Session, through its item stream; nowhere else.
 */
export class ClaudeTurns {
  readonly activity = new ConversationActivityTracker();
  readonly failure = Deferred.makeUnsafe<never, NodeRuntimeError>();
  /** Latest rejected subscription window reported by Claude, if any. */
  limitedUntil: string | undefined;
  readonly prompts = new PromptQueue();
  #active: ActiveTurn | undefined;

  constructor(private readonly items?: ClaudeItemStream) {}

  /** Ends the conversation and fails a turn that was still waiting. */
  end(error: NodeRuntimeError): void {
    this.prompts.close();
    const active = this.#active;
    this.#active = undefined;
    if (active !== undefined)
      Deferred.doneUnsafe(active.deferred, Effect.fail(error));
    Deferred.doneUnsafe(this.failure, Effect.fail(error));
  }

  /** The PreToolUse hook that keeps every call inside the worktree. */
  guard(input: ClaudeGuardInput): HookCallback {
    return (event) => {
      if (event.hook_event_name !== "PreToolUse")
        return Promise.resolve({ continue: true });
      return Effect.runPromise(
        input
          .unsafeLink(
            editPathChain(input.worktree, event.tool_name, event.tool_input),
          )
          .pipe(
            Effect.map((unsafeLink) =>
              guardToolUse({
                ...input,
                tool: event.tool_name,
                toolInput: event.tool_input,
                unsafeLink,
              }),
            ),
            Effect.catchCause(() => Effect.succeed(deniedOnFailure)),
            Effect.map((decision) =>
              this.hookOutput(event.tool_name, event.tool_use_id, decision),
            ),
          ),
      );
    };
  }

  private hookOutput(tool: string, toolUseId: string, decision: ToolDecision) {
    if (decision.allowed) return allowedHookOutput(decision);
    this.activity.declined(`denied:${tool}`);
    this.items?.declined(toolUseId);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const,
        permissionDecision: "deny" as const,
        permissionDecisionReason: decision.reason,
      },
    };
  }

  /** Claude did not acknowledge the interrupt; the item stream stops expecting one. */
  interruptFailed(requestId: string): void {
    if (this.#active?.requestId === requestId) this.items?.interruptFailed();
  }

  markInterrupted(requestId: string): boolean {
    if (this.#active?.requestId !== requestId) return false;
    this.#active.interrupted = true;
    this.items?.interrupted();
    return true;
  }

  /** Streams the message's items before a result settles, and so ends, the turn. */
  observe(message: SDKMessage): void {
    this.activity.record(activityKind(message));
    this.items?.observe(message);
    if (message.type === "rate_limit_event") {
      const limitedUntil = rejectedUntil(message);
      if (limitedUntil === undefined) return;
      this.limitedUntil = limitedUntil;
      if (this.#active !== undefined) this.#active.limited = true;
      return;
    }
    if (message.type === "result") this.settle(message);
  }

  /** Queues one prompt; undefined when a turn is already running. */
  start(
    requestId: string,
    text: string,
  ): Deferred.Deferred<ConversationSettlement, NodeRuntimeError> | undefined {
    if (this.#active !== undefined) return;
    const deferred = Deferred.makeUnsafe<
      ConversationSettlement,
      NodeRuntimeError
    >();
    this.#active = { deferred, interrupted: false, limited: false, requestId };
    this.items?.prompted(text);
    this.prompts.push(text);
    return deferred;
  }

  private settle(message: Extract<SDKMessage, { type: "result" }>): void {
    const active = this.#active;
    if (active === undefined) return;
    this.#active = undefined;
    const outcome = turnOutcome(message, active);
    Deferred.doneUnsafe(
      active.deferred,
      outcome.kind === "completed"
        ? Effect.succeed({ responseText: outcome.text })
        : Effect.fail(turnFailure(outcome.reason)),
    );
  }
}
