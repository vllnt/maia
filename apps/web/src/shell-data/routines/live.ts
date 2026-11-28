"use client";

import { useMemo, useRef, useState } from "react";

import { ROUTINE_AGGREGATE_TYPE } from "@maiaos/protocol";
import type { Routine } from "@maiaos/sdk";
import { Clock, Effect, Option } from "effect";

import {
  type Fault,
  FAULT_MESSAGES,
  followChanges,
  type WriteFailure,
} from "../../connection";
import {
  type LiveSource,
  useCommand,
  useFlow,
  useLiveSource,
} from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import {
  type ConfirmedRoutine,
  type RoutineBoard,
  type RoutineRead,
  type RoutineRequest,
  useRoutineBoard,
} from "../../preview-shell/routines";
import type { FlowState } from "../../preview-shell/skills";

import {
  confirmRoutine,
  findRoutine,
  previewRoutine,
  toggleRoutine,
} from "./commands";
import { routineReceipt, routineReview, toggleReceipt } from "./reviews";

import { routineBoardOf } from "..";

const confirmedOf = (routine: Routine): ConfirmedRoutine => ({
  id: routine.id,
  ...(routine.nextFireAt === undefined
    ? {}
    : { nextRunAt: routine.nextFireAt }),
  revision: routine.revision,
  state: routine.state,
});

const NOTHING_ASKED: WriteFailure = { text: "Nothing to change yet." };

/** Where a direct pause or resume stands, as a flow's step. */
const directStep = (
  state: ReturnType<typeof useCommand<string>>["state"],
): FlowState | undefined => {
  if (state.status === "running") return { step: "confirming" };
  if (state.status === "done") return { step: "done", text: state.value };
  if (state.status === "failed") return { step: "failed", text: state.text };
  return undefined;
};

/** A pause or a resume: a direct compare-and-set; the board shows the Node's answer. */
const useToggle = () => {
  const { confirmed, refresh } = useRoutineBoard();
  const command = useCommand<string>();
  return {
    reset: command.reset,
    run: (routineId: string, kind: "pause" | "resume") => {
      command.run(
        toggleRoutine(routineId, kind).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              confirmed(confirmedOf(result.routine));
            }),
          ),
          Effect.map(toggleReceipt),
        ),
        refresh,
      );
    },
    state: command.state,
  };
};

/** A disable or a run now: the Node's preview, the person's confirmation, then the receipt. */
const usePreviewed = (request: { current?: RoutineRequest }) => {
  const { confirmed, refresh } = useRoutineBoard();
  return useFlow({
    confirm: confirmRoutine,
    onDone: (result) => {
      if (result.method === "routine.disable.confirm")
        confirmed(confirmedOf(result.routine));
      refresh();
    },
    preview: () => {
      const asked = request.current;
      return asked === undefined ||
        (asked.kind !== "disable" && asked.kind !== "run")
        ? Effect.fail(NOTHING_ASKED)
        : previewRoutine(asked.routineId, asked.kind);
    },
    receipt: routineReceipt,
    review: routineReview,
  });
};

/**
 * One Routine change through the Node: pause and resume go at once (a
 * compare-and-set with a receipt), disable and run now through the Node's
 * preview and the person's confirmation. The views show the Node's answer
 * at once and read the Node again.
 */
export const useLiveRoutineChange = (): ChangeFlow<RoutineRequest> => {
  const request = useRef<RoutineRequest | undefined>(undefined);
  const [direct, setDirect] = useState(false);
  const toggle = useToggle();
  const flow = usePreviewed(request);
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      setDirect(next.kind === "pause" || next.kind === "resume");
      if (next.kind === "pause" || next.kind === "resume") {
        flow.onCancel();
        toggle.run(next.routineId, next.kind);
        return;
      }
      toggle.reset();
      flow.onAsk();
    },
    state: (direct ? directStep(toggle.state) : undefined) ?? flow.state,
  };
};

/** The Routine page reads its Routine again at each change of a Routine or a run; every 10 seconds while the change stream is down. */
const PACE = followChanges(
  { types: [ROUTINE_AGGREGATE_TYPE, "routine_fire"] },
  "10 seconds",
);

/** One Routine and its newest runs (`routine.show`), as the Routines views show them. */
const routineSource = (routineId: string): LiveSource<RoutineBoard, Fault> => ({
  ...PACE,
  onDefect: "offline",
  read: Effect.gen(function* () {
    const shown = yield* findRoutine(routineId);
    const now = yield* Clock.currentTimeMillis;
    // No Routine of that id: an empty board, which the page shows as not found.
    if (Option.isNone(shown))
      return routineBoardOf([], [], { last: new Map(), now });
    const { fires, routine } = shown.value;
    const [last] = fires;
    return routineBoardOf([routine], fires, {
      last: new Map(last === undefined ? [] : [[routine.id, last]]),
      now,
    });
  }),
});

/** The Routine page's read of the Node. */
export const useLiveRoutineRead = (routineId: string): RoutineRead => {
  const source = useMemo(() => routineSource(routineId), [routineId]);
  const { state } = useLiveSource(source);
  if (state.status === "ready") return { board: state.value, status: "ready" };
  if (state.status === "failed")
    return { status: "failed", text: FAULT_MESSAGES[state.fault] };
  return { status: "loading" };
};
