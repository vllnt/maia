import type { VendorExecutorId } from "@maiaos/protocol";
import type { Effect } from "effect";

export type SkillsHarness = VendorExecutorId;

export type SkillsReason =
  "failed" | "invalid_output" | "output_too_large" | "timeout" | "unsupported";

/** A folder that holds an installed Skill, as the pinned CLI lists it. */
export type SkillFolder = {
  readonly harness: SkillsHarness;
  /** `~/...`, relative to the user's real home. */
  readonly path: string;
};

/**
 * The helper refused the read because Maia's protected data lies below a
 * shared sticky folder; `folder` names it when the helper did.
 */
export type SharedAncestorRefusal = {
  readonly folder?: string;
  readonly reason: "read_denial_shared_ancestor";
  readonly status: "unavailable";
};

export type SkillsReading =
  | SharedAncestorRefusal
  | { readonly folders: readonly SkillFolder[]; readonly status: "ok" }
  | { readonly reason: SkillsReason; readonly status: "unavailable" };

export type SkillsListService = {
  /** Never fails. Reads the user's Skills with the CLI bundled in the Node. */
  readonly list: () => Effect.Effect<SkillsReading>;
};

export type Output =
  | { readonly reason: SkillsReason }
  | { readonly refusal: SharedAncestorRefusal }
  | { readonly stdout: string };

export const unavailable = (reason: SkillsReason): SkillsReading => ({
  reason,
  status: "unavailable",
});
