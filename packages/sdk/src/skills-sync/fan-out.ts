import type {
  SkillsSyncConfirmResult,
  SkillsSyncPreviewResult,
  SkillsSyncShowResult,
} from "@maiaos/protocol";

/** Why a Node did not answer: the failure of its call, with the Node it came from. */
export type SkillsSyncNodeFailure<TError> = {
  readonly error: TError;
  readonly node: string;
  readonly outcome: "failed";
};

/** One Node's pin and how each of its skills stands against it. */
export type SkillsSyncNodeShown<TError> =
  | SkillsSyncNodeFailure<TError>
  | {
      readonly node: string;
      readonly outcome: "shown";
      readonly shown: SkillsSyncShowResult;
    };

/**
 * One Node's preview. `ready` has no local edit in the way. `conflict` lists
 * local edits the set would overwrite. `standing` and `tampered` come from the
 * Node's own read taken first: a tampered pin reads as drift and the Node
 * builds nothing on it.
 */
export type SkillsSyncNodePreview<TError> =
  | SkillsSyncNodeFailure<TError>
  | {
      readonly node: string;
      readonly outcome: "conflict" | "ready";
      readonly preview: SkillsSyncPreviewResult;
      readonly standing: SkillsSyncShowResult["state"];
      readonly tampered: boolean;
    };

/** Every named Node's preview, in the order of the request. */
export type SkillsSyncFanOutPreview<TError> = {
  readonly nodes: readonly SkillsSyncNodePreview<TError>[];
  /** Every Node is `ready`. A confirmation sends nothing until this holds. */
  readonly ready: boolean;
};

/**
 * What a confirmation did on one Node. `held` means the Node got no request:
 * `conflict` (its own local edit), `fleet_held` (another named Node could not
 * take the set) or `preview_failed` (it gave no proof, for the `error` it
 * carries).
 */
export type SkillsSyncNodeConfirm<TError> =
  | SkillsSyncNodeFailure<TError>
  | {
      readonly error: TError;
      readonly node: string;
      readonly outcome: "held";
      readonly reason: "preview_failed";
    }
  | {
      readonly node: string;
      readonly outcome: "applied";
      readonly receipt: SkillsSyncConfirmResult;
    }
  | {
      readonly node: string;
      readonly outcome: "held";
      readonly reason: "conflict" | "fleet_held";
    };

/** Each named Node's confirmation, one receipt per applied Node. */
export type SkillsSyncFanOutConfirm<TError> = {
  /** Every named Node applied the change. */
  readonly applied: boolean;
  readonly nodes: readonly SkillsSyncNodeConfirm<TError>[];
};

/** The Nodes one fan-out may name: the set travels to each of them in its own request. */
export const MAX_SKILLS_SYNC_NODES = 16;
