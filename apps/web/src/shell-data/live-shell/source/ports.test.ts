import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { Route } from "../../../preview-shell";
import { entryOf } from "../../../testing/session-fixtures";
import type { LiveSnapshot } from "../..";
import { FILE_UNREAD, NO_SESSION_YET } from "../../attachments";

import {
  attachmentPortOf,
  inboxPortOf,
  runTelling,
  runWithOutcome,
  sessionEditsOf,
  stopOf,
} from "./ports";
import { runningCommand } from "./testing/command";

const workspaceId = "workspace_one";

const live: LiveSnapshot = {
  byProject: new Map([["project_one", [entryOf()]]]),
  projects: [{ id: "project_one", name: "One" }],
  readAt: 0,
};

const onSession: Route = {
  kind: "session",
  projectId: "project_one",
  sessionId: "session_one",
  workspaceId,
};

const offSession: Route = { kind: "workspace", workspaceId };

const REFUSED = { text: "The Node refused it." };

describe("runWithOutcome", () => {
  it("tells the caller the Node took it and reads the Node again", async () => {
    const page = runningCommand();
    const outcomes: unknown[] = [];
    runWithOutcome(page)(Effect.void, (outcome) => outcomes.push(outcome));
    await page.settled();
    expect(outcomes).toEqual([{ status: "done" }]);
    expect(page.refreshes()).toBe(1);
  });

  it("tells the caller the Node's words for a refusal, and reads nothing again", async () => {
    const page = runningCommand();
    const outcomes: unknown[] = [];
    runWithOutcome(page)(Effect.fail(REFUSED), (outcome) =>
      outcomes.push(outcome),
    );
    await page.settled();
    expect(outcomes).toEqual([{ status: "failed", text: REFUSED.text }]);
    expect(page.refreshes()).toBe(0);
  });
});

describe("runTelling", () => {
  it("tells a success's caller it is done and reads again, and a refusal's caller the Node's words", async () => {
    const page = runningCommand();
    const told: string[] = [];
    const run = runTelling(page);
    run(
      Effect.void,
      (text) => told.push(`failed ${text}`),
      () => told.push("done"),
    );
    run(Effect.fail(REFUSED), (text) => told.push(`failed ${text}`));
    await page.settled();
    expect(told).toEqual(["done", `failed ${REFUSED.text}`]);
    expect(page.refreshes()).toBe(1);
  });
});

describe("stopOf", () => {
  it("refuses at once where nothing runs, and asks the Node which turn runs otherwise", async () => {
    const page = runningCommand();
    const outcomes: unknown[] = [];
    const stop = stopOf(page, live);
    stop(offSession, "turn_one", (outcome) => outcomes.push(outcome));
    expect(outcomes).toEqual([
      { status: "failed", text: "Nothing runs here to stop." },
    ]);
    stop(onSession, "turn_one", (outcome) => outcomes.push(outcome));
    await page.settled();
    expect(page.sent[0]?.body).toContain('"sessionId":"session_one"');
    expect(outcomes[1]).toMatchObject({ status: "failed" });
  });
});

describe("attachmentPortOf", () => {
  it("says a route with no Session has no file to read and no policy yet, without asking the Node", () => {
    const page = runningCommand();
    const port = attachmentPortOf(page.fork, live);
    const told: unknown[] = [];
    port.file(offSession, "sha", (file) => told.push(file));
    port.policy(offSession, (policy) => told.push(policy));
    expect(told).toEqual([
      { status: "failed", text: FILE_UNREAD },
      { status: "failed", text: NO_SESSION_YET },
    ]);
    expect(page.sent).toEqual([]);
  });

  it("reads the policy of the route's Session from the Node", async () => {
    const page = runningCommand();
    const told: unknown[] = [];
    attachmentPortOf(page.fork, live).policy(onSession, (policy) =>
      told.push(policy),
    );
    await page.settled();
    expect(page.sent.length).toBeGreaterThan(0);
    expect(told).toHaveLength(1);
  });
});

describe("sessionEditsOf", () => {
  it("reads only the snapshot again once a Session is marked read, never its transcript", async () => {
    const page = runningCommand();
    const snapshotReads: string[] = [];
    const edits = sessionEditsOf(
      page,
      {
        fork: page.fork,
        refreshSnapshot: () => snapshotReads.push("snapshot"),
      },
      runTelling(page),
    );
    edits.read("session_one");
    await page.settled();
    expect(snapshotReads).toEqual(["snapshot"]);
    expect(page.refreshes()).toBe(0);
  });

  it("tells a refused edit's caller the Node's words, and reads the Node again after a settings change either way", async () => {
    const page = runningCommand();
    const told: string[] = [];
    const edits = sessionEditsOf(
      page,
      { fork: page.fork, refreshSnapshot: page.refresh },
      runTelling(page),
    );
    edits.pin("session_one", true, (text) => told.push(`pin ${text}`));
    edits.settings(
      "session_one",
      { model: "model-one" },
      {
        onDone: () => told.push("settings done"),
        onFailed: () => told.push("settings failed"),
      },
    );
    await page.settled();
    expect(told).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^pin /u),
        "settings failed",
      ]),
    );
    expect(page.refreshes()).toBe(1);
  });
});

describe("inboxPortOf", () => {
  it("tells a refused Done its caller the Node's words", async () => {
    const page = runningCommand();
    const told: string[] = [];
    inboxPortOf(page.fork, runTelling(page)).settle(
      { id: "item_one", revision: "1" },
      (text) => told.push(text),
    );
    await page.settled();
    expect(told).toHaveLength(1);
  });
});
