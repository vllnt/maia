import {
  MAX_SKILLS_SYNC_NODES,
  type ProtocolError,
  protocolErrorSchema,
  type SkillsSyncNodePreview,
  type SkillsSyncPreviewParameters,
  skillsSyncPreviewResultSchema,
} from "@maiaos/sdk";
import * as Schema from "effect/Schema";

import { CliArgumentError, readNodeName } from "../command-line/input/index.js";

import type { SkillsSyncPreviewOutput } from "./output.js";

const errorShape = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  retryable: Schema.Boolean,
});

const pipedEntry = Schema.Struct({
  error: Schema.optional(errorShape),
  node: Schema.String,
  outcome: Schema.Literals(["conflict", "failed", "ready"]),
  preview: Schema.optional(Schema.Unknown),
  standing: Schema.optional(Schema.Literals(["drift", "in_sync", "unpinned"])),
  tampered: Schema.optional(Schema.Boolean),
});

/** What `--dry-run` printed, as `--confirm-stdin` takes it back. */
const pipedPreview = Schema.Struct({
  commandId: Schema.String,
  kind: Schema.Literals(["apply", "rollback"]),
  method: Schema.Literal("skills.sync.preview"),
  nodes: Schema.Array(pipedEntry).check(
    Schema.isBetweenLength(1, MAX_SKILLS_SYNC_NODES),
  ),
  ready: Schema.Boolean,
  workspace: Schema.String,
});

type PipedEntry = typeof pipedEntry.Type;

const invalidPreview = (): CliArgumentError =>
  new CliArgumentError(
    "The piped preview is invalid; pipe the output of 'maia --json skills sync … --dry-run'.",
  );

const entryOf = (entry: PipedEntry): SkillsSyncNodePreview<ProtocolError> => {
  readNodeName(entry.node);
  if (entry.outcome === "failed") {
    return {
      error: protocolErrorSchema.parse(entry.error),
      node: entry.node,
      outcome: "failed",
    };
  }
  if (entry.standing === undefined || entry.tampered === undefined)
    throw invalidPreview();
  return {
    node: entry.node,
    outcome: entry.outcome,
    preview: skillsSyncPreviewResultSchema.parse(entry.preview),
    standing: entry.standing,
    tampered: entry.tampered,
  };
};

/** The preview piped back, checked: its fields, each Node's proof and that no Node appears twice. */
export const readPipedPreview = (value: object): SkillsSyncPreviewOutput => {
  try {
    const piped = Schema.decodeUnknownSync(pipedPreview, {
      onExcessProperty: "error",
    })(value);
    const nodes = piped.nodes.map(entryOf);
    if (new Set(nodes.map(({ node }) => node)).size !== nodes.length)
      throw invalidPreview();
    return {
      ...piped,
      nodes,
      ready: nodes.every(({ outcome }) => outcome === "ready"),
    };
  } catch {
    throw invalidPreview();
  }
};

/** A piped preview answers this command: the kind, and for a set its digest, match what this run holds. */
export const requireSameChange = (
  piped: SkillsSyncPreviewOutput,
  parameters: SkillsSyncPreviewParameters,
): void => {
  const { change } = parameters;
  const mismatched = piped.nodes.some(
    (entry) =>
      entry.outcome !== "failed" &&
      (entry.preview.kind !== change.kind ||
        (change.kind === "apply" &&
          entry.preview.digest !== change.set.digest)),
  );
  if (mismatched || piped.kind !== change.kind)
    throw new CliArgumentError(
      "The piped preview is for another change; pipe the preview of this command.",
    );
};
