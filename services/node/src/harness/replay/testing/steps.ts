import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import { FIRST_SESSION, type Step } from "./scenarios.js";
import type { TraceEvent } from "./tape/index.js";
import {
  activationFor,
  note,
  type Of,
  type Run,
  sendTurn,
  sessionOf,
  WAIT_LIMIT,
} from "./world.js";

const sendStep = (run: Run, step: Of<"send">) => {
  const input = {
    session: step.session ?? FIRST_SESSION,
    text: step.text,
    turn: step.turn,
  };
  run.rig.trace.add({ do: "send", ...input });
  return sendTurn(run, input);
};

const interruptTurn = (run: Run, turn: string) => {
  const session = run.turnSessions.get(turn);
  const runtimeTurnId = session?.runtimeTurns.get(turn);
  return session === undefined || runtimeTurnId === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          `Turn ${turn} is not running.`,
        ),
      )
    : run.runtime.interruptRunningTurn({
        runtimeTurnId,
        sessionId: session.id,
      });
};

const interruptStep = (run: Run, step: Of<"interrupt">) => {
  run.rig.trace.add({ do: "interrupt", turn: step.turn });
  return interruptTurn(run, step.turn);
};

/** A turn has settled when its stream closes, the last thing the scheduler reports. */
const reached =
  ({ turn, until }: Of<"wait">) =>
  (event: TraceEvent): boolean =>
    event.turn === turn &&
    (until === "settled"
      ? event.saw === "stream" && event.event === "turn-completed"
      : event.saw === until);

const waitFor = (run: Run, wait: Of<"wait">) => {
  /* A turn a native steer joined to the running one settles as that turn does. */
  const step = { ...wait, turn: run.joined.get(wait.turn) ?? wait.turn };
  return run.rig.trace.until(reached(step)).pipe(
    Effect.timeoutOrElse({
      duration: WAIT_LIMIT,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            `The ${run.executorId} executor never reached ${step.until} on ${step.turn}.`,
          ),
        ),
    }),
  );
};

/** A question gets the step's text as its answer; any other request gets one approval. */
const answerApproval = (run: Run, step: Of<"answer">) => {
  const pending = run.rig.answers.get(step.turn);
  if (pending === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        `Turn ${step.turn} asked no approval.`,
      ),
    );
  const asked = run.rig.trace.events.findLast(
    ({ saw, turn }) => saw === "approval" && turn === step.turn,
  );
  run.rig.trace.add({ do: "answer", text: step.text, turn: step.turn });
  return Effect.asVoid(
    Deferred.succeed(
      pending,
      asked?.kind === "question"
        ? { answer: step.text, decision: "answer" }
        : { decision: "approve", forSession: false },
    ),
  );
};

/** Stops the Session's runtime and starts it again on the thread it recorded. */
const restartSession = (run: Run) =>
  Effect.gen(function* () {
    const session = sessionOf(run, FIRST_SESSION);
    const { id, thread } = session;
    if (thread === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "No Session started before the restart.",
        ),
      );
    run.rig.trace.add({ do: "restart", session: id });
    yield* run.runtime.stopSession(id);
    yield* run.runtime.activateSession(
      activationFor(run, session, { kind: "resume", ...thread }),
    );
    yield* run.rig.trace.until(
      (event) => event.saw === "session-started" && event.via === "resume",
    );
  });

/** Hands the input to the running turn, which keeps its work: the path of an executor that declares `steer`. */
const steerNatively = (run: Run, step: Of<"steer">, session: string) =>
  Effect.gen(function* () {
    const runtimeTurnId = run.turnSessions
      .get(step.turn)
      ?.runtimeTurns.get(step.turn);
    const { delivery } = yield* run.runtime.steerRunningTurn({
      commandId: `command_steer_${step.next}`,
      message: step.text,
      runtimeTurnId: runtimeTurnId ?? "",
      sessionId: session,
    });
    run.joined.set(step.next, step.turn);
    run.rig.trace.add({
      saw: "steered",
      session,
      status: delivery,
      turn: step.turn,
    });
    yield* run.world.steered(run.rig.trace);
  });

/**
 * A steer takes the registry's path. Native: the input joins the running
 * turn. Otherwise the fallback sends the new input, then interrupts the
 * running turn. On a turn that has settled the fallback sends nothing: its
 * interrupt comes first, so either path meets the scheduler's refusal, which
 * the trace keeps in place of failing the run.
 */
const steerTurn = (run: Run, step: Of<"steer">) =>
  Effect.gen(function* () {
    const via = yield* run.registry.path(run.executorId, "steer");
    const { next, text, turn } = step;
    const session = run.turnSessions.get(turn)?.id ?? FIRST_SESSION;
    const settled = run.rig.trace.events.some(
      reached({ do: "wait", turn, until: "settled" }),
    );
    run.rig.trace.add({ do: "steer", session, text, turn, via });
    const steer =
      via === "native"
        ? steerNatively(run, step, session)
        : (settled
            ? Effect.void
            : sendTurn(run, { session, text, turn: next })
          ).pipe(Effect.andThen(interruptTurn(run, turn)), Effect.asVoid);
    yield* settled
      ? Effect.matchEffect(steer, {
          onFailure: ({ message }) =>
            note(run, { reason: message, saw: "steer-refused", session, turn }),
          onSuccess: () =>
            Effect.fail(
              makeNodeRuntimeError(
                "frame_invalid",
                `The ${run.executorId} executor steered ${turn}, which had settled.`,
              ),
            ),
        })
      : steer;
  });

/** A fork takes the registry's path: a new Session whose first turn carries the handoff. */
const forkSession = (run: Run, step: Of<"fork">) =>
  Effect.gen(function* () {
    const via = yield* run.registry.path(run.executorId, "fork");
    run.rig.trace.add({
      do: "fork",
      from: FIRST_SESSION,
      session: step.session,
      text: step.text,
      via,
    });
    yield* sendTurn(run, {
      session: step.session,
      text: step.text,
      turn: step.turn,
    });
  });

const act = (run: Run, step: Step): Effect.Effect<void, NodeRuntimeError> => {
  switch (step.do) {
    case "answer":
      return answerApproval(run, step);
    case "fork":
      return forkSession(run, step);
    case "interrupt":
      return Effect.asVoid(interruptStep(run, step));
    case "restart":
      return restartSession(run);
    case "send":
      return sendStep(run, step);
    case "steer":
      return steerTurn(run, step);
    case "wait":
      return waitFor(run, step);
  }
};

/** Every step but a wait adds one driver line; the world places it. */
export const perform = (
  run: Run,
  step: Step,
): Effect.Effect<void, NodeRuntimeError> =>
  step.do === "wait"
    ? act(run, step)
    : Effect.suspend(() => {
        run.acted += 1;
        return run.world.beforeStep(run.rig.trace, run.acted);
      }).pipe(Effect.andThen(Effect.suspend(() => act(run, step))));
