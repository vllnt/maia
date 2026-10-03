import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
  Cockpit,
  CockpitError,
  LifecycleAction,
  LifecycleRequest,
} from "@maiaos/client-core/cockpit";
import { Effect, Result } from "effect";

import { launchEffect } from "../../platform/runtime";

import { codeLabel } from "./lists";
import { ConfirmAction } from "./overlays";

type Phase =
  | { readonly kind: "preparing" }
  | {
      readonly kind: "ready";
      readonly request: LifecycleRequest;
      readonly unknown: boolean;
    }
  | { readonly kind: "running"; readonly request: LifecycleRequest };

/** Each action's button, its question, what happens and its notices. */
const COPY: Readonly<
  Record<
    LifecycleAction,
    {
      readonly button: string;
      readonly done: string;
      readonly effect: string;
      readonly title: string;
    }
  >
> = {
  archive: {
    button: "Archive",
    done: "Archived.",
    effect: "stops; its work is committed to its branch, which is kept.",
    title: "Archive Session?",
  },
  resume: {
    button: "Resume",
    done: "Resumed.",
    effect: "starts again.",
    title: "Resume Session?",
  },
  stop: {
    button: "Stop",
    done: "Stopped.",
    effect: "stops. Queued messages are dropped; you can resume it later.",
    title: "Stop Session?",
  },
};

const refusal = (action: LifecycleAction, error: CockpitError) =>
  `Couldn’t ${action} (${error.code ?? error.reason}).`;

const detail = (action: LifecycleAction, target: string, phase: Phase) => {
  if (phase.kind === "ready" && phase.unknown)
    return `Not sure the last ${action} went through. ${codeLabel(action)} again to retry safely.`;
  return `${target} ${COPY[action].effect}`;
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
  const owner = useRef(cockpit);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (owner.current !== cockpit) close();
  }, [cockpit, owner]);
  const [phase, setPhase] = usePrepared({
    action,
    cockpit,
    onRefused: (error) => {
      onNotice(refusal(action, error));
      onClose();
    },
    sessionId,
  });
  const confirm = () => {
    if (phase.kind !== "ready" || cockpit !== owner.current) return;
    const { request } = phase;
    setPhase({ kind: "running", request });
    launchEffect(Effect.result(owner.current.lifecycle(request)), {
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
            ? COPY[action].done
            : refusal(action, result.failure),
        );
        onClose();
      },
    });
  };
  return (
    <ConfirmAction
      action={COPY[action].button}
      detail={detail(action, target, phase)}
      onCancel={onClose}
      onConfirm={confirm}
      title={COPY[action].title}
    />
  );
}
