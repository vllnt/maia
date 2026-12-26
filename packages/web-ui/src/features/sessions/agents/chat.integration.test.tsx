import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import { AgentSession, type ChatState, ChatStatus } from "./chat.js";
import { CREATED, failed, type Failure, IDLE } from "./testing/chat-fixture.js";

const noop = (): void => undefined;

const REFUSED: Failure = {
  code: "path_invalid",
  reason: "invalid",
  status: "failed",
};
const UNKNOWN: Failure = { reason: "unknown", status: "failed" };

const status = (state: ChatState): string =>
  renderToStaticMarkup(
    <ChatStatus onOpen={noop} onRetry={noop} state={state} />,
  );

const createFailed = (failure: Failure): ChatState => ({
  failure,
  stage: "create",
  step: "failed",
});

const startFailed = (failure: Failure): ChatState => ({
  created: CREATED,
  failure,
  stage: "start",
  step: "failed",
});

describe("the words of a failed chat", () => {
  it.each<[Failure, string]>([
    [
      failed("conflict"),
      "The Agent or its Workspace changed or is gone. Wait for the list to update, then try Chat again.",
    ],
    [failed("denied"), "This session may not create Sessions."],
    [failed("unavailable"), "This Node does not offer Sessions yet."],
    [
      failed("offline"),
      "The Node did not answer, so the Session may already exist. Try again to find out.",
    ],
    [REFUSED, "The Node refused to create a Session for this Agent."],
    [UNKNOWN, "The Node could not create a Session for this Agent."],
  ])("words a failure to create the Session", (failure, words) => {
    const html = status(createFailed(failure));
    expect(html).toContain('data-status="failed"');
    expect(html).toContain(words);
  });

  it.each<[Failure, string]>([
    [
      failed("conflict"),
      "It changed before it could start. Open it to see where it stands.",
    ],
    [failed("denied"), "This session may not start Sessions."],
    [failed("unavailable"), "This Node does not start Sessions yet."],
    [
      failed("offline"),
      "The Node did not answer, so it may be running already. Start it again to find out.",
    ],
    [REFUSED, "The Node refused to start it."],
    [UNKNOWN, "The Node could not start it."],
  ])("words a failure to start the created Session", (failure, words) => {
    const html = status(startFailed(failure));
    expect(html).toContain('data-status="failed"');
    expect(html).toContain(
      `The Session was created but is not running. ${words}`,
    );
    expect(html).not.toContain("try Chat again");
  });
});

describe("the status of a chat", () => {
  it("is a polite status line that is empty until a chat starts", () => {
    const html = status({ step: "idle" });
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('role="status"');
    expect(html).toMatch(/data-status="idle"[^>]*><\/p>/u);
    expect(html).not.toContain("<button");
  });

  it("says which step the Node is on", () => {
    expect(status({ step: "creating" })).toContain("Creating a Session…");
    expect(status({ created: CREATED, step: "starting" })).toContain(
      "Starting the Session…",
    );
  });

  it("offers Try again after an unanswered creation alone", () => {
    expect(status(createFailed(failed("offline")))).toContain(
      ">Try again</button>",
    );
    [failed("conflict"), failed("denied"), failed("unavailable")].forEach(
      (failure) => {
        expect(status(createFailed(failure))).not.toContain("<button");
      },
    );
  });

  it("offers to open the created Session after any failed start, and to start it again after an unanswered one", () => {
    const unanswered = status(startFailed(failed("offline")));
    expect(unanswered).toContain(">Start again</button>");
    expect(unanswered).toContain(">Open Session</button>");
    expect(unanswered).not.toContain("Try again");
    [failed("conflict"), failed("denied"), REFUSED, UNKNOWN].forEach(
      (failure) => {
        const html = status(startFailed(failure));
        expect(html).toContain(">Open Session</button>");
        expect(html).not.toContain("Start again");
      },
    );
  });

  it("offers nothing once the Session runs", () => {
    const html = status({ created: CREATED, step: "started" });
    expect(html).not.toContain("<button");
    expect(html).toMatch(/data-status="started"[^>]*><\/p>/u);
  });
});

describe("the Session of an Agent", () => {
  const html = renderToStaticMarkup(
    <HostProvider value={scriptedReads(answerWith({})).host}>
      <AgentSession
        onBack={noop}
        sessionId={IDLE.id}
        title="Chat with Reviewer"
      />
    </HostProvider>,
  );

  it("is a labelled region with the title and a way back to the Agents", () => {
    expect(html).toContain('aria-labelledby="agent-session-title"');
    expect(html).toContain(
      '<h2 id="agent-session-title">Chat with Reviewer</h2>',
    );
    expect(html).toContain(">Back to Agents</button>");
  });

  it("shows the Session itself, which is loading until the Node answers", () => {
    expect(html).toContain("Loading Session…");
  });
});
