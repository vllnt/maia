import { describe, expect, it } from "vitest";

import {
  assignChildWakeBatches,
  listPendingChildWakes,
} from "../../session/parent-wake/storage/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { makeReadySession } from "../../testing/seeds/index.js";

import {
  assignPrWakeBatches,
  listFiredKeys,
  listPendingPrWakes,
  recordPrWakes,
} from "./fires.js";

const AT = "2026-11-20T10:00:00.000Z";
const LINK = "prlink_0001";

/** A ready Session that opted in to its children's wakes and holds one linked pull request. */
const makeWatchingSession = () => {
  const database = makeSessionTestDatabase();
  const sessionId = makeReadySession(database, "", {
    wakeOnChildSettle: true,
  });
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO pr_links(link_id, session_id, repository, number,
        allowed_authors_json, watching, revision, created_at, updated_at)
      VALUES (?, ?, 'example-org/example-repo', 7, '[]', 1, 1, ?, ?)`,
    )
    .run(LINK, sessionId, AT, AT);
  database.exec("PRAGMA foreign_keys = ON");
  return { database, sessionId };
};

const merged = {
  key: "merged:abc",
  kind: "merged",
  line: "- The pull request was merged.",
};
const passed = {
  key: "checks_passed:abc",
  kind: "checks_passed",
  line: "- Every check passed at the head commit.",
};

describe("a watched pull request's wake fires", () => {
  it("records each event once, however often a poll sees it", () => {
    const { database, sessionId } = makeWatchingSession();
    const record = () => {
      recordPrWakes(database, {
        events: [passed, merged],
        linkId: LINK,
        now: AT,
        sessionId,
      });
    };
    record();
    record();
    expect(listFiredKeys(database, LINK)).toEqual([passed.key, merged.key]);
  });

  it("records each new head, base and queue event as one pending fire, and a re-poll adds none", () => {
    const { database, sessionId } = makeWatchingSession();
    const events = [
      "checks_awaiting:abc",
      "checks_done:abc",
      "checks_none:abc",
      "rebase_required:abc",
      "queue_removed:9002",
    ].map((key) => ({ key, kind: key.split(":")[0] ?? "", line: `- ${key}` }));
    const poll = () =>
      recordPrWakes(database, { events, linkId: LINK, now: AT, sessionId });
    expect(poll()).toBe(true);
    expect(poll()).toBe(false);
    const fires = database
      .prepare(
        "SELECT event_key AS key, topic, outcome FROM trigger_fires ORDER BY rowid",
      )
      .all();
    expect(fires).toEqual(
      events.map(({ key, kind }) => ({ key, outcome: "pending", topic: kind })),
    );
    const topics = database
      .prepare("SELECT topics_json AS topics FROM triggers")
      .all()
      .map(({ topics }) => JSON.parse(String(topics)) as unknown);
    expect(topics).toEqual([
      expect.arrayContaining(events.map(({ kind }) => kind)),
    ]);
  });

  it("batches a link's pending fires into one turn and keeps the batch until it settles", () => {
    const { database, sessionId } = makeWatchingSession();
    recordPrWakes(database, {
      events: [passed],
      linkId: LINK,
      now: AT,
      sessionId,
    });
    assignPrWakeBatches(database);
    recordPrWakes(database, {
      events: [merged],
      linkId: LINK,
      now: AT,
      sessionId,
    });
    assignPrWakeBatches(database);
    const [wake, ...others] = listPendingPrWakes(database);
    expect(others).toEqual([]);
    expect(wake?.text).toContain("example-org/example-repo#7");
    expect(wake?.text).toContain("Every check passed at the head commit.");
    expect(wake?.text).not.toContain("merged");
  });

  it("pauses batching and pending wakes until Project restore", () => {
    const { database, sessionId } = makeWatchingSession();
    try {
      const record = (event: typeof passed) =>
        recordPrWakes(database, {
          events: [event],
          linkId: LINK,
          now: AT,
          sessionId,
        });
      const archive = (archived: boolean) =>
        database
          .prepare(
            "UPDATE projects SET archived_at = CASE WHEN ? THEN updated_at END WHERE project_id = 'project_01'",
          )
          .run(Number(archived));
      record(passed);
      archive(true);
      assignPrWakeBatches(database);
      expect(
        database
          .prepare("SELECT 1 FROM trigger_fires WHERE batch_key IS NOT NULL")
          .get(),
      ).toBeUndefined();
      archive(false);
      assignPrWakeBatches(database);
      const wakes = listPendingPrWakes(database);
      expect(wakes).toHaveLength(1);
      archive(true);
      expect(listPendingPrWakes(database)).toEqual([]);
      archive(false);
      expect(listPendingPrWakes(database)).toEqual(wakes);
    } finally {
      database.close();
    }
  });

  it("are never sent as a parent's wake on its children", () => {
    const { database, sessionId } = makeWatchingSession();
    recordPrWakes(database, {
      events: [merged],
      linkId: LINK,
      now: AT,
      sessionId,
    });
    assignPrWakeBatches(database);
    assignChildWakeBatches(database);
    expect(listPendingChildWakes(database, 0)).toEqual([]);
  });
});
