import type { UUID } from "node:crypto";

import type {
  CanUseTool,
  HookCallback,
  PermissionResult,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { MAX_APPROVAL_QUESTIONS } from "@maiaos/protocol";
import { Deferred, Effect, Predicate, Schema } from "effect";

import {
  makeNodeRuntimeError,
  makeProviderUsageLimitError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ToolRuleSubject } from "../../../tool-rules/index.js";
import {
  type BackgroundJobSink,
  ConversationActivityTracker,
  type ConversationAttachment,
  type ConversationSettlement,
  type ConversationWakeSink,
  firstQuestionFields,
  questionHeaderOf,
  questionOptionsOf,
  type TurnSignalSink,
  type WorkerApprovalAsk,
  type WorkerApprovalOutcome,
} from "../../conversation/index.js";
import type { ResolverPlatform } from "../../worker-folders/index.js";
import {
  claudeBackgroundEnd,
  claudeBackgroundStarts,
} from "../background/index.js";
import {
  activityKind,
  claudeSignal,
  isPromptReplay,
  rejectedUntil,
  startedTool,
  turnOutcome,
  usageLimitSignal,
} from "../messages/index.js";
import { claudeTurnMessageId, PromptQueue } from "../messages/index.js";
import {
  type DenialReach,
  editTarget,
  guardToolUse,
  isEditTool,
  placeCall,
  type ToolDecision,
} from "../policy/index.js";

import {
  type ClaudeItemStream,
  type ClaudeModelCall,
  claudeModelCall,
  claudeTurnUsage,
} from "./items.js";

/** Claude's built-in question tool; Maia answers it with a person's reply. */
export const ASK_USER_QUESTION_TOOL = "AskUserQuestion";

/**
 * How a coding worker's hook reaches a person: the Session it runs for and
 * the Node's hold, which the hook's abort signal interrupts.
 */
export type ClaudeApprovals = {
  readonly ask: (
    request: WorkerApprovalAsk,
    signal: AbortSignal,
  ) => Promise<WorkerApprovalOutcome>;
  readonly sessionId: string;
  readonly workspaceId: string;
};

const decodeQuestion = Schema.decodeUnknownOption(
  Schema.Struct({
    questions: Schema.Array(
      Schema.Struct({
        header: Schema.String,
        multiSelect: Schema.optional(Schema.Boolean),
        options: Schema.Array(
          Schema.Struct({
            description: Schema.optional(Schema.String),
            label: Schema.String,
          }),
        ),
        question: Schema.String,
      }),
    ),
  }),
);

type Base = Pick<
  WorkerApprovalAsk,
  "executor" | "sessionId" | "turnId" | "workspaceId"
>;

/**
 * Claude's questions as one request: each question with its header, its
 * options and their descriptions, and whether it takes more than one
 * answer, up to four. Maia refuses a call that asks none or more than four.
 */
export const claudeQuestionAsk = (
  toolInput: unknown,
  base: Base,
):
  | undefined
  | { readonly ask: WorkerApprovalAsk; readonly texts: readonly string[] } => {
  const decoded = decodeQuestion(toolInput);
  if (decoded._tag === "None") return;
  const asked = decoded.value.questions;
  if (asked.length === 0 || asked.length > MAX_APPROVAL_QUESTIONS) return;
  const questions = asked.map((question) => ({
    ...questionHeaderOf(question.header),
    ...(question.multiSelect === true ? { multiSelect: true as const } : {}),
    ...questionOptionsOf(question.options),
    question: question.question,
  }));
  return {
    ask: {
      ...base,
      forSessionOffered: false,
      kind: "question",
      ...firstQuestionFields(questions),
      questions,
    },
    texts: asked.map(({ question }) => question),
  };
};

/** The string Claude's tool input holds under `key`, if it holds one. */
const inputString = (toolInput: unknown, key: string): string | undefined =>
  Predicate.hasProperty(toolInput, key) && typeof toolInput[key] === "string"
    ? toolInput[key]
    : undefined;

/** The file an editor writes: the path Claude blocked, else the one its input names. */
const editedPath = (call: {
  readonly target: string;
  readonly tool: string;
  readonly toolInput: unknown;
}): string | undefined =>
  call.target === call.tool
    ? (inputString(call.toolInput, "file_path") ??
      inputString(call.toolInput, "notebook_path"))
    : call.target;

/** What a Project's tool rules match: a Bash command, or the file an editor writes. */
const toolSubject = (call: {
  readonly target: string;
  readonly tool: string;
  readonly toolInput: unknown;
}): ToolRuleSubject | undefined => {
  const command =
    call.tool === "Bash" ? inputString(call.toolInput, "command") : undefined;
  if (command !== undefined) return { command, kind: "command" };
  const path = isEditTool(call.tool) ? editedPath(call) : undefined;
  return path === undefined
    ? undefined
    : { kind: "file_change", paths: [path] };
};

/**
 * The exact call a person approves: the tool, the real location its path
 * leads to, and its whole input.
 */
export const claudeToolAsk = (
  call: {
    readonly reason: string;
    readonly target: string;
    readonly tool: string;
    readonly toolInput: unknown;
  },
  base: Base,
): WorkerApprovalAsk => {
  const subject = toolSubject(call);
  return {
    ...base,
    forSessionOffered: false,
    kind: "tool",
    reason: call.reason,
    ...(subject === undefined ? {} : { subject }),
    summary: `${call.target === call.tool ? call.tool : `${call.tool} on ${call.target}`}\n${JSON.stringify(call.toolInput, undefined, 2)}`,
  };
};

/**
 * Claude's tool input with the person's answers, keyed by each question's
 * text; a question with more than one answer joins them with commas, as Claude
 * reads a multi-select answer. A reply with the answer text alone answers
 * the sole question.
 */
export const answeredQuestionInput = (
  toolInput: unknown,
  questions: readonly string[],
  outcome: WorkerApprovalOutcome,
): Readonly<Record<string, unknown>> | undefined => {
  if (outcome.decision !== "answer" || !Predicate.isObject(toolInput)) return;
  const answers = outcome.answers ?? [[outcome.answer]];
  return {
    ...toolInput,
    answers: Object.fromEntries(
      questions.map((question, index) => [
        question,
        (answers[index] ?? []).join(", "),
      ]),
    ),
  };
};

export type ClaudeGuardInput = {
  readonly access: "read" | "write";
  /**
   * A coding worker asks a person for a call outside its worktree and for
   * its questions; without this, the guard denies both.
   */
  readonly approvals?: ClaudeApprovals;
  /** Locates a call's path against the read denials by file identity. */
  readonly denialReach?: DenialReach;
  /** Whether the file an edit lands on has another hard link, which shares its content with a path outside the worktree. */
  readonly hardLinked: (path: string) => Effect.Effect<boolean>;
  /** Where Claude started, which a relative path falls back to; the worktree when absent. */
  readonly launchDirectory?: string;
  readonly mcpServerTools?: readonly string[];
  readonly mcpTools?: readonly string[];
  readonly readDenials?: readonly string[];
  /** How the guard locates paths: the host's file system and the Session's platform. */
  readonly resolver?: ResolverPlatform;
  /** The plugin-qualified Skills Maia injected for the Skill tool. */
  readonly skills?: readonly string[];
  readonly worktree: string;
};

/** A guard that cannot decide refuses the call. */
const GUARD_FAILED = "Maia could not check this call, so it is refused.";
const deniedOnFailure: ToolDecision = { allowed: false, reason: GUARD_FAILED };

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
  /**
   * The conversation's count of user messages sent once this turn pushed its
   * last one: the turn settles once Claude echoed that count.
   */
  awaitedEchoes: number;
  readonly deferred: Deferred.Deferred<
    ConversationSettlement,
    NodeRuntimeError
  >;
  interrupted: boolean;
  /** The turn's latest main-thread model call, the context in use. */
  lastCall?: ClaudeModelCall;
  limited: boolean;
  replayable: boolean;
  /** Absent on a loop Claude started itself until a Maia turn adopts it. */
  requestId?: string;
  resetAt?: string;
  /** Set on a loop Claude started itself, which a wake turn adopts by it. */
  readonly selfStarted?: string;
  terminalLimit?: boolean;
  /** The Maia turn, which an approval request names; a loop Claude started gets it from the turn that adopts it. */
  turnId?: string;
};

/** The most loops Claude started itself that wait for their wake turn. */
const MAX_UNADOPTED_LOOPS = 8;
/** The most task notifications one wake names. */
const MAX_WAKE_TASKS = 4;
/** The most ended background jobs one wake reports, which bounds what the Node holds for it. */
const MAX_WAKE_JOBS = 32;

/**
 * What a turn's first message carries: its files, and the UUID its Maia
 * turn ID derives, except for a turn that continues after a Node stop,
 * whose first message Claude's transcript already holds under that UUID.
 */
const firstMessage = (input: {
  readonly attachments?: readonly ConversationAttachment[];
  readonly resumed?: "node_restart";
  readonly turnId: string;
}): {
  readonly attachments?: readonly ConversationAttachment[];
  readonly uuid?: UUID;
} => ({
  ...(input.attachments === undefined
    ? {}
    : { attachments: input.attachments }),
  ...(input.resumed === undefined
    ? { uuid: claudeTurnMessageId(input.turnId) }
    : {}),
});

/** The task a non-ambient task notification names, with how it ended. */
const endedTask = (message: SDKMessage): string | undefined =>
  message.type === "system" &&
  message.subtype === "task_notification" &&
  message.ambient !== true
    ? `Task ${message.task_id}: ${message.status}`
    : undefined;

/** Claude's `init` frame opens each loop; its message ID names the loop. */
const loopStartId = (message: SDKMessage): string | undefined =>
  message.type === "system" && message.subtype === "init"
    ? message.uuid
    : undefined;

/**
 * The wake turn's text for a loop Claude started on its own after its
 * background tasks ended. Claude already read its own notice of them, so the
 * Node does not send this text; it records why the turn ran.
 */
export const claudeBackgroundWakeText = (tasks: readonly string[]): string =>
  [
    "[Maia background wake]",
    "Background work you started in an earlier turn ended:",
    ...tasks,
    "Claude Code took its own notice of it, and this turn holds its answer.",
  ].join("\n");

type HookOutput = Awaited<ReturnType<HookCallback>>;

type ToolCall = {
  /** Claude's working folder at the call, which a relative path starts from. */
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly tool: string;
  readonly toolInput: unknown;
  readonly toolUseId: string;
};

/** Why the worker did not get a yes or an answer it can use. */
const denial = (outcome: WorkerApprovalOutcome): string =>
  outcome.decision === "deny"
    ? outcome.reason
    : "A person did not approve this call.";

const hardLinkedTarget = (input: ClaudeGuardInput, target?: string) =>
  target === undefined ? Effect.succeed(false) : input.hardLinked(target);

/**
 * Maia's worktree guard on one call, its path located once against
 * Claude's working folder at the call; a guard that cannot decide refuses.
 */
const checkCall = (
  input: ClaudeGuardInput,
  call: Pick<ToolCall, "cwd" | "tool" | "toolInput">,
): Promise<ToolDecision> =>
  Effect.runPromise(
    Effect.sync(() =>
      placeCall({ ...input, cwd: call.cwd }, call.tool, call.toolInput),
    ).pipe(
      Effect.flatMap((place) =>
        hardLinkedTarget(input, editTarget(call.tool, place)).pipe(
          Effect.map((hardLinked) =>
            guardToolUse({ ...input, ...call, hardLinked, place }),
          ),
        ),
      ),
      Effect.catchCause(() => Effect.succeed(deniedOnFailure)),
    ),
  );

const NO_ONE_TO_ASK =
  "Maia has no person to ask for this call right now, so it is refused.";

const permission = (
  updatedInput: Record<string, unknown>,
): PermissionResult => ({ behavior: "allow", updatedInput });

const refusal = (message: string): PermissionResult => ({
  behavior: "deny",
  message,
});

const QUESTION_REFUSED =
  "Ask one question with choices, or report back instead.";

const denied = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: reason,
  },
});

const allowedWith = (updatedInput?: Readonly<Record<string, unknown>>) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "allow" as const,
    ...(updatedInput === undefined
      ? {}
      : { updatedInput: { ...updatedInput } }),
  },
});

const turnFailure = (
  reason: "error" | "interrupted" | "limited",
  active: ActiveTurn,
) => {
  if (reason === "limited" && active.limited)
    return makeProviderUsageLimitError("claude", {
      replayable: active.replayable,
      ...(active.resetAt === undefined ? {} : { resetAt: active.resetAt }),
    });
  if (reason === "limited")
    return makeSaturatedError(
      "account",
      "The Claude account reached its usage limit.",
    );
  return makeNodeRuntimeError(
    "transport_failed",
    reason === "interrupted"
      ? "The Claude turn was interrupted."
      : "The Claude turn ended with an error.",
  );
};

/** What Claude's permission callback returns for a person's outcome on a host Session. */
const hostDecision = (
  outcome: WorkerApprovalOutcome,
  toolInput: Record<string, unknown>,
  questions?: readonly string[],
): PermissionResult => {
  const answered =
    questions === undefined
      ? undefined
      : answeredQuestionInput(toolInput, questions, outcome);
  if (answered !== undefined) return permission(answered);
  return questions === undefined && outcome.decision === "approve"
    ? permission(toolInput)
    : refusal(denial(outcome));
};

/**
 * Turn state for one Claude conversation: one user prompt at a time, each
 * settled by Claude's result message, plus the activity `session observe`
 * reports. A steered message joins the running turn, which settles with the
 * result of the loop that answers it. Content leaves this object as the settled
 * answer and, when the Node streams the Session, through its item stream;
 * nowhere else.
 */
export class ClaudeTurns {
  readonly activity = new ConversationActivityTracker();
  readonly failure = Deferred.makeUnsafe<never, NodeRuntimeError>();
  /** Latest rejected subscription window reported by Claude, if any. */
  limitedUntil: string | undefined;
  readonly prompts = new PromptQueue();
  #active: ActiveTurn | undefined;
  /**
   * User messages sent and echoed over the whole conversation. Claude keeps a
   * steered message it had not taken when Maia interrupted a turn and runs it
   * before the next prompt, so a turn counts the echoes of the conversation,
   * not its own.
   */
  #echoed = 0;
  #sent = 0;

  /** Loops Claude started itself, by wake key, until a wake turn adopts each. */
  readonly #unadopted = new Map<string, ActiveTurn>();
  /** Task notifications Claude reported while no loop ran, which the next loop answers. */
  #endedTasks: string[] = [];
  /** The background jobs those notifications ended, which the wake of that loop reports. */
  #endedJobs: string[] = [];

  constructor(
    private readonly items?: ClaudeItemStream,
    private readonly signals?: TurnSignalSink,
    private readonly sinks: {
      /** Where the conversation's background jobs go. */
      readonly background?: BackgroundJobSink;
      /** Where a loop Claude started itself asks for a wake turn. */
      readonly wakes?: ConversationWakeSink;
    } = {},
  ) {}

  /** Ends the conversation and fails a turn that was still waiting. */
  end(error: NodeRuntimeError): void {
    this.prompts.close();
    const active = this.#active;
    this.#active = undefined;
    if (active !== undefined)
      Deferred.doneUnsafe(
        active.deferred,
        Effect.fail(
          active.terminalLimit && !active.interrupted
            ? turnFailure("limited", active)
            : error,
        ),
      );
    Deferred.doneUnsafe(this.failure, Effect.fail(error));
  }

  /**
   * The PreToolUse hook that keeps every call inside the worktree. A coding
   * worker's call outside its worktree, and its question, wait for a person;
   * anything but a person's yes denies.
   */
  guard(input: ClaudeGuardInput): HookCallback {
    return (event, _toolUseId, { signal }) => {
      if (event.hook_event_name !== "PreToolUse")
        return Promise.resolve({ continue: true });
      const call = {
        cwd: event.cwd,
        signal,
        tool: event.tool_name,
        toolInput: event.tool_input,
        toolUseId: event.tool_use_id,
      };
      // Anything unexpected, thrown or rejected, refuses the call; a hook
      // never fails open.
      return Promise.resolve()
        .then(() =>
          call.tool === ASK_USER_QUESTION_TOOL
            ? this.question(input, call)
            : checkCall(input, call).then((decision) =>
                this.decide(input, { ...call, decision }),
              ),
        )
        .catch(() => denied(GUARD_FAILED));
    };
  }

  /**
   * The SDK's permission callback for a host-authority Session. Claude has no
   * Maia guard there, so what it would ask its user goes to a person through
   * the same Maia approval path as a coding worker's. With no person to ask,
   * or on any failure, it denies: no prompt waits for nobody.
   */
  permissionPrompt(approvals?: ClaudeApprovals): CanUseTool {
    return (tool, toolInput, { blockedPath, decisionReason, signal }) => {
      const person = this.personFor({
        access: "write",
        ...(approvals === undefined ? {} : { approvals }),
      });
      if (person === undefined) return Promise.resolve(refusal(NO_ONE_TO_ASK));
      const asked =
        tool === ASK_USER_QUESTION_TOOL
          ? claudeQuestionAsk(toolInput, person.base)
          : undefined;
      if (tool === ASK_USER_QUESTION_TOOL && asked === undefined)
        return Promise.resolve(refusal(QUESTION_REFUSED));
      const ask =
        asked?.ask ??
        claudeToolAsk(
          {
            reason: decisionReason ?? "Claude Code asked for permission.",
            target: blockedPath ?? tool,
            tool,
            toolInput,
          },
          person.base,
        );
      return person.approvals.ask(ask, signal).then(
        (outcome) => hostDecision(outcome, toolInput, asked?.texts),
        () => refusal(GUARD_FAILED),
      );
    };
  }

  /** The Session's running Maia turn and how to reach a person, if both exist. */
  private personFor(input: Pick<ClaudeGuardInput, "access" | "approvals">) {
    const turnId = this.#active?.turnId;
    const approvals = input.access === "write" ? input.approvals : undefined;
    return approvals === undefined || turnId === undefined
      ? undefined
      : {
          approvals,
          base: {
            executor: "claude-code" as const,
            sessionId: approvals.sessionId,
            turnId,
            workspaceId: approvals.workspaceId,
          },
        };
  }

  private decide(
    input: ClaudeGuardInput,
    call: ToolCall & { readonly decision: ToolDecision },
  ): HookOutput | Promise<HookOutput> {
    const { decision, signal, tool, toolUseId } = call;
    const person = this.personFor(input);
    const target = decision.allowed ? undefined : decision.outsideAt;
    if (decision.allowed || target === undefined || person === undefined)
      return this.hookOutput(tool, toolUseId, decision);
    const ask = claudeToolAsk(
      { ...call, reason: decision.reason, target },
      person.base,
    );
    return person.approvals
      .ask(ask, signal)
      .then((outcome) =>
        outcome.decision === "approve"
          ? this.recheck(input, call, target)
          : this.hookOutput(tool, toolUseId, {
              allowed: false,
              reason: denial(outcome),
            }),
      )
      .catch(() => this.hookOutput(tool, toolUseId, deniedOnFailure));
  }

  /** Runs an approved path while it still leads where the person saw; refuses a changed one. */
  private recheck(
    input: ClaudeGuardInput,
    call: ToolCall,
    target: string,
  ): Promise<HookOutput> {
    return checkCall(input, call).then((now) =>
      now.allowed || now.outsideAt === target
        ? allowedWith()
        : this.hookOutput(call.tool, call.toolUseId, {
            allowed: false,
            reason: "The path changed while a person decided; ask again.",
          }),
    );
  }

  private question(
    input: ClaudeGuardInput,
    { signal, toolInput, toolUseId }: ToolCall,
  ): Promise<HookOutput> {
    const person = this.personFor(input);
    const asked =
      person === undefined
        ? undefined
        : claudeQuestionAsk(toolInput, person.base);
    if (person === undefined || asked === undefined)
      return Promise.resolve(this.unanswered(toolUseId, QUESTION_REFUSED));
    return person.approvals.ask(asked.ask, signal).then(
      (outcome) => {
        const answered = answeredQuestionInput(toolInput, asked.texts, outcome);
        if (answered !== undefined) return allowedWith(answered);
        return this.unanswered(toolUseId, denial(outcome));
      },
      () => this.hookOutput(ASK_USER_QUESTION_TOOL, toolUseId, deniedOnFailure),
    );
  }

  private unanswered(toolUseId: string, reason: string): HookOutput {
    return this.hookOutput(ASK_USER_QUESTION_TOOL, toolUseId, {
      allowed: false,
      reason,
    });
  }

  private hookOutput(
    tool: string,
    toolUseId: string,
    decision: ToolDecision,
  ): HookOutput {
    if (decision.allowed) return allowedHookOutput(decision);
    this.activity.declined(`denied:${tool}`);
    this.items?.declined(toolUseId);
    return denied(decision.reason);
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

  /**
   * Hands one more user message to the running turn, which keeps its in-flight
   * work. False unless the turn is running and not interrupted.
   */
  steer(requestId: string, text: string): boolean {
    const active = this.#active;
    if (active?.requestId !== requestId || active.interrupted) return false;
    active.replayable = false;
    active.awaitedEchoes = this.push(text);
    return true;
  }

  /** Sends one user message, with its UUID when it starts a turn, and returns the conversation's count of sent messages. */
  private push(
    text: string,
    message?: {
      readonly attachments?: readonly ConversationAttachment[];
      readonly uuid?: UUID;
    },
  ): number {
    this.#sent += 1;
    this.prompts.push(text, message?.attachments, message?.uuid);
    this.items?.prompted(text);
    return this.#sent;
  }

  /**
   * Whether Claude still owes the echo of a message the turn sent. Claude
   * echoes in the order Maia sent; a conversation with no echo at all means
   * Claude echoes nothing, so the next result settles the turn instead of
   * leaving it waiting.
   */
  private echoOwed(active: ActiveTurn): boolean {
    return this.#echoed > 0 && this.#echoed < active.awaitedEchoes;
  }

  /** Streams the message's items before a result settles, and so ends, the turn. */
  observe(message: SDKMessage): void {
    this.activity.record(activityKind(message));
    this.items?.observe(message);
    this.noteModelCall(message);
    this.reportSignal(message);
    if (isPromptReplay(message)) this.#echoed += 1;
    this.noteBackground(message);
    if (this.#active === undefined) this.noteSelfStart(message);
    const active = this.#active;
    const resetAt =
      message.type === "rate_limit_event" ? rejectedUntil(message) : undefined;
    if (active !== undefined && !this.echoOwed(active))
      this.observeUsageLimit(active, message, resetAt);
    if (message.type === "result") this.settle(message);
  }

  private observeUsageLimit(
    active: ActiveTurn,
    message: SDKMessage,
    resetAt?: string,
  ): void {
    if (startedTool(message)) active.replayable = false;
    const signal = usageLimitSignal(message);
    if (signal === undefined) return;
    active.limited = signal !== "cleared";
    if (signal === "cleared") {
      active.terminalLimit = false;
      delete active.resetAt;
      this.limitedUntil = undefined;
    } else if (signal === "terminal") {
      active.terminalLimit = true;
      if (resetAt !== undefined) {
        active.resetAt = resetAt;
        this.limitedUntil = resetAt;
      }
    }
  }

  /**
   * Reports the background jobs a frame starts or ends. A running turn reads
   * an ended job's notice itself, so nothing waits on that job any more; with
   * no turn running, the loop Claude starts to answer the notice reports it
   * as its wake.
   */
  private noteBackground(message: SDKMessage): void {
    claudeBackgroundStarts(message).forEach((job) => {
      this.sinks.background?.started(job);
    });
    const ended = claudeBackgroundEnd(message);
    if (ended === undefined) return;
    this.sinks.background?.ended(ended.nativeId, ended.end);
    if (this.#active !== undefined)
      this.sinks.background?.released([ended.nativeId]);
    else if (this.#endedJobs.length < MAX_WAKE_JOBS)
      this.#endedJobs.push(ended.nativeId);
  }

  /**
   * With no turn running, a task notification is background work that ended,
   * and the loop Claude then starts on its own answers it: the Node records
   * that loop as a wake turn, which adopts it. Ambient tasks wake nothing.
   */
  private noteSelfStart(message: SDKMessage): void {
    const task = endedTask(message);
    if (task !== undefined && this.#endedTasks.length < MAX_WAKE_TASKS)
      this.#endedTasks.push(task);
    const loopId = loopStartId(message);
    if (loopId !== undefined && this.#endedTasks.length > 0)
      this.beginSelfLoop(`claude:${loopId}`);
  }

  private beginSelfLoop(key: string): void {
    const loop: ActiveTurn = {
      awaitedEchoes: this.#sent,
      deferred: Deferred.makeUnsafe(),
      interrupted: false,
      limited: false,
      replayable: false,
      selfStarted: key,
    };
    this.#active = loop;
    this.#unadopted.set(key, loop);
    const [oldest] = this.#unadopted.keys();
    if (this.#unadopted.size > MAX_UNADOPTED_LOOPS && oldest !== undefined)
      this.#unadopted.delete(oldest);
    const text = claudeBackgroundWakeText(this.#endedTasks);
    const jobIds = this.#endedJobs;
    this.#endedTasks = [];
    this.#endedJobs = [];
    this.sinks.wakes?.({
      adopted: true,
      ...(jobIds.length === 0 ? {} : { jobIds }),
      key,
      text,
    });
  }

  /** The loop Claude started itself and no turn adopted yet, while it runs. */
  unadoptedLoop():
    Deferred.Deferred<ConversationSettlement, NodeRuntimeError> | undefined {
    const active = this.#active;
    return active?.selfStarted !== undefined && active.turnId === undefined
      ? active.deferred
      : undefined;
  }

  /** Reports what the frame says about the running turn's signal. */
  private reportSignal(message: SDKMessage): void {
    const turnId = this.#active?.turnId;
    const report = claudeSignal(message);
    if (turnId !== undefined && report !== undefined)
      this.signals?.(turnId, report);
  }

  private noteModelCall(message: SDKMessage): void {
    const active = this.#active;
    if (active !== undefined)
      active.lastCall = claudeModelCall(message, active.lastCall);
  }

  /**
   * Queues one prompt; undefined when a turn is already running. A wake turn
   * that names a loop Claude started itself takes that loop, running or
   * ended, and sends nothing. A prompt that starts before such a loop takes
   * Claude's notice of the ended tasks itself, so no loop answers them later.
   * A turn that continues after a Node stop sends its note without the
   * turn's UUID, as a steer does: Claude's transcript already holds the
   * turn's first message under that UUID.
   */
  start(input: {
    readonly adopt?: string;
    readonly attachments?: readonly ConversationAttachment[];
    readonly requestId: string;
    readonly resumed?: "node_restart";
    readonly text: string;
    readonly turnId: string;
  }): Deferred.Deferred<ConversationSettlement, NodeRuntimeError> | undefined {
    const adopted = this.adopt(input);
    if (adopted !== undefined) return adopted;
    if (this.#active !== undefined) return;
    this.limitedUntil = undefined;
    this.forgetEnded();
    const deferred = Deferred.makeUnsafe<
      ConversationSettlement,
      NodeRuntimeError
    >();
    const { requestId, text, turnId } = input;
    this.#active = {
      awaitedEchoes: this.#sent + 1,
      deferred,
      interrupted: false,
      limited: false,
      replayable: !text.startsWith("/"),
      requestId,
      turnId,
    };
    this.push(text, firstMessage(input));
    return deferred;
  }

  /** A prompt that starts takes Claude's notice of every task that ended, and releases their jobs. */
  private forgetEnded(): void {
    this.#endedTasks = [];
    this.sinks.background?.released(this.#endedJobs);
    this.#endedJobs = [];
  }

  /** Gives a wake turn the loop Claude started itself that it names, running or ended. */
  private adopt(input: {
    readonly adopt?: string;
    readonly requestId: string;
    readonly turnId: string;
  }) {
    const loop =
      input.adopt === undefined ? undefined : this.#unadopted.get(input.adopt);
    if (input.adopt === undefined || loop === undefined) return;
    this.#unadopted.delete(input.adopt);
    loop.requestId = input.requestId;
    loop.turnId = input.turnId;
    return loop.deferred;
  }

  /**
   * Settles the turn from a result. A result that comes before Claude echoed
   * every message the turn sent ends a loop that ran before Claude took the
   * last of them: one before a steer, or one a steer left from an interrupted
   * turn. The turn waits for the result of the loop that answers it, and the
   * settlement carries that last result's usage alone. An interrupt settles at
   * once.
   */
  private settle(message: Extract<SDKMessage, { type: "result" }>): void {
    const active = this.#active;
    if (active === undefined) return;
    if (!active.interrupted && this.echoOwed(active)) return;
    this.#active = undefined;
    const outcome = turnOutcome(message, active);
    const tokenUsage = claudeTurnUsage(message, active.lastCall);
    Deferred.doneUnsafe(
      active.deferred,
      outcome.kind === "completed"
        ? Effect.succeed({
            ...(active.lastCall === undefined
              ? {}
              : { model: active.lastCall.model }),
            reportedSessionCostUsd: outcome.costUsd,
            responseText: outcome.text,
            ...(tokenUsage === undefined ? {} : { tokenUsage }),
          })
        : Effect.fail(turnFailure(outcome.reason, active)),
    );
  }
}
