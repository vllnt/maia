import assert from "node:assert/strict";
import test from "node:test";

import { skillsSyncPreviewParametersSchema } from "@maiaos/sdk";

import { CliArgumentError } from "../command-line/input/index.js";

import { readPipedPreview, requireSameChange } from "./piped-preview.js";

const SET_DIGEST = `sha256:${"a".repeat(64)}`;

const preview = () => ({
  commandId: "command_1",
  digest: SET_DIGEST,
  inputDigest: "a".repeat(64),
  kind: "apply",
  method: "skills.sync.preview",
  plan: { changes: [], conflicts: [], proposals: [] },
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-19T10:00:30.000Z",
  workspace: "team",
});

const entry = (node: string, outcome: "conflict" | "ready" = "ready") => ({
  node,
  outcome,
  preview: preview(),
  standing: "unpinned",
  tampered: false,
});

const piped = (overrides: Record<string, unknown> = {}) => ({
  commandId: "command_1",
  kind: "apply",
  method: "skills.sync.preview",
  nodes: [entry("alpha")],
  ready: true,
  workspace: "team",
  ...overrides,
});

const INVALID = new CliArgumentError(
  "The piped preview is invalid; pipe the output of 'maia --json skills sync … --dry-run'.",
);

void test("a piped preview is ready only when every Node is, whatever its ready flag says", () => {
  assert.equal(readPipedPreview(piped()).ready, true);
  const conflicted = piped({
    nodes: [entry("alpha"), entry("beta", "conflict")],
    ready: true,
  });
  assert.equal(readPipedPreview(conflicted).ready, false);
});

void test("a piped preview with a field the preview never prints is invalid", () => {
  assert.throws(() => readPipedPreview(piped({ extra: true })), INVALID);
});

void test("an invalid piped preview names the command that prints one", () => {
  assert.throws(() => readPipedPreview({}), INVALID);
});

void test("a piped preview of a rollback does not answer an apply, though each Node's preview is an apply", () => {
  const apply = skillsSyncPreviewParametersSchema.parse({
    change: {
      kind: "apply",
      set: {
        digest: SET_DIGEST,
        skills: [],
        source: { commit: "d".repeat(40) },
      },
    },
    commandId: "command_1",
    workspace: "team",
  });
  assert.doesNotThrow(() => {
    requireSameChange(readPipedPreview(piped()), apply);
  });
  assert.throws(() => {
    requireSameChange(readPipedPreview(piped({ kind: "rollback" })), apply);
  }, new CliArgumentError("The piped preview is for another change; pipe the preview of this command."));
});
