import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { SESSION_ROLE_OPERATIONS } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSession } from "../../session/storage/index.js";
import { sessionCreateRequestDigest } from "../../session/storage/record/index.js";
import {
  sendTurn,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { makeReadySession } from "../../testing/seeds/index.js";

import { PERSON_ACTOR_ID, requirePersonWhilePaused } from "./paused.js";

/** An agent's actor: the Session credential of a parent or a child. */
const AGENT = "actor_session_agent";
const NOW = "2026-08-10T08:00:04.000Z";

let database: DatabaseSync;
let sequence = 0;

beforeEach(() => {
  database = makeSessionTestDatabase();
  // The Project lets a Session's tree grow past depth 1, so a child fits.
  database
    .prepare(
      `INSERT INTO project_session_guards(project_id, max_depth,
         max_live_children, max_messages_per_minute, max_leases_per_session,
         updated_at)
       VALUES ('project_01', 3, 8, 60, 8, ?)`,
    )
    .run(NOW);
  database.exec(
    "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('project_guard', 'project_01', 1)",
  );
});

afterEach(() => {
  database.close();
});

const next = (label: string): string => {
  sequence += 1;
  return `${label}_${String(sequence)}`;
};

/** A goal on the Session, paused; `marker` names the confirmation that paused it, and a plain transition has none. */
const pauseGoal = (sessionId: string, marker = ""): void => {
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at,
         state, paused_by)
       VALUES (?, 2, 'Ship the slice.', ?, ?, ?, 'paused', NULLIF(?, ''))
       ON CONFLICT(session_id) DO UPDATE SET state = 'paused', paused_by = excluded.paused_by`,
    )
    .run(sessionId, `sha256:${"a".repeat(64)}`, NOW, NOW, marker);
};

const resumeGoal = (sessionId: string): void => {
  database
    .prepare(
      "UPDATE session_goals SET state = 'active', paused_by = NULL WHERE session_id = ?",
    )
    .run(sessionId);
};

const revisionOf = (sessionId: string): string =>
  String(
    database
      .prepare("SELECT revision FROM sessions WHERE session_id = ?")
      .get(sessionId)?.revision,
  );

/** The code a write refuses with, or `admitted`. */
const outcome = (write: () => unknown): string => {
  try {
    write();
    return "admitted";
  } catch (error) {
    return String((error as { readonly code?: unknown }).code);
  }
};

const turnAs = (actorId: string, sessionId: string) => () => {
  const parameters = {
    commandId: next("command_turn"),
    expectedRevision: revisionOf(sessionId),
    input: { text: "Continue the task.", type: "text" as const },
    sessionId,
  };
  return sendTurn(
    database,
    { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
    NOW,
  );
};

const childAs = (actorId: string, parentSessionId: string) => () => {
  const parameters = {
    commandId: next("command_child"),
    expectedRevision: "0" as const,
    workspaceId: "workspace_01",
  };
  return createSession(
    database,
    {
      actorId,
      parameters,
      parentSessionId,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    NOW,
  );
};

describe("the write owners while a person's pause holds", () => {
  it("refuse an agent's turn and child, and admit the person's turn", () => {
    const sessionId = makeReadySession(database);
    pauseGoal(sessionId, "command_pause");
    expect(outcome(turnAs(AGENT, sessionId))).toBe("session_paused");
    expect(outcome(childAs(AGENT, sessionId))).toBe("session_paused");
    expect(outcome(turnAs(PERSON_ACTOR_ID, sessionId))).toBe("admitted");
  });

  it("refuse an agent's work on a child under the paused goal", () => {
    const sessionId = makeReadySession(database);
    const child = childAs(AGENT, sessionId)().session.id;
    pauseGoal(sessionId, "command_pause");
    expect(
      outcome(() => {
        requirePersonWhilePaused(database, {
          actorId: AGENT,
          sessionId: child,
        });
      }),
    ).toBe("session_paused");
  });

  it("admit agents again once a person resumes, and refuse nobody under a plain pause", () => {
    const sessionId = makeReadySession(database);
    pauseGoal(sessionId, "command_pause");
    resumeGoal(sessionId);
    expect(outcome(turnAs(AGENT, sessionId))).toBe("admitted");
    pauseGoal(sessionId);
    expect(outcome(turnAs(AGENT, sessionId))).toBe("admitted");
    expect(outcome(childAs(AGENT, sessionId))).toBe("admitted");
  });
});

const SOURCE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Every production source file: no test, no test helper and no migration. */
const sources = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return ["migrations", "testing"].includes(entry.name)
        ? []
        : sources(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });

const owners = (pattern: RegExp): readonly string[] =>
  sources(SOURCE_ROOT)
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => relative(SOURCE_ROOT, path))
    .toSorted();

describe("the one admission rule of a pause", () => {
  it("runs at every source that inserts a turn or a Session", () => {
    const writers = owners(/INSERT INTO (?:session_turns|sessions)\s*\(/u);
    expect(writers).toEqual([
      "session/storage/create/persist.ts",
      "session/turn/storage/queue/send/insert.ts",
    ]);
    writers.forEach((path) => {
      expect(readFileSync(join(SOURCE_ROOT, path), "utf8")).toMatch(
        /requirePersonWhilePaused\(/u,
      );
    });
  });

  it("leaves no other way to steer: a native steer runs as the person, and no Session role reaches a steer or a pause", () => {
    const steers = owners(/nativeSteerCommand\(\{/u);
    expect(steers).toEqual([
      "session/turn/application/requests/steer-confirm.ts",
    ]);
    expect(readFileSync(join(SOURCE_ROOT, steers[0] ?? ""), "utf8")).toMatch(
      /nativeSteerCommand\(\{\s*actorId: LOCAL_USER_ACTOR_ID,/u,
    );
    Object.values(SESSION_ROLE_OPERATIONS).forEach((operations) => {
      expect(
        operations.filter((method) =>
          /^(?:turn\.steer|session\.pause)\./u.test(method),
        ),
      ).toEqual([]);
    });
  });
});
