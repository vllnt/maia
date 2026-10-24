import { MAX_ATTENTION_ITEMS } from "@maiaos/client-core/cockpit";

import type { Draw, Span } from "./draw.js";
import {
  ALARM,
  attentionStyle,
  type Row,
  type TreeInput,
  type TreeNode,
  WARNING,
} from "./tree-model.js";

/** Columns for the profile name, a Node label and a Node reason. */
const LIMIT = { label: 12, profile: 16, reason: 16 } as const;

const isDown = ({ health }: TreeNode): boolean =>
  health === "connecting" || health === "unreachable";

/** Why a Node needs naming, or "" when fresh: its failure while down, else stale and partial. */
const reasonOf = (node: TreeNode): string => {
  if (node.health === "connecting") return node.health;
  if (node.health === "unreachable") return node.lastFailure ?? node.health;
  return [
    node.health === "stale" || node.stale ? "stale" : "",
    node.partial ? "partial" : "",
  ]
    .filter((reason) => reason !== "")
    .join(",");
};

/** `label:reason` for each Node that is down, stale or partial, down Nodes first. */
const namesOf = (nodes: readonly TreeNode[], draw: Draw): readonly string[] =>
  nodes
    .filter((node) => reasonOf(node) !== "")
    .toSorted((left, right) => Number(isDown(right)) - Number(isDown(left)))
    .map(
      (node) =>
        `${draw.clip(node.hostLabel, LIMIT.label)}:${draw.clip(reasonOf(node), LIMIT.reason)}`,
    );

/** The names that fit `room` columns, each after a space, then `+N` for the rest. */
const listed = (names: readonly string[], room: number, draw: Draw): string => {
  const [first, ...rest] = names;
  if (first === undefined) return "";
  const used = 1 + draw.width(first);
  const reserve = rest.length > 0 ? ` +${String(rest.length)}`.length : 0;
  return used + reserve > room
    ? ` +${String(names.length)}`
    : ` ${first}${listed(rest, room - used, draw)}`;
};

/** ALM, WRN and RUN; a `+` marks a count that may be low. */
const countSpans = (
  { nodes, state }: TreeInput,
  running: number,
): readonly Span[] => {
  const low =
    state.partial ||
    state.stale ||
    state.index.coverage === "truncated" ||
    nodes.some(({ health }) => health !== "ready");
  const lost = low || state.attention.length >= MAX_ATTENTION_ITEMS;
  const styled = (style: string) =>
    state.attention.filter(({ reason }) => attentionStyle(reason) === style)
      .length;
  return (
    [
      ["ALM", styled(ALARM), ALARM, lost],
      ["WRN", styled(WARNING), WARNING, lost],
      ["RUN", running, undefined, low],
    ] as const
  ).map(([label, total, style, plus]) => [
    `  ${label} ${String(total)}${plus ? "+" : ""}`,
    total > 0 ? style : undefined,
  ]);
};

/** Row 1: profile, counts, `NODE up/total` and the Nodes that need a name. */
export const statusBar = (
  input: TreeInput,
  rows: readonly Row[],
  draw: Draw,
): readonly Span[] => {
  const { nodes, profile } = input;
  const running = rows.filter(
    ({ children, code }) => children.length === 0 && code === "RUN",
  ).length;
  const up = nodes.filter(({ health }) => health === "ready").length;
  const head: readonly Span[] = [
    [draw.clip(profile, LIMIT.profile)],
    ...countSpans(input, running),
    [`  NODE ${String(up)}/${String(nodes.length)}`],
  ];
  const room = draw.columns - draw.width(head.map(([text]) => text).join(""));
  return [...head, [listed(namesOf(nodes, draw), room, draw)]];
};
