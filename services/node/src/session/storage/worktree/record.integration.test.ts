import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { appendDerivedEvent } from "../../../storage/journal/index.js";
import {
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
} from "../../../testing/built-interaction.js";
import { startFakeExecutorNode } from "../../../testing/fake-executor-node.js";

import { recordSessionWorktreeTeardown } from "./record.js";

const AT = "2026-12-16T12:00:00.000Z";
const DIGEST = "a".repeat(64);
const OLD_REASON = "The Project teardown command exited with code 3.";

/** A teardown journaled before its payload carried a reason code: free text, version 1. */
const insertOldTeardown = (path: string) => {
  const database = new DatabaseSync(path);
  try {
    database
      .prepare(
        `INSERT INTO domain_events(event_id, source, event_type, schema_version, ts_ms,
          recorded_at, aggregate_type, aggregate_id, aggregate_sequence, command_id, payload_json)
         VALUES ('event_00000000000000000000000001', 'session', 'session.teardown.completed', 1, ?, ?,
          'session-worktree-teardown', 'session_old', 1, NULL, ?)`,
      )
      .run(
        Date.parse(AT),
        AT,
        JSON.stringify({
          reason: OLD_REASON,
          sessionId: "session_old",
          state: "failed",
        }),
      );
  } finally {
    database.close();
  }
};

/** A Session's setup and teardown outcomes, journaled the way the Node journals them now. */
const recordOutcomes = (path: string) => {
  const database = new DatabaseSync(path);
  try {
    appendDerivedEvent(database, {
      aggregateId: "session_new",
      aggregateType: "session-worktree-setup",
      kind: "session.setup.completed",
      payloadJson: JSON.stringify({
        sessionId: "session_new",
        setupDigest: DIGEST,
        state: "succeeded",
      }),
      recordedAt: AT,
    });
    recordSessionWorktreeTeardown(database, {
      reasonCode: "timed_out",
      recordedAt: AT,
      sessionId: "session_new",
      state: "failed",
      teardownDigest: DIGEST,
    });
  } finally {
    database.close();
  }
};

type ReadPage = {
  readonly events: readonly {
    readonly kind: string;
    readonly payload: unknown;
    readonly subject: { readonly id: string; readonly type: string };
    readonly v: number;
  }[];
};

it.live(
  "the public event read returns a Session's setup and teardown outcomes, never a stored free-text reason",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-outcomes-",
      });
      yield* startFakeExecutorNode(root);
      const path = join(
        resolveCurrentLocalNodeProfileLocation({
          profile: interactionTestProfile,
          runtimeRootOverride: root,
        }).runtimeDirectory,
        "maia.sqlite",
      );
      insertOldTeardown(path);
      recordOutcomes(path);

      const output = yield* runInteractionTestCli(root, [
        "events",
        "read",
        "--kind",
        "session.setup.completed,session.teardown.completed",
      ]);
      expect(output.stdout).not.toContain(OLD_REASON);
      const page = interactionCliResult(output) as ReadPage;
      expect(
        page.events.map(({ kind, payload, subject, v }) => ({
          kind,
          payload,
          subject: { id: subject.id, type: subject.type },
          v,
        })),
      ).toEqual([
        {
          kind: "session.setup.completed",
          payload: {
            sessionId: "session_new",
            setupDigest: DIGEST,
            state: "succeeded",
          },
          subject: { id: "session_new", type: "session-worktree-setup" },
          v: 1,
        },
        {
          kind: "session.teardown.completed",
          payload: {
            reasonCode: "timed_out",
            sessionId: "session_new",
            state: "failed",
            teardownDigest: DIGEST,
          },
          subject: { id: "session_new", type: "session-worktree-teardown" },
          v: 2,
        },
      ]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);
