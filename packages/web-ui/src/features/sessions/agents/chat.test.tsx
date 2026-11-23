import type { Session, Workspace } from "@maiaos/sdk";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandCall, CommandState } from "../../../command/index.js";
import { type Fault, HostProvider } from "../../../host/index.js";
import {
  agentId,
  makeSession,
  PROJECT,
} from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import {
  AgentSession,
  chatBusy,
  type ChatCreated,
  chatCreateRun,
  chatHoldsSession,
  chatNote,
  chatStartRun,
  type ChatState,
  chatState,
  ChatStatus,
  chatWorkspaceRead,
} from "./chat.js";

const AT = "2026-10-02T12:00:00.000Z";
const AGENT = agentId(1);

const CALL: CommandCall = {
  commandId: "command_chat",
  options: { messageId: "panel_chat", signal: new AbortController().signal },
};

const IDLE: Session = { ...makeSession(), revision: "1", state: "idle" };
const RUNNING: Session = { ...IDLE, revision: "2", state: "running" };

const receiptOf = (
  method: "session.create" | "session.start",
  session: Session,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: session.revision,
  commandId: CALL.commandId,
  createdAt: AT,
  eventCursor: "3",
  method,
  receiptId: `receipt_${method}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: session.id, type: "session" },
  updatedAt: AT,
});

const workspace = (
  id: string,
  overrides: Partial<Workspace> = {},
): Workspace => ({
  createdAt: AT,
  id,
  kind: "git-worktree",
  name: id,
  projectId: PROJECT,
  revision: "1",
  schemaVersion: 1,
  state: "ready",
  updatedAt: AT,
  ...overrides,
});

const STARTED = {
  delivery: "new",
  method: "session.start",
  receipt: receiptOf("session.start", RUNNING),
  session: RUNNING,
} as const;

const CREATED: ChatCreated = {
  agentName: "Reviewer",
  commandId: CALL.commandId,
  session: IDLE,
};

const INPUT = {
  agentId: AGENT,
  agentName: "Reviewer",
  workspaceId: "workspace_01",
};

const commandIdOf = (parameters: unknown): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, "commandId"))
    : "";

const startCall = (commandId: string): CommandCall => ({
  commandId,
  options: { messageId: `panel_${commandId}`, signal: CALL.options.signal },
});

const sent = (
  requests: readonly {
    readonly messageId: string;
    readonly method: string;
    readonly parameters: unknown;
  }[],
) =>
  requests.map(({ messageId, method, parameters }) => ({
    messageId,
    method,
    parameters,
  }));

const nodeThatCreates = () =>
  scriptedReads(
    answerWith({
      "session.create": {
        result: {
          delivery: "new",
          method: "session.create",
          receipt: receiptOf("session.create", IDLE),
          session: IDLE,
        },
      },
    }),
  );

const nodeThatStarts = () =>
  scriptedReads(answerWith({ "session.start": { result: STARTED } }));

describe("the creation of a chat Session", () => {
  it("creates a Session of the Agent in the Workspace and asks the Node for nothing else", async () => {
    const { client, requests } = nodeThatCreates();
    await chatCreateRun(client)(INPUT, CALL);
    expect(sent(requests)).toEqual([
      {
        messageId: "panel_chat",
        method: "session.create",
        parameters: {
          agentId: AGENT,
          commandId: "command_chat",
          expectedRevision: "0",
          workspaceId: "workspace_01",
        },
      },
    ]);
  });

  it("answers with the idle Session, the command that created it and the name of the Agent", async () => {
    const { client } = nodeThatCreates();
    await expect(chatCreateRun(client)(INPUT, CALL)).resolves.toEqual(CREATED);
  });

  it("rejects when the Node refuses to create the Session", async () => {
    const { client } = scriptedReads(
      answerWith({ "session.create": { refusal: "resource_not_found" } }),
    );
    await expect(chatCreateRun(client)(INPUT, CALL)).rejects.toThrow();
  });
});

describe("the start of a created Session", () => {
  it("starts the Session at the revision the Node returned, under the ID of the command that created it", async () => {
    const { client, requests } = nodeThatStarts();
    await chatStartRun(client)(CREATED, startCall("command_start"));
    expect(sent(requests)).toEqual([
      {
        messageId: "panel_command_start",
        method: "session.start",
        parameters: {
          commandId: "command_chat.start",
          expectedRevision: "1",
          sessionId: IDLE.id,
        },
      },
    ]);
  });

  it("sends the same command ID on every attempt, so the Node answers its first receipt", async () => {
    const { client, requests } = nodeThatStarts();
    const run = chatStartRun(client);
    await run(CREATED, startCall("command_first"));
    await run(CREATED, startCall("command_second"));
    expect(requests.map(({ parameters }) => commandIdOf(parameters))).toEqual([
      "command_chat.start",
      "command_chat.start",
    ]);
  });

  it("rejects when the Node refuses the start, without creating a second Session", async () => {
    const { calls, client } = scriptedReads(
      answerWith({ "session.start": { refusal: "revision_conflict" } }),
    );
    await expect(
      chatStartRun(client)(CREATED, startCall("command_start")),
    ).rejects.toThrow();
    expect(calls).toEqual(["session.start"]);
  });
});

const read = (
  items: readonly Workspace[],
  refusal?: { readonly refusal: string } | { readonly silence: true },
) => {
  const node = scriptedReads(
    answerWith({
      "workspace.list": refusal ?? {
        result: { items, method: "workspace.list" },
      },
    }),
  );
  return { ...node, outcome: chatWorkspaceRead(node.client, PROJECT) };
};

describe("the Workspace of a chat", () => {
  it("lists the Workspaces of the Project", async () => {
    const { outcome, requests } = read([workspace("workspace_a")]);
    await Effect.runPromise(outcome);
    expect(
      requests.map(({ method, parameters }) => ({ method, parameters })),
    ).toEqual([
      {
        method: "workspace.list",
        parameters: { afterCursor: "0", limit: 100, projectId: PROJECT },
      },
    ]);
  });

  it("is the first ready Workspace, the local main one before a worktree", async () => {
    const { outcome } = read([
      workspace("workspace_a"),
      workspace("workspace_b", { kind: "local-main" }),
      workspace("workspace_c", { kind: "local-main", state: "provisioning" }),
    ]);
    const chosen = await Effect.runPromise(outcome);
    expect(chosen?.id).toBe("workspace_b");
  });

  it("is none when no Workspace of the Project is ready", async () => {
    const { outcome } = read([
      workspace("workspace_a", { state: "provisioning" }),
      workspace("workspace_b", { state: "failed" }),
    ]);
    await expect(Effect.runPromise(outcome)).resolves.toBeUndefined();
  });

  it.each<[Fault, { readonly refusal: string } | { readonly silence: true }]>([
    ["unavailable", { refusal: "unsupported_method" }],
    ["denied", { refusal: "authorization_failed" }],
    ["offline", { silence: true }],
  ])("is a %s fault when the Node does not list them", async (fault, reply) => {
    const { outcome } = read([], reply);
    await expect(Effect.runPromise(Effect.flip(outcome))).resolves.toBe(fault);
  });
});

describe("the note on a chat that cannot start", () => {
  it("says nothing while the Workspaces load, and nothing when one is ready", () => {
    expect(chatNote({ status: "loading" })).toBeUndefined();
    expect(
      chatNote({ status: "ready", value: workspace("workspace_a") }),
    ).toBeUndefined();
  });

  it.each<[Fault, string]>([
    [
      "denied",
      "This session may not read the Workspaces of this Project, so Chat is off.",
    ],
    [
      "not_found",
      "The Node holds no record of the Workspaces of this Project, so Chat is off.",
    ],
    [
      "offline",
      "The Node did not answer when asked for the Workspaces of this Project, so Chat is off.",
    ],
    ["unavailable", "This Node does not list Workspaces yet, so Chat is off."],
  ])("says why a %s read turns Chat off", (status, words) => {
    expect(chatNote({ status })).toBe(words);
  });

  it("says a Project without a ready Workspace has nowhere to run a Session", () => {
    expect(chatNote({ status: "ready", value: undefined })).toBe(
      "This Project has no ready Workspace to run a Session in, so Chat is off.",
    );
  });
});

type Failure = Extract<CommandState<unknown>, { readonly status: "failed" }>;

const noop = (): void => undefined;

const failed = (
  reason: "conflict" | "denied" | "offline" | "unavailable",
): Failure => ({ reason, status: "failed" });

const REFUSED: Failure = {
  code: "path_invalid",
  reason: "invalid",
  status: "failed",
};
const UNKNOWN: Failure = { reason: "unknown", status: "failed" };

const creating: CommandState<ChatCreated> = { status: "running" };
const created: CommandState<ChatCreated> = {
  receipt: CREATED,
  status: "done",
};
const idle: CommandState<unknown> = { status: "idle" };

const DONE: CommandState<unknown> = { receipt: RUNNING, status: "done" };

describe("the state of a chat", () => {
  it.each<{
    readonly create: CommandState<ChatCreated>;
    readonly expected: ChatState;
    readonly start: CommandState<unknown>;
    readonly when: string;
  }>([
    {
      create: { status: "idle" },
      expected: { step: "idle" },
      start: idle,
      when: "before a chat",
    },
    {
      create: creating,
      expected: { step: "creating" },
      start: idle,
      when: "while the Session is created",
    },
    {
      create: failed("conflict"),
      expected: {
        failure: failed("conflict"),
        stage: "create",
        step: "failed",
      },
      start: idle,
      when: "when the Node did not create it",
    },
    {
      create: created,
      expected: { created: CREATED, step: "starting" },
      start: idle,
      when: "once it is created",
    },
    {
      create: created,
      expected: { created: CREATED, step: "starting" },
      start: { status: "running" },
      when: "while it starts",
    },
    {
      create: created,
      expected: {
        created: CREATED,
        failure: failed("conflict"),
        stage: "start",
        step: "failed",
      },
      start: failed("conflict"),
      when: "when the created Session did not start",
    },
    {
      create: created,
      expected: { created: CREATED, step: "started" },
      start: DONE,
      when: "once it runs",
    },
  ])("is as the two commands say $when", ({ create, expected, start }) => {
    expect(chatState(create, start)).toEqual(expected);
  });
});

describe("what a chat allows", () => {
  it("is busy while a request is in flight, and holds a Session once one is created", () => {
    const states = [
      chatState({ status: "idle" }, idle),
      chatState(creating, idle),
      chatState(failed("offline"), idle),
      chatState(created, idle),
      chatState(created, failed("offline")),
      chatState(created, DONE),
    ];
    expect(states.map(chatBusy)).toEqual([
      false,
      true,
      false,
      true,
      false,
      false,
    ]);
    expect(states.map(chatHoldsSession)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
  });
});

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
