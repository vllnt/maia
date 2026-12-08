import { it } from "@effect/vitest";
import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";
import { describe, expect } from "vitest";

import type { BackgroundJobSink } from "./background.js";
import type { ExecutorSessionActivationInput } from "./executor.js";
import { makeConversationRuntimeService } from "./scheduler.js";
import {
  activation,
  conversation,
  type Harness,
  harness,
  turn,
} from "./testing/scheduler-fixture.js";
import type { ConversationWakeSink, QueueConversationWake } from "./wake.js";

/**
 * One Session whose first turn starts a background job. The test drives the
 * job's start and end through the sinks the runtime gave its conversation;
 * `events` records, in order, each wake the Node queued and each settle of
 * the Session's marks.
 */
const backgroundSession = (options: { readonly stoppable: boolean }) =>
  Effect.gen(function* () {
    const state: Harness = yield* harness;
    const pending: Turn[] = [turn];
    const events: string[] = [];
    const stops: string[] = [];
    const sinks = yield* Deferred.make<{
      readonly background: BackgroundJobSink;
      readonly wakes: ConversationWakeSink;
    }>();
    const queueWake: QueueConversationWake = (reported) =>
      Effect.sync(() => {
        events.push(`queued:${reported.key}`);
        const woken: Turn = { ...turn, id: "turn_wake" };
        pending.push(woken);
        return woken;
      });
    const base = activation(state, "turn.completed:answered turn_wake", []);
    const input: ExecutorSessionActivationInput = {
      ...base,
      keepBackgroundMarks: (jobIds) =>
        Effect.sync(() => {
          events.push(`keep:${jobIds.join(",")}`);
        }),
      queueWake,
      turns: {
        ...base.turns,
        claimNext: () => Effect.sync(() => pending.shift()),
      },
    };
    const runtime =
      yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
        {
          executableVersion: "0.153.4",
          openConversation: ({ background, wakes }) =>
            Effect.gen(function* () {
              if (background !== undefined && wakes !== undefined)
                yield* Deferred.succeed(sinks, { background, wakes });
              return {
                ...conversation((request) =>
                  Effect.succeed({
                    requestId: request.requestId,
                    settled: Effect.succeed({
                      responseText: `answered ${request.turnId}`,
                    }),
                  }),
                ),
                ...(options.stoppable
                  ? {
                      stopBackgroundJob: (nativeId: string) =>
                        Effect.sync(() => {
                          stops.push(nativeId);
                        }),
                    }
                  : {}),
              };
            }),
          runtimeName: "test_executor",
        },
        { requestIdFor: (turnId) => `executor.${turnId}` },
      );
    yield* runtime.activateSession(input);
    const { background, wakes } = yield* Deferred.await(sinks);
    return { background, events, runtime, state, stops, wakes };
  });

describe("Session background marks", () => {
  it.effect(
    "drops a mark on an ended job only once the wake that reports its end waits in the queue",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* backgroundSession({ stoppable: true });
          session.events.push("started");
          session.background.started({
            kind: "shell",
            label: "sleep 60",
            nativeId: "task_01",
          });
          session.background.ended("task_01", "completed");
          session.wakes({
            adopted: false,
            jobIds: ["task_01"],
            key: "claude:loop-1",
            text: "[Maia background wake]",
          });
          yield* Deferred.await(session.state.done);
          const started = session.events.indexOf("started");
          const queued = session.events.indexOf("queued:claude:loop-1");
          expect(queued).toBeGreaterThan(started);
          // Until the queue holds the wake turn, every settle keeps the job's mark.
          expect(
            session.events
              .slice(started, queued)
              .filter((event) => event.startsWith("keep:")),
          ).not.toContain("keep:");
          expect(session.events[queued + 1]).toBe("keep:");
        }),
      ),
  );

  it.effect(
    "lists the live jobs and stops one through the harness by its own key",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* backgroundSession({ stoppable: true });
          session.background.started({
            kind: "monitor",
            label: "watch CI",
            nativeId: "turn 1:item/2",
          });
          const listed = yield* session.runtime.listBackgroundJobs?.(
            "session_executor",
          ) ?? Effect.die("The runtime must list background jobs.");
          expect(listed?.stoppable).toBe(true);
          const [job] = listed?.jobs ?? [];
          expect(job).toMatchObject({ kind: "monitor", state: "running" });
          yield* session.runtime.stopBackgroundJob?.({
            jobId: job?.id ?? "",
            sessionId: "session_executor",
          }) ?? Effect.die("The runtime must stop background jobs.");
          expect(session.stops).toEqual(["turn 1:item/2"]);
          expect(
            yield* session.runtime.listBackgroundJobs?.("session_other") ??
              Effect.undefined,
          ).toBeUndefined();
        }),
      ),
  );

  it.effect(
    "refuses a stop a harness does not offer, and a job that does not run",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* backgroundSession({ stoppable: false });
          session.background.started({
            kind: "shell",
            label: "sleep 60",
            nativeId: "exec_1",
          });
          const stop = (jobId: string) =>
            (
              session.runtime.stopBackgroundJob?.({
                jobId,
                sessionId: "session_executor",
              }) ?? Effect.die("The runtime must stop background jobs.")
            ).pipe(
              Effect.flip,
              Effect.map(({ code }) => code),
            );
          expect(yield* stop("exec_1")).toBe("command_not_implemented");
          expect(yield* stop("exec_9")).toBe("resource_not_found");
        }),
      ),
  );
});
