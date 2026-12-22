import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { CODEX_COMMANDS } from "../../harness/codex/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { type GoalMirrorServices, mirrorGoalCommands } from "./requests.js";
import { makeNode, run, SESSION_ID } from "./testing/session-node.js";

/** The goal revision the mirrored change made. */
const CHANGED_AT = "2";

/**
 * A Node for the goal mirror: `node`'s Session on Codex, whose goal stands
 * at `goalRevision`, whose first `conflicts` sends lose their compare-and-set
 * to another send, and whose goal budget records each spend.
 */
const mirrorNode = (
  options: {
    readonly conflicts?: number;
    readonly goalRevision?: string;
    readonly kind?: string;
    readonly version?: string;
  } = {},
) => {
  const node = makeNode({
    kind: options.kind ?? "codex-cli",
    version: "version" in options ? options.version : CODEX_COMMANDS.from,
  });
  const spent: string[] = [];
  const conflicts = { left: options.conflicts ?? 0 };
  const { database } = node.services;
  const services: GoalMirrorServices = {
    ...node.services,
    database: {
      ...database,
      readSessionGoal: (sessionId) =>
        Effect.succeed({
          revision: options.goalRevision ?? CHANGED_AT,
          sessionId,
        }),
      sendTurn: (input) => {
        if (conflicts.left === 0) return database.sendTurn(input);
        conflicts.left -= 1;
        return Effect.fail(
          makeNodeRuntimeError("storage_conflict", "The Session moved on."),
        );
      },
      spendGoalBudget: (sessionId) =>
        Effect.sync(() => {
          spent.push(sessionId);
          return "spent" as const;
        }),
    },
  };
  return { sent: node.sent, services, spent };
};

/** Mirrors a person's goal change, which made goal revision 2, into the Session of `node`. */
const mirror = (node: ReturnType<typeof mirrorNode>, text?: string) =>
  run(
    mirrorGoalCommands(node.services, {
      actorId: "actor_local_user",
      commandId: "command_goal_update",
      revision: CHANGED_AT,
      sessionId: SESSION_ID,
      ...(text === undefined ? {} : { text }),
    }),
  );

describe("the harness's own goal after a person's goal change", () => {
  it("queues /goal clear, then /goal with the new text, without spending the goal's budget", async () => {
    const node = mirrorNode();
    await mirror(node, "Ship the chip row.");
    expect(node.sent).toEqual(["/goal clear", "/goal Ship the chip row."]);
    expect(node.spent).toEqual([]);
  });

  it("queues /goal clear alone for a cleared goal", async () => {
    const node = mirrorNode();
    await mirror(node);
    expect(node.sent).toEqual(["/goal clear"]);
  });

  it("reads the Session's revision again when another send moved it on", async () => {
    const node = mirrorNode({ conflicts: 2 });
    await mirror(node, "Ship it.");
    expect(node.sent).toEqual(["/goal clear", "/goal Ship it."]);
  });

  it("sends nothing once a newer change moved the goal on, since that change mirrors itself", async () => {
    const node = mirrorNode({ goalRevision: "3" });
    await mirror(node, "Ship it.");
    expect(node.sent).toEqual([]);
  });

  it("sends nothing to a harness that declares no /goal, or not at its version", async () => {
    const plain = mirrorNode({ kind: "test-commands", version: "1.2.0" });
    const older = mirrorNode({ version: "0.1.0" });
    const unreported = mirrorNode({ version: undefined });
    await Promise.all(
      [plain, older, unreported].map((node) => mirror(node, "Ship it.")),
    );
    expect([plain.sent, older.sent, unreported.sent]).toEqual([[], [], []]);
  });
});
