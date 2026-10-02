import { type RefObject, useRef } from "react";

import type {
  Cockpit,
  CockpitError,
  StopRequest,
} from "@maiaos/client-core/cockpit";
import { Effect } from "effect";

import { launchEffect } from "../../platform/runtime";

const refusal = (sessionId: string, error: CockpitError) =>
  error.reason === "outcome_unknown"
    ? `Stopping ${sessionId} has an unknown outcome; stop again to repeat the same command.`
    : `The Node did not stop ${sessionId} (${error.code ?? error.reason}).`;

/** Keeps an uncertain request so stopping again repeats that command. */
const stopOnce = (
  cockpit: Cockpit,
  pending: Map<string, StopRequest>,
  sessionId: string,
) =>
  Effect.gen(function* () {
    const request =
      pending.get(sessionId) ?? (yield* cockpit.prepareStop(sessionId));
    pending.set(sessionId, request);
    const result = yield* cockpit.stop(request);
    pending.delete(sessionId);
    return `Stopped ${sessionId} (receipt ${result.receipt.receiptId}).`;
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        if (error.reason !== "outcome_unknown") pending.delete(sessionId);
        return refusal(sessionId, error);
      }),
    ),
  );

/** Stops a Session after a person confirmed the exact target. */
export function useStop(
  api: RefObject<Cockpit | undefined>,
  onNotice: (notice: string) => void,
) {
  const pending = useRef(new Map<string, StopRequest>());
  return (sessionId: string) => {
    const cockpit = api.current;
    if (cockpit === undefined) return;
    launchEffect(stopOnce(cockpit, pending.current, sessionId), {
      onExit: (exit) => {
        if (exit._tag === "Success") onNotice(exit.value);
      },
    });
  };
}
