import { useEffect, useEffectEvent, useState } from "react";

import type {
  Cockpit,
  CockpitError,
  StopRequest,
} from "@maiaos/client-core/cockpit";
import { Effect, Result } from "effect";

import { launchEffect } from "../../../platform/runtime";
import { ConfirmAction } from "../overlays";

type Phase =
  | { readonly kind: "preparing" }
  | {
      readonly kind: "ready";
      readonly request: StopRequest;
      readonly unknown: boolean;
    }
  | { readonly kind: "running"; readonly request: StopRequest };

const refusal = (sessionId: string, error: CockpitError) =>
  `The Node did not stop ${sessionId} (${error.code ?? error.reason}).`;

const stopDetail = (target: string, phase: Phase): string => {
  if (phase.kind === "preparing") return `Preparing the stop of ${target}…`;
  const { kind, request } = phase;
  const unknown = kind === "ready" && phase.unknown;
  return `Stop ${target} at revision ${request.expectedRevision} (command ${request.commandId}). Queued turns fail, a running turn settles with an unknown outcome, and the Session can resume later.${unknown ? " The last attempt has an unknown outcome; this repeats the same command." : ""}`;
};

/**
 * Prepares the stop when the dialog opens, shows the exact revision and
 * command, and runs that request. After an unknown outcome the dialog stays
 * open and a retry repeats the same command; closing it drops the request.
 */
export function StopConfirm({
  cockpit,
  onClose,
  onNotice,
  sessionId,
  target,
}: {
  readonly cockpit: Cockpit;
  readonly onClose: () => void;
  readonly onNotice: (notice: string) => void;
  readonly sessionId: string;
  readonly target: string;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "preparing" });
  const unprepared = useEffectEvent((error: CockpitError) => {
    onNotice(refusal(sessionId, error));
    onClose();
  });
  useEffect(
    () =>
      launchEffect(Effect.result(cockpit.prepareStop(sessionId)), {
        onExit: (exit) => {
          if (exit._tag !== "Success") return;
          if (Result.isSuccess(exit.value))
            setPhase({
              kind: "ready",
              request: exit.value.success,
              unknown: false,
            });
          else unprepared(exit.value.failure);
        },
      }),
    [cockpit, sessionId],
  );
  const confirm = () => {
    if (phase.kind !== "ready") return;
    const { request } = phase;
    setPhase({ kind: "running", request });
    launchEffect(Effect.result(cockpit.stop(request)), {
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
            ? `Stopped ${sessionId} (receipt ${result.success.receipt.receiptId}).`
            : refusal(sessionId, result.failure),
        );
        onClose();
      },
    });
  };
  const unknown = phase.kind === "ready" && phase.unknown;
  return (
    <ConfirmAction
      action={unknown ? "Retry stop" : "Stop Session"}
      detail={stopDetail(target, phase)}
      onCancel={onClose}
      onConfirm={confirm}
    />
  );
}
