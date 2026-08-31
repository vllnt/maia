import type {
  LiveTerminalSession,
  TerminalCreateResult,
} from "../terminal/terminal-client-port.ts";

export type TerminalCreateProjection =
  | { readonly state: "created"; readonly terminal: LiveTerminalSession }
  | { readonly state: "outcome_unknown" }
  | { readonly state: "unavailable" };

export type TerminalBindingMode = "create" | "latest";

export type TerminalBindingAttemptHandle = {
  readonly controller: AbortController;
  readonly mode: TerminalBindingMode;
  readonly workspaceId: string;
};

export type TerminalCreateCompletion =
  | { readonly state: "bind"; readonly terminal: LiveTerminalSession }
  | { readonly state: "recovery_required" }
  | { readonly state: "unavailable" };

export const projectTerminalCreateResult = (
  result: TerminalCreateResult,
): TerminalCreateProjection => {
  if ("outcome" in result && result.outcome === "outcome_unknown") {
    return { state: "outcome_unknown" };
  }
  if ("outcome" in result && result.outcome === "acknowledged") {
    return { state: "created", terminal: result.terminal };
  }
  return { state: "unavailable" };
};

export const projectTerminalCreateCompletion = (input: {
  readonly aborted: boolean;
  readonly projection: TerminalCreateProjection;
}): TerminalCreateCompletion => {
  if (input.aborted || input.projection.state === "outcome_unknown") {
    return { state: "recovery_required" };
  }
  if (input.projection.state === "created") {
    return { state: "bind", terminal: input.projection.terminal };
  }
  return { state: "unavailable" };
};

export const cancelTerminalBindingAttempt = (
  attempt: TerminalBindingAttemptHandle,
  onCreateRecoveryRequired: (workspaceId: string) => void,
): boolean => {
  const recoveryRequired = attempt.mode === "create";
  if (attempt.mode === "create") {
    onCreateRecoveryRequired(attempt.workspaceId);
  }
  attempt.controller.abort();
  return recoveryRequired;
};

export const isTerminalCreateFenced = (
  fences: readonly string[],
  workspaceId: string,
): boolean => fences.length >= 16 || fences.includes(workspaceId.trim());
