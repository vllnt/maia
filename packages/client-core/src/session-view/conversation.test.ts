import assert from "node:assert/strict";
import test from "node:test";

import type { Session } from "@maiaos/sdk";

import { reduceSessionAttach } from "../session-attach/index.js";
import {
  attachedFrame,
  everyItemKind,
  recordsFrame,
  synchronizedFrame,
} from "../testing/attach-frames.js";

import { sessionActions } from "./actions.js";
import {
  durationLabel,
  projectConversation,
  projectSessionSummary,
  queuedTurns,
  tokenLabel,
} from "./conversation.js";
import { initialLiveState, type LiveState } from "./live.js";
import type { TimelineTurn } from "./timeline.js";

const SESSION = "session_conversation";

const timelineTurn = (
  turnId: string,
  state: TimelineTurn["state"],
  inputText: string,
): TimelineTurn => ({
  inputText,
  revision: "1",
  state,
  turnId,
  updatedAt: "2026-10-02T10:00:00.000Z",
});

const live = (): LiveState => ({
  ...initialLiveState,
  status: "live",
  view: [
    attachedFrame(SESSION),
    recordsFrame(...everyItemKind(SESSION, "turn_live")),
    synchronizedFrame(19),
  ].reduce(reduceSessionAttach, initialLiveState.view),
});

void test("the conversation keeps Node order and lets the stream win", () => {
  const timeline = [
    timelineTurn("turn_old", "completed", "Old prompt"),
    timelineTurn("turn_live", "running", "Fix the failing test"),
    timelineTurn("turn_queued", "queued", "Then update the docs"),
  ];
  const conversation = projectConversation(timeline, live());
  assert.deepEqual(
    conversation.map((turn) => [turn.turnId, turn.status, turn.input]),
    [
      ["turn_old", "completed", "Old prompt"],
      // The streamed prompt is an item, so the timeline copy goes.
      ["turn_live", "running", undefined],
      ["turn_queued", "queued", "Then update the docs"],
    ],
  );
  const streamed = conversation[1];
  assert.equal(
    streamed?.items.some(({ item }) => item.kind === "usage"),
    false,
  );
  assert.equal(streamed?.items.length, 8);
  assert.deepEqual(
    queuedTurns(timeline).map((turn) => turn.turnId),
    ["turn_queued"],
  );
  assert.deepEqual(
    projectConversation(timeline).map((turn) => turn.items.length),
    [0, 0, 0],
  );
});

const session: Session = {
  createdAt: "2026-10-02T10:00:00.000Z",
  executor: {
    connectionId: "connection_0",
    kind: "codex-cli",
    model: "gpt-5",
  },
  id: SESSION,
  projectId: "project_0",
  revision: "4",
  schemaVersion: 4,
  state: "running",
  updatedAt: "2026-10-02T10:01:00.000Z",
  workspaceId: "workspace_0",
  workspaceRevision: "1",
};

void test("the summary names the executor, account, model, time and tokens", () => {
  const state = live();
  const conversation = projectConversation([], state);
  const now = Date.parse("2026-10-02T10:08:03.000Z");
  assert.deepEqual(
    projectSessionSummary({
      connectionName: "work account",
      conversation,
      live: state,
      now,
      session,
    }),
    {
      connection: "work account",
      elapsed: "8m 3s",
      executor: "Codex CLI",
      model: "gpt-5",
      title: "Fix the failing test",
      tokens: "1.2k",
      turns: 1,
    },
  );
  const stopped = projectSessionSummary({
    conversation: [],
    now,
    session: { ...session, state: "stopped" },
  });
  assert.equal(stopped.elapsed, "1m 0s");
  assert.equal(stopped.connection, "connection_0");
  assert.equal(stopped.title, "Untitled Session");
  assert.equal(stopped.tokens, undefined);
  assert.equal(durationLabel(3_723_000), "1h 2m");
  assert.equal(durationLabel(-5), "0s");
  assert.equal(tokenLabel(950), "950");
  const long = projectSessionSummary({
    conversation: [
      {
        input: `${"x".repeat(100)}\nsecond line`,
        items: [],
        status: "queued",
        turnId: "turn_1",
      },
    ],
  });
  assert.equal(long.title.length, 80);
  assert.ok(long.title.endsWith("…"));
});

void test("actions follow the Session state, its turns and its worktree", () => {
  const queued = [timelineTurn("turn_q", "queued", "next")];
  assert.deepEqual(sessionActions(session, queued), {
    archive: false,
    interrupt: true,
    resume: false,
    stop: true,
  });
  const worktree = {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/session",
    setup: "none" as const,
    state: "active" as const,
  };
  assert.deepEqual(
    sessionActions({ ...session, state: "stopped", worktree }, []),
    { archive: true, interrupt: false, resume: true, stop: false },
  );
  assert.deepEqual(sessionActions(undefined, []), {
    archive: false,
    interrupt: false,
    resume: false,
    stop: false,
  });
});
