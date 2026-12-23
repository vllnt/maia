import type { StatusTone } from "@maiaos/client-core/status-tone";
import type { MaiaFeatureOperationMethod } from "@maiaos/protocol/feature-registry";

/**
 * The levels Skills and instructions live at, broad to specific: a later
 * level wins over an earlier one (design §2, "built-in → user → Workspace →
 * Project → Agent").
 */
export type Level = "agent" | "project" | "user" | "workspace";

export type LevelEntry = {
  readonly id: Level;
  readonly label: string;
  /** The tab's word below `sm`. */
  readonly short: string;
};

/** Every level, in precedence order: the first is the broadest. */
export const LEVELS: readonly LevelEntry[] = [
  { id: "user", label: "You", short: "You" },
  { id: "workspace", label: "Workspace", short: "Wksp" },
  { id: "project", label: "Project", short: "Proj" },
  { id: "agent", label: "Agent", short: "Agent" },
];

/** What the Node lacks for a part of a screen, in a person's words (`gaps.ts` names the ask beside each). */
export type Missing = {
  /** Registry operations the part would call; `pnpm surface:map` reads them, the screen does not show them. */
  readonly ops?: readonly MaiaFeatureOperationMethod[];
  /** Operations the part needs that the registry does not have yet. */
  readonly proposed?: readonly string[];
  /** What the part would show. */
  readonly text: string;
};

/**
 * A Skill's state as the list shows it. `current`, `modified`, `added` and
 * `missing` come from the Node's pin; `shadowed` means two levels hold the
 * same name with different content, and the more specific one wins.
 */
export type SkillStatus =
  "added" | "current" | "missing" | "modified" | "shadowed";

export type SkillRow = {
  readonly digest?: string;
  /** The level whose copy wins. */
  readonly level: Level;
  readonly name: string;
  /** The broader levels whose copy the winner hides. */
  readonly shadows: readonly Level[];
  readonly status: SkillStatus;
};

/** The Workspace set's pin on this Node, as `skills.sync.show` reports it. */
export type PinView =
  | {
      readonly commit: string;
      readonly digest: string;
      readonly kind: "pinned";
      /** The pin a rollback restores; absent before a second apply. */
      readonly previousDigest?: string;
      readonly rows: readonly SkillRow[];
      readonly state: "drift" | "in_sync";
      /** The recorded pin no longer matches its own digests. */
      readonly tampered: boolean;
    }
  | { readonly kind: "unpinned"; readonly rows: readonly SkillRow[] };

export type Badge = { readonly text: string; readonly tone: StatusTone };

/** A CLI the Node found on this machine: one column of the sync matrix. */
export type ExecutorColumn = {
  readonly id: string;
  readonly label: string;
};

/** One cell of the sync matrix: the Node's answer, or not read yet. */
export type SyncCell =
  | { readonly badge: Badge; readonly kind: "known" }
  | { readonly kind: "unknown" };

export type SyncRow = {
  readonly cells: readonly SyncCell[];
  readonly name: string;
  /** The state of the set on this Node, which every CLI column reads from. */
  readonly set: Badge;
};

/** The sync matrix: one machine's CLIs as columns, the Workspace set's Skills as rows. */
export type SyncMatrix = {
  readonly columns: readonly ExecutorColumn[];
  readonly machine: string;
  readonly rows: readonly SyncRow[];
};

/** One level's instructions, as the precedence view shows them. */
export type LayerState =
  | {
      readonly bytes: number;
      readonly digest: string;
      readonly kind: "text";
      readonly revision: string;
      readonly text: string;
    }
  | { readonly kind: "empty" }
  | { readonly kind: "missing"; readonly missing: Missing };

export type Layer = {
  readonly level: Level;
  readonly state: LayerState;
};

/** The levels in the order a Session receives them, with the size the Node allows the bundle. */
export type InstructionStack = {
  readonly capBytes: number;
  /** The level holding the most text, named when the bundle is over the cap. */
  readonly largest?: Level;
  readonly layers: readonly Layer[];
  readonly over: boolean;
  readonly totalBytes: number;
};

/** What a person confirms: the Node's preview in words, and what blocks the confirmation, if anything. */
export type Review = {
  /** A conflict the Node would refuse the confirmation over; the dialog's confirm stays off. */
  readonly blocked?: string;
  readonly confirm: string;
  readonly description: string;
  readonly title: string;
};

/**
 * Where a preview → confirm → receipt change stands: the person asks, the
 * Node previews, the person confirms in a dialog that repeats the preview,
 * and the Node answers with a receipt or refuses.
 */
export type FlowState =
  | {
      /** The Node's own words, folded under `text` when the page says it plainer. */
      readonly detail?: string;
      readonly step: "failed";
      readonly text: string;
    }
  | { readonly review: Review; readonly step: "review" }
  | { readonly step: "confirming" }
  | { readonly step: "done"; readonly text: string }
  | { readonly step: "idle" }
  | { readonly step: "previewing" };

export type FlowControls = {
  readonly onAsk: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly state: FlowState;
};
