import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { sdkFailure } from "../../testing/command-fixtures.js";
import type { CommandCall } from "../command/index.js";

import {
  advance,
  type Held,
  type PreviewConfirmRun,
  type Transition,
} from "./preview.js";

type Preview = { readonly inputDigest: string };
type Sent = { readonly call: CommandCall; readonly stage: string };

const ATTEMPT = { commandId: "command_one", input: "in" };
const PREVIEWED: Held<string, Preview> = {
  attempt: ATTEMPT,
  preview: { inputDigest: "digest_one" },
  stage: "confirm",
};
const FIRST: Held<string, Preview> = { attempt: ATTEMPT, stage: "preview" };

/** A run whose preview and confirmation answer as given, and that records what it sent. */
const scripted = (
  previewing: () => Promise<Preview>,
  confirming: () => Promise<string>,
) => {
  const sent: Sent[] = [];
  const run: PreviewConfirmRun<string, Preview, string> = {
    confirm: (_input, _preview, call) => {
      sent.push({ call, stage: "confirm" });
      return confirming();
    },
    preview: (_input, call) => {
      sent.push({ call, stage: "preview" });
      return previewing();
    },
  };
  return { run, sent };
};

const advanced = async (
  run: PreviewConfirmRun<string, Preview, string>,
  held: Held<string, Preview>,
) => {
  const seen: Transition<string, Preview, string>[] = [];
  await Effect.runPromise(
    advance(run, held, (transition) => {
      seen.push(transition);
    }),
  );
  return seen;
};

const preview = () => Promise.resolve({ inputDigest: "digest_one" });
const receipt = () => Promise.resolve("receipt");
const unanswered = () => sdkFailure({ silence: true });
const refusing = (code: string) => () => sdkFailure({ refusal: code });

describe("a preview-then-confirm command", () => {
  it("previews, holds what the Node returned, then confirms it under the same command ID", async () => {
    const { run, sent } = scripted(preview, receipt);
    const previewing = await advanced(run, FIRST);
    expect(previewing.map(({ state }) => state)).toEqual([
      { status: "previewing" },
      { preview: { inputDigest: "digest_one" }, status: "previewed" },
    ]);
    const held = previewing.at(-1)?.held;
    expect(held).toEqual(PREVIEWED);
    const confirming = await advanced(run, PREVIEWED);
    expect(confirming.map(({ state }) => state)).toEqual([
      { preview: { inputDigest: "digest_one" }, status: "confirming" },
      { receipt: "receipt", status: "done" },
    ]);
    expect(confirming.at(-1)?.held).toBeUndefined();
    expect(sent.map(({ stage }) => stage)).toEqual(["preview", "confirm"]);
    expect(sent.map(({ call }) => call.commandId)).toEqual([
      "command_one",
      "command_one",
    ]);
  });

  it("fails the preview with its reason and offers the same preview request again", async () => {
    const { run, sent } = scripted(refusing("role_denied"), receipt);
    const seen = await advanced(run, FIRST);
    expect(seen.at(-1)).toEqual({
      held: FIRST,
      state: { reason: "denied", stage: "preview", status: "failed" },
    });
    expect(sent.map(({ stage }) => stage)).toEqual(["preview"]);
  });

  it("keeps the preview after a confirmation the Node did not answer, and a retry sends the same confirmation", async () => {
    const { run, sent } = scripted(preview, unanswered);
    const seen = await advanced(run, PREVIEWED);
    const last = seen.at(-1);
    expect(last).toEqual({
      held: PREVIEWED,
      state: {
        preview: { inputDigest: "digest_one" },
        reason: "offline",
        stage: "confirm",
        status: "failed",
      },
    });
    const retried = await advanced(run, last?.held ?? FIRST);
    expect(retried.at(0)?.state.status).toBe("confirming");
    expect(sent.map(({ call }) => call.commandId)).toEqual([
      "command_one",
      "command_one",
    ]);
    expect(sent.map(({ stage }) => stage)).toEqual(["confirm", "confirm"]);
  });

  it("drops an expired preview: the Node refuses the confirmation as a conflict", async () => {
    const { run } = scripted(preview, refusing("storage_conflict"));
    const seen = await advanced(run, PREVIEWED);
    expect(seen.at(-1)).toEqual({
      held: FIRST,
      state: { reason: "conflict", stage: "confirm", status: "failed" },
    });
  });

  it("sends nothing on its own after a failure", async () => {
    const { run, sent } = scripted(refusing("role_denied"), receipt);
    await advanced(run, FIRST);
    expect(sent).toHaveLength(1);
  });
});
