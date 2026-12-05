import { describe, expect, it } from "vitest";

import { codexModelsFromResponse } from "./models.js";

describe("Codex's model list as a Connection's", () => {
  it("keeps each visible model by its slug and name, in Codex's order, and counts the rest", () => {
    expect(
      codexModelsFromResponse("connection_codex", {
        data: [
          {
            displayName: "GPT-5.5 Codex",
            hidden: false,
            id: "preset-1",
            isDefault: true,
            model: "gpt-5.5-codex",
          },
          { displayName: "Mini", id: "gpt-5.5-mini" },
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
        { displayName: "GPT-5.5 Codex", id: "gpt-5.5-codex" },
        { displayName: "Mini", id: "gpt-5.5-mini" },
        { id: "plain" },
      ],
      omitted: 4,
      truncated: false,
    });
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
