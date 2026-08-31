import type { TerminalSessionViewEvent } from "./terminal-session-machine";
import {
  revokeTerminalSessionAuthority,
  type TerminalSessionResourceRef,
} from "./terminal-session-resources";

export type TerminalSessionRecoveryReason =
  | "event-resync-required"
  | "mutation-outcome-unknown"
  | "output-resync-required";

export const isTerminalOutputRecovery = (
  reason: TerminalSessionRecoveryReason | undefined,
): boolean => reason === "output-resync-required";

export const terminalRecoveryDetail = (
  reason: TerminalSessionRecoveryReason,
): string => {
  switch (reason) {
    case "event-resync-required":
      return "A durable terminal event gap requires recovery. Input remains fenced because observer resync is unavailable.";
    case "mutation-outcome-unknown":
      return "A terminal mutation outcome is unknown. Input remains fenced because mutation reconcile is unavailable.";
    case "output-resync-required":
      return "The bounded renderer could not accept a complete output batch. Reload durable output in this pane before requesting input control.";
  }
};

export type TerminalRecoveryInput = {
  readonly onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => void;
  readonly resources: TerminalSessionResourceRef;
  readonly send: (event: TerminalSessionViewEvent) => void;
  readonly setDetail: (detail: string) => void;
};

export const fenceTerminalSession = (
  input: TerminalRecoveryInput,
  reason: TerminalSessionRecoveryReason,
  detail: string,
): void => {
  const abort = revokeTerminalSessionAuthority(input.resources.current);
  input.onRecoveryRequired(reason);
  input.send({ type: "markStale" });
  input.setDetail(detail);
  abort?.abort();
};

export const markTerminalSessionStale = (
  input: Omit<TerminalRecoveryInput, "onRecoveryRequired">,
  detail: string,
): void => {
  const abort = revokeTerminalSessionAuthority(input.resources.current);
  input.send({ type: "markStale" });
  input.setDetail(detail);
  abort?.abort();
};
