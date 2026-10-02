import { useEffect, useEffectEvent, useState } from "react";

import type {
  Cockpit,
  CockpitError,
  LifecycleAction,
  LifecycleRequest,
} from "@maiaos/client-core/cockpit";
import { Effect, Result } from "effect";

import { launchEffect } from "../../platform/runtime";

import { ConfirmAction } from "./overlays";

type Phase =
  | { readonly kind: "preparing" }
  | {
      readonly kind: "ready";
      readonly request: LifecycleRequest;
      readonly unknown: boolean;
    }
  | { readonly kind: "running"; readonly request: LifecycleRequest };

/** What each action does, its button and its past tense. */
const COPY: Readonly<
  Record<
    LifecycleAction,
    { readonly button: string; readonly done: string; readonly effect: string }
  >
> = {
  archive: {
    button: "Archive Session",
    done: "Archived",
    effect:
      "The Session stops, its uncommitted work is committed to its branch (kept), and its worktree is removed after a delay. Merging stays with you.",
  },
  resume: {
    button: "Resume Session",
    done: "Resumed",
    effect:
      "The Session starts again on its recorded vendor thread when it has one.",
  },
  stop: {
    button: "Stop Session",
    done: "Stopped",
    effect:
      "Queued turns fail, a running turn settles with an unknown outcome, and the Session can resume later.",
  },
};

const refusal = (
  action: LifecycleAction,
  sessionId: string,
  error: CockpitError,
) => `The Node did not ${action} ${sessionId} (${error.code ?? error.reason}).`;

const detail = (action: LifecycleAction, target: string, phase: Phase) => {
  if (phase.kind === "preparing") return `Preparing to ${action} ${target}…`;
  const { kind, request } = phase;
  const unknown = kind === "ready" && phase.unknown;
  return `${COPY[action].button} ${target} at revision ${request.expectedRevision} (command ${request.commandId}). ${COPY[action].effect}${unknown ? " The last attempt has an unknown outcome; this repeats the same command." : ""}`;
};

/** Prepares the request when the dialog opens; a refusal closes it. */
const usePrepared = ({
  action,
  cockpit,
  onRefused,
  sessionId,
}: {
  readonly action: LifecycleAction;
  readonly cockpit: Cockpit;
  readonly onRefused: (error: CockpitError) => void;
  readonly sessionId: string;
}) => {
  const [phase, setPhase] = useState<Phase>({ kind: "preparing" });
  const refused = useEffectEvent(onRefused);
  useEffect(
    () =>
      launchEffect(Effect.result(cockpit.prepareLifecycle(action, sessionId)), {
        onExit: (exit) => {
          if (exit._tag !== "Success") return;
          if (Result.isSuccess(exit.value))
            setPhase({
              kind: "ready",
              request: exit.value.success,
              unknown: false,
            });
          else refused(exit.value.failure);
        },
      }),
    [action, cockpit, sessionId],
  );
  return [phase, setPhase] as const;
};

/**
 * Prepares a stop, resume or archive when the dialog opens, shows the exact
 * revision and command, and runs that request. After an unknown outcome
 * the dialog stays open and a retry repeats the same command; closing it
 * drops the request.
 */
export function LifecycleConfirm({
  action,
  cockpit,
  onClose,
  onNotice,
  sessionId,
  target,
}: {
  readonly action: LifecycleAction;
  readonly cockpit: Cockpit;
  readonly onClose: () => void;
  readonly onNotice: (notice: string) => void;
  readonly sessionId: string;
  readonly target: string;
}) {
  const [phase, setPhase] = usePrepared({
    action,
    cockpit,
    onRefused: (error) => {
      onNotice(refusal(action, sessionId, error));
      onClose();
    },
    sessionId,
  });
  const confirm = () => {
    if (phase.kind !== "ready") return;
    const { request } = phase;
    setPhase({ kind: "running", request });
    launchEffect(Effect.result(cockpit.lifecycle(request)), {
      onExit: (exit) => {
        if (exit._tag !== "Success") return;
        const result = exit.value;
        if (
          Result.isFailure(result) &&
          result.failure.reason === "outcome_unknown"
        ) {
          setPhase({ kind: "ready", request, unknown: true });
          return;
        }
        onNotice(
          Result.isSuccess(result)
            ? `${COPY[action].done} ${sessionId} (receipt ${result.success.receipt.receiptId}).`
            : refusal(action, sessionId, result.failure),
        );
        onClose();
      },
    });
  };
  const unknown = phase.kind === "ready" && phase.unknown;
  return (
    <ConfirmAction
      action={unknown ? `Retry ${action}` : COPY[action].button}
      detail={detail(action, target, phase)}
      onCancel={onClose}
      onConfirm={confirm}
    />
  );
}
