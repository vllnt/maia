import assert from "node:assert/strict";
import test from "node:test";

import {
  MaiaClientError,
  type WorkspaceContextShowResult,
  type WorkspaceSelectParameters,
  workspaceSelectParametersSchema,
  type WorkspaceSelectResult,
} from "@maiaos/sdk";
import { Deferred, Effect } from "effect";

import {
  type ScriptedAnswer,
  scriptedClient,
  ScriptedRefusal,
} from "../testing/scripted-client.js";

import {
  makeWorkspaceScopeService,
  unavailableWorkspaceScopeService,
  WorkspaceScopeError,
} from "./workspace-scope.js";

const recordedAt = "2026-08-09T20:00:00.000Z";
const workspace = (revision: string, id = "workspace_01") =>
  ({
    createdAt: recordedAt,
    id,
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision,
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
  }) as const;

const defaultFocus = {
  projectId: "project_02",
  repositoryId: "repository_02",
};

const context = (
  revision: string,
  focus: {
    readonly projectId: string;
    readonly repositoryId: string;
  } = defaultFocus,
  workspaceId = "workspace_01",
) =>
  ({
    contextRevision: revision,
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: revision,
      focus,
      members: [
        {
          projectId: "project_01",
          projectRevision: "1",
          repositoryId: "repository_01",
          repositoryRevision: "1",
        },
        {
          projectId: "project_02",
          projectRevision: "2",
          repositoryId: "repository_02",
          repositoryRevision: "3",
        },
      ],
      schemaVersion: 1,
      workspaceId,
      workspaceRevision: revision,
    },
    updatedAt: recordedAt,
    workspaceId,
    workspaceRevision: revision,
  }) as const;

const showResult = (revision: string): WorkspaceContextShowResult => ({
  context: context(revision),
  method: "workspace.context.show",
  workspace: workspace(revision),
});

const receipt = (
  revision: string,
  commandId = "command_01",
  workspaceId = "workspace_01",
) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: recordedAt,
  eventCursor: revision,
  method: "workspace.select" as const,
  receiptId: `receipt_${revision}`,
  schemaVersion: 1 as const,
  state: "succeeded" as const,
  target: { id: workspaceId, type: "workspace" as const },
  updatedAt: recordedAt,
});

const selectResult = (
  revision: string,
  input: {
    readonly commandId?: string;
    readonly focus?: typeof defaultFocus;
    readonly workspaceId?: string;
  } = {},
): WorkspaceSelectResult => {
  const commandId = input.commandId ?? "command_01";
  const focus = input.focus ?? defaultFocus;
  const workspaceId = input.workspaceId ?? "workspace_01";
  return {
    context: context(revision, focus, workspaceId),
    delivery: "new",
    method: "workspace.select",
    receipt: receipt(revision, commandId, workspaceId),
    workspace: workspace(revision, workspaceId),
  };
};

/** Answers `workspace.context.show` with `show` and `workspace.select` with `select`. */
const workspaceNode = (answers: {
  readonly select?: ScriptedAnswer;
  readonly show?: ScriptedAnswer;
}) =>
  scriptedClient((request) => {
    const answer =
      request.method === "workspace.select" ? answers.select : answers.show;
    return answer === undefined
      ? Effect.die(new Error(`Unexpected ${request.method} request.`))
      : answer(request);
  });

const parameters: WorkspaceSelectParameters = {
  commandId: "command_01",
  expectedActiveContextRevision: "2",
  expectedActiveWorkspaceId: "workspace_01",
  expectedContextRevision: "2",
  expectedWorkspaceRevision: "2",
  projectId: "project_02",
  repositoryId: "repository_02",
  workspaceId: "workspace_01",
};

void test("refresh derives one frozen deterministic scope from exact authoritative input", async () => {
  let passedParameters: unknown;
  let passedMessageId = "";
  const result = showResult("2");
  const service = makeWorkspaceScopeService(
    workspaceNode({
      show: (request) => {
        passedParameters = request.parameters;
        passedMessageId = request.messageId;
        return Effect.succeed(result);
      },
    }),
  );

  const first = await Effect.runPromise(service.refresh());
  const active = await Effect.runPromise(service.active());
  assert.strictEqual(active, first);
  assert.deepEqual(passedParameters, {});
  assert.match(
    passedMessageId,
    /^workspace_scope_workspace_context_show_[0-9a-f]{32}$/u,
  );
  assert.deepEqual(
    first.context.systemPromptInput,
    result.context.systemPromptInput,
  );
  assert.notStrictEqual(
    first.context.systemPromptInput,
    result.context.systemPromptInput,
  );
  assert.equal(
    first.key,
    "maia.workspace.scope/1/workspace_01/2/2/project_02/repository_02",
  );
  assert.equal("voiceSystemPrompt" in first, false);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.context));
  assert.ok(Object.isFrozen(first.context.systemPromptInput));
  assert.ok(Object.isFrozen(first.context.systemPromptInput.members));
  assert.ok(Object.isFrozen(first.workspace));

  const same = await Effect.runPromise(service.refresh());
  assert.equal(same.key, first.key);
});

void test("selection atomically replaces the prior scope only with its matching authoritative receipt", async () => {
  let selectedParameters: unknown;
  const service = makeWorkspaceScopeService(
    workspaceNode({
      select: (request) => {
        selectedParameters = request.parameters;
        return Effect.succeed(selectResult("3"));
      },
      show: () => Effect.succeed(showResult("2")),
    }),
  );

  const before = await Effect.runPromise(service.refresh());
  const selected = await Effect.runPromise(service.select(parameters));
  assert.deepEqual(selectedParameters, parameters);
  assert.equal(selected.context.contextRevision, "3");
  assert.equal(selected.authority.method, "workspace.select");
  assert.equal(
    selected.authority.method === "workspace.select"
      ? selected.authority.receipt.commandId
      : undefined,
    parameters.commandId,
  );
  assert.notStrictEqual(selected, before);
  assert.strictEqual(await Effect.runPromise(service.active()), selected);
});

void test("failed or mismatched selection fences the prior scope until reconciliation", async () => {
  let mode: "fail" | "mismatch" = "fail";
  const service = makeWorkspaceScopeService(
    workspaceNode({
      select: () =>
        mode === "fail"
          ? Effect.fail(new MaiaClientError("transport_failure", "secret"))
          : Effect.succeed(selectResult("3", { commandId: "command_other" })),
      show: () => Effect.succeed(showResult("2")),
    }),
  );

  const before = await Effect.runPromise(service.refresh());
  const failed = await Effect.runPromise(
    Effect.flip(service.select(parameters)),
  );
  assert.equal(failed.reason, "outcome_unknown");
  assert.doesNotMatch(failed.message, /secret/u);
  const unavailableAfterFailure = await Effect.runPromise(
    Effect.flip(service.active()),
  );
  assert.equal(unavailableAfterFailure.reason, "unavailable");
  assert.notStrictEqual(await Effect.runPromise(service.refresh()), before);

  mode = "mismatch";
  const rejected = await Effect.runPromise(
    Effect.flip(service.select(parameters)),
  );
  assert.equal(rejected.reason, "protocol_rejected");
  const unavailableAfterMismatch = await Effect.runPromise(
    Effect.flip(service.active()),
  );
  assert.equal(unavailableAfterMismatch.reason, "unavailable");
  const reconciled = await Effect.runPromise(service.refresh());
  assert.equal(
    reconciled.context.contextRevision,
    before.context.contextRevision,
  );
});

void test("selection requests serialize without aborting an uncertain mutation", async () => {
  const pending = new Map<string, Deferred.Deferred<WorkspaceSelectResult>>();
  const signals = new Map<string, AbortSignal>();
  const dispatched = Effect.runSync(Deferred.make<boolean>());
  const service = makeWorkspaceScopeService(
    workspaceNode({
      select: (request) =>
        Effect.gen(function* () {
          const { commandId } = workspaceSelectParametersSchema.parse(
            request.parameters,
          );
          const result = yield* Deferred.make<WorkspaceSelectResult>();
          pending.set(commandId, result);
          if (request.signal !== undefined)
            signals.set(commandId, request.signal);
          yield* Deferred.succeed(dispatched, true);
          return yield* Deferred.await(result);
        }),
      show: () => Effect.succeed(showResult("2")),
    }),
  );
  await Effect.runPromise(service.refresh());

  const older = Effect.runPromise(service.select(parameters));
  const newerParameters = { ...parameters, commandId: "command_02" };
  const newer = Effect.runPromise(service.select(newerParameters));
  await Effect.runPromise(Deferred.await(dispatched));
  const unavailableDuringSelection = await Effect.runPromise(
    Effect.flip(service.active()),
  );
  assert.equal(unavailableDuringSelection.reason, "unavailable");
  assert.equal(
    signals.has("command_01"),
    false,
    "a dispatched Workspace mutation must not receive an abort signal",
  );
  assert.equal(signals.has("command_02"), false);

  const first = pending.get("command_01");
  assert.ok(first !== undefined);
  await Effect.runPromise(Deferred.succeed(first, selectResult("3")));
  const selected = await older;
  const stale = await newer.catch((error: unknown) => error);

  assert.ok(stale instanceof WorkspaceScopeError);
  assert.equal(stale.reason, "stale");
  assert.equal(signals.has("command_02"), false);
  assert.strictEqual(await Effect.runPromise(service.active()), selected);
  assert.equal(selected.context.contextRevision, "3");
});

void test("selection forwards an independently fenced target Workspace", async () => {
  const target = {
    ...parameters,
    commandId: "command_cross_workspace",
    expectedContextRevision: "7",
    expectedWorkspaceRevision: "7",
    workspaceId: "workspace_cross_workspace",
  };
  let selectedParameters: unknown;
  const service = makeWorkspaceScopeService(
    workspaceNode({
      select: (request) => {
        selectedParameters = request.parameters;
        return Effect.succeed(
          selectResult("8", {
            commandId: target.commandId,
            focus: {
              projectId: target.projectId,
              repositoryId: target.repositoryId,
            },
            workspaceId: target.workspaceId,
          }),
        );
      },
      show: () => Effect.succeed(showResult("2")),
    }),
  );
  await Effect.runPromise(service.refresh());

  const selected = await Effect.runPromise(service.select(target));

  assert.deepEqual(selectedParameters, target);
  assert.equal(selected.workspace.id, target.workspaceId);
  assert.deepEqual(selected.context.systemPromptInput.focus, {
    projectId: target.projectId,
    repositoryId: target.repositoryId,
  });
});

void test("selection rejects a stale active pointer before I/O", async () => {
  let calls = 0;
  const service = makeWorkspaceScopeService(
    workspaceNode({
      select: () => {
        calls += 1;
        return Effect.succeed(selectResult("3"));
      },
      show: () => Effect.succeed(showResult("2")),
    }),
  );
  const before = await Effect.runPromise(service.refresh());
  await Promise.all(
    [
      { ...parameters, expectedActiveContextRevision: "1" },
      { ...parameters, expectedActiveWorkspaceId: "workspace_other" },
    ].map(async (candidate) => {
      const error = await Effect.runPromise(
        Effect.flip(service.select(candidate)),
      );
      assert.equal(error.reason, "stale");
    }),
  );
  assert.equal(calls, 0);
  assert.strictEqual(await Effect.runPromise(service.active()), before);
});

void test("active scope and unavailable implementation fail closed", async () => {
  const empty = makeWorkspaceScopeService(workspaceNode({}));
  const effects = [
    empty.active(),
    unavailableWorkspaceScopeService.active(),
    unavailableWorkspaceScopeService.refresh(),
    unavailableWorkspaceScopeService.select(parameters),
  ];
  await Promise.all(
    effects.map(async (effect) => {
      const error = await Effect.runPromise(Effect.flip(effect));
      assert.ok(error instanceof WorkspaceScopeError);
      assert.equal(error.reason, "unavailable");
    }),
  );
});

void test("a Node without an active Workspace context reads as empty, a lost answer as offline", async () => {
  const refused = (code: string) =>
    makeWorkspaceScopeService(
      scriptedClient(() =>
        Effect.fail(new ScriptedRefusal({ code, message: "No context." })),
      ),
    );
  const fresh = await Effect.runPromise(
    Effect.flip(refused("resource_not_found").refresh()),
  );
  assert.deepEqual(
    [fresh.reason, fresh.operation],
    ["empty", "workspace.context.show"],
  );
  const corrupt = await Effect.runPromise(
    Effect.flip(refused("storage_corrupt").refresh()),
  );
  assert.equal(corrupt.reason, "offline");
  const lost = await Effect.runPromise(
    Effect.flip(
      makeWorkspaceScopeService(
        scriptedClient(() => Effect.fail(new Error("socket closed"))),
      ).refresh(),
    ),
  );
  assert.equal(lost.reason, "offline");
});
