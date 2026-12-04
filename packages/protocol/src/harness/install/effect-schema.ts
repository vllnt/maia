import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  connectionAbsolutePathEffectSchema as absolutePath,
  connectionDigestEffectSchema as digest,
  connectionExecutorEffectSchema as executor,
  connectionProofEffectSchema as proof,
  connectionVersionEffectSchema as version,
} from "../../connection/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as recordedAt,
} from "../../envelope/effect-schema.js";

/**
 * Why the Node cannot install or update the CLI now; the preview says so
 * instead of offering a confirmation.
 */
const blockedReasonEffectSchema = Schema.Literals([
  /** Install: the CLI is already on this machine. */
  "already-installed",
  /** Update: another installer owns the CLI; its own command updates it. */
  "installed-another-way",
  /** No stable release is at least 7 days old and newer than the installed one. */
  "no-eligible-version",
  /** Update: the CLI is not on this machine. */
  "not-installed",
  /** No per-user bin folder sits on the Node's PATH, so a Session could not find the CLI. */
  "not-on-node-path",
  /** The machine has no npm for the Node to install with. */
  "npm-missing",
]);

/** A printable ASCII command for the details view; never a credential. */
const commandEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 600),
  Schema.isPattern(/^[ -~]+$/u),
);

/** What a confirmation runs: one exact release into one per-user folder. */
const planEffectSchema = Schema.Struct({
  /** The command the Node runs, shown in the details view. */
  command: commandEffectSchema,
  /** The installed release an update replaces. */
  from: Schema.optional(version),
  /** The vendor's npm package. */
  package: Schema.String.check(
    Schema.isPattern(/^@?[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/u),
  ),
  /** The per-user folder npm installs into; its `bin` sits on the Node's PATH. */
  prefix: absolutePath,
  /** When the registry published the release; at least 7 days before the preview. */
  publishedAt: recordedAt,
  version,
});

const previewParameters = Schema.Struct({ commandId: id, executor });
const confirmParameters = Schema.Struct({
  commandId: id,
  executor,
  inputDigest: digest,
  proof,
});

const previewResultFor = <TMethod extends string>(method: TMethod) =>
  Schema.Union([
    Schema.Struct({
      actorId: id,
      commandId: id,
      executor,
      expiresAt: recordedAt,
      inputDigest: digest,
      issuedAt: recordedAt,
      method: Schema.Literal(method),
      plan: planEffectSchema,
      proof,
      state: Schema.Literal("ready"),
    }),
    Schema.Struct({
      actorId: id,
      commandId: id,
      executor,
      /** The vendor's own command, for the details view, when one applies. */
      hint: Schema.optional(commandEffectSchema),
      method: Schema.Literal(method),
      reason: blockedReasonEffectSchema,
      state: Schema.Literal("blocked"),
    }),
  ]);

const confirmResultFor = <TMethod extends string>(method: TMethod) =>
  Schema.Struct({
    actorId: id,
    /** The receipt of the approval of the installed binary. */
    approval: commandReceiptEffectSchema,
    commandId: id,
    delivery: Schema.Literals(["duplicate", "new"]),
    executor,
    inputDigest: digest,
    installed: Schema.Struct({ binary: absolutePath, version }),
    method: Schema.Literal(method),
    receipt: commandReceiptEffectSchema,
  });

export const harnessInstallPreviewParametersEffectSchema = previewParameters;
export const harnessInstallConfirmParametersEffectSchema = confirmParameters;
export const harnessUpdatePreviewParametersEffectSchema = previewParameters;
export const harnessUpdateConfirmParametersEffectSchema = confirmParameters;
export const harnessInstallPreviewResultEffectSchema = previewResultFor(
  "harness.install.preview",
);
export const harnessInstallConfirmResultEffectSchema = confirmResultFor(
  "harness.install.confirm",
);
export const harnessUpdatePreviewResultEffectSchema = previewResultFor(
  "harness.update.preview",
);
export const harnessUpdateConfirmResultEffectSchema = confirmResultFor(
  "harness.update.confirm",
);

export const harnessInstallRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("harness.install.preview"),
    parameters: previewParameters,
  }),
  Schema.Struct({
    method: Schema.Literal("harness.install.confirm"),
    parameters: confirmParameters,
  }),
  Schema.Struct({
    method: Schema.Literal("harness.update.preview"),
    parameters: previewParameters,
  }),
  Schema.Struct({
    method: Schema.Literal("harness.update.confirm"),
    parameters: confirmParameters,
  }),
]);

export const harnessInstallResultEffectSchema = Schema.Union([
  harnessInstallPreviewResultEffectSchema,
  harnessInstallConfirmResultEffectSchema,
  harnessUpdatePreviewResultEffectSchema,
  harnessUpdateConfirmResultEffectSchema,
]);
