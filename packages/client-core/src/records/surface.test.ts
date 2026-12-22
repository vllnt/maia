import assert from "node:assert/strict";
import test from "node:test";

import { Effect, type Scope } from "effect";

import { makeAgentsView } from "./agents.js";
import { makeInteractionsView } from "./interactions.js";
import { makeRoutinesView } from "./routines.js";
import { type RecordsSurface, runtimeRequest } from "./surface.js";
import {
  agentId,
  collector,
  interactionId,
  makeRecordsNode,
  PROJECT,
  routineId,
  run,
  SESSION,
} from "./testing/records-node.js";
import type { RecordsApi } from "./view/index.js";

void test("names the operations a surface needs, with the references the caller passes", () => {
  assert.deepEqual(runtimeRequest("agents"), {
    operations: ["agents.list", "agents.show"],
    references: [],
    surface: "agents",
    text: "The Node must serve agents.list and agents.show.",
  });
  const request = runtimeRequest("routines", ["#101", "#102"]);
  assert.deepEqual(request.references, ["#101", "#102"]);
  assert.equal(
    request.text,
    "The Node must serve routine.list and routine.show. Tracked in #101, #102.",
  );
  assert.deepEqual(runtimeRequest("interactions").operations, [
    "interaction.list",
    "interaction.show",
  ]);
});

type Capability = { readonly capability: string };

type Probe = {
  /** A record the view rereads; the Node holds none, so the read is `show` alone. */
  readonly id: string;
  readonly make: (emit: (state: Capability) => void) => Effect.Effect<
    {
      readonly load: Effect.Effect<void>;
      readonly reread: (ids: readonly string[]) => Effect.Effect<boolean>;
    },
    never,
    RecordsApi | Scope.Scope
  >;
};

const probes: Readonly<Record<RecordsSurface, Probe>> = {
  agents: {
    id: agentId(1),
    make: (emit) => makeAgentsView({ projectId: PROJECT }, emit),
  },
  interactions: {
    id: interactionId(1),
    make: (emit) =>
      makeInteractionsView({ projectId: PROJECT, sessionId: SESSION }, emit),
  },
  routines: {
    id: routineId(1),
    make: (emit) => makeRoutinesView({ projectId: PROJECT }, emit),
  },
};

/** The Node operations a surface's view issued to list, then to reread one record. */
const issued = async (surface: RecordsSurface) => {
  const node = makeRecordsNode();
  const probe = probes[surface];
  await run(
    node,
    Effect.gen(function* () {
      const states = yield* collector<Capability>();
      const view = yield* probe.make(states.emit);
      yield* view.load;
      yield* states.next(({ capability }) => capability === "available");
      yield* view.reread([probe.id]);
    }),
  );
  return node.calls.map(({ method }) => method);
};

void test("each view issues exactly the operations its surface names", async () => {
  const surfaces: readonly RecordsSurface[] = [
    "agents",
    "interactions",
    "routines",
  ];
  const results = await Promise.all(
    surfaces.map(async (surface) => ({
      methods: await issued(surface),
      surface,
    })),
  );
  results.forEach(({ methods, surface }) => {
    assert.deepEqual(methods, runtimeRequest(surface).operations, surface);
  });
});
