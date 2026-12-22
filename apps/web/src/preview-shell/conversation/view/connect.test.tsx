import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type ChatTools, ChatToolsProvider } from "../../chat-tools";
import { PREVIEW_DATA } from "../../testing/workspace";
import { type ConversationRef, subjectOf } from "../lookup";
import type { SendOptions, SendOutcome } from "../outbox";
import {
  choose,
  decodeChoice,
  DEFAULT_MODEL,
  encodeChoice,
  MODEL_DEFAULT_EFFORT,
  type PickerChoice,
  type PickerOffer,
} from "../picker";

import {
  answerOut,
  chooseOf,
  Conversation,
  currentChoice,
  offerFor,
  sendOut,
} from "./connect";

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
    const postedInBackground: boolean[] = [];
    sendOut(
      {
        choice,
        offer: OFFER,
        onSend: (_text, options) => {
          if (options !== undefined) sent.push(options);
        },
        post: ({ background, deliver }) => {
          postedInBackground.push(background === true);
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
    return {
      kept,
      postedInBackground,
      starts: sent.flatMap(({ start }) => start?.starts ?? []),
    };
  };

  const hostChoice = choose({ executor: "exec-one" }, OFFER, {
    kind: "permission",
    value: "plan",
  });

  it.each([false, true])(
    "covers draft A alone: a new draft B in the same Project sends no host authority (background %s)",
    (background) => {
      const a = start(hostChoice, background);
      expect(a.postedInBackground).toEqual([background]);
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

const DEFAULT_PICK: PickerChoice = {
  effort: "medium",
  executor: "codex-cli",
  model: "gpt-a",
};

/** Picks `change` on `SYNC` with the picker showing `choice`; gives what reached the Node and the resets a refusal made. */
const pick = (
  changeable: { readonly effort?: boolean; readonly model?: boolean },
  change: {
    readonly kind: "effort" | "executor" | "model";
    readonly value: string;
  },
  options?: { readonly choice?: PickerChoice; readonly refuse?: boolean },
) => {
  const found = subjectOf(PREVIEW_DATA, SYNC);
  if (found === undefined) throw new Error("The fixture has no pantry-sync.");
  const subject = { ...found, picker: { ...found.picker, changeable } };
  const sent: object[] = [];
  const picked: string[] = [];
  const resets: unknown[] = [];
  chooseOf(
    subject,
    {
      onSettings: (settings, onSettled) => {
        sent.push(settings);
        if (options?.refuse === true) onSettled();
      },
      pending: { current: false },
    },
    {
      change: (next) => {
        picked.push(`${next.kind}=${next.value}`);
      },
      choice: options?.choice ?? DEFAULT_PICK,
      offer: {
        executors: [
          {
            efforts: ["low", "medium", "high"],
            glyph: "beta",
            id: "codex-cli",
            label: "Worker",
            modelFacts: new Map([["gpt-b", { efforts: ["low"] }]]),
            models: ["gpt-a", "gpt-b"],
          },
        ],
      },
    },
  )(change);
  return { picked, resets, sent };
};

it("holds a second choice until the model write settles and names the revision shown", () => {
  const found = subjectOf(PREVIEW_DATA, SYNC);
  if (found === undefined) throw new Error("Missing fixture");
  const chooser = {
    change: IGNORE,
    choice: { effort: "high", executor: "executor", model: "large" },
    offer: {
      executors: [
        {
          efforts: ["low", "high"],
          glyph: "beta" as const,
          id: "executor",
          label: "Worker",
          modelFacts: new Map([["small", { efforts: ["low"] }]]),
          models: ["large", "small"],
        },
      ],
    },
  };
  const subject = {
    ...found,
    picker: {
      ...found.picker,
      changeable: { effort: true, model: true },
      revision: "7",
    },
  };
  const sent: object[] = [];
  const completions: (() => void)[] = [];
  const pending = { current: false };
  const writer = {
    onSettings: (change: object, complete: () => void) => {
      sent.push(change);
      completions.push(complete);
    },
    pending,
  };
  chooseOf(subject, writer, chooser)({ kind: "model", value: "small" });
  chooseOf(subject, writer, chooser)({ kind: "effort", value: "low" });
  expect(sent).toEqual([
    { effort: null, expectedRevision: "7", model: "small" },
  ]);

  completions[0]?.();
  chooseOf(
    { ...subject, picker: { ...subject.picker, revision: "8" } },
    writer,
    { ...chooser, choice: { executor: "executor", model: "small" } },
  )({ kind: "effort", value: "low" });
  expect(sent.at(-1)).toEqual({ effort: "low", expectedRevision: "8" });
});

it("sends nothing when a started Session keeps its account's default model", () => {
  const choice = { executor: "codex-cli" };
  expect(
    pick({ model: true }, { kind: "model", value: DEFAULT_MODEL }, { choice })
      .sent,
  ).toEqual([]);
});

describe("a started Session's model and effort", () => {
  it("lets a Session with inherited effort explicitly choose the model default", () => {
    const choice = { executor: "codex-cli", model: "gpt-b" };
    expect(
      pick(
        { effort: true },
        { kind: "effort", value: MODEL_DEFAULT_EFFORT },
        { choice },
      ).sent,
    ).toEqual([{ effort: null }]);
  });

  it("sends a clear for the model default and keeps explicit levels distinct", () => {
    expect(
      pick({ effort: true }, { kind: "effort", value: MODEL_DEFAULT_EFFORT })
        .sent,
    ).toEqual([{ effort: null }]);
    expect(
      pick({ effort: true }, { kind: "effort", value: "low" }).sent,
    ).toEqual([{ effort: "low" }]);
  });

  it("changes the model without clearing an effort the Session never set", () => {
    expect(
      pick(
        { model: true },
        { kind: "model", value: "gpt-b" },
        {
          choice: { executor: "codex-cli" },
        },
      ).sent,
    ).toEqual([{ model: "gpt-b" }]);
  });

  it("sends a changeable model or effort to the Node for the next turn", () => {
    expect(
      pick({ effort: true, model: true }, { kind: "effort", value: "high" }),
    ).toEqual({
      picked: [],
      resets: [],
      sent: [{ effort: "high" }],
    });
    expect(
      pick({ effort: true, model: true }, { kind: "model", value: "gpt-b" })
        .sent,
    ).toEqual([{ effort: null, model: "gpt-b" }]);
  });

  it("puts the picker back on what the Node holds when the Node refuses", () => {
    expect(
      pick({ effort: true }, { kind: "effort", value: "low" }, { refuse: true })
        .resets,
    ).toEqual([]);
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

describe("authoritative picker settings", () => {
  it("shows the models and effort levels of the running Session's bound account", () => {
    const found = subjectOf(PREVIEW_DATA, SYNC);
    if (found === undefined) throw new Error("Missing fixture");
    const boundModels = {
      modelFacts: new Map([["bound-model", { efforts: ["low"] }]]),
      models: ["bound-model"],
    };
    const offer: PickerOffer = {
      accountModels: new Map([["bound-account", boundModels]]),
      executors: [
        {
          connectionId: "new-account",
          efforts: ["low", "high"],
          glyph: "beta",
          id: "codex-cli",
          label: "Worker",
          models: ["new-model"],
        },
      ],
    };
    expect(
      offerFor(
        {
          ...found,
          picker: {
            ...found.picker,
            connectionId: "bound-account",
            executor: "codex-cli",
          },
        },
        offer,
      )?.executors[0],
    ).toMatchObject({
      connectionId: "bound-account",
      ...boundModels,
    });
  });

  it("uses Session updates after a prior local pick, including refusal and subsequent external changes", () => {
    const found = subjectOf(PREVIEW_DATA, SYNC);
    if (found === undefined) throw new Error("Missing fixture");
    const stale = { effort: "xhigh", executor: "codex-cli", model: "old" };
    const subject = {
      ...found,
      picker: { ...found.picker, effort: "low", model: "new" },
    };
    expect(currentChoice(subject, undefined, stale)).toMatchObject({
      effort: "low",
      model: "new",
    });
    expect(
      currentChoice(
        {
          ...subject,
          picker: {
            ...subject.picker,
            effort: "medium",
            model: "other-window",
          },
        },
        undefined,
        stale,
      ),
    ).toMatchObject({ effort: "medium", model: "other-window" });
  });
});
