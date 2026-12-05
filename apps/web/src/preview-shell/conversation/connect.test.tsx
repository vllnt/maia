import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type ChatTools, ChatToolsProvider } from "../chat-tools";
import { PREVIEW_DATA } from "../testing/workspace";

import { answerOut, chooseOf, Conversation, sendOut } from "./connect";
import { type ConversationRef, subjectOf } from "./lookup";
import type { SendOptions, SendOutcome } from "./outbox";
import {
  choose,
  decodeChoice,
  encodeChoice,
  type PickerChoice,
  type PickerOffer,
} from "./picker";

const SYNC: ConversationRef = { kind: "session", sessionId: "pantry-sync" };

const IGNORE = () => {
  // The render test sends nothing.
};

describe("a Session's question in the conversation", () => {
  it("offers the answer card only where an answer can reach the Node", () => {
    const html = (onSend?: () => void) =>
      renderToStaticMarkup(
        <Conversation
          data={PREVIEW_DATA}
          show={SYNC}
          {...(onSend === undefined ? {} : { onSend })}
        />,
      );
    expect(html()).not.toContain("Send answer");
    expect(html()).toContain("Waiting for your answer");
    expect(html(IGNORE)).toContain("Send answer");
  });

  it("sends the answer as a message, and a refusal puts the text back and reaches the card", () => {
    const subject = subjectOf(PREVIEW_DATA, SYNC);
    if (subject === undefined)
      throw new Error("The fixture has no pantry-sync.");
    const sent: { options?: SendOptions; text: string }[] = [];
    const settled: [string, SendOutcome["status"]][] = [];
    const heard: SendOutcome["status"][] = [];
    const posted: string[] = [];
    const restored: boolean[] = [];
    const refusal: SendOutcome = {
      retry: IGNORE,
      status: "failed",
      text: "The Node refused.",
    };
    answerOut(
      {
        onSend: (text, options) => {
          sent.push({ text, ...(options === undefined ? {} : { options }) });
          options?.onOutcome?.(refusal);
        },
        post: ({ after, deliver, text }) => {
          posted.push(text);
          deliver((outcome) => {
            restored.push(after(outcome));
          });
        },
        settle: (text, outcome) => {
          settled.push([text, outcome.status]);
          return true;
        },
        subject,
      },
      "Retry for up to 2 minutes",
      {
        after: (outcome) => {
          heard.push(outcome.status);
        },
        mode: "queue",
      },
    );
    expect(posted).toEqual(["Retry for up to 2 minutes"]);
    expect(sent).toMatchObject([
      { options: { mode: "queue" }, text: "Retry for up to 2 minutes" },
    ]);
    expect(settled).toEqual([["Retry for up to 2 minutes", "failed"]]);
    expect(heard).toEqual(["failed"]);
    // The bubble learns the text is back in the composer.
    expect(restored).toEqual([true]);
  });
});

describe("host consent for a new Session", () => {
  const OFFER: PickerOffer = {
    executors: [
      {
        efforts: [],
        glyph: "alpha",
        id: "exec-one",
        label: "Executor One",
        models: [],
        permissions: ["plan"],
      },
    ],
  };
  const DRAFT: ConversationRef = { kind: "new", projectId: "pantry" };

  /** Starts the draft with `choice` and gives what it sent and the choice the page keeps next. */
  const start = (choice: PickerChoice, background: boolean) => {
    const subject = subjectOf(PREVIEW_DATA, DRAFT);
    if (subject === undefined) throw new Error("The fixture has no pantry.");
    const sent: SendOptions[] = [];
    const kept: PickerChoice[] = [];
    sendOut(
      {
        choice,
        offer: OFFER,
        onSend: (_text, options) => {
          if (options !== undefined) sent.push(options);
        },
        post: ({ deliver }) => {
          deliver(IGNORE);
        },
        setChoice: (next) => {
          kept.push(next);
        },
        settle: () => true,
        subject,
      },
      "Fix the build",
      { background, mode: "queue" },
    );
    return { kept, starts: sent.flatMap(({ start }) => start?.starts ?? []) };
  };

  const hostChoice = choose({ executor: "exec-one" }, OFFER, {
    kind: "permission",
    value: "plan",
  });

  it.each([false, true])(
    "covers draft A alone: a new draft B in the same Project sends no host authority (background %s)",
    (background) => {
      const a = start(hostChoice, background);
      expect(a.starts).toEqual([
        { executor: "exec-one", hostAuthority: true, permission: "plan" },
      ]);
      // Draft B starts from what the page keeps, else from what this browser remembers.
      const next =
        a.kept.at(-1) ??
        decodeChoice(encodeChoice(hostChoice), OFFER) ??
        hostChoice;
      const b = start(next, background);
      expect(b.starts).toEqual([{ executor: "exec-one" }]);
      expect(
        decodeChoice(encodeChoice(hostChoice), OFFER)?.permission,
      ).toBeUndefined();
    },
  );
});

describe("a new chat on a Node with no room", () => {
  const TEXT = "This machine already runs 4 Sessions, its limit.";
  /** Chat tools whose placement read refused each executor the picker offers. */
  const TOOLS: ChatTools = {
    askAgain: IGNORE,
    cancelFork: IGNORE,
    checkPlacementAgain: IGNORE,
    commands: {
      askAgain: IGNORE,
      cancel: IGNORE,
      confirm: IGNORE,
      lists: new Map(),
      listsFailed: false,
      retry: IGNORE,
      run: { status: "idle" },
      start: IGNORE,
      watch: () => IGNORE,
    },
    confirmFork: IGNORE,
    files: new Map(),
    fork: { status: "idle" },
    refusals: new Map(
      (PREVIEW_DATA.pickerOptions?.executors ?? []).map(({ id }) => [
        id,
        { reason: "Active Sessions 4 of 4.", text: TEXT },
      ]),
    ),
    startFork: IGNORE,
    startSwitch: IGNORE,
    watchFiles: () => IGNORE,
    watchPlacement: () => IGNORE,
  };
  const html = (show: ConversationRef) =>
    renderToStaticMarkup(
      <ChatToolsProvider tools={TOOLS}>
        <Conversation data={PREVIEW_DATA} onSend={IGNORE} show={show} />
      </ChatToolsProvider>,
    );

  it("says so before the first message and holds Send, where an open Session shows nothing of it", () => {
    const draft = html({ kind: "new", projectId: "pantry" });
    expect(draft).toContain(TEXT);
    expect(draft).toContain("Active Sessions 4 of 4.");
    expect(draft).toContain(">Try again<");
    expect(html(SYNC)).not.toContain(TEXT);
  });
});

/** Picks `change` on `SYNC` with the picker showing `choice`; gives what reached the Node and the resets a refusal made. */
const pick = (
  changeable: { readonly effort?: boolean; readonly model?: boolean },
  change: {
    readonly kind: "effort" | "executor" | "model";
    readonly value: string;
  },
  refuse = false,
) => {
  const found = subjectOf(PREVIEW_DATA, SYNC);
  if (found === undefined) throw new Error("The fixture has no pantry-sync.");
  const subject = { ...found, picker: { ...found.picker, changeable } };
  const sent: object[] = [];
  const picked: string[] = [];
  const resets: unknown[] = [];
  chooseOf(
    subject,
    (settings, onFailed) => {
      sent.push(settings);
      if (refuse) onFailed();
    },
    {
      change: (next) => {
        picked.push(`${next.kind}=${next.value}`);
      },
      choice: { effort: "medium", executor: "codex-cli", model: "gpt-a" },
      setChoice: (next) => {
        resets.push(next);
      },
    },
  )(change);
  return { picked, resets, sent };
};

describe("a started Session's model and effort", () => {
  it("sends a changeable model or effort to the Node for the next turn", () => {
    expect(
      pick({ effort: true, model: true }, { kind: "effort", value: "high" }),
    ).toEqual({
      picked: ["effort=high"],
      resets: [],
      sent: [{ effort: "high" }],
    });
    expect(
      pick({ effort: true, model: true }, { kind: "model", value: "gpt-b" })
        .sent,
    ).toEqual([{ model: "gpt-b" }]);
  });

  it("puts the picker back on what the Node holds when the Node refuses", () => {
    expect(
      pick({ effort: true }, { kind: "effort", value: "low" }, true).resets,
    ).toEqual([undefined]);
  });

  it("sends nothing for an unchangeable field, the shown value or another section", () => {
    expect(pick({}, { kind: "effort", value: "high" }).sent).toEqual([]);
    expect(
      pick({ effort: true }, { kind: "effort", value: "medium" }).sent,
    ).toEqual([]);
    expect(
      pick(
        { effort: true, model: true },
        { kind: "executor", value: "claude-code" },
      ).sent,
    ).toEqual([]);
  });
});
