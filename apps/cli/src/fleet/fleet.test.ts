import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type { CliNodeResult } from "../local-node/index.js";
import { testEnvironment } from "../testing/cli.js";

import { type Fleet, fleetNodes, holderIn } from "./fleet.js";

const sessionId = `session_${"b".repeat(32)}`;

/** A reach is the Node's own answer to whether it holds the ID. */
type Answer = CliNodeResult<unknown>;

const holds: Answer = { ok: true, value: {} };
const absent: Answer = {
  error: { code: "resource_not_found", message: "No.", retryable: false },
  ok: false,
};
const silent: Answer = {
  error: { code: "node_unavailable", message: "Down.", retryable: true },
  ok: false,
};

const run = <TValue>(
  effect: Effect.Effect<TValue, never, SecureRandom.SecureRandom>,
  environment: readonly (readonly [string, string])[] = [],
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(NodeCrypto.layer),
      Effect.provide(testEnvironment(environment)),
    ),
  );

/** This machine's Node and a registry that lists `names`, or fails with `code`; `reads` counts its reads. */
const fleetOf = (registry: readonly string[] | string, chosen = false) => {
  const reads = { count: 0 };
  const fleet: Fleet<string> = {
    bind: (name) => `reach ${name}`,
    chosen,
    listRemoteNodes: () =>
      Effect.sync(() => {
        reads.count += 1;
        return typeof registry === "string"
          ? {
              error: { code: registry, message: "No.", retryable: false },
              ok: false,
            }
          : { ok: true, value: { nodes: registry.map((name) => ({ name })) } };
      }),
    local: { node: "local", reach: "reach local" },
  };
  return { fleet, reads };
};

const namesOf = (
  result: CliNodeResult<readonly { readonly node: string }[]>,
) => (result.ok ? result.value.map(({ node }) => node) : result.error.code);

void test("a request addresses this machine's Node and every registered one in registry order; --node, no registry or a Session's credential leave one", async () => {
  const every = fleetOf(["alpha", "beta"]);
  const chosen = fleetOf(["alpha"], true);
  const session = fleetOf(["alpha"]);
  const answers = [
    await run(fleetNodes(every.fleet)),
    await run(fleetNodes(chosen.fleet)),
    await run(fleetNodes(fleetOf("unsupported_method").fleet)),
    await run(fleetNodes(fleetOf("internal_error").fleet)),
    await run(fleetNodes(fleetOf(["local"]).fleet)),
    await run(fleetNodes(session.fleet), [["MAIA_SESSION_CREDENTIAL", "x"]]),
  ];
  assert.deepEqual(answers.map(namesOf), [
    ["local", "alpha", "beta"],
    ["local"],
    ["local"],
    "internal_error",
    "invalid_argument",
    ["local"],
  ]);
  assert.deepEqual([chosen.reads.count, session.reads.count], [0, 0]);
});

/** `fleetOf` with a store that pairs `paired`; `reads` counts its reads. */
const withPaired = (
  registry: readonly string[] | string,
  paired: readonly string[],
  chosen = false,
) => {
  const { fleet } = fleetOf(registry, chosen);
  const reads = { count: 0 };
  const listPairedNodes = () =>
    Effect.sync((): CliNodeResult<readonly { readonly name: string }[]> => {
      reads.count += 1;
      return { ok: true, value: paired.map((name) => ({ name })) };
    });
  return { fleet: { ...fleet, listPairedNodes }, reads };
};

void test("paired Nodes follow the registered ones; a name both registered and paired refuses, and --node leaves the store unread", async () => {
  const chosen = withPaired(["alpha"], ["studio"], true);
  const answers = [
    await run(fleetNodes(withPaired(["alpha"], ["studio"]).fleet)),
    await run(fleetNodes(withPaired("unsupported_method", ["studio"]).fleet)),
    await run(fleetNodes(withPaired(["studio"], ["studio"]).fleet)),
    await run(fleetNodes(chosen.fleet)),
  ];
  assert.deepEqual(answers.map(namesOf), [
    ["local", "alpha", "studio"],
    ["local", "studio"],
    "invalid_argument",
    ["local"],
  ]);
  assert.equal(chosen.reads.count, 0);
});

void test("the one holder takes the ID; two holders, a silent Node or none refuse, with each Node's holding", async () => {
  const nodes = ["local", "alpha", "beta"].map((node) => ({
    node,
    reach: node,
  }));
  const search = (answers: Readonly<Record<string, Answer>>) =>
    run(
      holderIn(
        nodes,
        { id: sessionId, kind: "session" },
        {
          choose: "pass --node <name>",
          probe: (reach) => Effect.succeed(answers[reach] ?? absent),
        },
      ),
    );
  const found = await search({ alpha: holds });
  const two = await search({ alpha: holds, beta: holds });
  const down = await search({ beta: silent });
  const none = await search({});
  assert.deepEqual(
    Result.isSuccess(found) ? found.success.node : undefined,
    "alpha",
  );
  assert.deepEqual(
    [two, down, none].map((result) =>
      Result.isFailure(result) ? result.failure.error.code : "found",
    ),
    ["node_ambiguous", "node_unavailable", "resource_not_found"],
  );
  assert.deepEqual(Result.isFailure(two) ? two.failure : undefined, {
    error: {
      code: "node_ambiguous",
      message: `${sessionId} is on 2 Nodes: alpha, beta. Pass --node <name> to choose one.`,
      retryable: false,
    },
    holdings: [
      { node: "local", state: "absent" },
      { node: "alpha", state: "holds" },
      { node: "beta", state: "holds" },
    ],
  });
});
