import { useCallback, useEffect, useMemo, useState } from "react";

import type { Approval, LocalNodeClient } from "@maiaos/sdk";
import { Effect, Queue } from "effect";

import { launchEffect, readOnce, useHost } from "../../host/index.js";
import type { Loaded } from "../../records/index.js";

/** One request as a screen shows it: loading, as the Node holds it, or why there is none (`not_found` when the Node holds no such request). */
export type ApprovalState = Loaded<Approval>;

const LOADING: ApprovalState = { status: "loading" };

/** The signal that makes the next read start now. */
export type Wake = "wake";

/** Where a read reports to, and what makes it read again. */
export type ApprovalSink = {
  readonly emit: (state: ApprovalState) => void;
  readonly wakeups: Queue.Dequeue<Wake>;
};

/** One `approval.show` as the screen's state. */
const readApproval = (
  client: LocalNodeClient,
  approvalId: string,
): Effect.Effect<ApprovalState> =>
  readOnce((options) => client.showApproval({ approvalId }, options)).pipe(
    Effect.match({
      onFailure: (fault): ApprovalState => ({ status: fault }),
      onSuccess: ({ approval }): ApprovalState => ({
        status: "ready",
        value: approval,
      }),
    }),
  );

/**
 * The program behind `useApproval`: it reports `loading`, reads the request,
 * reports what the Node answered, then reads it again each time
 * `sink.wakeups` receives an offer, until interruption ends it. It reads when
 * the person opens the request and after an answer the Node refused, and it
 * does not poll.
 */
export const followApproval = (
  client: LocalNodeClient,
  approvalId: string,
  sink: ApprovalSink,
): Effect.Effect<never> =>
  Effect.sync(() => {
    sink.emit(LOADING);
  }).pipe(
    Effect.andThen(
      readApproval(client, approvalId).pipe(
        Effect.flatMap((state) =>
          Effect.sync(() => {
            sink.emit(state);
          }),
        ),
        Effect.andThen(Queue.take(sink.wakeups)),
        Effect.forever,
      ),
    ),
  );

/** One request, and the way to read it again. */
export type ApprovalRead = {
  /** Reads the request now: the answer the Node refused may mean it changed. */
  readonly reload: () => void;
  readonly state: ApprovalState;
};

/** The request as the Node holds it, read when the component mounts and again on `reload`. */
export const useApproval = (approvalId: string): ApprovalRead => {
  const { client } = useHost();
  const [state, setState] = useState<ApprovalState>(LOADING);
  const wakeups = useMemo(() => Effect.runSync(Queue.sliding<Wake>(1)), []);
  useEffect(
    () =>
      launchEffect(
        followApproval(client, approvalId, { emit: setState, wakeups }),
      ),
    [approvalId, client, wakeups],
  );
  const reload = useCallback(() => {
    Queue.offerUnsafe(wakeups, "wake");
  }, [wakeups]);
  return { reload, state };
};
