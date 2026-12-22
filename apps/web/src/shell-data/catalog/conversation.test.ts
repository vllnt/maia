import { createElement } from "react";

import { EXECUTOR_IDS, type SessionHistoryMessage } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Transcript } from "../../preview-shell/conversation";
import { entryOf } from "../../testing/session-fixtures";
import { viewStatusOf } from "../rows";

import { conversationOf, turnOf } from "./conversation";

const message = (
  index: number,
  role: SessionHistoryMessage["role"],
  text: string,
): SessionHistoryMessage => ({ index, role, text, truncated: false });

describe("conversationOf", () => {
  it("keeps the person's messages, the replies and each tool the agent ran, in order", () => {
    expect(
      conversationOf([
        message(0, "user", "Fix the parser"),
        { ...message(1, "tool", "ran tests"), toolName: "Bash" },
        message(2, "tool", "read a file"),
        message(3, "assistant", "Heard: Fix the parser"),
      ]),
    ).toEqual([
      { id: "msg-0", kind: "person", text: "Fix the parser" },
      { id: "msg-1", kind: "tool", name: "Bash", output: "ran tests" },
      { id: "msg-2", kind: "tool", name: "Tool", output: "read a file" },
      { id: "msg-3", kind: "assistant", text: "Heard: Fix the parser" },
    ]);
  });

  it("shows where the executor compacted the context as a line, not the summary", () => {
    expect(
      conversationOf([
        message(0, "compaction", "This session is being continued."),
        message(1, "user", "/compact"),
      ]),
    ).toEqual([
      { id: "msg-0", kind: "receipt", text: "Context compacted" },
      { id: "msg-1", kind: "person", text: "/compact" },
    ]);
  });

  it("shows the handoff of a fork of a switched Session once, as a line, and the person's message alone in their bubble", () => {
    const page: readonly SessionHistoryMessage[] = [
      {
        ...message(0, "user", "ask five"),
        handoffFrom: "session_switched",
        turnId: "turn_five",
      },
      message(1, "assistant", "Heard: ask five"),
    ];
    const titles = new Map([["session_switched", "Parser fix"]]);

    const shown = conversationOf(page, [], (id) => titles.get(id));
    expect(shown).toEqual([
      {
        id: "handoff-0",
        kind: "receipt",
        text: "Context handed off from “Parser fix”",
      },
      { id: "msg-0", kind: "person", text: "ask five", turnId: "turn_five" },
      { id: "msg-1", kind: "assistant", text: "Heard: ask five" },
    ]);
    expect(conversationOf(page)[0]).toMatchObject({
      text: "Context handed off from Session session_switched",
    });

    const markup = renderToStaticMarkup(
      createElement(Transcript, { messages: shown, turn: { kind: "idle" } }),
    );
    const articles = markup.match(/<article[\s\S]*?<\/article>/gu) ?? [];
    expect(markup.split("Context handed off").length - 1).toBe(1);
    expect(articles).toHaveLength(2);
    articles.forEach((article) => {
      expect(article).not.toContain("Context handed off");
    });
    expect(articles[0]).toContain("ask five");
  });

  it("says when the Node cut a message short", () => {
    expect(
      conversationOf([{ ...message(0, "assistant", "Long"), truncated: true }]),
    ).toEqual([
      { id: "msg-0", kind: "assistant", text: "Long", truncated: true },
    ]);
  });

  it("lists the children after the transcript, oldest first, with their executor", () => {
    const second = entryOf({
      createdAt: "2026-11-23T08:02:00.000Z",
      executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
      id: "session_b",
      title: "Second",
    });
    const first = entryOf({
      createdAt: "2026-11-23T08:01:00.000Z",
      id: "session_a",
    });
    expect(conversationOf([message(0, "user", "Go")], [second, first])).toEqual(
      [
        { id: "msg-0", kind: "person", text: "Go" },
        {
          id: "child-session_a",
          kind: "child-session",
          session: {
            executor: "gamma",
            id: "session_a",
            title: "Untitled session",
          },
        },
        {
          id: "child-session_b",
          kind: "child-session",
          session: {
            executor: "beta",
            executorId: EXECUTOR_IDS.codex,
            id: "session_b",
            title: "Second",
          },
        },
      ],
    );
  });
});

describe("turnOf", () => {
  it("says in plain words that the Session stopped, with the latest turn's own words as the detail when the record names none", () => {
    const failed = entryOf({ latestTurnState: "failed", status: "error" });
    expect(
      turnOf(failed, { turnFailure: "The stand-in failed the turn." }),
    ).toEqual({
      detail: "The stand-in failed the turn.",
      kind: "failed",
      reason: "Failed",
    });
    expect(turnOf(failed)).toEqual({
      kind: "failed",
      reason: "Failed",
    });
    expect(
      turnOf(
        entryOf({
          failure: { code: "worker_start_failed", message: "Crashed." },
          state: "failed",
          status: "error",
        }),
        { turnFailure: "The turn's own reason." },
      ),
    ).toEqual({
      detail: "Crashed.",
      kind: "failed",
      reason: "Failed",
    });
  });

  it("gives the Node's reason for a recovery it stopped retrying, over an older turn's words", () => {
    const message = "Resuming stopped after 4 tries.";
    expect(
      turnOf(
        entryOf({
          recovery: { code: "recovery_exhausted", message },
          state: "recovering",
          status: "starting",
        }),
        { turnFailure: "An older turn's reason." },
      ),
    ).toEqual({ detail: message, kind: "failed", reason: "Recovery stopped" });
  });

  it("names a model the provider refused from the failed turn's code, which the record leaves out", () => {
    const refused = entryOf({
      executor: {
        connectionId: "connection_one",
        kind: "codex-cli",
        model: "gpt-unserved",
      },
      latestTurnState: "failed",
      status: "error",
    });
    expect(
      turnOf(refused, {
        turnFailure: "The model provider does not serve model 'gpt-unserved'.",
        turnFailureCode: "model_rejected",
      }),
    ).toEqual({
      detail: "The model provider does not serve model 'gpt-unserved'.",
      kind: "failed",
      reason: "Failed: the provider does not serve model 'gpt-unserved'",
    });
  });

  it("reads a question, a failure, a usage pause, work and rest", () => {
    expect(turnOf(entryOf({ status: "question" }))).toEqual({
      kind: "question",
      question: "Asked you a question",
      wait: { kind: "question" },
    });
    expect(
      turnOf(
        entryOf({
          failure: { code: "worker_start_failed", message: "Crashed." },
          state: "failed",
          status: "error",
        }),
      ),
    ).toEqual({
      detail: "Crashed.",
      kind: "failed",
      reason: "Failed",
    });
    expect(turnOf(entryOf({ status: "rate_limited" }))).toEqual({
      kind: "paused",
    });
    expect(turnOf(entryOf({ status: "compacting" }))).toEqual({
      kind: "working",
      step: "Compacting context",
    });
    expect(turnOf(entryOf({ status: "idle" }))).toEqual({ kind: "idle" });
  });

  it("carries the approval id of the prompt a Session waits on, so the chat reads and answers it", () => {
    expect(
      turnOf(
        entryOf({
          prompt: {
            approvalId: "approval_one",
            expiresAt: "2026-11-23T09:00:00.000Z",
            kind: "command",
          },
          status: "approval",
        }),
      ),
    ).toEqual({
      kind: "question",
      question: "Approval needed",
      wait: { kind: "approval", requestId: "approval_one" },
    });
  });

  it("agrees with the panel's row on every status the Node gives, so a Done row never sits beside a running composer", () => {
    const entries = [
      // `status: done` with `state: running`: an idle Session whose process
      // lives on. No turn runs, so neither Queue nor Steer shows.
      entryOf({
        latestTurnState: "completed",
        state: "running",
        status: "done",
      }),
      entryOf({ state: "running", status: "working" }),
      entryOf({ state: "running", status: "compacting" }),
      entryOf({ state: "idle", status: "idle" }),
      entryOf({ status: "question" }),
      entryOf({ latestTurnState: "failed", state: "failed", status: "error" }),
    ];
    const pairs = entries.map((entry) => [
      viewStatusOf(entry),
      turnOf(entry).kind,
    ]);
    expect(pairs).toEqual([
      ["done", "idle"],
      ["running", "working"],
      ["running", "working"],
      ["idle", "idle"],
      ["needs-you", "question"],
      ["failed", "failed"],
    ]);
  });

  it("shows work while the queue names a running turn the list has not caught up with", () => {
    expect(turnOf(entryOf({ status: "idle" }), { running: true })).toEqual({
      kind: "working",
    });
  });
});
