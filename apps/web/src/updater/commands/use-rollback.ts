"use client";

import { useCallback, useMemo, useReducer } from "react";

import { Effect } from "effect";

import type { Connection } from "../../connection";
import { useHost } from "../../host";

import {
  confirmRollback,
  previewRollback,
  type RollbackPreview,
} from "./commands";
import {
  isBusy,
  nextRollback,
  NO_ROLLBACK,
  type RollbackEvent,
  type RollbackFlow,
} from "./rollback";

/** What a screen does with a rollback: where it stands, and the three presses that move it. */
export type Rollback = {
  /** Ask the Node for the preview; the confirmation dialog opens on its answer. */
  readonly ask: () => void;
  /** The person shuts the dialog or the notice that follows. */
  readonly cancel: () => void;
  /** The person confirms the previewed rollback. */
  readonly confirm: (preview: RollbackPreview) => void;
  readonly flow: RollbackFlow;
};

const refusal = ({ text }: { readonly text: string }): RollbackEvent => ({
  text,
  type: "refused",
});

/** The event a preview ends in: the Node's preview, or its refusal. */
const previewed = (node: string) =>
  Effect.match(previewRollback(node), {
    onFailure: refusal,
    onSuccess: (preview): RollbackEvent => ({ preview, type: "previewed" }),
  });

/** The event a confirmation ends in, after `onRequested` ran for a request the Node took. */
const confirmed = (preview: RollbackPreview, onRequested: () => void) =>
  confirmRollback(preview).pipe(
    Effect.tap(() => Effect.sync(onRequested)),
    Effect.match({
      onFailure: refusal,
      onSuccess: (receipt): RollbackEvent => ({ receipt, type: "answered" }),
    }),
  );

/** The call that runs a program of the page's runtime and hands its event to the reducer. */
const useSend = (dispatch: (event: RollbackEvent) => void) => {
  const { runtime } = useHost();
  return useCallback(
    (program: Effect.Effect<RollbackEvent, never, Connection>) => {
      runtime.runFork(
        program.pipe(
          Effect.flatMap((event) =>
            Effect.sync(() => {
              dispatch(event);
            }),
          ),
        ),
      );
    },
    [dispatch, runtime],
  );
};

/**
 * Runs the rollback of one Node: preview, a confirmation by the person, then
 * confirm. `onRequested` runs after the Node took the request, so the screen
 * reads the state again.
 */
export const useRollback = (
  node: string,
  onRequested: () => void,
): Rollback => {
  const [flow, dispatch] = useReducer(nextRollback, NO_ROLLBACK);
  const send = useSend(dispatch);
  const ask = useCallback(() => {
    if (isBusy(flow) || flow.step === "review") return;
    dispatch({ type: "asked" });
    send(previewed(node));
  }, [flow, node, send]);
  const confirm = useCallback(
    (preview: RollbackPreview) => {
      dispatch({ type: "confirmed" });
      send(confirmed(preview, onRequested));
    },
    [onRequested, send],
  );
  const cancel = useCallback(() => {
    dispatch({ type: "cancelled" });
  }, []);
  return useMemo(
    () => ({ ask, cancel, confirm, flow }),
    [ask, cancel, confirm, flow],
  );
};
