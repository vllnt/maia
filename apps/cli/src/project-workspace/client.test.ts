import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  makeCliNodeOperations,
  outcomeCanBeAmbiguous,
  runLazyNodeDependency,
} from "../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../testing/cli.js";

import { makeProjectWorkspaceClient } from "./client.js";

const {
  attachWorkspaceMembership,
  attachWorkspaceRepository,
  registerProject,
} = makeProjectWorkspaceClient(makeCliNodeOperations());
const { runDiscoveryOperation } = makeCliNodeOperations({
  discoveryOptions: {},
});
const { configureWorkspaceExecution, showWorkspaceExecution } =
  makeProjectWorkspaceClient(makeCliNodeOperations());

void test("keeps mutation recovery only for explicit unknown outcomes", () => {
  const remote = new MaiaClientError("remote_error", "remote failure", {
    remoteError: {
      code: "storage_failed",
      message: "The mutation response is unavailable.",
      retryable: true,
    },
  });
  const deadline = new MaiaClientError(
    "deadline_exceeded",
    "deadline before dispatch",
  );
  const invalid = new MaiaClientError("invalid_request", "invalid input");
  const outcomeUnknown = new MaiaClientError(
    "outcome_unknown",
    "unknown after dispatch",
  );
  const saturated = new MaiaClientError("saturated", "not admitted");

  assert.equal(outcomeCanBeAmbiguous(remote), false);
  assert.equal(outcomeCanBeAmbiguous(invalid), false);
  assert.equal(outcomeCanBeAmbiguous(deadline), false);
  assert.equal(outcomeCanBeAmbiguous(saturated), false);
  assert.equal(outcomeCanBeAmbiguous(outcomeUnknown), true);
});

(
  [
    ["deadline_exceeded", true, false],
    ["outcome_unknown", false, true],
    ["saturated", true, false],
  ] as const
).forEach(([code, retryable, recoveryExpected]) => {
  void test(`maps ${code} without collapsing its machine category`, () =>
    runWithCliServices(
      Effect.gen(function* () {
        const result = yield* runDiscoveryOperation(
          () => Effect.fail(new MaiaClientError(code, "bounded failure")),
          { commandId: "command_category_01" },
        );

        assert.equal(result.ok, false);
        assert.equal(result.error.code, code);
        assert.equal(result.error.retryable, retryable);
        assert.equal(
          result.recovery?.commandId !== undefined,
          recoveryExpected,
        );
      }),
    ));
});

void test("keeps profile selection inside immutable operation runners", async () => {
  const first = makeCliNodeOperations({
    discoveryOptions: { profile: "profile-one" },
  });
  const second = makeCliNodeOperations({
    discoveryOptions: { profile: "profile-two" },
  });

  const [firstResult, secondResult] = await runWithCliServices(
    Effect.all(
      [
        first.runDiscoveryOperation((options) =>
          Effect.succeed(options.profile),
        ),
        second.runDiscoveryOperation((options) =>
          Effect.succeed(options.profile),
        ),
      ],
      { concurrency: "unbounded" },
    ),
  );

  assert.deepEqual(firstResult, { ok: true, value: "profile-one" });
  assert.deepEqual(secondResult, { ok: true, value: "profile-two" });
});

void test("lifts lazy client loading and invocation into Effect", async () => {
  const result = await runWithCliServices(
    runLazyNodeDependency({
      arguments_: [],
      binding: { profile: "lazy-profile" },
      loadClient: () => Effect.runPromise(Effect.succeed({ loaded: true })),
      makeClient: (_module, node) => ({
        inspectProfile: () =>
          node.runDiscoveryOperation((options) =>
            Effect.succeed(options.profile),
          ),
      }),
      name: "inspectProfile",
    }),
  );

  assert.deepEqual(result, { ok: true, value: "lazy-profile" });
});

void test("rejects invalid mutation input before local-node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const registration = yield* registerProject({
        name: "invalid\nname",
        path: ".",
      });
      const attachment = yield* attachWorkspaceRepository({
        expectedRevision: "9223372036854775808",
        path: ".",
        workspaceId: "workspace_valid",
      });
      const membership = yield* attachWorkspaceMembership({
        expectedContextRevision: "0",
        expectedWorkspaceRevision: "1",
        projectId: "project_valid",
        repositoryId: "repository_valid",
        workspaceId: "workspace_valid",
      });

      assert.equal(registration.ok, false);
      assert.equal(registration.error.code, "invalid_argument");
      assert.equal(attachment.ok, false);
      assert.equal(attachment.error.code, "invalid_argument");
      assert.equal(membership.ok, false);
      assert.equal(membership.error.code, "invalid_argument");
    }).pipe(Effect.provide(testEnvironment([["MAIA_CLI_TEST_MODE", "1"]]))),
  ));

void test("rejects malformed execution input before node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const invalidShow = yield* showWorkspaceExecution("bad workspace");
      const invalidConfigure = yield* configureWorkspaceExecution({
        expectedRevision: "9223372036854775808",
        operation: "clear",
        workspaceId: "workspace_01",
      });

      assert.equal(invalidShow.ok, false);
      assert.equal(invalidShow.error.code, "invalid_argument");
      assert.equal(invalidConfigure.ok, false);
      assert.equal(invalidConfigure.error.code, "invalid_argument");
    }),
  ));
