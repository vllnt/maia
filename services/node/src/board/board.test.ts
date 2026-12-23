import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import {
  listPersistedReceipts,
  receiptResultFromCommand,
} from "../command-receipt/storage/index.js";
import { getPersistedCommand } from "../storage/journal/index.js";

import type { BoardCaller } from "./contract/index.js";
import type { BoardStore } from "./store/index.js";
import {
  AT,
  boardDatabase,
  boardStore,
  claimResult,
  codeOf,
  expectMethod,
  insertSession,
  OPERATOR,
  OTHER_WORKSPACE,
  refusalOf,
  send,
  sessionCaller,
  WORKSPACE,
} from "./testing/store.js";

const opened: (() => void)[] = [];
afterEach(() => {
  opened.splice(0).forEach((close) => {
    close();
  });
});

const setup = () => {
  const fixture = boardDatabase();
  opened.push(fixture.close);
  return { ...fixture, store: boardStore(fixture.database, "a") };
};

let commands = 0;
const command = (): string => {
  commands += 1;
  return `command_${String(commands)}`;
};

const create = (
  store: BoardStore,
  input: {
    readonly caller?: BoardCaller;
    readonly labels?: readonly {
      readonly key: string;
      readonly value: string;
    }[];
    readonly path?: string;
    readonly text?: string;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.create",
      parameters: {
        commandId: command(),
        ...(input.labels === undefined ? {} : { labels: input.labels }),
        path: input.path ?? "dev",
        text: input.text ?? "Fix the login.",
        workspaceId: WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.create").task,
  );

const claimById = (
  store: BoardStore,
  caller: BoardCaller,
  task: {
    readonly id: string;
    readonly leaseSeconds?: number;
    readonly revision: string;
  },
) =>
  Effect.map(
    send(store, caller, {
      method: "board.task.claim",
      parameters: {
        commandId: command(),
        expectedRevision: task.revision,
        ...(task.leaseSeconds === undefined
          ? {}
          : { leaseSeconds: task.leaseSeconds }),
        taskId: task.id,
      },
    }),
    claimResult,
  );

const claimReady = (
  store: BoardStore,
  caller: BoardCaller,
  {
    labels,
    path,
  }: {
    readonly labels?: readonly {
      readonly key: string;
      readonly value: string;
    }[];
    readonly path: string;
  },
) =>
  Effect.map(
    send(store, caller, {
      method: "board.task.claim",
      parameters: {
        commandId: command(),
        ...(labels === undefined ? {} : { labels }),
        path,
        workspaceId: WORKSPACE,
      },
    }),
    claimResult,
  );

const show = (store: BoardStore, taskId: string, caller = OPERATOR) =>
  Effect.map(
    send(store, caller, {
      method: "board.task.show",
      parameters: { taskId },
    }),
    (result) => expectMethod(result, "board.task.show"),
  );

type Held = {
  /** Who settles: the operator unless a test names a Session. */
  readonly caller?: BoardCaller;
  readonly claimToken: string;
  readonly task: { readonly id: string; readonly revision: string };
};

type SettleMethod =
  | "board.task.complete"
  | "board.task.fail"
  | "board.task.release"
  | "board.task.renew";

/** A settle with the claim's token, at the task revision it names. */
const settle = (
  store: BoardStore,
  method: SettleMethod,
  { caller = OPERATOR, claimToken, task }: Held,
) => {
  const parameters = {
    claimToken,
    commandId: command(),
    expectedRevision: task.revision,
    taskId: task.id,
  };
  return method === "board.task.fail"
    ? send(store, caller, {
        method,
        parameters: { ...parameters, reason: "It broke." },
      })
    : send(store, caller, { method, parameters });
};

/** The same claim, naming another revision. */
const atRevision = (held: Held, revision: string): Held => ({
  ...held,
  task: { ...held.task, revision },
});

const SETTLES = [
  "board.task.renew",
  "board.task.release",
  "board.task.complete",
  "board.task.fail",
] as const;

/** Each settle's refusal code for `held`, in `SETTLES` order. */
const settleCodes = (store: BoardStore, held: Held) =>
  Effect.forEach(SETTLES, (method) => codeOf(settle(store, method, held)));

const firstOf = <TItem>(items: readonly TItem[]): TItem => {
  const [item] = items;
  if (item === undefined) throw new Error("Expected at least one item.");
  return item;
};

const ids = (page: { readonly items: readonly { readonly id: string }[] }) =>
  page.items.map((item) => item.id);

/** Every column of a task row, to prove a refusal changed nothing. */
const rowOf = (fixture: ReturnType<typeof setup>, taskId: string) =>
  fixture.database
    .prepare("SELECT * FROM board_tasks WHERE thread_id = ?")
    .get(taskId);

describe("board tasks", () => {
  it.effect("creates a ready task with its root message and a receipt", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const created = yield* send(fixture.store, OPERATOR, {
        method: "board.task.create",
        parameters: {
          as: "planner",
          commandId: "command_create",
          labels: [{ key: "area", value: "auth" }],
          path: "security/triage",
          text: "Review the token refresh.\nDetails.",
          workspaceId: WORKSPACE,
        },
      });
      const { receipt, task } = expectMethod(created, "board.task.create");
      expect(task).toMatchObject({
        author: { agent: "planner", kind: "session", via: OPERATOR.principal },
        ownedBy: "board",
        path: "security/triage",
        revision: "1",
        state: "ready",
        title: "Review the token refresh.",
      });
      expect(receipt).toMatchObject({
        aggregateRevision: "1",
        target: { id: task.id, type: "board_task" },
      });
      const shown = yield* show(fixture.store, task.id);
      expect(shown.messages.map((message) => message.text)).toEqual([
        "Review the token refresh.\nDetails.",
      ]);
      expect(
        fixture.database
          .prepare("SELECT count(*) AS n FROM boards WHERE workspace_id = ?")
          .get(WORKSPACE),
      ).toEqual({ n: 1 });
    }),
  );

  it.effect("refuses a message over a limit and stores nothing", () =>
    Effect.gen(function* () {
      const fixture = setup();
      expect(
        yield* refusalOf(create(fixture.store, { text: "a".repeat(16_385) })),
      ).toEqual({
        code: "board_limit_exceeded",
        message:
          "A board message passes its messageBytes limit of 16384 (got 16385).",
      });
      expect(
        yield* codeOf(
          create(fixture.store, {
            labels: Array.from({ length: 65 }, (_, index) => ({
              key: `k${String(index)}`,
              value: "v",
            })),
          }),
        ),
      ).toBe("board_limit_exceeded");
      expect(
        fixture.database
          .prepare("SELECT count(*) AS n FROM board_threads")
          .get(),
      ).toEqual({ n: 0 });
    }),
  );

  it.effect(
    "claims the oldest ready task under a path on whole segments with every label",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const auth = [{ key: "area", value: "auth" }];
        yield* create(store, { path: "devops" });
        const noLabel = yield* create(store, { path: "dev/api" });
        const first = yield* create(store, {
          labels: [...auth, { key: "size", value: "s" }],
          path: "dev/api",
        });
        const second = yield* create(store, { labels: auth, path: "dev" });
        const claimed = yield* claimReady(store, OPERATOR, {
          labels: auth,
          path: "dev",
        });
        expect(claimed.task.id).toBe(first.id);
        expect(claimed.task.claim?.claimant).toEqual(OPERATOR.principal);
        expect(
          (yield* claimReady(store, OPERATOR, { labels: auth, path: "dev" }))
            .task.id,
        ).toBe(second.id);
        expect(
          yield* codeOf(
            claimReady(store, OPERATOR, { labels: auth, path: "dev" }),
          ),
        ).toBe("board_no_ready_task");
        expect(
          (yield* claimReady(store, OPERATOR, { path: "dev" })).task.id,
        ).toBe(noLabel.id);
        const nothingReady = yield* Effect.flip(
          claimReady(store, OPERATOR, { path: "dev" }),
        );
        expect(nothingReady).toMatchObject({
          code: "board_no_ready_task",
          retryable: true,
        });
      }),
  );

  it.effect(
    "refuses a stale revision on every change and changes nothing",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const task = yield* create(fixture.store);
        const before = rowOf(fixture, task.id);
        expect(
          yield* Effect.flip(
            claimById(fixture.store, OPERATOR, { ...task, revision: "2" }),
          ),
        ).toMatchObject({ code: "board_revision_conflict", retryable: false });
        expect(rowOf(fixture, task.id)).toEqual(before);
        const claimed = yield* claimById(fixture.store, OPERATOR, task);
        const held = rowOf(fixture, task.id);
        expect(
          yield* settleCodes(fixture.store, atRevision(claimed, "1")),
        ).toEqual(SETTLES.map(() => "board_revision_conflict"));
        expect(
          yield* codeOf(
            send(fixture.store, OPERATOR, {
              method: "board.task.cancel",
              parameters: {
                commandId: command(),
                expectedRevision: "1",
                taskId: task.id,
              },
            }),
          ),
        ).toBe("board_revision_conflict");
        expect(rowOf(fixture, task.id)).toEqual(held);
      }),
  );

  it.effect(
    "readies a task when its lease ends, and refuses the lapsed claim's settle with claim_lost",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const task = yield* create(fixture.store);
        const claimed = yield* claimById(fixture.store, OPERATOR, task);
        expect(claimed.task.claim?.leaseExpiresAt).toBe(
          new Date(300_000).toISOString(),
        );
        yield* TestClock.adjust("299999 millis");
        expect((yield* show(fixture.store, task.id)).task.state).toBe(
          "claimed",
        );
        yield* TestClock.adjust("1 millis");
        const lapsed = (yield* show(fixture.store, task.id)).task;
        expect(lapsed.state).toBe("ready");
        expect(lapsed.claim).toBeUndefined();
        const before = rowOf(fixture, task.id);
        expect(yield* settleCodes(fixture.store, claimed)).toEqual(
          SETTLES.map(() => "claim_lost"),
        );
        expect(rowOf(fixture, task.id)).toEqual(before);
        const again = yield* claimById(fixture.store, OPERATOR, lapsed);
        expect(again.task.revision).toBe("3");
      }),
  );

  it.effect("refuses a settle after another claim took the task", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const task = yield* create(fixture.store);
      const first = yield* claimById(fixture.store, OPERATOR, {
        ...task,
        leaseSeconds: 30,
      });
      yield* TestClock.adjust("31 seconds");
      const second = yield* claimReady(fixture.store, OPERATOR, {
        path: "dev",
      });
      const held = rowOf(fixture, task.id);
      expect(
        yield* settleCodes(
          fixture.store,
          atRevision(first, second.task.revision),
        ),
      ).toEqual(SETTLES.map(() => "claim_lost"));
      expect(rowOf(fixture, task.id)).toEqual(held);
      const done = yield* settle(fixture.store, "board.task.complete", second);
      expect(expectMethod(done, "board.task.complete").task.state).toBe(
        "completed",
      );
    }),
  );

  it.effect("renews, releases, completes, fails, cancels and reopens", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const task = yield* create(store);
      const claimed = yield* claimById(store, OPERATOR, task);
      yield* TestClock.adjust("4 minutes");
      const renewed = expectMethod(
        yield* send(store, OPERATOR, {
          method: "board.task.renew",
          parameters: {
            claimToken: claimed.claimToken,
            commandId: command(),
            expectedRevision: "2",
            leaseSeconds: 600,
            taskId: task.id,
          },
        }),
        "board.task.renew",
      ).task;
      expect(renewed.claim?.leaseExpiresAt).toBe(
        new Date(240_000 + 600_000).toISOString(),
      );
      yield* TestClock.adjust("9 minutes");
      expect((yield* show(store, task.id)).task.state).toBe("claimed");
      const released = expectMethod(
        yield* settle(store, "board.task.release", {
          ...claimed,
          task: renewed,
        }),
        "board.task.release",
      ).task;
      expect(released).toMatchObject({ revision: "4", state: "ready" });
      const again = yield* claimById(store, OPERATOR, released);
      const failed = expectMethod(
        yield* send(store, OPERATOR, {
          method: "board.task.fail",
          parameters: {
            claimToken: again.claimToken,
            commandId: command(),
            expectedRevision: again.task.revision,
            reason: "The build broke.",
            taskId: task.id,
          },
        }),
        "board.task.fail",
      ).task;
      expect(failed).toMatchObject({
        reason: "The build broke.",
        state: "failed",
      });
      expect(
        yield* codeOf(
          send(store, OPERATOR, {
            method: "board.task.cancel",
            parameters: {
              commandId: command(),
              expectedRevision: failed.revision,
              taskId: task.id,
            },
          }),
        ),
      ).toBe("board_state_conflict");
      const reopened = expectMethod(
        yield* send(store, OPERATOR, {
          method: "board.task.reopen",
          parameters: {
            commandId: command(),
            expectedRevision: failed.revision,
            taskId: task.id,
          },
        }),
        "board.task.reopen",
      ).task;
      expect(reopened.state).toBe("ready");
      expect(reopened.reason).toBeUndefined();
      const third = yield* claimById(store, OPERATOR, reopened);
      const cancelled = expectMethod(
        yield* send(store, OPERATOR, {
          method: "board.task.cancel",
          parameters: {
            commandId: command(),
            expectedRevision: third.task.revision,
            taskId: task.id,
          },
        }),
        "board.task.cancel",
      ).task;
      expect(cancelled).toMatchObject({ state: "cancelled" });
      expect(cancelled.claim).toBeUndefined();
      expect(yield* codeOf(settle(store, "board.task.complete", third))).toBe(
        "claim_lost",
      );
    }),
  );

  it.effect(
    "replays a retried settle, refuses a retried claim with claim_lost and a reused command id with storage_conflict",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const store = boardStore(fixture.database, "replay");
        insertSession(fixture.database, "session_01");
        const task = yield* create(store);
        const parameters = {
          commandId: "command_claim_once",
          expectedRevision: "1",
          taskId: task.id,
        };
        const first = claimResult(
          yield* send(store, OPERATOR, {
            method: "board.task.claim",
            parameters,
          }),
        );
        expect(first.delivery).toBe("new");
        const before = rowOf(fixture, task.id);
        const retried = yield* Effect.flip(
          send(store, OPERATOR, { method: "board.task.claim", parameters }),
        );
        expect(retried).toMatchObject({ code: "claim_lost", retryable: false });
        expect(rowOf(fixture, task.id)).toEqual(before);
        expect(
          yield* codeOf(
            send(store, OPERATOR, {
              method: "board.task.claim",
              parameters: { ...parameters, leaseSeconds: 60 },
            }),
          ),
        ).toBe("storage_conflict");
        expect(
          yield* codeOf(
            send(store, sessionCaller("session_01"), {
              method: "board.task.claim",
              parameters,
            }),
          ),
        ).toBe("storage_conflict");
        const complete = {
          claimToken: first.claimToken,
          commandId: "command_complete_once",
          expectedRevision: first.task.revision,
          result: "Done.",
          taskId: task.id,
        };
        const done = yield* send(store, OPERATOR, {
          method: "board.task.complete",
          parameters: complete,
        });
        const again = yield* send(store, OPERATOR, {
          method: "board.task.complete",
          parameters: complete,
        });
        expect(again).toEqual({ ...done, delivery: "duplicate" });
        expect(rowOf(fixture, task.id)).toMatchObject({ revision: 3 });
      }),
  );

  it.effect(
    "keeps the claim token out of the task row, every receipt and every event",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const task = yield* create(fixture.store);
        const claimed = yield* claimById(fixture.store, OPERATOR, task);
        const renewed = yield* settle(
          fixture.store,
          "board.task.renew",
          claimed,
        );
        yield* settle(fixture.store, "board.task.complete", {
          ...claimed,
          task: expectMethod(renewed, "board.task.renew").task,
        });
        const dump = (sql: string) =>
          JSON.stringify(fixture.database.prepare(sql).all());
        const recorded = getPersistedCommand(
          fixture.database,
          claimed.commandId,
        );
        if (recorded === undefined) throw new Error("No claim receipt.");
        const stored = [
          dump("SELECT * FROM board_tasks"),
          dump("SELECT * FROM command_receipts"),
          dump("SELECT * FROM domain_events"),
          JSON.stringify(
            receiptResultFromCommand(claimed.commandId, recorded, "0"),
          ),
          JSON.stringify(
            listPersistedReceipts(fixture.database, { limit: 20 }),
          ),
        ];
        expect(stored[1]).toContain(claimed.commandId);
        stored.forEach((text) => {
          expect(text).not.toContain(claimed.claimToken);
        });
      }),
  );

  it.effect(
    "records every valid task: the largest text and labels complete with the largest result, and replay whole",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const labels = Array.from({ length: 64 }, (_, index) => ({
          key: `k${String(index)}`,
          value: '"'.repeat(128),
        }));
        const text = '"'.repeat(16_384);
        const task = yield* create(store, { labels, text });
        const claimed = yield* claimById(store, OPERATOR, task);
        const parameters = {
          claimToken: claimed.claimToken,
          commandId: "command_complete_large",
          expectedRevision: claimed.task.revision,
          result: '"'.repeat(8192),
          taskId: task.id,
        };
        const done = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.complete",
            parameters,
          }),
          "board.task.complete",
        );
        expect(done.task).toMatchObject({ labels, state: "completed", text });
        const replayed = yield* send(store, OPERATOR, {
          method: "board.task.complete",
          parameters,
        });
        expect(replayed).toEqual({ ...done, delivery: "duplicate" });
      }),
  );

  it.effect(
    "lets one Session hold three tasks and records it in its own column",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        const worker = sessionCaller("session_01");
        const tasks = [
          yield* create(fixture.store),
          yield* create(fixture.store),
          yield* create(fixture.store),
        ];
        const held = yield* Effect.forEach(tasks, (task) =>
          claimById(fixture.store, worker, task),
        );
        held.forEach((claim) => {
          expect(claim.task.claim?.claimant).toEqual({
            agent: "worker",
            kind: "session",
            sessionId: "session_01",
            via: OPERATOR.principal,
          });
        });
        expect(
          fixture.database
            .prepare(
              "SELECT thread_id AS id FROM board_tasks WHERE claimant_session_id = ? ORDER BY thread_id",
            )
            .all("session_01")
            .map((row) => row.id),
        ).toEqual(tasks.map((task) => task.id).toSorted());
      }),
  );

  /**
   * Each way a Session ends, written as the Node's own code paths write it:
   * a state change alone (no `stop_revision`), or the row gone.
   */
  const ENDINGS = {
    deleted: "DELETE FROM sessions WHERE session_id = ?",
    failed:
      "UPDATE sessions SET state = 'failed', revision = 2 WHERE session_id = ?",
    stopped:
      "UPDATE sessions SET state = 'stopped', revision = 2 WHERE session_id = ?",
  } as const;
  const RESUME =
    "UPDATE sessions SET state = 'running', revision = 3 WHERE session_id = ?";

  (["stopped", "failed", "deleted"] as const).forEach((ending) => {
    it.effect(
      `ends every claim a Session holds when it is ${ending}, for good, and refuses its next claim`,
      () =>
        Effect.gen(function* () {
          const fixture = setup();
          insertSession(fixture.database, "session_01");
          insertSession(fixture.database, "session_02");
          const worker = sessionCaller("session_01");
          const other = sessionCaller("session_02");
          const mine = [
            yield* create(fixture.store),
            yield* create(fixture.store),
          ];
          const theirs = yield* create(fixture.store);
          const spare = yield* create(fixture.store, { path: "spare" });
          const claims = yield* Effect.forEach(mine, (task) =>
            claimById(fixture.store, worker, task),
          );
          yield* claimById(fixture.store, other, theirs);
          fixture.database.prepare(ENDINGS[ending]).run("session_01");
          const states = () =>
            Effect.forEach([...mine, theirs], (task) =>
              Effect.map(
                show(fixture.store, task.id),
                (shown) => shown.task.state,
              ),
            );
          expect(yield* states()).toEqual(["ready", "ready", "claimed"]);
          expect(
            yield* settleCodes(fixture.store, {
              ...firstOf(claims),
              caller: worker,
            }),
          ).toEqual(SETTLES.map(() => "claim_lost"));
          expect(yield* codeOf(claimById(fixture.store, worker, spare))).toBe(
            "role_denied",
          );
          expect(
            yield* codeOf(claimReady(fixture.store, worker, { path: "spare" })),
          ).toBe("role_denied");
          if (ending === "deleted") return;
          fixture.database.prepare(RESUME).run("session_01");
          expect(yield* states()).toEqual(["ready", "ready", "claimed"]);
          expect(
            yield* settleCodes(fixture.store, {
              ...firstOf(claims),
              caller: worker,
            }),
          ).toEqual(SETTLES.map(() => "claim_lost"));
          const reclaimed = yield* claimById(fixture.store, worker, spare);
          expect(reclaimed.task.state).toBe("claimed");
        }),
    );
  });

  it.effect("keeps a Session's calls inside its own Workspace", () =>
    Effect.gen(function* () {
      const fixture = setup();
      insertSession(fixture.database, "session_01");
      const task = yield* create(fixture.store);
      const outsider = sessionCaller("session_01", OTHER_WORKSPACE);
      expect(yield* codeOf(show(fixture.store, task.id, outsider))).toBe(
        "resource_not_found",
      );
      expect(yield* codeOf(claimById(fixture.store, outsider, task))).toBe(
        "resource_not_found",
      );
      expect(yield* codeOf(create(fixture.store, { caller: outsider }))).toBe(
        "role_denied",
      );
      expect(
        yield* codeOf(claimReady(fixture.store, outsider, { path: "dev" })),
      ).toBe("role_denied");
      expect(
        yield* codeOf(
          send(fixture.store, outsider, {
            method: "board.task.list",
            parameters: { workspaceId: WORKSPACE },
          }),
        ),
      ).toBe("role_denied");
      expect((yield* show(fixture.store, task.id)).task.state).toBe("ready");
    }),
  );

  it.effect(
    "shows a Run ledger task and refuses every board change to it",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        fixture.database.exec(`
          INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
            VALUES ('run_01', '${WORKSPACE}', 1, '${AT}');
          INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
            VALUES ('task_ledger', 'run_01', 'a', 'Plan the work.', 1, '${AT}', '${AT}');`);
        const shown = yield* show(fixture.store, "task_ledger");
        expect(shown.task).toMatchObject({
          ownedBy: "run-ledger",
          path: "runs",
          revision: "1",
          state: "ready",
          text: "Plan the work.",
        });
        expect(
          yield* codeOf(
            claimById(fixture.store, OPERATOR, {
              id: "task_ledger",
              revision: "1",
            }),
          ),
        ).toBe("board_ledger_owned");
        const ledgerTask = { id: "task_ledger", revision: "1" };
        expect(
          yield* settleCodes(fixture.store, {
            claimToken: "t".repeat(43),
            task: ledgerTask,
          }),
        ).toEqual(SETTLES.map(() => "board_ledger_owned"));
        const cancelOrReopen = yield* Effect.forEach(
          ["board.task.cancel", "board.task.reopen"] as const,
          (method) =>
            codeOf(
              send(fixture.store, OPERATOR, {
                method,
                parameters: {
                  commandId: command(),
                  expectedRevision: "1",
                  taskId: "task_ledger",
                },
              }),
            ),
        );
        expect(cancelOrReopen).toEqual([
          "board_ledger_owned",
          "board_ledger_owned",
        ]);
        expect(
          yield* codeOf(claimReady(fixture.store, OPERATOR, { path: "runs" })),
        ).toBe("board_no_ready_task");
        const listed = expectMethod(
          yield* send(fixture.store, OPERATOR, {
            method: "board.task.list",
            parameters: { state: "ready", workspaceId: WORKSPACE },
          }),
          "board.task.list",
        );
        expect(listed.items.map((item) => item.id)).toEqual(["task_ledger"]);
      }),
  );

  it.effect("lists by path, state and labels, one page at a time", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const auth = [{ key: "area", value: "auth" }];
      const tasks = yield* Effect.forEach([1, 2, 3, 4], (index) =>
        create(store, {
          ...(index % 2 === 0 ? { labels: auth } : {}),
          path: index === 4 ? "ops" : "dev",
        }),
      );
      yield* claimById(store, OPERATOR, firstOf(tasks));
      const list = (parameters: Record<string, unknown>) =>
        Effect.map(
          send(store, OPERATOR, {
            method: "board.task.list",
            parameters: { workspaceId: WORKSPACE, ...parameters },
          }),
          (result) => expectMethod(result, "board.task.list"),
        );
      expect(ids(yield* list({ path: "dev", state: "ready" }))).toEqual([
        tasks[1]?.id,
        tasks[2]?.id,
      ]);
      expect(ids(yield* list({ labels: auth }))).toEqual([
        tasks[1]?.id,
        tasks[3]?.id,
      ]);
      const first = yield* list({ limit: 3 });
      expect(ids(first)).toHaveLength(3);
      expect(
        ids(yield* list({ afterCursor: first.nextCursor, limit: 3 })),
      ).toEqual([tasks[3]?.id]);
    }),
  );
});

/** What one claimant got: the task it claimed, or the code that refused it. */
type Outcome = {
  readonly code: string;
  readonly kind: "id" | "path";
  readonly taskId?: string;
};

/** The code a losing claimant of each kind must get, and nothing else. */
const LOSING_CODE = {
  id: "board_revision_conflict",
  path: "board_no_ready_task",
} as const;

describe("board claim race", () => {
  /**
   * Limitation: node:sqlite is synchronous, so each claim runs its whole
   * BEGIN IMMEDIATE transaction without yielding, and the two connections
   * never hold overlapping transactions. The fibers here decide the order
   * the claimants run in and nothing more; that order rotates every round, by-id and
   * by-path claimants race for the same task on both Nodes' connections, and
   * the claim's read-side checks (revision, state, ready filter) are what
   * keeps one winner. The UPDATE's revision compare is a second guard that
   * no order reachable here can exercise.
   */
  it.effect(
    "gives each task exactly one winner across two Nodes' connections in 1,000 of 1,000 rounds",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const nodes = [fixture.store, boardStore(fixture.open(), "b")] as const;
        const nodeAt = (index: number): BoardStore =>
          nodes[index % 2] ?? fixture.store;
        const claimedAt = (at: string) =>
          fixture.database
            .prepare(
              "SELECT thread_id AS id FROM board_tasks WHERE claimed_at = ?",
            )
            .all(at)
            .map((row) => String(row.id));
        const rounds = 1000;
        const problems = yield* Effect.forEach(
          Array.from({ length: rounds }, (_, round) => round),
          (round) =>
            Effect.gen(function* () {
              const path = `race/r${String(round)}`;
              const task = yield* create(nodeAt(round), { path });
              const decoy = yield* create(nodeAt(round + 1), {
                path: `${path}x`,
              });
              const claimants = 2 + (round % 7);
              const attempts = Array.from({ length: claimants }, (_, slot) => {
                const index = (slot + round) % claimants;
                const kind: Outcome["kind"] =
                  (index + round) % 2 === 0 ? "id" : "path";
                const store = nodeAt(index + round);
                const attempt =
                  kind === "id"
                    ? claimById(store, OPERATOR, { ...task, leaseSeconds: 30 })
                    : claimReady(store, OPERATOR, { path });
                return Effect.yieldNow.pipe(
                  Effect.andThen(attempt),
                  Effect.match({
                    onFailure: (error): Outcome => ({ code: error.code, kind }),
                    onSuccess: (claimed): Outcome => ({
                      code: "claimed",
                      kind,
                      taskId: claimed.task.id,
                    }),
                  }),
                );
              });
              const outcomes = yield* Effect.all(attempts, {
                concurrency: "unbounded",
              });
              const won = outcomes.filter(
                (outcome) => outcome.code === "claimed",
              );
              const shown = yield* show(nodeAt(round), task.id);
              const claimedNow = claimedAt(shown.task.claim?.claimedAt ?? "");
              const lost = outcomes.filter(
                (outcome) =>
                  outcome.code !== "claimed" &&
                  outcome.code !== LOSING_CODE[outcome.kind],
              );
              const decoyState = (yield* show(nodeAt(round), decoy.id)).task
                .state;
              yield* TestClock.adjust("31 seconds");
              const kinds = new Set(outcomes.map((outcome) => outcome.kind));
              return won.length === 1 &&
                won[0]?.taskId === task.id &&
                lost.length === 0 &&
                kinds.size === 2 &&
                decoyState === "ready" &&
                claimedNow.length === 1 &&
                claimedNow[0] === task.id
                ? []
                : [{ claimedNow, decoyState, outcomes, round }];
            }),
        );
        expect(problems.flat()).toEqual([]);
      }),
    120_000,
  );
});
