import { describe, expect, it } from "vitest";

import {
  chipLabelOf,
  choose,
  sessionCreateFieldsOf,
  startProblemOf,
  summaryOf,
} from "../choice";
import { MODEL_SHAPE, type PickerOffer } from "../offer";
import { OPTIONS, section } from "../testing/offers-fixture";

import { pickerSections } from "./sections";

/** The Model section of a started Claude Code Session on `model`, or on its Default. */
const startedModel = (options: PickerOffer, model?: string) =>
  section(
    pickerSections({
      choice: {
        executor: "claude-code",
        ...(model === undefined ? {} : { model }),
      },
      options,
      phase: "started",
    }),
    "model",
  );

describe("a vendor executor's models (a CLI default and any model id)", () => {
  const VENDOR: PickerOffer = {
    executors: [
      {
        anyModel: true,
        connectionId: "connection_claude",
        efforts: ["low", "medium", "high"],
        glyph: "alpha",
        id: "claude-code",
        label: "Claude Code",
        models: ["opus", "sonnet", "haiku"],
      },
      {
        anyModel: true,
        connectionId: "connection_codex",
        efforts: ["low", "medium"],
        glyph: "beta",
        id: "codex-cli",
        label: "Codex CLI",
        models: [],
      },
    ],
  };
  const modelOf = (choice: Parameters<typeof pickerSections>[0]["choice"]) =>
    section(pickerSections({ choice, options: VENDOR, phase: "new" }), "model");

  it("starts the Model section with Default, checked while the Session names no model", () => {
    expect(
      modelOf({ executor: "claude-code" })?.items.map(
        ({ checked, label, value }) => [label, value, checked],
      ),
    ).toEqual([
      ["Default", "", true],
      ["opus", "opus", false],
      ["sonnet", "sonnet", false],
      ["haiku", "haiku", false],
    ]);
  });

  it("shows Default for an executor that lists no models, so a typed model has a home", () => {
    expect(
      modelOf({ executor: "codex-cli" })?.items.map(({ label }) => label),
    ).toEqual(["Default"]);
    expect(
      modelOf({ executor: "codex-cli", model: "gpt-typed" })?.items.map(
        ({ checked, value }) => [value, checked],
      ),
    ).toEqual([
      ["gpt-typed", true],
      ["", false],
    ]);
  });

  it("offers Other model on a new Session, holding a typed model the list lacks, and none on a started one", () => {
    expect(modelOf({ executor: "claude-code" })?.other).toEqual({ value: "" });
    expect(
      modelOf({ executor: "claude-code", model: "sonnet" })?.other,
    ).toEqual({ value: "" });
    expect(
      modelOf({ executor: "claude-code", model: "claude-typed-1" })?.other,
    ).toEqual({ value: "claude-typed-1" });
    expect(startedModel(VENDOR)?.other).toBeUndefined();
    expect(
      section(
        pickerSections({
          choice: { executor: "exec-one", model: "Model L" },
          options: OPTIONS,
          phase: "new",
        }),
        "model",
      )?.other,
    ).toBeUndefined();
  });

  it("holds the start while a typed model has the wrong shape, and says why", () => {
    const typed = { executor: "claude-code", model: "two words" };
    expect(modelOf(typed)?.other?.problem).toBe(MODEL_SHAPE);
    expect(startProblemOf(typed, VENDOR)).toBe(`Model: ${MODEL_SHAPE}`);
    expect(
      startProblemOf({ executor: "claude-code", model: "opus" }, VENDOR),
    ).toBeUndefined();
  });

  it("moves to a vendor executor on its Default, and Default drops the model", () => {
    const moved = choose({ executor: "claude-code", model: "opus" }, VENDOR, {
      kind: "executor",
      value: "codex-cli",
    });
    expect(moved.model).toBeUndefined();
    expect(
      choose({ executor: "claude-code", model: "opus" }, VENDOR, {
        kind: "model",
        value: "",
      }),
    ).toEqual({ executor: "claude-code" });
  });

  it("sends a picked or typed model with the executor and its account, and none for Default", () => {
    expect(
      sessionCreateFieldsOf(
        { executor: "claude-code", model: "sonnet" },
        VENDOR,
      ),
    ).toEqual({
      connectionId: "connection_claude",
      executor: "claude-code",
      model: "sonnet",
    });
    expect(sessionCreateFieldsOf({ executor: "claude-code" }, VENDOR)).toEqual({
      connectionId: "connection_claude",
      executor: "claude-code",
    });
  });

  it("offers New Session with each listed model on a started Session, never Default and never the one it runs", () => {
    const onDefault = startedModel(VENDOR);
    expect(
      onDefault?.items.map(({ checked, disabled, label }) => [
        label,
        checked,
        disabled,
      ]),
    ).toEqual([["Default", true, true]]);
    expect(onDefault?.switches?.items.map(({ value }) => value)).toEqual([
      "opus",
      "sonnet",
      "haiku",
    ]);
    expect(
      startedModel(VENDOR, "opus")?.switches?.items.map(({ value }) => value),
    ).toEqual(["sonnet", "haiku"]);
  });
});

describe("the Node's model names and efforts", () => {
  const CODEX: PickerOffer = {
    executors: [
      {
        anyModel: true,
        connectionId: "conn-codex",
        efforts: ["low", "medium", "high", "xhigh"],
        glyph: "beta",
        id: "codex",
        label: "Codex",
        modelFacts: new Map([
          [
            "gpt-large",
            {
              defaultEffort: "high",
              efforts: ["medium", "high", "xhigh"],
              name: "GPT Large 5.5",
            },
          ],
          ["gpt-none", { efforts: [], name: "GPT None" }],
          ["gpt-small", { efforts: ["low", "medium"], name: "GPT Small" }],
        ]),
        models: ["gpt-large", "gpt-small", "gpt-plain"],
      },
    ],
  };
  const sectionsFor = (choice: Parameters<typeof choose>[0]) =>
    pickerSections({ choice, options: CODEX, phase: "new" });
  const items = (
    choice: Parameters<typeof choose>[0],
    id: "effort" | "model",
  ) =>
    section(sectionsFor(choice), id)?.items.map(({ label, reason }) =>
      reason === undefined ? label : `${label} (${reason})`,
    );

  it("names each model as the Node does, and its id where the Node gives no name", () => {
    expect(items({ executor: "codex" }, "model")).toEqual([
      "Default",
      "GPT Large 5.5",
      "GPT Small",
      "gpt-plain",
    ]);
  });

  it("offers the efforts the model takes, its default marked, else every level the harness defines", () => {
    expect(
      items({ executor: "codex", model: "gpt-none" }, "effort"),
    ).toBeUndefined();
    expect(items({ executor: "codex", model: "gpt-large" }, "effort")).toEqual([
      "Medium",
      "High (Default)",
      "Extra high",
    ]);
    expect(items({ executor: "codex", model: "gpt-small" }, "effort")).toEqual([
      "Low",
      "Medium",
    ]);
    expect(items({ executor: "codex", model: "gpt-plain" }, "effort")).toEqual([
      "Low",
      "Medium",
      "High",
      "Extra high",
    ]);
    expect(
      section(
        sectionsFor({ executor: "codex", model: "gpt-large" }),
        "effort",
      )?.items.find(({ checked }) => checked)?.value,
    ).toBe("high");
  });

  it("reads the chip as the model's name and the effort, or the default level when none is chosen", () => {
    const chip = (choice: Parameters<typeof choose>[0]) =>
      chipLabelOf(summaryOf(choice, CODEX));
    expect(
      chip({ effort: "xhigh", executor: "codex", model: "gpt-large" }),
    ).toBe("GPT Large 5.5 · Extra high");
    expect(chip({ executor: "codex", model: "gpt-large" })).toBe(
      "GPT Large 5.5 · High",
    );
    expect(chip({ executor: "codex", model: "gpt-plain" })).toBe(
      "gpt-plain · Default effort",
    );
    expect(chip({ executor: "codex" })).toBe("Default model · Default effort");
    expect(chipLabelOf(summaryOf({ executor: "exec-three" }, OPTIONS))).toBe(
      "Executor Three",
    );
  });

  it("drops an effort the new model does not take, and sends only what the model takes", () => {
    const large = { effort: "xhigh", executor: "codex", model: "gpt-large" };
    const small = choose(large, CODEX, { kind: "model", value: "gpt-small" });
    expect(small).toEqual({ executor: "codex", model: "gpt-small" });
    expect(
      choose({ ...large, effort: "medium" }, CODEX, {
        kind: "model",
        value: "gpt-small",
      }).effort,
    ).toBe("medium");
    expect(
      sessionCreateFieldsOf(
        { effort: "low", executor: "codex", model: "gpt-large" },
        CODEX,
      ).effort,
    ).toBeUndefined();
  });
});
