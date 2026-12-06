import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const digest = (character: string) => `sha256:${character.repeat(64)}`;
const commit = "d".repeat(40);
const set = {
  digest: digest("c"),
  skills: [
    {
      digest: digest("b"),
      files: [
        { content: "IyBza2lsbA==", digest: digest("a"), path: "SKILL.md" },
      ],
      name: "review",
    },
  ],
  source: { commit },
} as const;
const applyInput = {
  change: { kind: "apply", set },
  commandId: "command_01",
  workspace: "team",
} as const;
const rollbackInput = {
  change: { kind: "rollback" },
  commandId: "command_02",
  workspace: "team",
} as const;
const sealed = {
  inputDigest: "e".repeat(64),
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-19T10:00:30.000Z",
} as const;
const previewResult = {
  ...sealed,
  commandId: applyInput.commandId,
  digest: set.digest,
  kind: "apply",
  method: "skills.sync.preview",
  plan: {
    changes: [{ action: "add", name: "review" }],
    conflicts: [],
    proposals: [],
  },
  workspace: "team",
} as const;
const confirmInput = { ...sealed, ...applyInput } as const;
const confirmResult = {
  digest: set.digest,
  kind: "apply",
  method: "skills.sync.confirm",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
  source: { commit },
  workspace: "team",
} as const;
const showResult = {
  method: "skills.sync.show",
  revision: "0",
  skills: [],
  state: "unpinned",
  tampered: false,
  workspace: "team",
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };

const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("Skills sync SDK maps show, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(showResult, seen).showSkillsSync(
      { workspace: "team" },
      options,
    ),
    showResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewSkillsSync(applyInput, options),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmSkillsSync(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    ["skills.sync.show", "skills.sync.preview", "skills.sync.confirm"],
  );
});

void test("show carries each Maia skill's harness copies, and refuses an invalid one", async () => {
  const shown = {
    ...showResult,
    maiaSkills: [
      {
        digest: digest("a"),
        harnesses: [
          {
            digest: digest("a"),
            id: "claude-code",
            state: "installed",
            version: 2,
          },
          { digest: digest("b"), id: "codex-cli", state: "edited" },
        ],
        name: "maia-worker",
        version: 2,
      },
    ],
  } as const;
  assert.deepEqual(
    await clientFor(shown).showSkillsSync({ workspace: "team" }, options),
    shown,
  );
  await assert.rejects(
    clientFor({
      ...shown,
      maiaSkills: [
        {
          ...shown.maiaSkills[0],
          harnesses: [{ id: "codex-cli", state: "edited" }],
        },
      ],
    }).showSkillsSync({ workspace: "team" }, options),
    failsWith("invalid_response"),
  );
});

void test("a preview that answers another command, Workspace, kind or set is invalid", async () => {
  await Promise.all(
    [
      { commandId: "command_other" },
      { workspace: "other" },
      { kind: "rollback" },
      { digest: digest("f") },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...previewResult, ...patch }).previewSkillsSync(
          applyInput,
          options,
        ),
        failsWith("invalid_response"),
      ),
    ),
  );
});

void test("a confirm that differs from its request is an unknown outcome", async () => {
  await Promise.all(
    [
      { digest: digest("f") },
      { kind: "rollback" },
      { revision: "2" },
      { workspace: "other" },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...confirmResult, ...patch }).confirmSkillsSync(
          confirmInput,
          options,
        ),
        failsWith("outcome_unknown"),
      ),
    ),
  );
});

void test("a rollback is answered by any digest of the same Workspace", async () => {
  const rolledBack = {
    ...previewResult,
    commandId: "command_02",
    kind: "rollback",
  };
  assert.deepEqual(
    await clientFor(rolledBack).previewSkillsSync(rollbackInput, options),
    rolledBack,
  );
});
