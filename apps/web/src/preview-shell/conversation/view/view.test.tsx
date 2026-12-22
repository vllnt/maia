import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  CommandRequest,
  CommandRun,
  HarnessCommands,
  HarnessEntry,
  HarnessTools,
} from "../../chat-tools";
import { SAMPLE_DIRECTORY } from "../../testing/directory";
import { PREVIEW_DATA } from "../../testing/workspace";
import { type ConversationRef, subjectOf } from "../lookup";
import { mentionSourceOf, presenceOf } from "../multiplayer";
import { Waiting } from "../outbox";
import { choiceOf } from "../picker";

import {
  ConversationView,
  type ConversationViewProps,
  inBackgroundOf,
  sendOf,
} from "./view";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const markup = (
  show: ConversationRef,
  extra: Partial<ConversationViewProps> = {},
  draft = "",
) => {
  const subject = subjectOf(PREVIEW_DATA, show);
  if (subject === undefined) throw new Error("The subject must exist.");
  return renderToStaticMarkup(
    <ConversationView
      choice={choiceOf(
        subject.picker,
        PREVIEW_DATA.pickerOptions,
        subject.machine,
      )}
      draft={draft}
      onChoose={ignore}
      onDraftChange={ignore}
      onSend={ignore}
      pickerOptions={PREVIEW_DATA.pickerOptions}
      subject={subject}
      {...extra}
    />,
  );
};

const PANTRY: ConversationRef = { kind: "project", projectId: "pantry" };

describe("ConversationView transcript", () => {
  it("shows a person message as a right-aligned bubble on the bubble surface", () => {
    const html = markup(PANTRY);
    expect(html).toContain("switch between grams and ounces");
    expect(html).toContain("justify-end");
    expect(html).toContain("bg-[oklch(var(--shell-bubble-bg))]");
  });

  it("shows assistant text plain, without the bubble surface", () => {
    const html = markup(PANTRY);
    const assistant = html.slice(
      html.indexOf("I&#x27;ll start a Session to check"),
    );
    expect(assistant.slice(0, assistant.indexOf("</p>"))).not.toContain(
      "shell-bubble-bg",
    );
  });

  it("lists each child Session as a row with its menu", () => {
    const html = markup(PANTRY);
    expect(html).toContain("Open Session: Draft a reply about switching units");
    expect(html).toContain(
      "More actions for Draft a reply about switching units",
    );
    expect(html.match(/Open Session: /gu)?.length).toBe(4);
  });

  it("runs the ASCII spinner on a running child row only", () => {
    const sampleApp = markup({ kind: "project", projectId: "sample-app" });
    expect(sampleApp.match(/ascii-run/gu)?.length).toBe(1);
    expect(markup(PANTRY)).not.toContain("ascii-run");
  });

  it("links a child row when the app routes by URL", () => {
    const html = markup(PANTRY, {
      hrefOf: (sessionId) => `/s/${sessionId}`,
    });
    expect(html).toContain('href="/s/pantry-units-reply"');
  });
});

describe("ConversationView composer and picker", () => {
  it("shows the placeholder, the attach button and the send button", () => {
    const html = markup(PANTRY);
    expect(html).toContain('placeholder="Ask a question or start a task..."');
    expect(html).toContain('aria-label="Attach');
    expect(html).toContain('aria-label="Send message"');
  });

  it("disables send on an empty draft and enables it on text", () => {
    expect(markup(PANTRY)).toMatch(
      /aria-label="Send message"[^>]*disabled=""/u,
    );
    expect(markup(PANTRY, {}, "Hello")).not.toMatch(
      /aria-label="Send message"[^>]*disabled=""/u,
    );
  });

  it("names the model and the effort in a chip beside Send, with the harness for a screen reader", () => {
    const html = markup(PANTRY);
    expect(html).toContain(
      'aria-label="Model L · Medium, Claude Code. Change model and effort"',
    );
    expect(html).toMatch(
      /Change model and effort"[\s\S]*aria-label="Send message"/u,
    );
  });

  it("shows the machine as a header chip and keeps it out of the meta line", () => {
    const html = markup(PANTRY);
    expect(html).toContain(
      'aria-label="Runs on studio-mac, online. Machine menu"',
    );
    expect(html).toContain(">Claude Code · Model L · Medium</span>");
  });

  it("leads a new chat's picker with Auto and shows no header chip", () => {
    const html = markup({ kind: "new", projectId: "pantry" });
    expect(html).toContain('title="Auto · Claude Code · Model L · Medium');
    expect(html).not.toContain("Machine menu");
  });

  it("sets a move receipt in the transcript as a status line", () => {
    const subject = subjectOf(PREVIEW_DATA, PANTRY);
    if (subject === undefined) throw new Error("The subject must exist.");
    const html = markup(PANTRY, {
      subject: {
        ...subject,
        messages: [
          ...subject.messages,
          {
            id: "moved",
            kind: "receipt",
            text: "Moved from studio-mac to build-linux-1 by AR",
          },
        ],
      },
    });
    expect(html).toContain("Moved from studio-mac to build-linux-1 by AR");
    expect(html).toMatch(/role="status"[^>]*>\s*<span[^>]*>Moved from/u);
  });

  it("shows the picker as text when no options exist", () => {
    const html = markup(PANTRY, { pickerOptions: undefined });
    expect(html).toContain('aria-label="Runs on');
    expect(html).not.toContain("Change model and effort");
  });
});

describe("ConversationView targets and turn states", () => {
  it("names no target over the box once the page names the Session", () => {
    const html = markup({ kind: "session", sessionId: "pantry-sync" });
    expect(html).not.toContain("To: ");
    expect(html).toContain("Fix the sync retry on slow networks");
    expect(markup(PANTRY)).not.toContain("To: ");
  });

  it("shows a question that awaits an answer", () => {
    const html = markup({ kind: "session", sessionId: "pantry-sync" });
    expect(html).toContain("Waiting for your answer");
    expect(html).toContain("Retry for up to 2 minutes");
    expect(html).toContain('placeholder="Answer the question..."');
  });

  it("shows a failure with its reason as an alert", () => {
    const html = markup({ kind: "session", sessionId: "harbor-token" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("The test environment refused the sign-in (401).");
  });

  it("shows a pause for usage limits with when it resumes", () => {
    const html = markup({ kind: "session", sessionId: "pantry-store-text" });
    expect(html).toContain("Paused for usage limits");
    expect(html).toContain("Resumes at 14:00");
    expect(html).toMatch(/aria-label="Usage limit reached"[^>]*disabled=""/u);
  });
});

describe("ConversationView while a turn runs", () => {
  it("sends a typed draft while a turn runs, with no second Stop button", () => {
    const html = markup(
      { kind: "session", sessionId: "sample-app-time-line" },
      { onStop: ignore, onToggleMode: ignore },
      "Also check the week view",
    );
    expect(html).not.toContain('aria-label="Stop"');
    expect(html).toMatch(/aria-label="Send message"(?![^>]*disabled="")/u);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Working: Running the day view tests");
  });

  it("names Send as a steer once the person switched the mode", () => {
    const html = markup(
      { kind: "session", sessionId: "sample-app-time-line" },
      { onStop: ignore, onToggleMode: ignore, sendMode: "steer" },
      "Use the fake clock",
    );
    expect(html).toContain('aria-label="Steer the running turn"');
    expect(html).toContain('aria-pressed="true"');
  });

  it("lists the queued messages over the composer, each with Send now, Edit and Remove", () => {
    const html = markup(
      { kind: "session", sessionId: "sample-app-time-line" },
      {
        queueActions: {
          onEdit: ignore,
          onPromote: ignore,
          onReadText: ignore,
          onRemove: ignore,
        },
        queued: [
          { id: "turn_q1", revision: "1", text: "Then the month view" },
          {
            id: "turn_q2",
            problem: "That message already started, so it was not removed.",
            revision: "1",
            text: "And the year view",
          },
        ],
      },
    );
    expect(html).toContain('aria-label="2 queued"');
    expect(
      ["Send now", "Edit queued message", "Remove queued message"].filter(
        (action) =>
          !html.includes(`aria-label="${action}: Then the month view"`),
      ),
    ).toEqual([]);
    expect(html).toContain(
      "That message already started, so it was not removed.",
    );
  });
});

describe("ConversationView composer actions", () => {
  it("shows one busy button while Send or Stop is on its way", () => {
    const sending = markup(PANTRY, { sending: true }, "Fix it");
    expect(sending).toMatch(
      /aria-busy="true" aria-label="Sending message"[^>]*disabled=""/u,
    );
    const stopping = markup(PANTRY, { stopping: true }, "Next");
    expect(stopping).toMatch(
      /aria-busy="true" aria-label="Stopping"[^>]*disabled=""/u,
    );
    expect(stopping).not.toContain('aria-label="Send message"');
  });

  it("keeps Send disabled when the Session has moved on but Resume has not returned", () => {
    const html = markup(
      PANTRY,
      {
        control: {
          busy: true,
          onCancel: ignore,
          onConfirm: ignore,
          onPause: ignore,
          onResume: ignore,
          resuming: true,
        },
      },
      "Continue",
    );
    expect(html).toMatch(
      /aria-busy="true" aria-label="Resuming Session"[^>]*disabled=""/u,
    );
    expect(html).not.toContain('aria-label="Send message"');
  });

  it("replaces the stopped row with Resume in the composer, or Send when there is a draft", () => {
    const control = {
      action: "resume",
      busy: false,
      label: "Stopped",
      onCancel: ignore,
      onConfirm: ignore,
      onPause: ignore,
      onResume: ignore,
    } as const;
    const empty = markup(PANTRY, { control });
    expect(empty).not.toContain('aria-label="Session state"');
    expect(empty).toMatch(
      /<textarea[^>]*aria-label="Message"[\s\S]*aria-label="Resume"/u,
    );
    expect(empty).not.toContain('aria-label="Send message"');
    const draft = markup(PANTRY, { control }, "Continue");
    expect(draft).not.toContain('aria-label="Resume"');
    expect(draft).toContain('aria-label="Send message"');
  });
});

describe("ConversationView transcript reads", () => {
  const read = (
    ref: ConversationRef,
    state: "failed" | "refreshing",
    extra: Partial<ConversationViewProps> = {},
  ) => {
    const subject = subjectOf(PREVIEW_DATA, ref);
    if (subject === undefined) throw new Error("The subject must exist.");
    return renderToStaticMarkup(
      <ConversationView
        choice={choiceOf(
          subject.picker,
          PREVIEW_DATA.pickerOptions,
          subject.machine,
        )}
        draft=""
        onChoose={ignore}
        onDraftChange={ignore}
        onSend={ignore}
        subject={{ ...subject, read: state }}
        {...extra}
      />,
    );
  };

  it("says the transcript did not load, with Retry, instead of an empty conversation", () => {
    const html = read({ kind: "session", sessionId: "pantry-sync" }, "failed", {
      onReload: ignore,
    });
    expect(html).toContain("Couldn&#x27;t load the transcript");
    expect(html).toContain(">Retry<");
    const empty = subjectOf(PREVIEW_DATA, PANTRY);
    if (empty === undefined) throw new Error("The subject must exist.");
    const none = renderToStaticMarkup(
      <ConversationView
        choice={choiceOf(
          empty.picker,
          PREVIEW_DATA.pickerOptions,
          empty.machine,
        )}
        draft=""
        onChoose={ignore}
        onDraftChange={ignore}
        onSend={ignore}
        subject={{ ...empty, messages: [], read: "failed" }}
      />,
    );
    expect(none).not.toContain("hand it a task");
  });

  it("keeps the messages while the Node is busy and says it refreshes", () => {
    const html = read(PANTRY, "refreshing");
    expect(html).toContain("Refreshing…");
    expect(html).toContain("switch between grams and ounces");
    expect(html).not.toContain("Couldn&#x27;t load the transcript");
  });
});

describe("ConversationView before the Node gave the transcript", () => {
  it("never says a Session has no messages before the Node gave its transcript: loading, then busy with Retry", () => {
    const session = subjectOf(PREVIEW_DATA, {
      kind: "session",
      sessionId: "pantry-sync",
    });
    if (session === undefined) throw new Error("The subject must exist.");
    const shown = (read: "busy" | "loading") =>
      renderToStaticMarkup(
        <ConversationView
          choice={choiceOf(
            session.picker,
            PREVIEW_DATA.pickerOptions,
            session.machine,
          )}
          draft=""
          onChoose={ignore}
          onDraftChange={ignore}
          onReload={ignore}
          onSend={ignore}
          subject={{
            ...session,
            lastKnown: "Latest answer: Synced.",
            messages: [],
            read,
          }}
        />,
      );
    const loading = shown("loading");
    expect(loading).toContain("Loading the transcript…");
    expect(loading).toContain("Latest answer: Synced.");
    expect(loading).not.toContain(session.emptyLine);
    const busy = shown("busy");
    expect(busy).toContain(
      "Couldn&#x27;t load the transcript yet: the Node is busy",
    );
    expect(busy).toContain(">Retry<");
    expect(busy).not.toContain(session.emptyLine);
  });
});

describe("ConversationView empty states", () => {
  it("shows a calm empty state for a Project with no messages", () => {
    const html = markup({ kind: "new", projectId: "pantry" });
    expect(html).toContain("Pantry");
    expect(html).toContain("Start a Session");
    expect(html).not.toContain('role="log"');
    expect(html).toContain("<textarea");
  });

  it("heads an Agent chat with its name, scope and chips", () => {
    const html = markup({ agentId: "agent-budget", kind: "agent" });
    expect(html).toContain("Chat with Budget reviewer");
    expect(html).toContain("Project: Harbor");
    expect(html).toContain("Review the budget view");
    expect(html.match(/aria-label="Suggestions"/gu)?.length).toBe(1);
    expect(html.match(/<li>/gu)?.length).toBe(3);
  });

  it("shows an Agent's scope on a chat that has messages", () => {
    const html = markup({ agentId: "agent-release", kind: "agent" });
    expect(html).toContain("Workspace");
    expect(html).toContain('role="log"');
  });

  it("greets in the Agent's words on an empty chat", () => {
    const html = markup({ agentId: "agent-budget", kind: "agent" });
    expect(html).toContain("Hi, I&#x27;m Budget reviewer.");
    expect(html).toContain("I review spending and flag costs that jump.");
  });
});

/** A Session with no messages yet, in a given turn. */
const empty = (turn: ConversationViewProps["subject"]["turn"]) => {
  const subject = subjectOf(PREVIEW_DATA, {
    kind: "session",
    sessionId: "pantry-sync",
  });
  if (subject === undefined) throw new Error("The subject must exist.");
  return markup(
    { kind: "session", sessionId: "pantry-sync" },
    { subject: { ...subject, messages: [], turn } },
  );
};

describe("ConversationView turn notices with no messages", () => {
  it("shows the question under the empty state", () => {
    const html = empty({ kind: "question", question: "Which branch?" });
    expect(html).toContain("Waiting for your answer");
    expect(html).toContain("Which branch?");
  });

  it("shows the Failed notice under the empty state", () => {
    const html = empty({ kind: "failed", reason: "The start was refused." });
    expect(html).toContain('role="alert"');
    expect(html).toContain("The start was refused.");
  });

  it("shows the working spinner under the empty state", () => {
    expect(empty({ kind: "working" })).toContain("Working…");
  });

  it("adds nothing under the empty state while idle", () => {
    expect(empty({ kind: "idle" })).not.toContain('role="status"');
  });
});

describe("ConversationView new chat", () => {
  const NEW: ConversationRef = { kind: "new", projectId: "pantry" };

  it("asks what to work on and addresses the new Session it starts, not the Project's manager", () => {
    const html = markup(NEW);
    expect(html).toContain("What should we work on in Pantry?");
    expect(html).not.toContain("To: ");
    expect(html).toContain("New Session in ");
    expect(html).not.toContain("Pantry manager");
    expect(html).toContain("manager does not receive it");
  });

  it("offers the Project's chips", () => {
    const html = markup(NEW);
    expect(html).toContain("Answer the sync question");
    expect(html.match(/<li>/gu)?.length).toBe(5);
  });

  it("lists the Sessions that need the person under the chips", () => {
    const html = markup(NEW);
    expect(html).toContain('aria-label="Needs you (1)"');
    expect(html).toContain("Fix the sync retry on slow networks");
  });

  it("links a waiting Session when the app routes by URL", () => {
    expect(markup(NEW, { hrefOf: (id) => `/s/${id}` })).toContain(
      'href="/s/pantry-sync"',
    );
  });

  it("shows no strip when nothing waits", () => {
    expect(markup({ kind: "new", projectId: "ledger" })).not.toContain(
      "Needs you",
    );
  });

  it("hints at the commands only when a command can run", () => {
    expect(markup(NEW)).not.toContain("Type / for commands");
    expect(markup(NEW, { onCommand: ignore })).toContain("Type / for commands");
    expect(markup(NEW, { onOpenPanel: ignore })).toContain(
      "Type / for commands",
    );
  });
});

describe("Waiting", () => {
  it("keeps a row's cut line whole in its tooltip, with the Node's own words under it", () => {
    const html = renderToStaticMarkup(
      <Waiting
        sessions={[
          {
            detail: "The local Maia node is saturated.",
            executor: "alpha",
            id: "session_busy",
            line: "Failed: the Node was busy",
            title: "Untitled session",
            tone: "failed",
          },
        ]}
      />,
    );
    expect(html).toContain(
      'title="Failed: the Node was busy\nThe local Maia node is saturated."',
    );
  });

  it("says why at every width, red for a broken Session and yellow for one that asks", () => {
    const html = renderToStaticMarkup(
      <Waiting
        sessions={[
          {
            executor: "alpha",
            id: "session_broken",
            line: "Failed",
            title: "Fix the flaky test",
            tone: "failed",
          },
          {
            executor: "alpha",
            id: "session_question",
            line: "Asked you a question",
            title: "Answer the question",
            tone: "needs-you",
          },
        ]}
      />,
    );
    const reason = (line: string) =>
      new RegExp(`class="([^"]*)" title="${line}">${line}<`, "u").exec(
        html,
      )?.[1];
    expect(reason("Failed")).toContain("--destructive");
    expect(reason("Asked you a question")).toContain("--warning");
    expect(reason("Failed")).not.toMatch(/\bhidden\b/u);
  });
});

describe("ConversationView slash commands", () => {
  it("opens the menu when the draft starts with a slash", () => {
    const html = markup(
      PANTRY,
      { onCommand: ignore, onOpenPanel: ignore },
      "/",
    );
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="combobox"');
  });

  it.each(["/new", "/task", "/agent", "/routine", "/sessions", "/settings"])(
    "lists %s in the menu",
    (name) => {
      expect(
        markup(PANTRY, { onCommand: ignore, onOpenPanel: ignore }, "/"),
      ).toContain(name);
    },
  );

  it("lists /goal only where the Session's goal is in reach", () => {
    const commands = { onCommand: ignore, onOpenPanel: ignore };
    expect(markup(PANTRY, commands, "/")).not.toContain("/goal");
    expect(markup(PANTRY, { ...commands, sessionGoal: true }, "/")).toContain(
      "/goal",
    );
  });

  it("narrows the menu to what the draft starts", () => {
    const html = markup(
      PANTRY,
      { onCommand: ignore, onOpenPanel: ignore },
      "/ta",
    );
    expect(html).toContain("/task");
    expect(html).not.toContain("/routine");
  });

  it("offers only panel commands when only panels open", () => {
    const html = markup(PANTRY, { onOpenPanel: ignore }, "/");
    expect(html).toContain("/settings");
    expect(html).toContain("/sessions");
    expect(html).not.toContain("/goal");
  });

  it("shows no menu when no command can run", () => {
    const html = markup(PANTRY, {}, "/");
    expect(html).not.toContain('role="listbox"');
    expect(html).not.toContain('role="combobox"');
  });

  it("shows no menu for ordinary text", () => {
    expect(
      markup(PANTRY, { onCommand: ignore, onOpenPanel: ignore }, "hello"),
    ).not.toContain('role="listbox"');
  });
});

describe("ConversationView answer card", () => {
  const SYNC: ConversationRef = { kind: "session", sessionId: "pantry-sync" };

  it("turns a question with options into a card when answers are handled", () => {
    const html = markup(SYNC, { onAnswer: ignore });
    expect(html).toContain('type="radio"');
    expect(html).toContain("Retry for up to 2 minutes");
    expect(html).toContain("Keep trying until the network returns");
    expect(html).toContain("Recommended");
    expect(html).toContain("Send answer");
  });

  it("lists the recommended option first", () => {
    const html = markup(SYNC, { onAnswer: ignore });
    expect(html.indexOf("Retry for up to 2 minutes")).toBeLessThan(
      html.indexOf("Keep trying until the network returns"),
    );
  });

  it("keeps the question as text when nothing handles answers", () => {
    const html = markup(SYNC);
    expect(html).toContain("Waiting for your answer");
    expect(html).not.toContain('type="radio"');
    expect(html).not.toContain("Send answer");
  });
});

describe("ConversationView goal bar", () => {
  const goal = { column: "in-progress", text: "Ship the 1.8 release" } as const;

  it("pins the goal over the transcript with its state", () => {
    const html = markup(PANTRY, { goal });
    expect(html).toContain('aria-label="Goal"');
    expect(html).toContain("Ship the 1.8 release");
    expect(html).toContain("In progress");
  });

  it("offers Edit only when the goal can be saved", () => {
    expect(markup(PANTRY, { goal })).not.toContain(">Edit<");
    expect(markup(PANTRY, { goal, onEditGoal: ignore })).toContain(">Edit<");
  });

  it("shows no bar without a goal", () => {
    expect(markup(PANTRY)).not.toContain('aria-label="Goal"');
  });
});

describe("ConversationView Agent profile", () => {
  it("adds a profile button to an Agent's header", () => {
    expect(markup({ agentId: "agent-budget", kind: "agent" })).toContain(
      'aria-label="Agent profile"',
    );
  });

  it.each<ConversationRef>([
    PANTRY,
    { kind: "session", sessionId: "pantry-sync" },
  ])("adds none to the header of %j", (ref) => {
    expect(markup(ref)).not.toContain('aria-label="Agent profile"');
  });
});

describe("ConversationView people", () => {
  const people = {
    mentions: mentionSourceOf(PREVIEW_DATA, "pantry", SAMPLE_DIRECTORY),
    presence: presenceOf(PREVIEW_DATA, "pantry"),
  };

  it("shows who is here now in the header when presence is given", () => {
    const here = /aria-label="[^"]*(?:person|people|Agents?) here"/u;
    expect(markup(PANTRY, people)).toMatch(here);
    expect(markup(PANTRY)).not.toMatch(here);
  });

  it("shows another person's message under their name", () => {
    expect(markup(PANTRY, people)).toContain("Sam Okafor");
  });

  it("sets the manager's child Sessions as cards in a Project chat", () => {
    const html = markup(PANTRY, people);
    expect(html).toContain("rounded-[var(--radius-surface)]");
  });
});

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
