import { useState } from "react";

import type { RoutineRecord, RoutinesState } from "@maiaos/client-core/records";
import { MAX_AGENT_PAGE_SIZE } from "@maiaos/sdk";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandHandle, CommandState } from "../../../command/index.js";
import { HostProvider } from "../../../host/index.js";
import {
  agentId,
  answerFrom,
  FIXTURE_NODE,
  makeAgent,
  makeFire,
  PROJECT,
  routineId,
} from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import type { TransitionReceipt } from "../operations/index.js";
import {
  activeRoutine,
  inactiveRoutine,
  pauseResult,
  resumeResult,
} from "../testing/transition-result.js";

import {
  agentNamesOf,
  agentOwners,
  isNewer,
  RoutineListView,
  type Transition,
  useNewestRoutine,
  useTransition,
} from "./list.js";

const commandIdOf = (parameters: unknown): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, "commandId"))
    : "";

const node = () =>
  scriptedReads(
    answerWith({
      "routine.pause": (parameters) => ({
        result: pauseResult(commandIdOf(parameters)),
      }),
      "routine.resume": (parameters) => ({
        result: resumeResult(commandIdOf(parameters)),
      }),
    }),
  );

const available = (records: readonly RoutineRecord[]): RoutinesState => ({
  capability: "available",
  generation: 1,
  records,
  refreshing: false,
  truncated: false,
});

const listHtml = (state: RoutinesState) =>
  renderToStaticMarkup(
    <HostProvider value={node().host}>
      <RoutineListView state={state} />
    </HostProvider>,
  );

/** The Routine of the fixture, owned by an Agent of a Project, in a mode. */
const ownedRoutine = (
  project: string,
  agent: string,
  mode: "continue" | "new",
): RoutineRecord => {
  const { executor, ...template } = activeRoutine().template;
  return {
    routine: {
      ...activeRoutine(),
      template: { ...template, agentId: agent, mode, projectId: project },
    },
  };
};

describe("the Routines list", () => {
  it("shows the Agent and the target of each Routine", () => {
    const html = listHtml(
      available([
        { routine: activeRoutine() },
        ownedRoutine(PROJECT, agentId(1), "continue"),
      ]),
    );
    expect(html).toContain("<dt>Agent</dt><dd>None</dd>");
    expect(html).toContain("<dt>Target</dt><dd>New Session per run</dd>");
    expect(html).toContain(`<dt>Agent</dt><dd>${agentId(1)}</dd>`);
    expect(html).toContain("<dt>Target</dt><dd>Agent&#x27;s home Session</dd>");
  });

  it("shows each Routine with its Pause or Resume button", () => {
    const html = listHtml(
      available([
        { fires: [makeFire(1, 1)], routine: activeRoutine() },
        {
          routine: {
            ...inactiveRoutine("paused"),
            id: routineId(2),
            name: "Routine 2",
          },
        },
      ]),
    );
    expect(html).toContain("<h2>Routine 1</h2>");
    expect(html).toContain('aria-label="Pause Routine 1"');
    expect(html).toContain("<h2>Routine 2</h2>");
    expect(html).toContain('aria-label="Resume Routine 2"');
    expect(html).toContain('aria-label="Latest runs"');
  });

  it("says a Node without Routines has none", () => {
    expect(listHtml(available([]))).toContain("No Routines on this Node yet.");
  });

  it("says why there is no list, and shows no button", () => {
    const loading = listHtml({ capability: "loading", generation: 0 });
    expect(loading).toContain("Loading routines");
    const unavailable = listHtml({
      capability: "unavailable",
      generation: 1,
      reason: "unavailable",
    });
    expect(unavailable).toContain("Not on this Node yet");
    expect(unavailable).not.toContain("<button");
    const denied = listHtml({
      capability: "denied",
      generation: 1,
      reason: "denied",
    });
    expect(denied).toContain("Not allowed");
    const offline = listHtml({
      capability: "offline",
      generation: 1,
      reason: "offline",
    });
    expect(offline).toContain("Node not answering");
    expect(`${denied}${offline}`).not.toContain("<button");
  });
});

describe("the Agents whose names the list reads", () => {
  it("are the Agents the Routines name and their Projects, once each and in order", () => {
    expect(
      agentOwners([
        ownedRoutine("project_b", agentId(3), "new"),
        { routine: activeRoutine() },
        ownedRoutine("project_a", agentId(2), "continue"),
        ownedRoutine("project_b", agentId(3), "new"),
      ]),
    ).toEqual({
      agentIds: [agentId(2), agentId(3)],
      projectIds: ["project_a", "project_b"],
    });
  });

  it("are none when no Routine names an Agent", () => {
    const none = { agentIds: [], projectIds: [] };
    expect(agentOwners([{ routine: activeRoutine() }])).toEqual(none);
    expect(agentOwners([])).toEqual(none);
  });
});

const projectIdOf = (parameters: unknown): unknown =>
  parameters !== null && typeof parameters === "object"
    ? Reflect.get(parameters, "projectId")
    : undefined;

describe("the names of the Agents", () => {
  it("are read from agents.list, one page for each Project", async () => {
    const { client, requests } = scriptedReads(
      answerFrom({
        ...FIXTURE_NODE,
        agents: [makeAgent(1), makeAgent(2)],
      }),
    );
    const names = await Effect.runPromise(
      agentNamesOf(client, {
        agentIds: [agentId(1), agentId(2)],
        projectIds: [PROJECT],
      }),
    );
    expect([...names]).toEqual([
      [agentId(1), "Reviewer 1"],
      [agentId(2), "Reviewer 2"],
    ]);
    expect(requests.map(({ method }) => method)).toEqual(["agents.list"]);
    expect(requests[0]?.parameters).toEqual({
      limit: MAX_AGENT_PAGE_SIZE,
      projectId: PROJECT,
    });
  });

  it("keep only the Agents the list names", async () => {
    const { client } = scriptedReads(
      answerFrom({ ...FIXTURE_NODE, agents: [makeAgent(1), makeAgent(2)] }),
    );
    const names = await Effect.runPromise(
      agentNamesOf(client, { agentIds: [agentId(2)], projectIds: [PROJECT] }),
    );
    expect([...names]).toEqual([[agentId(2), "Reviewer 2"]]);
  });

  it("need no read when no Project is named", async () => {
    const { client, requests } = scriptedReads(answerFrom(FIXTURE_NODE));
    const names = await Effect.runPromise(
      agentNamesOf(client, { agentIds: [], projectIds: [] }),
    );
    expect(names.size).toBe(0);
    expect(requests).toHaveLength(0);
  });

  it("are empty when the read fails, and a failed Project keeps the others", async () => {
    const refused = scriptedReads(
      answerFrom(FIXTURE_NODE, { "agents.list": "unsupported_method" }),
    );
    const none = await Effect.runPromise(
      agentNamesOf(refused.client, {
        agentIds: [agentId(1)],
        projectIds: [PROJECT],
      }),
    );
    expect(none.size).toBe(0);
    const { client, requests } = scriptedReads(
      answerWith({
        "agents.list": (parameters) =>
          projectIdOf(parameters) === PROJECT
            ? { result: { items: [makeAgent(1)], method: "agents.list" } }
            : { refusal: "authorization_failed" },
      }),
    );
    const names = await Effect.runPromise(
      agentNamesOf(client, {
        agentIds: [agentId(1)],
        projectIds: ["project_other", PROJECT],
      }),
    );
    expect([...names]).toEqual([[agentId(1), "Reviewer 1"]]);
    expect(requests).toHaveLength(2);
  });
});

/** Renders the hook once and returns the handle it gave that render. */
const transitionHandle = () => {
  const { host, requests } = node();
  const held: { handle?: CommandHandle<Transition, TransitionReceipt> } = {};
  const Probe = () => {
    held.handle = useTransition();
    return null;
  };
  renderToStaticMarkup(
    <HostProvider value={host}>
      <Probe />
    </HostProvider>,
  );
  return { handle: held.handle, requests };
};

describe("a pause or resume", () => {
  it("sends routine.pause with the revision the person saw", async () => {
    const { handle, requests } = transitionHandle();
    handle?.start({
      action: "pause",
      expectedRevision: "7",
      routineId: routineId(1),
    });
    await vi.waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]?.method).toBe("routine.pause");
    expect(requests[0]?.parameters).toMatchObject({
      commandId: expect.stringMatching(/^command_[0-9a-f]{32}$/u),
      expectedRevision: "7",
      routineId: routineId(1),
    });
  });

  it("sends routine.resume with the revision the person saw", async () => {
    const { handle, requests } = transitionHandle();
    handle?.start({
      action: "resume",
      expectedRevision: "2",
      routineId: routineId(1),
    });
    await vi.waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]?.method).toBe("routine.resume");
    expect(requests[0]?.parameters).toMatchObject({
      expectedRevision: "2",
      routineId: routineId(1),
    });
  });
});

describe("the revision of a receipt", () => {
  it("is newer by its number and not by its text", () => {
    expect(isNewer(activeRoutine("10"), activeRoutine("9"))).toBe(true);
    expect(isNewer(activeRoutine("9"), activeRoutine("10"))).toBe(false);
    expect(isNewer(activeRoutine("2"), activeRoutine("2"))).toBe(false);
  });
});

const done = (receipt: TransitionReceipt): CommandState<TransitionReceipt> => ({
  receipt,
  status: "done",
});

/** The Routine the hook shows for the listed one, as the states of the command come in order. */
const shownAfter = (
  listed: ReturnType<typeof activeRoutine>,
  states: readonly CommandState<TransitionReceipt>[],
) => {
  const held: { shown?: ReturnType<typeof activeRoutine> } = {};
  const Probe = () => {
    const [step, setStep] = useState(0);
    const shown = useNewestRoutine(listed, states[step] ?? { status: "idle" });
    if (step < states.length - 1) setStep(step + 1);
    held.shown = shown;
    return null;
  };
  renderToStaticMarkup(<Probe />);
  return held.shown;
};

describe("the Routine a row shows", () => {
  it("is the listed one until a command is confirmed", () => {
    const listed = activeRoutine("1");
    expect(shownAfter(listed, [{ status: "idle" }])).toBe(listed);
    expect(shownAfter(listed, [{ status: "running" }])).toBe(listed);
  });

  it("is the Routine of the receipt while that is newer than the listed one", () => {
    const receipt = pauseResult("command_01", "2");
    expect(shownAfter(activeRoutine("1"), [done(receipt)])).toBe(
      receipt.routine,
    );
  });

  it("is the listed Routine once the list caught up or moved on", () => {
    const receipt = pauseResult("command_01", "2");
    const caughtUp = inactiveRoutine("paused", "2");
    expect(shownAfter(caughtUp, [done(receipt)])).toBe(caughtUp);
    const movedOn = activeRoutine("3");
    expect(shownAfter(movedOn, [done(receipt)])).toBe(movedOn);
  });

  it("keeps the receipt while the next command runs", () => {
    const receipt = pauseResult("command_01", "2");
    expect(
      shownAfter(activeRoutine("1"), [done(receipt), { status: "running" }]),
    ).toBe(receipt.routine);
  });

  it("takes the newer receipt of the next command", () => {
    const paused = pauseResult("command_01", "2");
    const resumed = resumeResult("command_02", "3");
    expect(
      shownAfter(activeRoutine("1"), [
        done(paused),
        { status: "running" },
        done(resumed),
      ]),
    ).toBe(resumed.routine);
  });
});
