import type {
  ProtocolError,
  Session,
  SessionArchiveResult,
  SessionCreationPlan,
} from "@maiaos/sdk";
import { Data, Effect } from "effect";

import type { TwoPhaseMode } from "../../command-line/two-phase/index.js";
import type {
  CliMutationRecovery,
  CliNodeResult,
} from "../../local-node/index.js";

import type { MoveContext, MoveDependencies } from "./context.js";

type Scope = { readonly projectId: string } | { readonly workspaceId: string };

export type Request = {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly from: "option" | "stdin" | "turn";
  readonly mode: TwoPhaseMode;
  readonly noStart: boolean;
  readonly scope: Scope;
  readonly sessionId: string;
  readonly summary?: string;
  readonly toNode: string;
};

/** The Node holding the Session, the Node receiving it, and what the person asked. */
export type Intent = {
  readonly context: MoveContext;
  readonly request: Request;
  readonly sourceNode: string;
  readonly target: MoveDependencies;
};

/** An intent with the command ID every step of this move derives its own from. */
export type Route = Intent & { readonly commandId: string };

/** A settled Session, the summary it carries over, and the target Node's plan and Project. */
export type Move = Route & {
  readonly plan: SessionCreationPlan;
  readonly projectId: string;
  readonly session: Session;
  readonly summary: string;
};

export type Source = Pick<Move, "session" | "summary">;

/** Where a move stands: what the target holds, whether the archive ran, why it stopped. */
export type Done = {
  readonly archived: boolean;
  readonly error?: ProtocolError;
  /** What the archive kept of a coding Session's work, when its answer is in hand. */
  readonly kept?: SessionArchiveResult["archive"];
  readonly recovery?: CliMutationRecovery;
  readonly revision?: string;
  readonly seedNoteId?: string;
  readonly sessionId?: string;
};

/** A step the Node refused: nothing after it runs. */
export class Stopped extends Data.TaggedError("MoveStopped")<{
  readonly error: ProtocolError;
  readonly recovery?: CliMutationRecovery;
}> {}

export const utf8 = new TextEncoder();

export const NO_SUMMARY =
  "The Session has no final text to carry over; pass '--summary' or '--summary-stdin'.";

export const ok = <TValue>(value: TValue) => ({ ok: true as const, value });

/** A refusal before any write: nothing needs undoing. */
export const refuse = (message: string): Stopped =>
  new Stopped({
    error: { code: "session_move_refused", message, retryable: false },
  });

/** A Node answer as an Effect that fails with the Node's refusal. */
export const need = <TValue, TServices>(
  effect: Effect.Effect<CliNodeResult<TValue>, never, TServices>,
) =>
  Effect.flatMap(effect, (result) =>
    result.ok ? Effect.succeed(result.value) : Effect.fail(new Stopped(result)),
  );

export const labelsOf = (
  sourceNode: string,
  sessionId: string,
  noteId?: string,
): Readonly<Record<string, string>> =>
  Object.fromEntries<string>([
    ["moved-from-node", sourceNode],
    ["moved-from-session", sessionId],
    ...(noteId === undefined ? [] : [["moved-seed-note", noteId] as const]),
  ]);

/** The new Session's first message or, with `--no-start`, its Project context note. */
export const seedOf = (
  sourceNode: string,
  { session, summary }: Source,
): string =>
  `Moved from Maia Node ${sourceNode}, Session ${session.id}.\n\n${summary}`;
