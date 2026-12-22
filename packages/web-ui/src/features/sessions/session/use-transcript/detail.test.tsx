import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HostProvider } from "../../../../host/index.js";
import { scriptedReads } from "../../../../testing/scripted-reads.js";
import { answerWith } from "../../../../testing/scripted-transport.js";
import type { HeldTasks } from "../held-tasks-view/index.js";
import {
  heldTask,
  LEASE_ENDED,
  tasksRead,
} from "../testing/held-task-fixtures.js";
import {
  codingSession,
  completedTurn,
  runningSession,
  runningTurn,
} from "../testing/transcript-fixtures.js";

import { DetailView } from "./detail.js";
import type { TranscriptState } from "./use-transcript.js";

const host = scriptedReads(answerWith({})).host;

const ready = (
  session = runningSession(),
  turns = [completedTurn(1, "Reply one")],
  runningTurnId?: string,
): TranscriptState => ({
  status: "ready",
  value: {
    pruned: false,
    ...(runningTurnId === undefined ? {} : { runningTurnId }),
    session,
    total: turns.length,
    turns,
  },
});

const html = (state: TranscriptState, tasks?: HeldTasks) =>
  renderToStaticMarkup(
    <HostProvider value={host}>
      <DetailView
        refresh={vi.fn()}
        sessionId="session_01"
        state={state}
        {...(tasks === undefined ? {} : { tasks })}
      />
    </HostProvider>,
  );

describe("a Session's detail", () => {
  it("shows the title, state, executor and worktree of a coding Session, under a heading that can take focus", () => {
    const markup = html(ready(codingSession()));
    expect(markup).toContain('<h2 tabindex="-1">Fix the flaky test</h2>');
    expect(markup).toContain('data-state="running"');
    expect(markup).toContain("<dt>Runs on</dt><dd>codex-cli</dd>");
    expect(markup).toContain("<code>maia/session-one</code>");
    expect(markup).toContain("main @ aaaaaaa");
    expect(markup).toContain("<dt>Worktree</dt><dd>active</dd>");
  });

  it("names the Agent of an Agent Session without a worktree, and its id when it has no title", () => {
    const { title, ...untitled } = runningSession();
    const markup = html(
      ready({
        ...untitled,
        agentDefinitionRef: {
          contentDigest: `sha256:${"c".repeat(64)}`,
          key: "reviewer",
          version: "1",
        },
      }),
    );
    expect(markup).toContain("<dd>Agent reviewer</dd>");
    expect(markup).not.toContain("<dt>Branch</dt>");
    expect(markup).not.toContain("<dt>Base</dt>");
    expect(markup).toContain(">session_01</h2>");
  });

  it("shows the transcript and the composer, and offers a steer only while a turn runs", () => {
    const idle = html(ready());
    expect(idle).toContain("Reply one");
    expect(idle).toContain(">Message</label>");
    expect(idle).not.toContain("A turn is running.");
    const markup = html(ready(runningSession(), [runningTurn(1)], "turn_01"));
    expect(markup).toContain("A turn is running.");
  });

  it.each([
    ["loading", "Loading Session"],
    ["unavailable", "The Node must serve session.show"],
    ["denied", "Not allowed"],
    ["offline", "Node not answering"],
  ] as const)(
    "says why there is no Session while it is %s",
    (status, words) => {
      const markup = html({ status });
      expect(markup).toContain(words);
      expect(markup).not.toContain("<textarea");
    },
  );
});

describe("the tasks a Session's detail shows", () => {
  it("lists the tasks the Session holds with id, title, state and lease, between the goal and the transcript", () => {
    const markup = html(
      ready(),
      tasksRead([
        heldTask("task_a", "session_01"),
        heldTask("task_b", "session_01", {
          claim: { leaseExpiresAt: LEASE_ENDED },
          state: "blocked",
        }),
        heldTask("task_c", "session_02"),
      ]),
    );
    expect(markup).toContain("<h2>Held tasks</h2>");
    expect(markup).toContain("<code>task_a</code>");
    expect(markup).toContain("Title of task_a");
    expect(markup).toContain("Lease until");
    expect(markup).toContain("Title of task_b");
    expect(markup).toContain('data-state="blocked">blocked<');
    expect(markup).toContain("Lease expired");
    expect(markup).not.toContain("task_c");
    expect(markup.indexOf("<h2>Goal</h2>")).toBeLessThan(
      markup.indexOf("<h2>Held tasks</h2>"),
    );
    expect(markup.indexOf("<h2>Held tasks</h2>")).toBeLessThan(
      markup.indexOf("Reply one"),
    );
  });

  it("says a Session that holds none holds none", () => {
    const markup = html(ready(), tasksRead([]));
    expect(markup).toContain("<h2>Held tasks</h2>");
    expect(markup).toContain("No tasks held");
  });

  it.each([
    ["unavailable", "Tasks: not on this Node yet"],
    ["denied", "Tasks unavailable"],
    ["offline", "Tasks unavailable"],
  ] as const)(
    "says the task read was %s and still shows the whole Session",
    (status, words) => {
      const markup = html(ready(codingSession()), { status });
      expect(markup).toContain(words);
      expect(markup).toContain('<h2 tabindex="-1">Fix the flaky test</h2>');
      expect(markup).toContain("Reply one");
      expect(markup).toContain(">Message</label>");
    },
  );

  it("shows no section for a Session opened without a list's tasks", () => {
    const markup = html(ready());
    expect(markup).not.toContain("Held tasks");
    expect(markup).toContain("Reply one");
  });
});
