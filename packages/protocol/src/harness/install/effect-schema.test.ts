import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  harnessInstallConfirmParametersEffectSchema,
  harnessInstallConfirmResultEffectSchema,
  harnessInstallPreviewParametersEffectSchema,
  harnessInstallPreviewResultEffectSchema,
  harnessInstallRequestEffectSchema,
  harnessUpdatePreviewResultEffectSchema,
} from "./effect-schema.js";

const strictOptions = {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
} as const;

const accepts = (
  schema: Schema.ConstraintDecoder<unknown>,
  input: unknown,
): boolean =>
  Result.isSuccess(Schema.decodeUnknownResult(schema, strictOptions)(input));

const at = "2026-12-04T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const proof = "p".repeat(43);
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_install_codex",
  createdAt: at,
  eventCursor: "9",
  method,
  receiptId: "receipt_install",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "codex", type: "harness" },
  updatedAt: at,
});

const plan = {
  command:
    "npm install --global --prefix /home/example/.local @openai/codex@0.160.0",
  package: "@openai/codex",
  prefix: "/home/example/.local",
  publishedAt: "2026-11-20T10:00:00.000Z",
  version: "0.160.0",
};
const ready = {
  actorId: "actor_local_user",
  commandId: "command_install_codex",
  executor: "codex-cli",
  expiresAt: "2026-12-04T10:05:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "harness.install.preview",
  plan,
  proof,
  state: "ready",
} as const;
const blocked = {
  actorId: "actor_local_user",
  commandId: "command_install_codex",
  executor: "codex-cli",
  hint: "brew upgrade codex",
  method: "harness.update.preview",
  reason: "installed-another-way",
  state: "blocked",
} as const;

describe("harness install and update", () => {
  it("previews a supported CLI by command id and nothing else", () => {
    const input = { commandId: "command_install_codex", executor: "codex-cli" };
    expect(accepts(harnessInstallPreviewParametersEffectSchema, input)).toBe(
      true,
    );
    expect(
      [
        { ...input, executor: "pi" },
        { ...input, version: "0.160.0" },
        { executor: "codex-cli" },
      ].map((bad) => accepts(harnessInstallPreviewParametersEffectSchema, bad)),
    ).toEqual([false, false, false]);
  });

  it("offers a confirmation only with a plan, and says why when blocked", () => {
    expect(accepts(harnessInstallPreviewResultEffectSchema, ready)).toBe(true);
    expect(
      accepts(harnessUpdatePreviewResultEffectSchema, {
        ...ready,
        method: "harness.update.preview",
        plan: { ...plan, from: "0.150.0" },
      }),
    ).toBe(true);
    expect(accepts(harnessUpdatePreviewResultEffectSchema, blocked)).toBe(true);
    expect(
      [
        { ...blocked, proof },
        { ...blocked, reason: "busy" },
        { ...ready, plan: { ...plan, version: "latest release" } },
        { ...ready, plan: { ...plan, package: "Not A Package" } },
        { ...ready, plan: { ...plan, prefix: "relative/path" } },
        { ...ready, plan: { ...plan, command: "npm install\n" } },
        { ...ready, method: "harness.update.preview" },
      ].map((bad) => accepts(harnessInstallPreviewResultEffectSchema, bad)),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it("confirms with the previewed digest and proof, and returns both receipts", () => {
    const parameters = {
      commandId: "command_install_codex",
      executor: "codex-cli",
      inputDigest: digest,
      proof,
    };
    expect(
      accepts(harnessInstallConfirmParametersEffectSchema, parameters),
    ).toBe(true);
    expect(
      accepts(harnessInstallConfirmParametersEffectSchema, {
        ...parameters,
        proof: "short",
      }),
    ).toBe(false);
    const result = {
      actorId: "actor_local_user",
      approval: receipt("integration.apply.codex"),
      commandId: "command_install_codex",
      delivery: "new",
      executor: "codex-cli",
      inputDigest: digest,
      installed: {
        binary: "/home/example/.local/bin/codex",
        version: "0.160.0",
      },
      method: "harness.install.confirm",
      receipt: receipt("harness.install.confirm"),
    };
    expect(accepts(harnessInstallConfirmResultEffectSchema, result)).toBe(true);
    expect(
      accepts(harnessInstallConfirmResultEffectSchema, {
        ...result,
        approval: undefined,
      }),
    ).toBe(false);
  });

  it("routes each of the four methods with its own parameters", () => {
    const preview = {
      commandId: "command_install_codex",
      executor: "claude-code",
    };
    expect(
      ["harness.install.preview", "harness.update.preview"].map((method) =>
        accepts(harnessInstallRequestEffectSchema, {
          method,
          parameters: preview,
        }),
      ),
    ).toEqual([true, true]);
    expect(
      accepts(harnessInstallRequestEffectSchema, {
        method: "harness.install.confirm",
        parameters: preview,
      }),
    ).toBe(false);
  });
});
