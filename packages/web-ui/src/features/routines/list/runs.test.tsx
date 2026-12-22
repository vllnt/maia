import { Effect, Queue } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { makeFire, routineId } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../testing/scripted-transport.js";
import type { RoutineRun } from "../operations/index.js";

import { RunsView } from "./runs.js";
import { followRuns, type RunsState } from "./use-runs.js";

const CHOICES = [
  { id: routineId(1), name: "Routine 1" },
  { id: routineId(2), name: "Routine 2" },
];

const UPDATED_AT = "2026-10-02T12:05:30.000Z";

const ready = (items: readonly RoutineRun[], truncated = false): RunsState => ({
  status: "ready",
  value: { items, truncated, updatedAt: UPDATED_AT },
});

const viewHtml = (
  state: RunsState,
  { choices = CHOICES, routineId: chosen = "" } = {},
) =>
  renderToStaticMarkup(
    <RunsView
      choices={choices}
      onFilter={vi.fn()}
      routineId={chosen}
      state={state}
    />,
  );

/** The first state the program of the hook reports after `loading`, for a Node scripted by `script`. */
const firstRead = (script: Script) => {
  const { host } = scriptedReads(answerWith(script));
  return Effect.runPromise(
    Effect.gen(function* () {
      const states = yield* Queue.unbounded<RunsState>();
      yield* Effect.forkScoped(
        followRuns(host.request, undefined, (state) => {
          Queue.offerUnsafe(states, state);
        }),
      );
      return yield* Effect.repeat(Queue.take(states), {
        until: ({ status }) => status !== "loading",
      });
    }).pipe(Effect.scoped),
  );
};

const { sessionId, turnId, ...unlaunched } = makeFire(2, 2);

const FAILED: RoutineRun = {
  ...unlaunched,
  failureReason: "runtime-unavailable",
  outcome: "failed",
  reason: "launch_failed",
  triggerKind: "event",
};

describe("the runs of the runs screen", () => {
  it("shows loading before the first answer, with the filter and no runs", () => {
    const html = viewHtml({ status: "loading" });
    expect(html).toContain("Loading runs");
    expect(html).toContain("<span>Routine</span>");
    expect(html).not.toContain("<li");
  });

  it("says a Node without runs has none", () => {
    expect(viewHtml(ready([]))).toContain("No runs yet.");
  });

  it("shows each run with its Routine, outcome, trigger and times", () => {
    const html = viewHtml(
      ready([
        { ...makeFire(1, 1), turnState: "completed" },
        { ...makeFire(3, 1), triggerKind: "manual" },
      ]),
    );
    expect(html).toContain('<p class="run-routine">Routine 1</p>');
    expect(html).toContain("<dt>Outcome</dt><dd>started</dd>");
    expect(html).toContain("<dt>Trigger</dt><dd>cron</dd>");
    expect(html).toContain("<dt>Trigger</dt><dd>manual</dd>");
    expect(html).toContain("<dt>Turn</dt><dd>completed</dd>");
    expect(html).toContain(
      '<time dateTime="2026-10-02T12:00:00.000Z">2026-10-02 12:00 UTC</time>',
    );
    expect(html).toContain("<dt>Session</dt><dd>session_01</dd>");
    expect(html).toContain('data-outcome="started"');
  });

  it("shows the reason, the failure and the missed slots of a run that has them", () => {
    const html = viewHtml(ready([{ ...FAILED, missed: 3 }]));
    expect(html).toContain("<dt>Outcome</dt><dd>failed</dd>");
    expect(html).toContain("<dt>Trigger</dt><dd>event</dd>");
    expect(html).toContain("<dt>Reason</dt><dd>launch_failed</dd>");
    expect(html).toContain("<dt>Failure</dt><dd>runtime-unavailable</dd>");
    expect(html).toContain("<dt>Missed slots</dt><dd>3</dd>");
    expect(html).not.toContain("<dt>Session</dt>");
    expect(html).not.toContain("<dt>Turn</dt>");
  });

  it("names a Routine the list does not hold by its id", () => {
    const html = viewHtml(ready([makeFire(1, 1)]), { choices: [] });
    expect(html).toContain(`<p class="run-routine">${routineId(1)}</p>`);
  });
});

describe("the status line and the filter of the runs screen", () => {
  it("says when the Node last answered, outside a live region because it changes on every read", () => {
    const html = viewHtml(ready([]));
    expect(html).toContain('<p class="runs-status">Updated 12:05:30 UTC</p>');
    expect(html).not.toContain("aria-live");
    expect(viewHtml({ status: "loading" })).toContain(
      '<p class="runs-status"></p>',
    );
  });

  it("says the Node holds more runs than the screen shows", () => {
    expect(viewHtml(ready([makeFire(1, 1)], true))).toContain(
      "Showing the newest 50 runs. The Node holds more.",
    );
  });

  it("lists every Routine in the filter and selects the chosen one", () => {
    const html = viewHtml(ready([]), { routineId: routineId(2) });
    expect(html).toContain('<option value="">All Routines</option>');
    expect(html).toContain(
      `<option value="${routineId(1)}">Routine 1</option>`,
    );
    expect(html).toMatch(
      new RegExp(
        `<option value="${routineId(2)}" selected="">Routine 2</option>`,
        "u",
      ),
    );
  });

  it("offers only every Routine when the list holds none", () => {
    const html = viewHtml(ready([]), { choices: [] });
    expect(html).toContain(
      '<option value="" selected="">All Routines</option>',
    );
    expect(html.match(/<option/gu)).toHaveLength(1);
  });
});

describe("the runs of a Node that cannot serve them", () => {
  it("names routine.runs for a Node that lacks it, and shows no runs", async () => {
    const state = await firstRead({
      "routine.runs": { refusal: "unsupported_method" },
    });
    expect(state.status).toBe("unavailable");
    const html = viewHtml(state);
    expect(html).toContain("Not on this Node yet");
    expect(html).toContain("The Node must serve routine.runs.");
    expect(html).not.toContain("run-list");
  });

  it("says a refused read is not allowed", async () => {
    const state = await firstRead({
      "routine.runs": { refusal: "authorization_failed" },
    });
    expect(viewHtml(state)).toContain("Not allowed");
  });

  it("says a Node that does not answer is not answering", async () => {
    const state = await firstRead({ "routine.runs": { silence: true } });
    expect(viewHtml(state)).toContain("Node not answering");
  });
});
