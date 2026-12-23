import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../../../testing/workspace";
import { subjectOf } from "../../lookup";
import {
  DEFAULT_MODEL,
  MODEL_DEFAULT_EFFORT,
  type PickerChoice,
  type PickerOffer,
} from "../../picker";
import { IGNORE, SYNC } from "../testing/connect-fixture";

import { chooseOf, currentChoice, offerFor } from "./choice";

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
