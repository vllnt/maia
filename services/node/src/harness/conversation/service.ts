import type {
  FailureDetail,
  Session,
  Turn,
  TurnAttachmentMediaType,
  TurnTokenUsage,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type {
  NodeRuntimeError,
  ProviderUsageLimit,
} from "../../runtime/errors/index.js";
import type { TurnSignalChange } from "../../session/activity/index.js";
import type { TurnContextSource } from "../turn-context/index.js";

import type {
  RuntimeSessionObservation,
  TurnCompaction,
} from "./observation/index.js";

/** A file an executor takes with a prompt: its bytes, the media type its bytes show and its name. */
export type ConversationAttachment = {
  readonly content: Uint8Array;
  readonly mediaType: TurnAttachmentMediaType;
  readonly name: string;
};

/**
 * The model and effort the Session holds when a turn dispatches, which a
 * running Claude Code or Codex Session takes for that turn on
 * (`session.settings.set`).
 */
export type ConversationTurnSettings = Pick<
  NonNullable<Session["executor"]>,
  "effort" | "model"
> & { readonly useDefaultEffort?: true };

export type PiManagedSessionBinding = {
  readonly executableVersion: string;
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
};

/**
 * A turn as its runtime gets it from a claim. `resumed` marks a turn a Node
 * stop cut that continues as itself: its runtime already holds the turn's
 * first message, so the note goes as a new one. `settings` holds the Session
 * model and effort captured atomically at claim time.
 */
export type ClaimedTurn = Turn & {
  readonly resumed?: "node_restart";
  readonly settings?: ConversationTurnSettings;
};

export type PiManagedTurnOperations = {
  readonly beforeDispatch: () => Effect.Effect<void, NodeRuntimeError>;
  /** Claims nothing when `refuseWhen` reads true, read inside the claim's lock. */
  readonly claimNext: (
    refuseWhen?: Effect.Effect<boolean, NodeRuntimeError>,
    adoptedTurnId?: string,
  ) => Effect.Effect<ClaimedTurn | undefined, NodeRuntimeError>;
  /**
   * Records one compaction the executor reported for the running turn as a
   * `turn.compacted` event. A runtime that reports none leaves it out.
   */
  readonly onCompacted?: (
    input: TurnCompaction & { readonly turnId: string },
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onCompleted: (input: {
    /** The model that answered, when the runtime reported it. */
    readonly model?: string;
    /**
     * The vendor's running cost of its native session in US dollars after
     * this turn, when it reports one; the Node derives the turn's own cost.
     */
    readonly reportedSessionCostUsd?: number;
    readonly responseText: string;
    readonly tokenUsage?: TurnTokenUsage;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onFailed: (input: {
    readonly failure?: FailureDetail;
    readonly reason:
      | "output_limit_exceeded"
      | "protocol_invalid"
      | "runtime_exited"
      | "runtime_failed"
      | "turn_deadline_exceeded"
      | "turn_rejected";
    readonly state: "failed" | "outcome-unknown";
    readonly turnId: string;
    readonly usageLimit?: ProviderUsageLimit;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onInterrupted: (
    turnId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * Records or clears what the harness reported about the running turn. A
   * runtime that reports no signals leaves it out.
   */
  readonly onSignal?: (
    input: TurnSignalChange & { readonly turnId: string },
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onStarted: (input: {
    /** The executor's own ID of the turn, when it names one. */
    readonly nativeTurnId?: string;
    readonly runtimeTurnId: string;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * The files a claimed turn carries. A runtime that never takes attachments
   * leaves it out, and its turns dispatch with text alone.
   */
  readonly readAttachments?: (
    turnId: string,
  ) => Effect.Effect<readonly ConversationAttachment[], NodeRuntimeError>;
  /**
   * The model and effort the Session holds now, read as each turn
   * dispatches, so a change a person made since the last turn takes effect.
   */
  readonly readSettings?: Effect.Effect<
    ConversationTurnSettings | undefined,
    NodeRuntimeError
  >;
};

export type PiManagedProviderSelection = {
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};

export type PiManagedSessionActivationInput = {
  /** Stable across one durable launch or recovery claim. */
  readonly activationAttemptId: string;
  readonly commandId: string;
  readonly nodePrivateRoot: string;
  /**
   * Called with the last try's error when the tries of a recovering Session
   * ran out, so the owner can record why it stays recovering. A failed record
   * leaves a log line.
   */
  readonly onExhausted?: (
    cause: NodeRuntimeError,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onFailed: (
    reason: "activation_failed" | "runtime_exited",
    failure?: FailureDetail,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * Records that the runtime process of a started Session ended while the Node
   * runs, so the Session is recovering instead of failed. Without it that exit
   * fails the Session. Answers the cut turns that continue as themselves, which
   * stay open; every other in-flight turn it settles as cut.
   */
  readonly onRecovering?: Effect.Effect<readonly string[], NodeRuntimeError>;
  readonly onStarted: (
    binding: PiManagedSessionBinding,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * Called after a recovering Session's resume ended before the Session started
   * and a wait followed, with the number of the next try. The owner decides
   * whether to try again. Without it that failure fails the Session.
   */
  readonly onUnavailable?: (
    attempt: number,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly provider: PiManagedProviderSelection;
  readonly request:
    | {
        /** Which try of a recovering resume this is; the first when absent. */
        readonly attempt?: number;
        /**
         * No turn has reached the runtime, so it holds no conversation under
         * this identity: open a new one in its place.
         */
        readonly empty?: true;
        readonly kind: "resume";
        readonly runtimeSessionId: string;
        readonly runtimeThreadId: string;
      }
    | { readonly kind: "start" };
  readonly sessionId: string;
  /** Skip raw SQLite history seeding when an in-place switch delivers a bounded handoff instead. */
  readonly skipHistorySeed?: boolean;
  /**
   * Answers whether the Session still wants this launch. The scheduler asks
   * once it has registered the fiber, right before the runtime opens, so a stop
   * or archive that landed earlier ends the launch and a later one interrupts
   * the registered fiber; the runtime never opens for a Session that ended.
   */
  readonly stillWanted?: Effect.Effect<boolean, NodeRuntimeError>;
  /**
   * What each turn may lead with, in block order: each source tracks its own
   * delivered revision in the live worker or conversation, and a turn with
   * nothing due goes out unchanged.
   */
  readonly turnContext?: readonly TurnContextSource[];
  readonly turns: PiManagedTurnOperations;
  readonly workingDirectory: string;
  readonly workspaceId: string;
};

export type PiManagedRuntimeService = {
  readonly activateSession: (
    input: PiManagedSessionActivationInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
  /** Live Sessions this runtime hosts; absent where it cannot observe them. */
  readonly observeSessions?: Effect.Effect<
    readonly RuntimeSessionObservation[]
  >;
  /** This runtime hydrates bounded durable history itself before claiming a turn. */
  readonly restoresHistory?: true;
  /**
   * Ends the live runtime of one Session and answers whether it ended within
   * the stop deadline; absent where the runtime cannot stop one Session. It
   * selects the Session's activation first, then ends that activation if
   * `confirm` answers true, so a check made after a newer activation
   * started cannot end the newer one.
   */
  readonly stopSession?: (
    sessionId: string,
    confirm?: Effect.Effect<boolean, NodeRuntimeError>,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};
