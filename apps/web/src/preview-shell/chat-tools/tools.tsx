"use client";

import { createContext, type ReactNode, use, useEffect } from "react";

import type { ForkPoint, SwitchTarget } from "..";

/** What the Node's fork or switch preview binds, in the words the confirmation shows. */
export type ForkView = {
  /** The commit the fork's worktree starts from, when the Session has one. */
  readonly checkpoint?: string;
  /** How a fork resends its turn: its prompt again (`retry`) or the person's new text (`edit`); absent on a plain fork. */
  readonly resend?: "edit" | "retry";
  readonly sessionId: string;
  /** Where a switch moves the conversation; absent on a fork. */
  readonly target?: SwitchTarget;
  /** The turn a fork stops at, or stops before when it resends it. */
  readonly turnId?: string;
  /** When the preview's proof expires (ISO); a later confirmation asks again. */
  readonly validUntil: string;
};

/**
 * Where a fork or a switch (a fork onto another executor or model, `target`)
 * stands: asking the Node what it would do, ready for the
 * person's explicit confirmation, confirming, forked (with the receipt),
 * an offer that expired before the confirmation (nothing sent; ask again),
 * or refused with the Node's words.
 */
export type ForkState =
  | { readonly preview: ForkView; readonly status: "confirming" }
  | { readonly preview: ForkView; readonly status: "expired" }
  | { readonly preview: ForkView; readonly status: "ready" }
  | {
      readonly receiptId: string;
      /** The new Session. */
      readonly sessionId: string;
      readonly status: "forked";
      readonly target?: SwitchTarget;
    }
  | {
      readonly sessionId: string;
      readonly status: "previewing";
      readonly target?: SwitchTarget;
    }
  | {
      readonly status: "failed";
      readonly target?: SwitchTarget;
      readonly text: string;
    }
  | { readonly status: "idle" };

/** Why this Node would refuse a new Session of an executor now (`session.placement.show`). */
export type PlacementRefusal = {
  /** The Node's own sentence, shown under `text` as it came. */
  readonly reason?: string;
  /** The plain words, from the placement's figures. */
  readonly text: string;
};

/**
 * The chat's Node tools: each shown Session's changed files (for file
 * links), and forking a Session at a turn, retrying or editing a turn in a
 * fork, or switching it to another executor or model, behind preview,
 * explicit confirmation and receipt.
 */
export type ChatTools = {
  /** Asks the Node again for the same fork or switch, after its offer expired. */
  readonly askAgain: () => void;
  readonly cancelFork: () => void;
  /** Reads the watched executors' placement again now: a refusal's Try again. */
  readonly checkPlacementAgain: () => void;
  readonly confirmFork: () => void;
  /** The changed file paths of each watched Session (`session.diff`), by Session id. */
  readonly files: ReadonlyMap<string, readonly string[]>;
  readonly fork: ForkState;
  /** What a new Session of each watched executor would meet: a refusal, or nothing while the Node has room or has not answered. */
  readonly refusals: ReadonlyMap<string, PlacementRefusal>;
  /** Forks the Session at `point`, or at its newest completed turn when absent. */
  readonly startFork: (sessionId: string, point?: ForkPoint) => void;
  readonly startSwitch: (sessionId: string, target: SwitchTarget) => void;
  /** Reads a Session's changed files while it shows, until the returned function runs. */
  readonly watchFiles: (sessionId: string) => () => void;
  /** Reads whether the Node has room for a new Session of each executor while a draft shows, until the returned function runs. */
  readonly watchPlacement: (executors: readonly string[]) => () => void;
};

const ToolsContext = createContext<ChatTools | undefined>(undefined);

/** Hands the chat its Node tools; absent, file links and Fork stay off. */
export const ChatToolsProvider = ({
  children,
  tools,
}: {
  readonly children: ReactNode;
  readonly tools?: ChatTools;
}) => <ToolsContext value={tools}>{children}</ToolsContext>;

/** The chat's Node tools; absent outside a Node's page. */
export const useChatTools = (): ChatTools | undefined => use(ToolsContext);

/**
 * The changed files of the Session a chat shows, read while it shows; none
 * without a Session, without tools, or before the first read.
 */
export const useSessionFiles = (
  sessionId: string | undefined,
): readonly string[] | undefined => {
  const tools = useChatTools();
  const watch = tools?.watchFiles;
  useEffect(
    () =>
      watch === undefined || sessionId === undefined
        ? undefined
        : watch(sessionId),
    [sessionId, watch],
  );
  return sessionId === undefined ? undefined : tools?.files.get(sessionId);
};

/** A refusal the composer shows before a send, with its Try again. */
export type ShownRefusal = PlacementRefusal & {
  readonly onRetry: () => void;
};

/**
 * Whether the Node would refuse the Sessions a draft's first message starts
 * (one per executor), read while the draft shows: the first refusal, or
 * none while the Node has room, before its answer, or outside a Node's page.
 * A read that fails refuses nothing, so the page never blocks a send on it.
 */
export const usePlacementRefusal = (
  executors: readonly string[] | undefined,
): ShownRefusal | undefined => {
  const tools = useChatTools();
  const watch = tools?.watchPlacement;
  const key =
    executors === undefined || executors.length === 0
      ? undefined
      : executors.join("\n");
  useEffect(
    () =>
      key === undefined || watch === undefined
        ? undefined
        : watch(key.split("\n")),
    [key, watch],
  );
  if (tools === undefined || key === undefined) return undefined;
  const refusal = key
    .split("\n")
    .map((executor) => tools.refusals.get(executor))
    .find((found) => found !== undefined);
  return refusal === undefined
    ? undefined
    : { ...refusal, onRetry: tools.checkPlacementAgain };
};
