import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliIo, makeCli } from "../index.js";
import {
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const at = "2026-11-23T09:00:00.000Z";
const later = "2026-11-23T09:05:00.000Z";
const operator = { id: "actor_local_user", kind: "person" } as const;
const reviewer = {
  agent: "reviewer",
  kind: "session",
  via: operator,
} as const;
const worker = {
  agent: "worker",
  kind: "session",
  sessionId: "session_01",
  via: operator,
} as const;
const root = {
  author: reviewer,
  createdAt: at,
  id: "thread_01",
  labels: [{ key: "area", value: "auth" }],
  links: [],
  schemaVersion: "maia.board/v1",
  text: "Plan the login fix.",
  threadId: "thread_01",
} as const;
const answer = {
  ...root,
  author: worker,
  createdAt: later,
  id: "message_02",
  labels: [],
  text: "Ship it Friday.",
} as const;
const summary = {
  author: reviewer,
  createdAt: at,
  excerpt: "Plan the login fix.",
  id: "thread_01",
  lastActivityAt: later,
  path: "dev/api",
  replyCount: 1,
  schemaVersion: "maia.board/v1",
  workspaceId: "workspace_01",
} as const;
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "thread_01", type: "board_thread" },
  updatedAt: at,
});
const posted = {
  commandId: "command_01",
  delivery: "new",
  message: root,
  method: "board.message.post",
  receipt: receipt("board.message.post"),
  thread: {
    boardId: "board_01",
    createdAt: at,
    id: "thread_01",
    path: "dev/api",
    schemaVersion: "maia.board/v1",
  },
} as const;
const replied = {
  commandId: "command_01",
  delivery: "new",
  message: answer,
  method: "board.message.reply",
  receipt: receipt("board.message.reply"),
} as const;
const read = {
  actor: reviewer,
  items: [
    summary,
    {
      ...summary,
      excerpt: "Fix the login.",
      id: "task_02",
      lastActivityAt: at,
      replyCount: 0,
      state: "ready",
    },
  ],
  method: "board.path.read",
  nextCursor: "7",
} as const;
const shown = {
  actor: reviewer,
  messages: [root, answer],
  method: "board.thread.show",
  nextCursor: "9",
  thread: summary,
} as const;

type Answer =
  | {
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly retryable: boolean;
      };
      readonly ok: false;
    }
  | { readonly ok: true; readonly result: unknown };

const fixture = (response: Answer, call?: ReturnType<typeof scriptedCall>) =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
      stdout: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
    };
    const transport = {
      request: (envelope: {
        readonly messageId: string;
        readonly payload: unknown;
      }) =>
        Effect.runPromise(
          Ref.update(requests, (values) => [...values, envelope.payload]).pipe(
            Effect.as({
              correlationId: envelope.messageId,
              kind: "response" as const,
              messageId: "response_01",
              payload: response,
              protocolVersion: MAIA_PROTOCOL_VERSION,
            }),
          ),
        ),
    };
    const cli = makeCli(
      scriptedDependencies(
        scriptedConnector(scriptedConnection(transport)),
        call === undefined ? {} : { call },
      ),
    );
    return {
      requests,
      run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
      stderr,
      stdout,
    };
  });

const cases = [
  {
    argv: [
      "post",
      "dev/api",
      "Plan the login fix.",
      "--workspace",
      "workspace_01",
      "--label",
      "area=auth",
      "--as",
      "reviewer",
      "--command-id",
      "command_01",
    ],
    parameters: {
      as: "reviewer",
      commandId: "command_01",
      labels: [{ key: "area", value: "auth" }],
      path: "dev/api",
      text: "Plan the login fix.",
      workspaceId: "workspace_01",
    },
    result: posted,
  },
  {
    argv: [
      "reply",
      "thread_01",
      "Ship it Friday.",
      "--as",
      "worker",
      "--command-id",
      "command_01",
    ],
    parameters: {
      as: "worker",
      commandId: "command_01",
      text: "Ship it Friday.",
      threadId: "thread_01",
    },
    result: replied,
  },
  {
    argv: [
      "read",
      "dev",
      "--workspace",
      "workspace_01",
      "--as",
      "reviewer",
      "--limit",
      "2",
      "--after",
      "12",
    ],
    parameters: {
      afterCursor: "12",
      as: "reviewer",
      limit: 2,
      path: "dev",
      workspaceId: "workspace_01",
    },
    result: read,
  },
  {
    argv: [
      "show",
      "thread_01",
      "--as",
      "reviewer",
      "--limit",
      "100",
      "--after",
      "3",
    ],
    parameters: {
      afterCursor: "3",
      as: "reviewer",
      limit: 100,
      threadId: "thread_01",
    },
    result: shown,
  },
] as const;

cases.forEach((entry) => {
  void test(`board ${entry.argv[0]} maps to one SDK operation with --as and --json`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture({ ok: true, result: entry.result });
        assert.equal(yield* output.run(["--json", "board", ...entry.argv]), 0);
        assert.deepEqual(yield* Ref.get(output.requests), [
          { method: entry.result.method, parameters: entry.parameters },
        ]);
        assert.deepEqual(JSON.parse((yield* Ref.get(output.stdout)).join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(yield* Ref.get(output.stderr), []);
      }),
    ));
});

void test("board read and show send no limit or cursor unless asked, and take --as without it adding access", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sent = (result: unknown, argv: readonly string[]) =>
        Effect.gen(function* () {
          const output = yield* fixture({ ok: true, result });
          assert.equal(yield* output.run(["board", ...argv]), 0);
          return yield* Ref.get(output.requests);
        });
      const readArgv = ["read", "dev", "--workspace", "workspace_01"];
      assert.deepEqual(yield* sent({ ...read, actor: operator }, readArgv), [
        {
          method: "board.path.read",
          parameters: { path: "dev", workspaceId: "workspace_01" },
        },
      ]);
      assert.deepEqual(yield* sent(read, [...readArgv, "--as", "reviewer"]), [
        {
          method: "board.path.read",
          parameters: {
            as: "reviewer",
            path: "dev",
            workspaceId: "workspace_01",
          },
        },
      ]);
      assert.deepEqual(
        yield* sent({ ...shown, actor: operator }, ["show", "thread_01"]),
        [
          {
            method: "board.thread.show",
            parameters: { threadId: "thread_01" },
          },
        ],
      );
      assert.deepEqual(
        yield* sent(shown, ["show", "thread_01", "--as", "reviewer"]),
        [
          {
            method: "board.thread.show",
            parameters: { as: "reviewer", threadId: "thread_01" },
          },
        ],
      );
    }),
  ));

void test("board post and reply print the new ids, and read and show print the threads", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const text = (entry: (typeof cases)[number]) =>
        Effect.gen(function* () {
          const output = yield* fixture({ ok: true, result: entry.result });
          assert.equal(yield* output.run(["board", ...entry.argv]), 0);
          return (yield* Ref.get(output.stdout)).join("");
        });
      assert.equal(yield* text(cases[0]), "thread_01\tposted\tdev/api\n");
      assert.equal(yield* text(cases[1]), "message_02\treplied\tthread_01\n");
      assert.equal(
        yield* text(cases[2]),
        [
          "as: reviewer via actor_local_user",
          "THREAD     STATE  REPLIES  ACTIVITY                  PATH     EXCERPT",
          "thread_01  -      1        2026-11-23T09:05:00.000Z  dev/api  Plan the login fix.",
          "task_02    ready  0        2026-11-23T09:00:00.000Z  dev/api  Fix the login.",
          "next: --after 7",
          "",
        ].join("\n"),
      );
      assert.equal(
        yield* text(cases[3]),
        [
          "as: reviewer via actor_local_user",
          "thread_01\tthread\tdev/api\treplies=1\tPlan the login fix.",
          "last activity: 2026-11-23T09:05:00.000Z",
          "",
          `thread_01\t${at}\treviewer via actor_local_user`,
          "| Plan the login fix.",
          "",
          `message_02\t${later}\tworker via actor_local_user (session_01)`,
          "| Ship it Friday.",
          "",
          "next: --after 9",
          "",
        ].join("\n"),
      );
    }),
  ));

const DASHED = "--- notes";

void test("board post and reply take a text that starts with -- after a -- terminator, and refuse it without one", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const post = yield* fixture({
        ok: true,
        result: {
          ...posted,
          message: { ...root, text: DASHED },
          thread: { ...posted.thread, path: "dev" },
        },
      });
      assert.equal(
        yield* post.run([
          "board",
          "post",
          "--workspace",
          "workspace_01",
          "--command-id",
          "command_01",
          "dev",
          "--",
          DASHED,
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(post.requests), [
        {
          method: "board.message.post",
          parameters: {
            commandId: "command_01",
            path: "dev",
            text: DASHED,
            workspaceId: "workspace_01",
          },
        },
      ]);
      const reply = yield* fixture({
        ok: true,
        result: { ...replied, message: { ...answer, text: DASHED } },
      });
      assert.equal(
        yield* reply.run([
          "board",
          "reply",
          "--command-id",
          "command_01",
          "thread_01",
          "--",
          DASHED,
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(reply.requests), [
        {
          method: "board.message.reply",
          parameters: {
            commandId: "command_01",
            text: DASHED,
            threadId: "thread_01",
          },
        },
      ]);
      const refused = yield* fixture({ ok: true, result: {} });
      assert.equal(
        yield* refused.run([
          "board",
          "post",
          "dev",
          DASHED,
          "--workspace",
          "workspace_01",
        ]),
        64,
      );
      assert.deepEqual(yield* Ref.get(refused.requests), []);
    }),
  ));

void test("board show names a task's state and lease when the thread is a task", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const task = {
        claim: {
          binding: "lease",
          claimant: worker,
          claimedAt: at,
          leaseExpiresAt: "2026-11-23T09:10:00.000Z",
        },
        createdAt: at,
        id: "thread_01",
        labels: [],
        ownedBy: "board",
        path: "dev/api",
        priority: "normal",
        revision: "2",
        schemaVersion: "maia.board/v1",
        state: "claimed",
        title: "Plan the login fix.",
        updatedAt: at,
        workspaceId: "workspace_01",
      } as const;
      const output = yield* fixture({
        ok: true,
        result: {
          actor: operator,
          messages: [root],
          method: "board.thread.show",
          task,
          thread: { ...summary, replyCount: 0, state: "claimed" },
        },
      });
      assert.equal(yield* output.run(["board", "show", "thread_01"]), 0);
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        [
          "thread_01\tclaimed\tdev/api\treplies=0\tPlan the login fix.",
          "last activity: 2026-11-23T09:05:00.000Z",
          "claimant: worker via actor_local_user (session_01)",
          "lease until: 2026-11-23T09:10:00.000Z",
          "",
          `thread_01\t${at}\treviewer via actor_local_user`,
          "| Plan the login fix.",
          "",
        ].join("\n"),
      );
    }),
  ));

/** The Node refuses a post and a read of a Workspace it does not know with this code and message. */
const UNKNOWN_WORKSPACE = "The Workspace was not found.";

const refusals: readonly {
  readonly argv: readonly [string, ...string[]];
  readonly code: string;
  readonly exit: number;
  readonly hint: string;
  readonly message?: string;
}[] = [
  {
    argv: ["post", "dev", "Plan.", "--workspace", "workspace_01"],
    code: "board_limit_exceeded",
    exit: 70,
    hint: "Reason: board_limit_exceeded. Next: maia board post --help",
  },
  {
    argv: ["post", "dev", "Plan.", "--workspace", "workspace_99"],
    code: "resource_not_found",
    exit: 66,
    hint: "Reason: resource_not_found. Next: maia workspace list --project <project-id>",
    message: UNKNOWN_WORKSPACE,
  },
  {
    argv: ["post", "dev", "Plan.", "--workspace", "workspace_01"],
    code: "role_denied",
    exit: 77,
    hint: "Reason: role_denied. Next: maia context show",
  },
  {
    argv: [
      "post",
      "dev",
      "Plan.",
      "--workspace",
      "workspace_01",
      "--command-id",
      "command_01",
    ],
    code: "storage_conflict",
    exit: 70,
    hint: "Reason: storage_conflict. Next: maia receipt show command_01",
  },
  {
    argv: ["reply", "thread_99", "Noted."],
    code: "resource_not_found",
    exit: 66,
    hint: "Reason: resource_not_found. Next: maia board read <path> --workspace <workspace-id>",
  },
  {
    argv: ["reply", "thread_01", "Noted.", "--command-id", "command_01"],
    code: "storage_conflict",
    exit: 70,
    hint: "Reason: storage_conflict. Next: maia receipt show command_01",
  },
  {
    argv: ["reply", "thread_01", "Noted."],
    code: "board_limit_exceeded",
    exit: 70,
    hint: "Reason: board_limit_exceeded. Next: maia board reply --help",
  },
  {
    argv: ["read", "dev", "--workspace", "workspace_01"],
    code: "role_denied",
    exit: 77,
    hint: "Reason: role_denied. Next: maia context show",
  },
  {
    argv: ["read", "dev", "--workspace", "workspace_99"],
    code: "resource_not_found",
    exit: 66,
    hint: "Reason: resource_not_found. Next: maia workspace list --project <project-id>",
    message: UNKNOWN_WORKSPACE,
  },
  {
    argv: ["show", "thread_99"],
    code: "resource_not_found",
    exit: 66,
    hint: "Reason: resource_not_found. Next: maia board read <path> --workspace <workspace-id>",
  },
  {
    argv: ["show", "thread_01"],
    code: "storage_failed",
    exit: 70,
    hint: "Reason: storage_failed.",
  },
];

refusals.forEach((entry) => {
  void test(`board ${entry.argv[0]} prints ${entry.hint} for ${entry.code}, in text and JSON`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const failure = {
          error: {
            code: entry.code,
            message: entry.message ?? "The board refused.",
            retryable: false,
          },
          ok: false,
        } as const;
        const text = yield* fixture(failure);
        assert.equal(yield* text.run(["board", ...entry.argv]), entry.exit);
        assert.equal(
          (yield* Ref.get(text.stderr)).join(""),
          `maia: ${failure.error.message}\n${entry.hint}\n`,
        );
        const json = yield* fixture(failure);
        assert.equal(
          yield* json.run(["--json", "board", ...entry.argv]),
          entry.exit,
        );
        assert.deepEqual(JSON.parse((yield* Ref.get(json.stderr)).join("")), {
          error: failure.error,
          hint: entry.hint,
          ok: false,
        });
      }),
    ));
});

void test("board tasks and board with no leaf are usage errors that send no request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ ok: true, result: {} });
      assert.equal(yield* output.run(["board", "tasks"]), 64);
      assert.equal(yield* output.run(["board"]), 64);
      assert.deepEqual(yield* Ref.get(output.requests), []);
      assert.equal(
        (yield* Ref.get(output.stderr)).join(""),
        [
          "maia: 'maia board tasks' takes a command: create, plan, claim, renew, release, complete, fail, cancel, reopen, assign, update, delegate, needs, list, show.",
          "Usage:",
          "  maia board tasks <command>",
          "Run 'maia board tasks --help' for details.",
          "maia: 'maia board' takes a command: post, reply, read, show, tasks.",
          "Usage:",
          "  maia board <command>",
          "Run 'maia board --help' for details.",
          "",
        ].join("\n"),
      );
    }),
  ));

void test("board message leaves refuse bad input before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ ok: true, result: {} });
      const exits = [
        // post needs text and a Workspace, and a path is lowercase segments.
        yield* output.run(["board", "post", "dev"]),
        yield* output.run(["board", "post", "dev", "Plan."]),
        yield* output.run([
          "board",
          "post",
          "Dev",
          "Plan.",
          "--workspace",
          "workspace_01",
        ]),
        yield* output.run([
          "board",
          "post",
          "dev",
          "Plan.",
          "--workspace",
          "workspace_01",
          "--session-id",
          "session_99",
        ]),
        // reply: a thread and a text.
        yield* output.run(["board", "reply", "thread_01"]),
        yield* output.run(["board", "reply", "thread_01", "A", "B"]),
        // read: a path, a Workspace, a bounded page and a numeric cursor.
        yield* output.run(["board", "read", "--workspace", "workspace_01"]),
        yield* output.run(["board", "read", "dev"]),
        yield* output.run([
          "board",
          "read",
          "dev",
          "--workspace",
          "workspace_01",
          "--limit",
          "101",
        ]),
        yield* output.run([
          "board",
          "read",
          "dev",
          "--workspace",
          "workspace_01",
          "--after",
          "not-a-cursor",
        ]),
        // show: one thread and a bounded page.
        yield* output.run(["board", "show"]),
        yield* output.run(["board", "show", "thread_01", "thread_02"]),
        yield* output.run(["board", "show", "thread_01", "--limit", "0"]),
        yield* output.run(["board", "show", "thread_01", "--workspace", "w"]),
      ];
      assert.deepEqual(
        exits,
        exits.map(() => 64),
      );
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

const refusedInput = [
  {
    argv: ["post", "dev", "Plan."],
    message:
      "maia: Pass --workspace: No registered Project contains this folder and no Workspace is selected. Or run 'maia project register .' in the repository.",
  },
  {
    argv: ["read", "dev"],
    message:
      "maia: Pass --workspace: No registered Project contains this folder and no Workspace is selected. Or run 'maia project register .' in the repository.",
  },
  {
    argv: ["post", "dev", "Plan.", "extra", "--workspace", "workspace_01"],
    message: "maia: The command takes 2 positional arguments.",
  },
  {
    argv: ["read", "dev", "extra", "--workspace", "workspace_01"],
    message: "maia: The command takes 1 positional argument.",
  },
  {
    argv: ["reply", "thread_01", "Noted.", "extra"],
    message: "maia: The command takes 2 positional arguments.",
  },
  {
    argv: ["show", "thread_01", "extra"],
    message: "maia: The command takes 1 positional argument.",
  },
  {
    argv: ["read", "dev", "--workspace", "workspace_01", "--limit", "101"],
    message: "maia: Option '--limit' must be an integer from 1 to 100.",
  },
  {
    argv: ["show", "thread_01", "--limit", "101"],
    message: "maia: Option '--limit' must be an integer from 1 to 100.",
  },
  {
    argv: ["tasks", "show", "task_01", "--limit", "101"],
    message: "maia: Option '--limit' must be an integer from 1 to 100.",
  },
  {
    argv: ["tasks", "show", "task_01", "--after", "x"],
    message:
      "maia: Option '--after' must be a non-negative signed 64-bit integer cursor.",
  },
  {
    argv: ["post", "dev", "Plan.", "--workspace", "workspace_01", "--", "x"],
    message: "maia: The command takes 2 positional arguments.",
  },
  {
    argv: ["read", "dev", "--workspace", "workspace_01", "--after", "x"],
    message:
      "maia: Option '--after' must be a non-negative signed 64-bit integer cursor.",
  },
  {
    argv: ["show", "thread_01", "--after", "x"],
    message:
      "maia: Option '--after' must be a non-negative signed 64-bit integer cursor.",
  },
] as const;

refusedInput.forEach((entry) => {
  void test(`board ${entry.argv.join(" ")} is refused with its reason before any request`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture({ ok: true, result: {} });
        assert.equal(yield* output.run(["board", ...entry.argv]), 64);
        assert.equal(
          (yield* Ref.get(output.stderr)).join("").split("\n")[0],
          entry.message,
        );
        assert.deepEqual(yield* Ref.get(output.requests), []);
      }),
    ));
});

void test("board post and read use the folder's or the selected Workspace when --workspace is omitted, before a --", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const call = scriptedCall((payload) =>
        typeof payload === "object" &&
        payload !== null &&
        Reflect.get(payload, "method") === "reference.resolve"
          ? {
              ok: true,
              result: {
                id: "workspace_default",
                kind: "workspace",
                match: "path",
                method: "reference.resolve",
                outcome: "resolved",
              },
            }
          : {
              error: {
                code: "resource_not_found",
                message: "Not found.",
                retryable: false,
              },
              ok: false,
            },
      );
      const output = yield* fixture(
        {
          ok: true,
          result: {
            ...read,
            items: read.items.map((item) => ({
              ...item,
              workspaceId: "workspace_default",
            })),
          },
        },
        call,
      );
      assert.equal(
        yield* output.run([
          "--json",
          "board",
          "read",
          "dev",
          "--as",
          "reviewer",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        {
          method: "board.path.read",
          parameters: {
            as: "reviewer",
            path: "dev",
            workspaceId: "workspace_default",
          },
        },
      ]);
      const post = yield* fixture(
        {
          ok: true,
          result: {
            ...posted,
            message: { ...root, text: DASHED },
            thread: { ...posted.thread, path: "dev" },
          },
        },
        call,
      );
      assert.equal(
        yield* post.run([
          "--json",
          "board",
          "post",
          "--command-id",
          "command_01",
          "dev",
          "--",
          DASHED,
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(post.requests), [
        {
          method: "board.message.post",
          parameters: {
            commandId: "command_01",
            path: "dev",
            text: DASHED,
            workspaceId: "workspace_default",
          },
        },
      ]);
    }),
  ));
