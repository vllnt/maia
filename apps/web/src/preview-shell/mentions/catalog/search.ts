/**
 * The mention index's pure search: parse the typed prefix at the caret,
 * drop what the viewer may not see, rank and group by kind.
 */

import { matchScore } from "../../people";
import type {
  MentionGroup,
  MentionKind,
  MentionTarget,
  MentionTrigger,
  Viewer,
} from "../model";
import { canSee } from "../model";

/** Every kind, in group order: people first, the Workspace last. */
export const MENTION_KINDS: readonly MentionKind[] = [
  "person",
  "agent",
  "team",
  "session",
  "task",
  "project",
  "workspace",
];

const WORK_KINDS: readonly MentionKind[] = ["session", "task"];
const PLACE_KINDS: readonly MentionKind[] = ["project", "workspace"];

/** The kinds a prefix searches: `#` Sessions and tasks, `~` Projects and Workspaces, `@` all. */
export const kindsOf = (trigger: MentionTrigger): readonly MentionKind[] => {
  if (trigger === "#") return WORK_KINDS;
  return trigger === "~" ? PLACE_KINDS : MENTION_KINDS;
};

const GROUP_LABEL: Readonly<Record<MentionKind, string>> = {
  agent: "Agents",
  person: "People",
  project: "Projects",
  session: "Sessions",
  task: "Tasks",
  team: "Teams",
  workspace: "Workspaces",
};

/** The prefix a person types for this kind. */
export const triggerOf = (kind: MentionKind): MentionTrigger => {
  if (WORK_KINDS.includes(kind)) return "#";
  return PLACE_KINDS.includes(kind) ? "~" : "@";
};

export type MentionQuery = {
  /** Where the trigger sits in the text. */
  readonly end: number;
  readonly query: string;
  readonly start: number;
  readonly trigger: MentionTrigger;
};

/** A trigger at the start or after a space or an opening bracket, then up to 40 characters with no space. */
const MENTION_AT_END = /(?:^|[\s([])([#@~])([^\s#@~]{0,40})$/u;

/**
 * The mention the person types at the caret, or `undefined` when the caret
 * sits outside a mention.
 */
export const mentionQueryOf = (
  text: string,
  caret: number,
): MentionQuery | undefined => {
  const match = MENTION_AT_END.exec(text.slice(0, caret));
  const trigger = (["#", "@", "~"] as const).find(
    (each) => each === match?.[1],
  );
  if (match === null || trigger === undefined) return undefined;
  const query = match[2] ?? "";
  return { end: caret, query, start: caret - query.length - 1, trigger };
};

/**
 * The words a chosen target leaves in the message: its trigger and label,
 * then, for a Maia record (`#` and `~`), its exact id in brackets. The agent
 * that reads the message gets the id, and a label two Sessions share still
 * names one of them.
 */
export const mentionTextOf = ({ id, kind, label }: MentionTarget): string => {
  const trigger = triggerOf(kind);
  return trigger === "@" ? `@${label}` : `${trigger}${label} (${id})`;
};

/** The text after choosing a target: the typed mention becomes the mention's words and a space. */
export const applyMention = (
  text: string,
  { end, start }: MentionQuery,
  target: MentionTarget,
) => {
  const inserted = `${mentionTextOf(target)} `;
  return {
    caret: start + inserted.length,
    text: `${text.slice(0, start)}${inserted}${text.slice(end)}`,
  };
};

export type MentionContext = {
  /** At most this number of results per kind; default 5. */
  readonly perKind?: number;
  /** The Project the person is in: its items rank first. */
  readonly projectId?: string;
  /** The typed prefix; absent searches every kind. */
  readonly trigger?: MentionTrigger;
  readonly viewer: Viewer;
};

type Ranked = {
  readonly score: number;
  readonly target: MentionTarget;
  readonly tier: number;
};

/** 0 the current Project's, 1 recent, 2 the rest. */
const tierOf = (target: MentionTarget, projectId?: string) => {
  if (projectId !== undefined && target.projectIds.includes(projectId))
    return 0;
  return target.recent === undefined ? 2 : 1;
};

const byRank = (left: Ranked, right: Ranked) =>
  left.tier - right.tier ||
  left.score - right.score ||
  (left.target.recent ?? Number.MAX_SAFE_INTEGER) -
    (right.target.recent ?? Number.MAX_SAFE_INTEGER) ||
  left.target.label.localeCompare(right.target.label);

/** The visible targets of the given kinds that match, best first. */
const rankedOf = (
  query: string,
  candidates: readonly MentionTarget[],
  { projectId, trigger = "@", viewer }: MentionContext,
) =>
  candidates
    .filter(
      ({ kind, scope }) =>
        kindsOf(trigger).includes(kind) && canSee(viewer, scope),
    )
    .flatMap((target): readonly Ranked[] => {
      const score = matchScore(query, target.label);
      return score === undefined
        ? []
        : [{ score, target, tier: tierOf(target, projectId) }];
    })
    .toSorted(byRank)
    .map(({ target }) => target);

/**
 * The mention results for a query, grouped by kind in `MENTION_KINDS` order.
 * A target the viewer may not see never appears. Within a kind: the current
 * Project's items first, then recent ones, then the rest; then the better
 * name match, the more recent, the name.
 */
export const mentionMatches = (
  query: string,
  candidates: readonly MentionTarget[],
  context: MentionContext,
): readonly MentionGroup[] => {
  const ranked = rankedOf(query, candidates, context);
  return kindsOf(context.trigger ?? "@")
    .map((kind) => ({
      kind,
      label: GROUP_LABEL[kind],
      targets: ranked
        .filter((target) => target.kind === kind)
        .slice(0, context.perKind ?? 5),
    }))
    .filter(({ targets }) => targets.length > 0);
};
