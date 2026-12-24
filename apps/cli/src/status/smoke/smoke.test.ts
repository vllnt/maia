import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { NODE_STATUS } from "../../testing/node-status.js";
import { checksOf, run } from "../testing/doctor.js";

const SMOKE = [
  "--json",
  "doctor",
  "--smoke",
  "--project",
  "project_01",
  "--harness",
  "codex-cli",
  "--timeout",
  "5s",
];

/**
 * A Node for the smoke: the start ends at `stage`, the turn at `state`,
 * and `archived` collects the Sessions it archives.
 */
const smokeNode = ({
  archived,
  satisfied = true,
  stage = "sent",
  state = "completed",
}: {
  readonly archived: string[];
  readonly satisfied?: boolean;
  readonly stage?: "failed" | "sent";
  readonly state?: "completed" | "failed";
}): Partial<CliDependencies> => ({
  archiveSession: ({ sessionId }) => {
    archived.push(sessionId);
    return Effect.succeed({ ok: true, value: {} }) as never;
  },
  planSessions: (input) =>
    Effect.succeed({
      ok: true,
      value: {
        items: [
          {
            commands: { create: "c", send: "s", start: "t" },
            index: 0,
            line: 1,
          },
        ],
        refusals: [],
        session: input.session,
        workspaceId: "workspace_01",
      },
    }),
  readStatus: () => Effect.succeed(NODE_STATUS),
  runSessions: () =>
    Effect.succeed({
      ok: true,
      value: [
        {
          index: 0,
          receipts: {},
          sent: {},
          sessionId: "session_01",
          stage,
          ...(stage === "sent"
            ? { turnId: "turn_01" }
            : {
                error: {
                  code: "configuration_invalid",
                  message: "Host disk headroom refused.",
                  operationId: "session.start",
                  retryable: false,
                },
              }),
        },
      ],
    }) as never,
  showSession: () =>
    Effect.succeed({
      ok: true,
      value: { session: { revision: "4" } },
    }) as never,
  waitTurns: () =>
    Effect.succeed({
      ok: true,
      value: {
        method: "turn.wait",
        satisfied,
        turns: satisfied
          ? [
              {
                id: "turn_01",
                revision: "2",
                sessionId: "session_01",
                state,
                updatedAt: "2026-12-04T00:00:00.000Z",
                ...(state === "failed"
                  ? { failureReason: "runtime_failed" }
                  : {}),
              },
            ]
          : [],
      },
    }) as never,
});

void test("doctor --smoke starts a throwaway Session, waits for its reply and archives it", async () => {
  const archived: string[] = [];
  const { code, stdout } = await run(smokeNode({ archived }), SMOKE);
  assert.equal(code, 0);
  assert.deepEqual(checksOf(stdout), [
    ["cli", true],
    ["node", true],
    ["smoke.start", true],
    ["smoke.reply", true],
    ["smoke.archive", true],
  ]);
  assert.deepEqual(archived, ["session_01"]);
});

void test("doctor --smoke fails with the reason when the start is refused, the reply never comes or the turn fails", async () => {
  const refused: string[] = [];
  const start = await run(
    smokeNode({ archived: refused, stage: "failed" }),
    SMOKE,
  );
  assert.equal(start.code, 70);
  assert.match(
    start.stdout,
    /"code":"smoke\.start","detail":"Host disk headroom refused\."/u,
  );
  // The smoke archives the Session it created even though it never ran.
  assert.deepEqual(refused, ["session_01"]);

  const late = await run(smokeNode({ archived: [], satisfied: false }), SMOKE);
  assert.equal(late.code, 70);
  assert.match(late.stdout, /"detail":"no reply within 5s"/u);
  assert.match(
    late.stdout,
    /"code":"smoke\.archive","detail":"session_01","ok":true/u,
  );

  const broken = await run(smokeNode({ archived: [], state: "failed" }), SMOKE);
  assert.equal(broken.code, 70);
  assert.match(broken.stdout, /"detail":"the turn ended runtime_failed"/u);
});

void test("doctor takes the smoke's options only with --smoke, and --smoke needs a Project and an executor", async () => {
  const node = smokeNode({ archived: [] });
  const stray = await run(node, ["doctor", "--project", "project_01"]);
  // 64: the usage error, as for any other wrong argument.
  assert.equal(stray.code, 64);
  const half = await run(node, ["doctor", "--smoke", "--project", "p"]);
  assert.equal(half.code, 64);
  const badExecutor = await run(node, [
    "doctor",
    "--smoke",
    "--project",
    "p",
    "--harness",
    "Not An Id",
  ]);
  assert.equal(badExecutor.code, 64);
});
