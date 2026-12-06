import type { RecordedNode, UpdaterRecord } from "./records";

/** Every state a record can show as, strongest first. */
export const DISPLAY_KINDS = [
  "unknown",
  "repair",
  "installing",
  "rollback-requested",
  "held",
  "failed",
  "watching",
  "paused",
  "idle",
] as const;

export type DisplayKind = (typeof DISPLAY_KINDS)[number];

/** What the State section shows: a tone for the dot, the state in words, and what the Node said about it. */
export type DisplayState = {
  /** The Node's own text, or a plain sentence that says what the state means. */
  readonly detail?: string;
  readonly kind: DisplayKind;
  readonly label: string;
  /** A pause that sits under a stronger state keeps its place here, so the page never drops it. */
  readonly pauseNote?: string;
  readonly tone: "danger" | "neutral" | "success" | "warning";
};

type Pending = Omit<DisplayState, "pauseNote">;

const IDLE: Pending = {
  detail: "No install, watch, repair or rollback is open for this Node.",
  kind: "idle",
  label: "Idle",
  tone: "neutral",
};

/** The checks of a recorded Node, strongest first: each answers a state, or nothing. */
const RULES: readonly ((node: RecordedNode) => Pending | undefined)[] = [
  ({ repair }) =>
    repair === undefined
      ? undefined
      : {
          detail: repair,
          kind: "repair",
          label: "Repair open",
          tone: "danger",
        },
  ({ installing }) =>
    installing === undefined
      ? undefined
      : {
          detail: "An install is under way.",
          kind: "installing",
          label: `Installing ${installing}`,
          tone: "warning",
        },
  ({ rollbackRequested }) =>
    rollbackRequested === true
      ? {
          detail: "A confirmed rollback waits for the next update run.",
          kind: "rollback-requested",
          label: "Rollback requested",
          tone: "warning",
        }
      : undefined,
  ({ failed, heldReason }) =>
    failed === undefined || heldReason === undefined
      ? undefined
      : {
          detail: heldReason,
          kind: "held",
          label: `Held ${failed}`,
          tone: "warning",
        },
  ({ failed }) =>
    failed === undefined
      ? undefined
      : {
          detail:
            "A rollback took this version out. The updater never installs it again.",
          kind: "failed",
          label: `Failed ${failed}`,
          tone: "danger",
        },
  ({ watching }) =>
    watching === undefined
      ? undefined
      : {
          detail:
            "The updater counts the Node's crashes on this version and rolls the Node back when it crash-loops.",
          kind: "watching",
          label: `Watching ${watching}`,
          tone: "neutral",
        },
];

/** The state a recorded Node holds before a pause weighs in. */
const pending = (node: RecordedNode): Pending =>
  RULES.map((rule) => rule(node)).find((found) => found !== undefined) ?? IDLE;

const pauseSentence = ({ pauseReason }: RecordedNode): string =>
  pauseReason === undefined
    ? "Updates are paused."
    : `Updates are paused: ${pauseReason}`;

/**
 * The one state a record shows as. A record can carry a mix of facts at once; the
 * page names the one a person must know first: no record, an open repair
 * (it holds every update), an install under way, a rollback that waits for
 * the next run, a version a rollback took out, an update the updater watches,
 * then a pause, and last a Node with nothing pending. A pause under a
 * stronger state travels as `pauseNote`.
 */
export const displayState = (record: UpdaterRecord): DisplayState => {
  if (record.state === "unknown")
    return {
      detail: record.reason,
      kind: "unknown",
      label: "Unknown",
      tone: "warning",
    };
  const state = pending(record);
  if (!record.paused) return state;
  if (state.kind !== "idle")
    return { ...state, pauseNote: pauseSentence(record) };
  return {
    ...(record.pauseReason === undefined ? {} : { detail: record.pauseReason }),
    kind: "paused",
    label: "Paused",
    tone: "warning",
  };
};
