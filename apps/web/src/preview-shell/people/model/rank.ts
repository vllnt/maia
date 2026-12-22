/**
 * Pure ordering and filtering of principals: the picker, the Here now strip
 * and the mention index share these, so every list ranks the same way.
 */

import type { Presence, Principal, PrincipalKind } from "./model";

const fold = (text: string) =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase().trim();

/**
 * How well a query matches a name, lower is better: 0 the name starts with
 * it, 1 a word starts with it, 2 the initials start with it, 3 it appears
 * inside; `undefined` when it does not match. An empty query matches all at 0.
 */
export const matchScore = (query: string, name: string): number | undefined => {
  const wanted = fold(query);
  if (wanted === "") return 0;
  const text = fold(name);
  if (text.startsWith(wanted)) return 0;
  const words = text.split(/[\s\-_/.·]+/u).filter((word) => word !== "");
  if (words.some((word) => word.startsWith(wanted))) return 1;
  if (
    words
      .map((word) => word.charAt(0))
      .join("")
      .startsWith(wanted)
  )
    return 2;
  return text.includes(wanted) ? 3 : undefined;
};

const PRESENCE_RANK: Readonly<Record<Presence, number>> = {
  away: 1,
  here: 0,
  offline: 2,
};

/** People, then Agents, then Teams: the picker's groups and the strip's order. */
export const KIND_ORDER: readonly PrincipalKind[] = ["person", "agent", "team"];

/** Here now first, then away, then offline; then people before Agents before Teams; then by name. */
export const byPresence = (left: Principal, right: Principal) =>
  PRESENCE_RANK[left.presence] - PRESENCE_RANK[right.presence] ||
  KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) ||
  left.name.localeCompare(right.name);

/**
 * The principals that match a query, best match first, then by presence.
 * A principal matches on its name or its title.
 */
export const principalMatches = (
  query: string,
  principals: readonly Principal[],
): readonly Principal[] =>
  principals
    .flatMap((principal) => {
      const byName = matchScore(query, principal.name);
      const byTitle = matchScore(query, principal.title ?? "");
      const score =
        byName ??
        (byTitle === undefined || query.trim() === ""
          ? undefined
          : byTitle + 4);
      return score === undefined ? [] : [{ principal, score }];
    })
    .toSorted(
      (left, right) =>
        left.score - right.score || byPresence(left.principal, right.principal),
    )
    .map(({ principal }) => principal);

/** A principal list cut into the picker's groups, each in its given order; empty groups dropped. */
export const groupByKind = (principals: readonly Principal[]) =>
  KIND_ORDER.map((kind) => ({
    kind,
    principals: principals.filter((principal) => principal.kind === kind),
  })).filter((group) => group.principals.length > 0);

/** Whether a principal counts as here now: a person who is here, or an Agent working or waiting. */
export const isHereNow = (principal: Principal) =>
  principal.kind === "agent"
    ? principal.agentState === "working" || principal.agentState === "needs-you"
    : principal.kind === "person" && principal.presence === "here";

export type HereNow = {
  /** Everyone here now, people first: the hover list. */
  readonly all: readonly Principal[];
  /** The number of faces the stack leaves out ("+N"). */
  readonly extra: number;
  /** The faces the stack shows. */
  readonly faces: readonly Principal[];
  readonly people: number;
  /** The Agents working now: each gets a running spinner. */
  readonly working: readonly Principal[];
};

/** Who is here now among `principals`, with at most `max` faces in the stack. */
export const hereNowOf = (
  principals: readonly Principal[],
  max = 4,
): HereNow => {
  const all = principals.filter(isHereNow).toSorted(byPresence);
  const faces = all.slice(0, max);
  return {
    all,
    extra: all.length - faces.length,
    faces,
    people: all.filter(({ kind }) => kind === "person").length,
    working: all.filter(({ agentState }) => agentState === "working"),
  };
};

const count = (value: number, one: string, many: string) =>
  `${String(value)} ${value === 1 ? one : many}`;

/** The strip's accessible name: "3 people and 2 Agents here". */
export const hereNowLabelOf = ({ all, people }: HereNow) => {
  const agents = all.length - people;
  if (all.length === 0) return "Just you here";
  if (agents === 0) return `${count(people, "person", "people")} here`;
  if (people === 0) return `${count(agents, "Agent", "Agents")} here`;
  return `${count(people, "person", "people")} and ${count(agents, "Agent", "Agents")} here`;
};
