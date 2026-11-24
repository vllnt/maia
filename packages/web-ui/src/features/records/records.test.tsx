import {
  type InteractionsState,
  makeAgentsView,
  makeInteractionsView,
  type RecordsState,
  type RoutineRecord,
  type RoutinesState,
} from "@maiaos/client-core/records";
import type { AgentRecord } from "@maiaos/sdk";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../../host/index.js";
import {
  answerFrom,
  EMPTY_NODE,
  FIXTURE_NODE,
  makeFire,
  makeRoutine,
  PROJECT,
  SESSION,
} from "../../testing/fixture-node.js";
import { scriptedReads } from "../../testing/scripted-reads.js";
import { settledState } from "../../testing/settled-state.js";

import { AgentList } from "./agents.js";
import { InteractionList } from "./interactions.js";
import { RoutineList } from "./routines.js";

const reads = (data: typeof FIXTURE_NODE) =>
  scriptedReads(answerFrom(data)).reads;

const inHost = (element: ReactNode) =>
  renderToStaticMarkup(
    <HostProvider value={scriptedReads(answerFrom(EMPTY_NODE)).host}>
      {element}
    </HostProvider>,
  );

const available = <TRecord,>(
  records: readonly TRecord[],
): RecordsState<TRecord> => ({
  capability: "available",
  generation: 1,
  records,
  refreshing: false,
  truncated: false,
});

describe("the Agents list", () => {
  it("shows each Agent with its facts", async () => {
    const state = await settledState<AgentRecord>(reads(FIXTURE_NODE), (emit) =>
      makeAgentsView({ projectId: PROJECT }, emit),
    );
    const html = inHost(<AgentList state={state} />);
    expect(html).toContain("<h2>Reviewer 1</h2>");
    expect(html).toContain("claude-code");
    expect(html).toContain("Review pull requests.");
    expect(html).toContain(
      '<time dateTime="2026-10-02T12:00:00.000Z">2026-10-02 12:00 UTC</time>',
    );
  });

  it("says a Project without Agents has none", () => {
    expect(inHost(<AgentList state={available([])} />)).toContain(
      "No Agents in this Project yet.",
    );
  });
});

const routines = (fires?: RoutineRecord["fires"]): RoutinesState =>
  available([{ fires, routine: makeRoutine(1) }]);

describe("the Routines list", () => {
  it("shows the schedule and the latest runs of a Routine", () => {
    const html = inHost(<RoutineList state={routines([makeFire(1, 1)])} />);
    expect(html).toContain("<h2>Routine 1</h2>");
    expect(html).toContain("*/15 * * * * (UTC)");
    expect(html).toContain('aria-label="Latest runs"');
    expect(html).toContain("started");
    expect(html).toContain("cron");
  });

  it("shows the event an event Routine follows", () => {
    const routine = {
      ...makeRoutine(1),
      schedule: { event: "interaction.answered" },
    };
    const html = inHost(
      <RoutineList state={available([{ fires: [], routine }])} />,
    );
    expect(html).toContain("On event interaction.answered");
  });

  it("shows the instant of a once Routine and the step of an interval Routine", () => {
    const html = (schedule: RoutineRecord["routine"]["schedule"]) =>
      inHost(
        <RoutineList
          state={available([
            { fires: [], routine: { ...makeRoutine(1), schedule } },
          ])}
        />,
      );
    expect(html({ at: "2026-10-05T09:00:00.000Z" })).toContain(
      "Once at 2026-10-05T09:00:00.000Z",
    );
    expect(
      html({ everyMinutes: 90, startsAt: "2026-10-01T06:00:00.000Z" }),
    ).toContain("Every 90 min from 2026-10-01T06:00:00.000Z");
  });

  it("shows only the three latest runs", () => {
    const html = inHost(
      <RoutineList
        state={routines([1, 2, 3, 4, 5].map((value) => makeFire(value, 1)))}
      />,
    );
    expect(html.match(/<li>/gu)).toHaveLength(1 + 3);
  });

  it("says a Routine without runs has none, and one not read yet is not read", () => {
    expect(inHost(<RoutineList state={routines([])} />)).toContain(
      "No runs yet.",
    );
    expect(inHost(<RoutineList state={routines()} />)).toContain(
      "Runs not loaded yet.",
    );
  });

  it("says a Node without Routines has none", () => {
    expect(inHost(<RoutineList state={available([])} />)).toContain(
      "No Routines on this Node yet.",
    );
  });
});

describe("the Interactions list", () => {
  it("shows each Interaction with its status", async () => {
    const state: InteractionsState = await settledState(
      reads(FIXTURE_NODE),
      (emit) =>
        makeInteractionsView({ projectId: PROJECT, sessionId: SESSION }, emit),
    );
    const html = inHost(<InteractionList state={state} />);
    expect(html).toContain("<h2>Progress updates 1</h2>");
    expect(html).toContain("pending");
    expect(html).toContain("Question 1");
  });

  it("names the request a Node that lacks the read must serve", () => {
    const html = inHost(
      <InteractionList
        state={{
          capability: "unavailable",
          generation: 1,
          reason: "unavailable",
        }}
      />,
    );
    expect(html).toContain("Not on this Node yet");
    expect(html).toContain("interaction.list and interaction.show");
  });
});
