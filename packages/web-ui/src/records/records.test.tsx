import {
  type AgentsState,
  makeAgentsView,
  makeRoutinesView,
  type RoutinesState,
} from "@maiaos/client-core/records";
import type { AgentRecord } from "@maiaos/sdk";
import { Effect, Queue } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../host/index.js";
import {
  answerFrom,
  FIXTURE_NODE,
  type FixtureData,
  makeAgent,
  makeFire,
  PROJECT,
  routineId,
} from "../testing/fixture-node.js";
import { scriptedReads } from "../testing/scripted-reads.js";
import { settledState } from "../testing/settled-state.js";

import { FaultNotice } from "./notice.js";
import { RecordsPanel } from "./panel.js";
import { history } from "./use-routines.js";

const REFERENCES = { agents: ["#401", "#402"] };
const HOST = scriptedReads(() => ({ silence: true })).host;

const nodeReads = (
  data: FixtureData,
  refusals: Readonly<Record<string, string>> = {},
) => scriptedReads(answerFrom(data, refusals)).reads;

/** What the Agents screen's panel shows for a state, with each Agent as one row. */
const agentsHtml = (reads: ReturnType<typeof nodeReads>, state: AgentsState) =>
  renderToStaticMarkup(
    <HostProvider value={{ ...HOST, reads, references: REFERENCES }}>
      <RecordsPanel label="agents" state={state} surface="agents">
        {({ records }) => (
          <ul>
            {records.map(({ id, spec }) => (
              <li key={id}>{spec.name}</li>
            ))}
          </ul>
        )}
      </RecordsPanel>
    </HostProvider>,
  );

const agentsOf = async (
  data: FixtureData,
  refusals: Readonly<Record<string, string>> = {},
) => {
  const reads = nodeReads(data, refusals);
  const state = await settledState<AgentRecord>(reads, (emit) =>
    makeAgentsView({ projectId: PROJECT }, emit),
  );
  return { html: agentsHtml(reads, state), reads, state };
};

describe("the capability states of a records panel", () => {
  it("shows the Agents of an available view", async () => {
    const { html, state } = await agentsOf(FIXTURE_NODE);
    expect(state.capability).toBe("available");
    expect(html).toContain("<li>Reviewer 1</li>");
  });

  it("shows an unavailable read as not on this Node, names the request and shows no rows", async () => {
    const { html, state } = await agentsOf(FIXTURE_NODE, {
      "agents.list": "unsupported_method",
    });
    expect(state.capability).toBe("unavailable");
    expect(html).toContain("Not on this Node yet");
    expect(html).toContain("The Node must serve agents.list and agents.show.");
    expect(html).toContain("Tracked in #401, #402.");
    expect(html).not.toContain("<li");
    expect(html).not.toContain("Reviewer");
  });

  it("shows a denied read as not allowed and shows no rows", async () => {
    const { html, state } = await agentsOf(FIXTURE_NODE, {
      "agents.list": "authorization_failed",
    });
    expect(state.capability).toBe("denied");
    expect(html).toContain("Not allowed");
    expect(html).not.toContain("<li");
  });

  it("shows a Node that does not answer as offline and shows no rows", async () => {
    const { reads } = scriptedReads(() => ({ silence: true }));
    const state = await settledState<AgentRecord>(reads, (emit) =>
      makeAgentsView({ projectId: PROJECT }, emit),
    );
    expect(state.capability).toBe("offline");
    const html = agentsHtml(reads, state);
    expect(html).toContain("Node not answering");
    expect(html).not.toContain("<li");
  });

  it("shows loading before the first answer", () => {
    const html = agentsHtml(nodeReads(FIXTURE_NODE), {
      capability: "loading",
      generation: 0,
    });
    expect(html).toContain("Loading agents");
  });

  it("says a reloaded snapshot was read again, and why", () => {
    const html = agentsHtml(nodeReads(FIXTURE_NODE), {
      capability: "available",
      generation: 3,
      records: [makeAgent(1)],
      refreshing: false,
      reloaded: true,
      reloadReason: "instance-changed",
      truncated: false,
    });
    expect(html).toContain("The Node restarted, so the list was read again.");
    expect(html).toContain("<li>Reviewer 1</li>");
  });

  it("says a long list was cut", () => {
    const html = agentsHtml(nodeReads(FIXTURE_NODE), {
      capability: "available",
      generation: 1,
      records: [makeAgent(1)],
      refreshing: false,
      truncated: true,
    });
    expect(html).toContain(
      "Showing the first 500 agents. The Node holds more.",
    );
  });
});

describe("the words of a read that failed", () => {
  it.each([
    ["denied", "Not allowed"],
    ["not_found", "Not found"],
    ["offline", "Node not answering"],
    ["unavailable", "Not on this Node yet"],
  ] as const)("words a %s read %s", (fault, title) => {
    const html = renderToStaticMarkup(
      <FaultNotice fault={fault} unavailable="The Node must serve a read." />,
    );
    expect(html).toContain(`data-state="${fault}"`);
    expect(html).toContain(`<p class="notice-title">${title}</p>`);
  });

  it("does not word a record the Node does not hold as a Node that does not answer", () => {
    const html = renderToStaticMarkup(
      <FaultNotice
        fault="not_found"
        unavailable="The Node must serve a read."
      />,
    );
    expect(html).not.toContain("Node not answering");
    expect(html).toContain("may have been removed");
  });
});

describe("the fire history of the Routines", () => {
  it("reads routine.show for the listed Routines once the list has loaded", async () => {
    const data = {
      ...FIXTURE_NODE,
      fires: { [routineId(1)]: [makeFire(1, 1)] },
    };
    const reads = nodeReads(data);
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const states = yield* Queue.unbounded<RoutinesState>();
        const view = yield* makeRoutinesView({}, (next) => {
          Queue.offerUnsafe(states, next);
        });
        yield* view.load;
        yield* Effect.repeat(Queue.take(states), {
          until: (next) => next.capability === "available" && !next.refreshing,
        });
        yield* Effect.forkScoped(history(view));
        return yield* Effect.repeat(Queue.take(states), {
          until: (next) =>
            next.capability === "available" &&
            next.records.every(({ fires }) => fires !== undefined),
        });
      }).pipe(Effect.scoped, Effect.provide(reads.layer)),
    );
    if (state.capability !== "available") throw new Error("Expected records.");
    expect(state.records.map(({ fires }) => fires?.length)).toEqual([1]);
  });
});
