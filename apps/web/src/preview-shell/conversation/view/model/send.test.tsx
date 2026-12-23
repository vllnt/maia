import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  CommandRequest,
  CommandRun,
  HarnessCommands,
  HarnessEntry,
  HarnessTools,
} from "../../../chat-tools";
import { PREVIEW_DATA } from "../../../testing/workspace";
import { type ConversationRef, subjectOf } from "../../lookup";
import { choiceOf } from "../../picker";
import { ignore, markup, PANTRY } from "../testing/view-fixture";

import { inBackgroundOf, sendOf } from "./send";

import { ConversationView, type ConversationViewProps } from "..";

const SESSION_REF: ConversationRef = {
  kind: "session",
  sessionId: "pantry-sync",
};
const LIST: HarnessCommands = {
  entries: [
    {
      class: "mutating",
      name: "compact",
      summary: "Asks before it runs",
      takesArguments: true,
    },
    {
      class: "read-only",
      name: "review",
      summary: "Runs as the next turn",
      takesArguments: true,
    },
    {
      class: "refused",
      name: "login",
      summary: "Sign in from Settings › CLIs and accounts.",
      takesArguments: false,
    },
  ],
  executor: "Claude Code",
};

const IDLE_RUN: CommandRun = { status: "idle" };

/** Harness tools that record each command the view starts; `unread` stands for a list the Node has not answered yet. */
const harnessWith = (
  list: "unread" | HarnessCommands = LIST,
  run: CommandRun = IDLE_RUN,
) => {
  const started: CommandRequest[] = [];
  const tools: HarnessTools = {
    askAgain: ignore,
    cancel: ignore,
    confirm: ignore,
    ...(list === "unread" ? {} : { list }),
    retry: ignore,
    run,
    start: (request) => {
      started.push(request);
    },
  };
  return { started, tools };
};

const sendSubject = (): ConversationViewProps["subject"] => {
  const subject = subjectOf(PREVIEW_DATA, PANTRY);
  if (subject === undefined) throw new Error("The subject must exist.");
  return subject;
};

/** The view's Send over `line` from `draft`: what reached `onSend`, what started, and the drafts that settled once the Node took a command. */
const sendLine = (line: string, harness = harnessWith(), draft = line) => {
  const { started, tools } = harness;
  const sent: string[] = [];
  const drafts: string[] = [];
  const props: Partial<ConversationViewProps> = {
    draft,
    harness: tools,
    onCommandSent: (value: string) => {
      drafts.push(value);
    },
    onDraftChange: ignore,
    onSend: (text: string) => {
      sent.push(text);
    },
    subject: sendSubject(),
  };
  sendOf(props as ConversationViewProps, {
    command: true,
    goal: true,
    panel: true,
  })(line);
  return { drafts, sent, started };
};

describe("A typed or picked executor command", () => {
  it("holds a draft and executor commands until a settings write settles", () => {
    const { started, tools } = harnessWith();
    const sent: string[] = [];
    let pending = true;
    const props = {
      draft: "hello",
      harness: tools,
      isSendHeld: () => pending,
      onSend: (text: string) => {
        sent.push(text);
      },
      subject: sendSubject(),
    } as ConversationViewProps;
    const send = sendOf(props, { command: true, goal: true, panel: true });

    send("hello");
    send("/compact");
    expect(sent).toEqual([]);
    expect(started).toEqual([]);

    pending = false;
    send("hello");
    expect(sent).toEqual(["hello"]);
  });

  it("never sends a typed /compact as a message: it goes to its preview and the draft settles once the Node took it", () => {
    const { drafts, sent, started } = sendLine("/compact keep the tests");
    expect(sent).toEqual([]);
    expect(started).toMatchObject([
      { name: "compact", text: "keep the tests" },
    ]);
    expect(drafts).toEqual([]);
    started[0]?.onDone?.();
    expect(drafts).toEqual(["/compact keep the tests"]);
  });
  it("sends nothing while a command is on its way", () => {
    const busy = harnessWith(LIST, {
      line: "/compact",
      sessionId: "s",
      status: "previewing",
    });
    expect(sendLine("/review", busy)).toMatchObject({ sent: [], started: [] });
    expect(sendLine("hello", busy)).toMatchObject({ sent: [], started: [] });
  });
  it("holds a /word line until the Session's list answered, and sends plain text", () => {
    expect(sendLine("/compact", harnessWith("unread"))).toMatchObject({
      sent: [],
      started: [],
    });
    expect(sendLine("hello", harnessWith("unread"))).toMatchObject({
      sent: ["hello"],
    });
  });
});

describe("Send while the executor's commands are not settled", () => {
  it("sends a /path line as text when the Node lists no command for the Session", () => {
    const none = harnessWith({ entries: [], executor: "" });
    expect(sendLine("/etc/hosts is wrong", none)).toMatchObject({
      sent: ["/etc/hosts is wrong"],
      started: [],
    });
  });
  it("sends a /path line as text in a Session chat with no executor commands to read", () => {
    const html = markup(SESSION_REF, {}, "/etc/hosts is wrong");
    expect(html).not.toContain("Checking this Session");
    expect(html).not.toMatch(/aria-label="Send message"[^>]*disabled=""/u);
    const sent: string[] = [];
    const props: Partial<ConversationViewProps> = {
      draft: "/etc/hosts is wrong",
      onDraftChange: ignore,
      onSend: (text: string) => {
        sent.push(text);
      },
      subject: sendSubject(),
    };
    sendOf(props as ConversationViewProps, {
      command: true,
      goal: true,
      panel: true,
    })("/etc/hosts is wrong");
    expect(sent).toEqual(["/etc/hosts is wrong"]);
  });
  it("settles the draft as it read at Send: a picked /clear clears a draft of /cl", () => {
    const clear = harnessWith({
      ...LIST,
      entries: [
        ...LIST.entries,
        {
          class: "mutating",
          name: "clear",
          summary: "Asks before it runs",
          takesArguments: false,
        },
      ],
    });
    const { drafts, started } = sendLine("/clear", clear, "/cl");
    expect(started).toMatchObject([{ name: "clear" }]);
    started[0]?.onDone?.();
    expect(drafts).toEqual(["/cl"]);
  });
});

describe("Send while a command waits to settle", () => {
  it("holds a /path line while the page could not check the Session's commands", () => {
    const unchecked = harnessWith("unread");
    const tools = { ...unchecked.tools, listFailed: true };
    expect(
      sendLine("/etc/hosts is wrong", { started: unchecked.started, tools }),
    ).toMatchObject({ sent: [], started: [] });
    const html = markup(SESSION_REF, { harness: tools }, "/etc");
    expect(html).toContain("Couldn&#x27;t check this Session&#x27;s commands.");
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled=""/u);
  });
  it("holds a command line while this Session's last command may have run, and sends plain text", () => {
    const unsure = harnessWith(LIST, {
      line: "/compact",
      sessionId: "pantry-sync",
      status: "unanswered",
    });
    expect(sendLine("/review", unsure)).toMatchObject({
      sent: [],
      started: [],
    });
    expect(sendLine("hello", unsure)).toMatchObject({ sent: ["hello"] });
    const html = markup(SESSION_REF, { harness: unsure.tools }, "/review");
    expect(html).toContain("The last command may have run");
    expect(html).toMatch(/aria-label="Compact context"[^>]*disabled=""/u);
  });
  it("holds a command while another Session's is on its way, and sends plain text", () => {
    const elsewhere = harnessWith();
    const tools = { ...elsewhere.tools, busyElsewhere: true };
    const held = { started: elsewhere.started, tools };
    expect(sendLine("/review", held)).toMatchObject({ sent: [], started: [] });
    expect(sendLine("hello", held)).toMatchObject({ sent: ["hello"] });
  });
  it("starts in the background only what Send would send", () => {
    const background: string[] = [];
    const sent: string[] = [];
    const props: Partial<ConversationViewProps> = {
      draft: "/etc/hosts",
      harness: harnessWith("unread").tools,
      onDraftChange: ignore,
      onSendInBackground: (text: string) => {
        background.push(text);
      },
    };
    const start = inBackgroundOf(
      props as ConversationViewProps,
      { command: true, goal: true, panel: true },
      (text) => {
        sent.push(text);
      },
    );
    start?.("/etc/hosts");
    start?.("hello");
    expect(background).toEqual(["hello"]);
    expect(sent).toEqual(["/etc/hosts"]);
  });
});

describe("A refused executor command", () => {
  it("holds it: nothing goes", () => {
    const { sent, started } = sendLine("/login");
    expect(sent).toEqual([]);
    expect(started).toEqual([]);
  });
});

describe("The composer and header with the executor's commands", () => {
  it("holds Send on a refused command and says what to do instead", () => {
    const html = markup(
      SESSION_REF,
      { harness: harnessWith().tools },
      "/login",
    );
    expect(html).toContain("Sign in from Settings › CLIs and accounts.");
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled=""/u);
  });
  it("offers Compact context in the header only while the executor runs /compact", () => {
    expect(markup(SESSION_REF, { harness: harnessWith().tools })).toContain(
      'aria-label="Compact context"',
    );
    const refused = harnessWith({
      ...LIST,
      entries: [{ ...LIST.entries[2], name: "compact" } as HarnessEntry],
    });
    expect(markup(SESSION_REF, { harness: refused.tools })).not.toContain(
      "Compact context",
    );
    expect(markup(SESSION_REF)).not.toContain("Compact context");
  });
  it("shows the confirmation over the composer, not in a dialog", () => {
    const { tools } = harnessWith();
    const html = markup(SESSION_REF, {
      harness: {
        ...tools,
        run: {
          does: "It summarizes the conversation so far.",
          line: "/compact",
          sessionId: "pantry-sync",
          status: "ready",
        },
      },
    });
    expect(html).toContain('aria-label="Run /compact"');
    expect(html).toContain(">Run<");
    expect(html).not.toContain('role="dialog"');
  });
  it("says why Send waits: the Session's commands are not read yet, or another Session's command is on its way", () => {
    expect(
      markup(SESSION_REF, { harness: harnessWith("unread").tools }, "/etc"),
    ).toContain("Checking this Session&#x27;s commands…");
    const elsewhere = { ...harnessWith().tools, busyElsewhere: true };
    const html = markup(SESSION_REF, { harness: elsewhere }, "/review");
    expect(html).toContain("A command on another Session is on its way.");
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled=""/u);
    expect(html).toMatch(/aria-label="Compact context"[^>]*disabled=""/u);
  });
  it("shows the executor's rows held, with why, while another Session's command is on its way", () => {
    const elsewhere = { ...harnessWith().tools, busyElsewhere: true };
    const menu = markup(SESSION_REF, { harness: elsewhere }, "/re");
    expect(menu).toMatch(/aria-disabled="true"[^>]*harness-review/u);
    expect(menu).toContain("A command on another Session is on its way.");
  });
  it("holds Send and Compact context while a command is on its way", () => {
    const busy = harnessWith(LIST, {
      line: "/compact",
      sessionId: "pantry-sync",
      status: "confirming",
    });
    const html = markup(SESSION_REF, { harness: busy.tools }, "/review");
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled=""/u);
    expect(html).toMatch(/aria-label="Compact context"[^>]*disabled=""/u);
  });
});

describe("A person's message that starts with a command", () => {
  it("shows a person's message that starts with a command as a chip, then the rest", () => {
    const subject = subjectOf(PREVIEW_DATA, SESSION_REF);
    if (subject === undefined) throw new Error("The subject must exist.");
    const withCommand = (text: string) =>
      renderToStaticMarkup(
        <ConversationView
          choice={choiceOf(subject.picker, PREVIEW_DATA.pickerOptions)}
          draft=""
          harness={harnessWith().tools}
          onChoose={ignore}
          onDraftChange={ignore}
          onSend={ignore}
          subject={{
            ...subject,
            messages: [{ id: "message_command", kind: "person", text }],
          }}
        />,
      );
    expect(withCommand("/compact keep the tests")).toMatch(
      /<code[^>]*>\/compact<\/code>[\s\S]*keep the tests/u,
    );
    expect(withCommand("/login now")).not.toMatch(/<code[^>]*>\/login/u);
    expect(withCommand("<command-name>/compact</command-name>")).not.toMatch(
      /<code[^>]*>\/compact/u,
    );
  });
});
