import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  advance,
  agentId,
  makeAgent,
  makeRecordsNode,
  PROJECT,
  recordsLayer,
  type RecordsNode,
  routineId,
} from "../testing/records-node.js";

import {
  RecordsApi,
  type RecordsClient,
  type RecordsService,
} from "./service.js";

const listAgents = { limit: 10, projectId: PROJECT };

const withApi = <TResult>(
  node: RecordsNode,
  body: (api: RecordsService) => Effect.Effect<TResult, unknown>,
  client?: RecordsClient,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* RecordsApi);
    }).pipe(
      Effect.orDie,
      Effect.provide(recordsLayer(node, client)),
      Effect.provide(TestClock.layer()),
    ),
  );

/** The reason a list read failed with. */
const failure = (node: RecordsNode, client?: RecordsClient) =>
  withApi(
    node,
    (api) =>
      api.listAgents(listAgents).pipe(
        Effect.flip,
        Effect.map(({ reason }) => reason),
      ),
    client,
  );

const refusing = (code: string) => {
  const node = makeRecordsNode();
  node.refuse.set("agents.list", code);
  return node;
};

void test("names a Node without the operation unavailable", async () => {
  assert.equal(await failure(refusing("unsupported_method")), "unavailable");
  assert.equal(
    await failure(refusing("command_not_implemented")),
    "unavailable",
  );
});

void test("names a refusal by the credential or role denied", async () => {
  assert.equal(await failure(refusing("authentication_failed")), "denied");
  assert.equal(await failure(refusing("authorization_failed")), "denied");
  assert.equal(await failure(refusing("role_denied")), "denied");
});

void test("names a refusal by the platform bridge denied", async () => {
  const node = makeRecordsNode();
  const client: RecordsClient = {
    ...node.client,
    listAgents: () =>
      Promise.reject(
        new MaiaClientError("cancelled", "Stopped.", {
          cause: { reason: "credential_invalid" },
        }),
      ),
  };
  assert.equal(await failure(node, client), "denied");
});

void test("names a Node that cannot be reached offline", async () => {
  const node = makeRecordsNode();
  const client: RecordsClient = {
    ...node.client,
    listAgents: () =>
      Promise.reject(new MaiaClientError("transport_failure", "Lost.")),
  };
  assert.equal(await failure(node, client), "offline");
});

void test("names a list the Node cannot place scope_mismatch", async () => {
  assert.equal(await failure(refusing("resource_not_found")), "scope_mismatch");
});

void test("reads a record the Node holds and reports one it does not as absent", () => {
  const node = makeRecordsNode();
  node.agents.set(agentId(1), makeAgent(1));
  return withApi(node, (api) =>
    Effect.gen(function* () {
      const present = yield* api.showAgent(agentId(1));
      assert.equal(Option.isSome(present), true);
      assert.equal(
        Option.map(present, ({ agent }) => agent.id).pipe(Option.getOrNull),
        agentId(1),
      );
      assert.equal(Option.isNone(yield* api.showAgent(agentId(2))), true);
      assert.equal(Option.isNone(yield* api.showRoutine(routineId(2))), true);
      assert.equal(
        Option.isNone(yield* api.showInteraction("interaction_9")),
        true,
      );
    }),
  );
});

void test("a refused show is an error, not an absent record", async () => {
  const node = makeRecordsNode();
  node.refuse.set("agents.show", "authorization_failed");
  const reason = await withApi(node, (api) =>
    api.showAgent(agentId(1)).pipe(
      Effect.flip,
      Effect.map(({ reason: why }) => why),
    ),
  );
  assert.equal(reason, "denied");
});

void test("a read the Node answers after 7 seconds still succeeds", () => {
  const node = makeRecordsNode();
  const answer = Promise.withResolvers<boolean>();
  const client: RecordsClient = {
    ...node.client,
    listAgents: (input, options) =>
      answer.promise.then(() => node.client.listAgents(input, options)),
  };
  return withApi(
    node,
    (api) =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(api.listAgents(listAgents));
        yield* advance(7000);
        answer.resolve(true);
        yield* Fiber.join(fiber);
      }),
    client,
  );
});

void test("a read that the Node never answers is offline after 30.5 seconds", () => {
  const node = makeRecordsNode();
  const client: RecordsClient = {
    ...node.client,
    listAgents: () => Effect.runPromise(Effect.never),
  };
  return withApi(
    node,
    (api) =>
      Effect.gen(function* () {
        const answered = { value: false };
        const fiber = yield* Effect.forkChild(
          api.listAgents(listAgents).pipe(
            Effect.flip,
            Effect.tap(() =>
              Effect.sync(() => {
                answered.value = true;
              }),
            ),
          ),
        );
        yield* advance(30_000);
        assert.equal(answered.value, false);
        yield* advance(1000);
        const error = yield* Fiber.join(fiber);
        assert.equal(error.reason, "offline");
      }),
    client,
  );
});

void test("every read carries its own records message ID", () => {
  const node = makeRecordsNode();
  node.agents.set(agentId(1), makeAgent(1));
  return withApi(node, (api) =>
    Effect.gen(function* () {
      yield* api.listAgents(listAgents);
      yield* api.listAgents(listAgents);
      yield* api.showAgent(agentId(1));
      const ids = node.calls.map(({ messageId }) => messageId);
      assert.equal(new Set(ids).size, 3);
      assert.equal(
        ids.every((id) => /^records_[0-9a-f]{32}$/u.test(id)),
        true,
      );
    }),
  );
});
