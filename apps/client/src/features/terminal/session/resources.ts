import { Effect, Semaphore } from "effect";

import type {
  LiveTerminalControllerLease,
  LiveTerminalSession,
} from "../client/index.ts";

export type TerminalViewport = {
  readonly columns: number;
  readonly rows: number;
};

export type TerminalSessionResources = {
  abort?: AbortController;
  controller?: LiveTerminalControllerLease;
  generation: number;
  inputSequence: number;
  mutationSemaphore: Semaphore.Semaphore;
  /**
   * The last output chunk cursor the renderer accepted. It survives a
   * reconnect, so a retry resumes after what the screen shows; a resync
   * clears it and a new renderer starts without one.
   */
  outputCursor?: { readonly chunk: string; readonly terminalId: string };
  /** Identifies each output batch this session hands to its renderer. */
  outputDeliverySequence: number;
  pendingMutations: number;
  renderedBytes: number;
  renderedLines: number;
  resizePending?: TerminalViewport;
  resizeRunning: boolean;
  session?: LiveTerminalSession;
  terminalRevision?: string;
};

export type TerminalSessionResourceRef = {
  current: TerminalSessionResources;
};

export const createTerminalSessionResources = (): TerminalSessionResources => ({
  generation: 0,
  inputSequence: 0,
  mutationSemaphore: Semaphore.makeUnsafe(1),
  outputDeliverySequence: 0,
  pendingMutations: 0,
  renderedBytes: 0,
  renderedLines: 0,
  resizeRunning: false,
});

export const resetTerminalSessionResources = (
  resources: TerminalSessionResources,
): number => {
  resources.abort?.abort();
  resources.abort = undefined;
  resources.controller = undefined;
  resources.generation += 1;
  resources.inputSequence = 0;
  resources.session = undefined;
  resources.terminalRevision = undefined;
  resources.renderedBytes = 0;
  resources.renderedLines = 0;
  resources.resizePending = undefined;
  resources.resizeRunning = false;
  return resources.generation;
};

export const revokeTerminalSessionAuthority = (
  resources: TerminalSessionResources,
): AbortController | undefined => {
  const abort = resources.abort;
  resources.abort = undefined;
  resources.controller = undefined;
  resources.generation += 1;
  resources.inputSequence = 0;
  resources.terminalRevision = undefined;
  resources.resizePending = undefined;
  resources.resizeRunning = false;
  return abort;
};

export const isCurrentTerminalGeneration = (
  resources: TerminalSessionResources,
  generation: number,
  signal: AbortSignal,
): boolean => !signal.aborted && resources.generation === generation;

export const updateTerminalMutationRevision = (
  resources: TerminalSessionResources,
  terminal: LiveTerminalSession,
): void => {
  resources.session = terminal;
  resources.terminalRevision = terminal.revision;
};

export const serializeTerminalMutation = <TValue, TError, TServices>(
  resources: TerminalSessionResources,
  effect: () => Effect.Effect<TValue, TError, TServices>,
): Effect.Effect<TValue, TError, TServices> =>
  resources.mutationSemaphore.withPermit(Effect.suspend(effect));

const maximumPendingTerminalMutations = 16;

export const reserveTerminalMutation = (
  resources: TerminalSessionResources,
): boolean => {
  if (resources.pendingMutations >= maximumPendingTerminalMutations)
    return false;
  resources.pendingMutations += 1;
  return true;
};

export const releaseTerminalMutationReservation = (
  resources: TerminalSessionResources,
): void => {
  resources.pendingMutations = Math.max(0, resources.pendingMutations - 1);
};
