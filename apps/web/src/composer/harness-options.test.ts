import type { InstalledHarnessListResult } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import { fakePage, succeeded } from "../testing/fake-page";
import { sessionOf } from "../testing/session-fixtures";

import { choiceFor, harnessOptions, listHarnesses } from "./harness-options";

const FLAGS = { authorized: false, selected: false } as const;

const ITEMS = [
  {
    ...FLAGS,
    detected: true,
    displayName: "Codex",
    harnessId: "codex",
    status: "detected",
  },
  {
    ...FLAGS,
    detected: false,
    displayName: "Cursor",
    harnessId: "cursor",
    reason: "executable_not_found",
    status: "not_detected",
  },
  {
    ...FLAGS,
    detected: false,
    displayName: "Grok",
    harnessId: "grok",
    reason: "platform_unsupported",
    status: "unsupported",
  },
  {
    ...FLAGS,
    detected: false,
    displayName: "Mistral Vibe",
    harnessId: "mistral-vibe",
    reason: "permission_denied",
    status: "indeterminate",
  },
  {
    ...FLAGS,
    detected: true,
    displayName: "Pi",
    harnessId: "pi",
    status: "detected",
  },
] as const satisfies InstalledHarnessListResult["items"];

describe("harnessOptions", () => {
  it("lists the detected harnesses and nothing the Node did not find", () => {
    expect(harnessOptions(ITEMS)).toEqual([
      { id: "codex", label: "Codex" },
      { id: "pi", label: "Pi" },
    ]);
  });

  it("is empty when the Node detected none", () => {
    expect(
      harnessOptions(
        ITEMS.map((item) => ({ ...item, detected: false })) as never,
      ),
    ).toEqual([]);
  });
});

describe("reading the harnesses", () => {
  it("reads harness.installed.list and keeps the detected ones", async () => {
    const page = fakePage((sent) =>
      succeeded(sent, {
        items: ITEMS,
        method: "harness.installed.list",
        schemaVersion: 2,
      }),
    );
    const options = await Effect.runPromise(
      listHarnesses.pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(options.map(({ id }) => id)).toEqual(["codex", "pi"]);
    expect(page.sent[0]?.body).toContain("harness.installed.list");
  });
});

describe("choiceFor", () => {
  const options = harnessOptions(ITEMS);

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
