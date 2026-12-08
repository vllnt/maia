import { describe, expect, it } from "vitest";

import { codexModelsFromResponse } from "./models.js";

describe("Codex's model list as a Connection's", () => {
  it("keeps each visible model by its slug, name and the efforts Maia passes, in Codex's order, and counts the rest", () => {
    expect(
      codexModelsFromResponse("connection_codex", {
        data: [
          {
            defaultReasoningEffort: "medium",
            displayName: "GPT-5.5 Codex",
            hidden: false,
            id: "preset-1",
            isDefault: true,
            model: "gpt-5.5-codex",
            supportedReasoningEfforts: [
              { description: "Fast", reasoningEffort: "minimal" },
              { description: "Light", reasoningEffort: "low" },
              { description: "Balanced", reasoningEffort: "medium" },
              { description: "Deep", reasoningEffort: "high" },
              { reasoningEffort: "high" },
              "not an option",
            ],
          },
          {
            defaultReasoningEffort: "minimal",
            displayName: "Mini",
            id: "gpt-5.5-mini",
            supportedReasoningEfforts: [{ reasoningEffort: "minimal" }],
          },
          { hidden: true, id: "internal", model: "internal-preview" },
          { id: "gpt-5.5-mini", model: "gpt-5.5-mini" },
          { id: "bad model" },
          { displayName: "x\u001B[2J", id: "plain" },
          "not an entry",
        ],
      }),
    ).toEqual({
      connectionId: "connection_codex",
      format: "executor",
      method: "connection.models.list",
      models: [
        {
          defaultEffort: "medium",
          displayName: "GPT-5.5 Codex",
          efforts: ["low", "medium", "high"],
          id: "gpt-5.5-codex",
        },
        { displayName: "Mini", efforts: [], id: "gpt-5.5-mini" },
        { id: "plain" },
      ],
      omitted: 4,
      truncated: false,
    });
  });

  it("keeps unknown support distinct from a known empty intersection", () => {
    const support = [
      undefined,
      JSON.parse("null") as null,
      [],
      [{ reasoningEffort: "minimal" }],
      ["bad"],
      [{ reasoningEffort: "low" }],
    ];
    const models = codexModelsFromResponse("connection_codex", {
      data: support.map((supportedReasoningEfforts, index) => ({
        id: `model-${String(index)}`,
        supportedReasoningEfforts,
      })),
    }).models;
    expect(models.map(({ efforts }) => efforts)).toEqual([
      undefined,
      undefined,
      [],
      [],
      [],
      ["low"],
    ]);
  });

  it("reports another page as truncated and lists nothing from an answer of another shape", () => {
    expect(
      codexModelsFromResponse("connection_codex", {
        data: [{ id: "gpt-5.5" }],
        nextCursor: "page-2",
      }).truncated,
    ).toBe(true);
    expect(
      codexModelsFromResponse("connection_codex", { models: [] }),
    ).toMatchObject({ models: [], omitted: 0, truncated: false });
  });
});
