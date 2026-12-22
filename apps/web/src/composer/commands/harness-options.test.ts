import { describe, expect, it } from "vitest";

import { sessionOf } from "../../testing/session-fixtures";

import { choiceFor, type HarnessOption } from "./harness-options";

describe("choiceFor", () => {
  const options: readonly HarnessOption[] = [
    { id: "codex", label: "Codex" },
    { id: "pi", label: "Pi" },
  ];

  it("names the harness the executor shares an id with, with the model and effort the record carries", () => {
    const session = sessionOf({
      executor: {
        connectionId: "connection_one",
        effort: "high",
        kind: "pi",
        model: "model-one",
      },
    });
    expect(choiceFor(session, options)).toEqual({
      effort: "high",
      harness: { id: "pi", label: "Pi" },
      model: "model-one",
    });
  });

  it("names an executor the inventory has no id for by its kind", () => {
    const session = sessionOf({
      executor: { connectionId: "connection_one", kind: "codex-cli" },
    });
    expect(choiceFor(session, options)).toEqual({
      harness: { id: "codex-cli", label: "codex-cli" },
    });
  });

  it("shows nothing for a Session without an executor", () => {
    expect(choiceFor(sessionOf(), options)).toEqual({});
  });
});
