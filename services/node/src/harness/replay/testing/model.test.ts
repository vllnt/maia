import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { PROMPT_MARKER } from "../../../../scripts/harness-fixture-scan.mjs";
import { FAKE_EXECUTOR_TOOL_MARKER } from "../../../testing/test-echo/index.js";

import { SCRIPTED_MODEL, scriptedModel } from "./model.js";

const post = (url: string, body: unknown) =>
  Effect.promise(() =>
    fetch(url, { body: JSON.stringify(body), method: "POST" }).then(
      (response) => response.text(),
    ),
  );

const asking = (text: string) => ({
  messages: [{ content: `${PROMPT_MARKER}${text}`, role: "user" }],
  model: SCRIPTED_MODEL,
});

it.live("serves the scripted model on loopback alone", () =>
  Effect.gen(function* () {
    const { baseUrl } = yield* scriptedModel("/worktree");
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
  }).pipe(Effect.scoped),
);

it.live("answers a prompt the same way each time, from the prompt alone", () =>
  Effect.gen(function* () {
    const { baseUrl } = yield* scriptedModel("/worktree");
    const url = `${baseUrl}/v1/messages`;
    const first = yield* post(url, asking("say something"));
    expect(first).toContain('"text":"scripted answer"');
    expect(first).toContain('"id":"msg_1"');
    const tool = yield* post(url, asking(FAKE_EXECUTOR_TOOL_MARKER));
    expect(tool).toContain('"name":"Read"');
    expect(tool).toContain("/worktree/README.md");
    const other = yield* post(`${baseUrl}/v1/responses`, {
      input: [{ content: `${PROMPT_MARKER}say something`, role: "user" }],
    });
    expect(other).toContain('"delta":"scripted answer"');
  }).pipe(Effect.scoped),
);

it.live("answers nothing outside the two protocols", () =>
  Effect.gen(function* () {
    const { baseUrl } = yield* scriptedModel("/worktree");
    expect(yield* post(`${baseUrl}/v1/other`, {})).toBe(
      '{"error":{"message":"not found"}}',
    );
  }).pipe(Effect.scoped),
);
