import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  makeCliNodeOperations,
  runLazyNodeDependency,
  runNodeOperation,
} from "../local-node/client.js";

import {
  attachWorkspaceMembership,
  attachWorkspaceRepository,
  projectWorkspaceClientInternals,
  registerProject,
  selectWorkspace,
} from "./client.js";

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

  assert.equal(
    projectWorkspaceClientInternals.outcomeCanBeAmbiguous(remote),
    false,
  );
  assert.equal(
    projectWorkspaceClientInternals.outcomeCanBeAmbiguous(invalid),
    false,
  );
  assert.equal(
    projectWorkspaceClientInternals.outcomeCanBeAmbiguous(deadline),
    false,
  );
  assert.equal(
    projectWorkspaceClientInternals.outcomeCanBeAmbiguous(saturated),
    false,
  );
  assert.equal(
    projectWorkspaceClientInternals.outcomeCanBeAmbiguous(outcomeUnknown),
    true,
  );
});

(
  [
    ["deadline_exceeded", true, false],
    ["outcome_unknown", false, true],
    ["saturated", true, false],
  ] as const
).forEach(([code, retryable, recoveryExpected]) => {
  void test(`maps ${code} without collapsing its machine category`, async () => {
    const result = await runNodeOperation(
      () => Promise.reject(new MaiaClientError(code, "bounded failure")),
      { commandId: "command_category_01" },
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, code);
    assert.equal(result.error.retryable, retryable);
    assert.equal(result.recovery?.commandId !== undefined, recoveryExpected);
  });
});

void test("keeps profile selection inside immutable operation runners", async () => {
  const first = makeCliNodeOperations({
    discoveryOptions: { profile: "profile-one" },
  });
  const second = makeCliNodeOperations({
    discoveryOptions: { profile: "profile-two" },
  });

  const [firstResult, secondResult] = await Effect.runPromise(
    Effect.all(
      [
        Effect.promise(() =>
          first.runDiscoveryOperation((options) =>
            Effect.runPromise(Effect.succeed(options.profile)),
          ),
        ),
        Effect.promise(() =>
          second.runDiscoveryOperation((options) =>
            Effect.runPromise(Effect.succeed(options.profile)),
          ),
        ),
      ],
      { concurrency: "unbounded" },
    ),
  );

  assert.deepEqual(firstResult, { ok: true, value: "profile-one" });
  assert.deepEqual(secondResult, { ok: true, value: "profile-two" });
});

void test("lifts lazy client loading and invocation into Effect", async () => {
  const result = await runLazyNodeDependency({
    arguments_: [],
    loadClient: () => Effect.runPromise(Effect.succeed({ loaded: true })),
    makeClient: (_module, node) => ({
      inspectProfile: () =>
        node.runDiscoveryOperation((options) =>
          Effect.runPromise(Effect.succeed(options.profile)),
        ),
    }),
    name: "inspectProfile",
    profile: "lazy-profile",
  });

  assert.deepEqual(result, { ok: true, value: "lazy-profile" });
});

void test("rejects invalid mutation input before local-node discovery", async () => {
  const previousMode = process.env.MAIA_CLI_TEST_MODE;
  const previousRoot = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  process.env.MAIA_CLI_TEST_MODE = "1";
  delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  try {
    const registration = await registerProject({
      name: "invalid\nname",
      path: ".",
    });
    const attachment = await attachWorkspaceRepository({
      expectedRevision: "9223372036854775808",
      path: ".",
      workspaceId: "workspace_valid",
    });
    const membership = await attachWorkspaceMembership({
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
  } finally {
    if (previousMode === undefined) delete process.env.MAIA_CLI_TEST_MODE;
    else process.env.MAIA_CLI_TEST_MODE = previousMode;
    if (previousRoot === undefined)
      delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
    else process.env.MAIA_CLI_TEST_RUNTIME_ROOT = previousRoot;
  }
});

void test("omits mutation recovery when node discovery fails", async () => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "maia-cli-recovery-"));
  const previousMode = process.env.MAIA_CLI_TEST_MODE;
  const previousRoot = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  process.env.MAIA_CLI_TEST_MODE = "1";
  process.env.MAIA_CLI_TEST_RUNTIME_ROOT = runtimeRoot;
  try {
    const result = await registerProject({ name: "Maia", path: "." });
    const selection = await selectWorkspace({
      expectedActiveContextRevision: "1",
      expectedActiveWorkspaceId: "workspace_valid",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_valid",
      repositoryId: "repository_valid",
      workspaceId: "workspace_valid",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error.code, "node_unavailable");
    assert.equal(result.recovery, undefined);
    assert.equal(selection.ok, false);
    assert.equal(selection.error.code, "node_unavailable");
    assert.equal(selection.recovery, undefined);
  } finally {
    if (previousMode === undefined) delete process.env.MAIA_CLI_TEST_MODE;
    else process.env.MAIA_CLI_TEST_MODE = previousMode;
    if (previousRoot === undefined)
      delete process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
    else process.env.MAIA_CLI_TEST_RUNTIME_ROOT = previousRoot;
    await rm(runtimeRoot, { force: true, recursive: true });
  }
});
