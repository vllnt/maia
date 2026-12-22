import type { TurnSendResult } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type {
  CommandFailure,
  CommandState,
} from "../../../../command/index.js";
import { HostProvider } from "../../../../host/index.js";
import { SESSION } from "../../../../testing/fixture-node.js";
import { scriptedReads } from "../../../../testing/scripted-reads.js";
import { answerWith } from "../../../../testing/scripted-transport.js";
import { runningSession, sendResult } from "../testing/transcript-fixtures.js";

import {
  Composer,
  ComposerView,
  failureText,
  sendMessage,
  unsentDraft,
} from "./composer.js";

const commandIdOf = (parameters: unknown): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, "commandId"))
    : "";

type State = CommandState<TurnSendResult>;

const viewHtml = ({
  accepting = true,
  draft = "Run the tests",
  sessionState = "running",
  state = { status: "idle" },
}: {
  readonly accepting?: boolean;
  readonly draft?: string;
  readonly sessionState?: "idle" | "running";
  readonly state?: State;
} = {}) =>
  renderToStaticMarkup(
    <ComposerView
      accepting={accepting}
      draft={draft}
      onDraft={vi.fn()}
      onRetry={vi.fn()}
      onSend={vi.fn()}
      sessionState={sessionState}
      state={state}
    />,
  );

const sendButton = (markup: string): string =>
  /<button[^>]*type="submit"[^>]*>/u.exec(markup)?.[0] ?? "";

describe("the composer", () => {
  it("labels the message box and enables Send for a message", () => {
    const markup = viewHtml();
    expect(markup).toContain(">Message</label>");
    expect(markup).toContain("Run the tests</textarea>");
    expect(sendButton(markup)).not.toContain("disabled");
  });

  it.each([
    ["an empty message", { draft: "  " }, ""],
    [
      "a send in flight",
      { state: { status: "running" } },
      "Sending the message…",
    ],
    [
      "a Session that does not run",
      { accepting: false, sessionState: "idle" },
      "This Session is idle. It takes messages while it runs.",
    ],
    [
      "a message over the Node's limit",
      { draft: "x".repeat(16 * 1024 + 1) },
      "The message is longer than 16384 bytes.",
    ],
  ] as const)("disables Send for %s and says why", (_name, props, words) => {
    const markup = viewHtml(props);
    expect(sendButton(markup)).toContain("disabled");
    expect(markup).toContain(words);
  });
});

describe("a send that is done or fails", () => {
  it("confirms a send", () => {
    expect(
      viewHtml({
        state: { receipt: sendResult("command_01"), status: "done" },
      }),
    ).toContain("Sent.");
  });

  it("words every failure in its own words, and a full queue by its code", () => {
    const failures: readonly CommandFailure[] = [
      { reason: "conflict" },
      { reason: "denied" },
      { code: "path_invalid", reason: "invalid" },
      { reason: "offline" },
      { reason: "unavailable" },
      { reason: "unknown" },
    ];
    const words = failures.map((failure) => failureText(failure));
    expect(new Set(words).size).toBe(failures.length);
    expect(
      failureText({ code: "turn_queue_full", reason: "unknown" }),
    ).toContain("as many turns as it may");
  });

  it("keeps the message after a failure, and offers a retry only when the Node did not answer", () => {
    const offline = viewHtml({
      state: { reason: "offline", status: "failed" },
    });
    const conflict = viewHtml({
      state: { reason: "conflict", status: "failed" },
    });
    [offline, conflict].forEach((markup) => {
      expect(markup).toContain("Run the tests</textarea>");
    });
    expect(offline).toContain("Retry send");
    expect(conflict).not.toContain("Retry send");
    expect(sendButton(conflict)).not.toContain("disabled");
  });

  it("disables Send while Retry is offered, so a send the Node may hold is not sent twice under a new command", () => {
    const offline = viewHtml({
      state: { reason: "offline", status: "failed" },
    });
    expect(sendButton(offline)).toContain("disabled");
  });
});

describe("the draft after an accepted send", () => {
  it("clears what was sent, and keeps what the person typed meanwhile", () => {
    expect(unsentDraft("Run the tests", "Run the tests")).toBe("");
    expect(unsentDraft("Run the tests now", "Run the tests")).toBe(
      "Run the tests now",
    );
    expect(unsentDraft("", "Run the tests")).toBe("");
  });
});

describe("the send call", () => {
  it("sends the message as a text turn at the revision the person saw", async () => {
    const { client, requests } = scriptedReads(
      answerWith({
        "turn.send": (parameters) => ({
          result: sendResult(commandIdOf(parameters)),
        }),
      }),
    );
    const receipt = await sendMessage(client, SESSION)(
      { expectedRevision: "7", text: "Run the tests" },
      {
        commandId: "command_abc",
        options: {
          messageId: "request_one",
          signal: new AbortController().signal,
        },
      },
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "turn.send",
      parameters: {
        commandId: "command_abc",
        expectedRevision: "7",
        input: { text: "Run the tests", type: "text" },
        sessionId: SESSION,
      },
    });
    expect(receipt.receipt.commandId).toBe("command_abc");
  });
});

describe("the composer of a Session", () => {
  const html = (runningTurnId?: string) =>
    renderToStaticMarkup(
      <HostProvider value={scriptedReads(answerWith({})).host}>
        <Composer
          refresh={vi.fn()}
          {...(runningTurnId === undefined ? {} : { runningTurnId })}
          session={runningSession()}
        />
      </HostProvider>,
    );

  it("starts with Send disabled, and adds the steer note and the steer input only while a turn runs", () => {
    const idle = html();
    expect(sendButton(idle)).toContain("disabled");
    expect(idle).not.toContain("A turn is running.");
    expect(idle).not.toContain("Steer the running turn");
    const running = html("turn_01");
    expect(running).toContain(
      "A turn is running. A message you send waits behind it; steer changes the running turn now.",
    );
    expect(running).toContain(">Steer the running turn</label>");
  });
});
