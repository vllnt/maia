import { it } from "@effect/vitest";
import {
  boardTaskAssignParametersSchema,
  boardTaskCancelParametersSchema,
  boardTaskCreateParametersSchema,
  boardTaskNeedsReplaceParametersSchema,
  boardTaskReopenParametersSchema,
  boardTaskUpdateParametersSchema,
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  type InvocationContextShowResult,
  invocationContextShowResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { BoardCaller } from "../contract/index.js";
import type { BoardStore } from "../store/index.js";

import { executeBoardRequest, operatorCaller } from "./application.js";

const SHOW = {
  method: "board.task.show",
  parameters: { taskId: "task_01" },
} as const;

/** The context the Node resolves for its own client. */
const CLIENT: InvocationContextShowResult = {
  actorId: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: false,
  contextRevision: "1",
  method: "context.show",
  principal: { id: INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID, kind: "client" },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
};

/** A context that resolved to a Session through an Invocation attachment, valid under the protocol schema. */
const ATTACHED = invocationContextShowResultSchema.parse({
  ...CLIENT,
  attachmentUsed: true,
  expiresAt: "2026-11-23T10:00:00.000Z",
  issuedAt: "2026-11-23T09:00:00.000Z",
  principal: { id: "session_01", kind: "session" },
  related: { sessionId: "session_01", workspaceId: "workspace_01" },
});

/** A store that records the callers it served and answers nothing useful. */
const recordingStore = () => {
  const callers: BoardCaller[] = [];
  const routes: string[] = [];
  const answer = (caller: BoardCaller) =>
    Effect.sync(() => {
      callers.push(caller);
      routes.push("store");
    }).pipe(Effect.andThen(Effect.die("served")));
  const authorize = (method: string) => (caller: BoardCaller) =>
    Effect.sync(() => {
      callers.push(caller);
      routes.push(method);
    });
  const store: BoardStore = {
    assign: {
      authorize: authorize("board.task.assign"),
      method: "board.task.assign",
      parameters: boardTaskAssignParametersSchema,
      transact: () => Effect.die("served"),
    },
    cancel: {
      authorize: authorize("board.task.cancel"),
      method: "board.task.cancel",
      parameters: boardTaskCancelParametersSchema,
      transact: () => Effect.die("served"),
    },
    contextAt: () => {
      throw new Error("served");
    },
    create: {
      authorize: authorize("board.task.create"),
      method: "board.task.create",
      parameters: boardTaskCreateParametersSchema,
      transact: () => Effect.die("served"),
    },
    heldTasks: () => Effect.die("served"),
    inspect: answer,
    mutate: answer,
    needsReplace: {
      authorize: authorize("board.task.needs.replace"),
      method: "board.task.needs.replace",
      parameters: boardTaskNeedsReplaceParametersSchema,
      transact: () => Effect.die("served"),
    },
    read: answer,
    reopen: {
      authorize: authorize("board.task.reopen"),
      method: "board.task.reopen",
      parameters: boardTaskReopenParametersSchema,
      transact: () => Effect.die("served"),
    },
    thread: answer,
    update: {
      authorize: authorize("board.task.update"),
      method: "board.task.update",
      parameters: boardTaskUpdateParametersSchema,
      transact: () => Effect.die("served"),
    },
  };
  return { callers, routes, store };
};

describe("the operator's board route", () => {
  it.effect(
    "refuses an Invocation attachment credential before the store",
    () =>
      Effect.gen(function* () {
        const { callers, store } = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: store, profile: "test" },
            SHOW,
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(callers).toEqual([]);
      }),
  );

  it.effect(
    "refuses an Invocation attachment credential on a cancel before the kernel decodes or writes",
    () =>
      Effect.gen(function* () {
        const { callers, store } = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: store, profile: "test" },
            {
              method: "board.task.cancel",
              parameters: {
                commandId: "command_01",
                expectedRevision: "1",
                taskId: "task_01",
              },
            },
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(callers).toEqual([]);
      }),
  );

  it.effect(
    "runs an operator assign through the kernel, and refuses an Invocation attachment credential before it",
    () =>
      Effect.gen(function* () {
        const request = {
          method: "board.task.assign",
          parameters: {
            commandId: "command_01",
            expectedRevision: "1",
            pool: true,
            taskId: "task_01",
          },
        } as const;
        const attached = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: attached.store, profile: "test" },
            request,
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(attached.callers).toEqual([]);
        const { callers, routes, store } = recordingStore();
        yield* Effect.exit(
          executeBoardRequest({ board: store, profile: "test" }, request),
        );
        expect(routes).toEqual(["board.task.assign"]);
        expect(callers).toEqual([yield* operatorCaller(CLIENT)]);
      }),
  );

  it.effect(
    "runs an operator create through the kernel, and refuses an Invocation attachment credential before it",
    () =>
      Effect.gen(function* () {
        const request = {
          method: "board.task.create",
          parameters: {
            commandId: "command_01",
            path: "dev",
            text: "Ship it.",
            workspaceId: "workspace_01",
          },
        } as const;
        const attached = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: attached.store, profile: "test" },
            request,
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(attached.callers).toEqual([]);
        const { callers, routes, store } = recordingStore();
        yield* Effect.exit(
          executeBoardRequest({ board: store, profile: "test" }, request),
        );
        expect(routes).toEqual(["board.task.create"]);
        expect(callers).toEqual([yield* operatorCaller(CLIENT)]);
      }),
  );

  it.effect(
    "runs an operator reopen through the kernel, and refuses an Invocation attachment credential before it",
    () =>
      Effect.gen(function* () {
        const request = {
          method: "board.task.reopen",
          parameters: {
            commandId: "command_01",
            expectedRevision: "2",
            taskId: "task_01",
          },
        } as const;
        const attached = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: attached.store, profile: "test" },
            request,
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(attached.callers).toEqual([]);
        const { callers, routes, store } = recordingStore();
        yield* Effect.exit(
          executeBoardRequest({ board: store, profile: "test" }, request),
        );
        expect(routes).toEqual(["board.task.reopen"]);
        expect(callers).toEqual([yield* operatorCaller(CLIENT)]);
      }),
  );

  it.effect(
    "runs an operator update through the kernel, and refuses an Invocation attachment credential before it",
    () =>
      Effect.gen(function* () {
        const request = {
          method: "board.task.update",
          parameters: {
            commandId: "command_01",
            expectedRevision: "2",
            priority: "high",
            taskId: "task_01",
          },
        } as const;
        const attached = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: attached.store, profile: "test" },
            request,
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(attached.callers).toEqual([]);
        const { callers, routes, store } = recordingStore();
        yield* Effect.exit(
          executeBoardRequest({ board: store, profile: "test" }, request),
        );
        expect(routes).toEqual(["board.task.update"]);
        expect(callers).toEqual([yield* operatorCaller(CLIENT)]);
      }),
  );

  it.effect(
    "runs an operator needs replace through the kernel, and refuses an Invocation attachment credential before it",
    () =>
      Effect.gen(function* () {
        const request = {
          method: "board.task.needs.replace",
          parameters: {
            commandId: "command_01",
            expectedRevision: "2",
            needs: ["task_02"],
            taskId: "task_01",
          },
        } as const;
        const attached = recordingStore();
        const refused = yield* Effect.flip(
          executeBoardRequest(
            { board: attached.store, profile: "test" },
            request,
            new Uint8Array([1]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        expect(attached.callers).toEqual([]);
        const { callers, routes, store } = recordingStore();
        yield* Effect.exit(
          executeBoardRequest({ board: store, profile: "test" }, request),
        );
        expect(routes).toEqual(["board.task.needs.replace"]);
        expect(callers).toEqual([yield* operatorCaller(CLIENT)]);
      }),
  );

  it.effect(
    "refuses a context that resolved to an attached Session, and serves the client as the Node's person",
    () =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(operatorCaller(ATTACHED))).code).toBe(
          "authentication_failed",
        );
        expect(yield* operatorCaller(CLIENT)).toEqual({
          actorId: "actor_local_user",
          principal: { id: "actor_local_user", kind: "person" },
        });
        const { callers, store } = recordingStore();
        yield* Effect.exit(
          executeBoardRequest({ board: store, profile: "test" }, SHOW),
        );
        expect(callers).toEqual([yield* operatorCaller(CLIENT)]);
      }),
  );
});
