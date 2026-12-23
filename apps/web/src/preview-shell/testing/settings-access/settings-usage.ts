import type { UsageData, UsageRow } from "../../settings/workspace-usage";

import { MEMBERS, PROJECTS } from "./settings-access";

type Figures = Pick<UsageRow, "credits" | "sessions" | "tokens">;
type Dated = Figures & Pick<UsageRow, "lastActiveAt">;

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** Splits a whole into whole parts that follow the weights and add up to the whole. */
const apportion = (
  total: number,
  weights: readonly number[],
): readonly number[] => {
  const exact = weights.map((weight) => (total * weight) / sum(weights));
  const floors = exact.map((value) => Math.floor(value));
  const bumped = new Set(
    exact
      .map((value, index) => ({ index, rest: value - Math.floor(value) }))
      .toSorted((left, right) => right.rest - left.rest)
      .slice(0, total - sum(floors))
      .map(({ index }) => index),
  );
  return floors.map((floor, index) => (bumped.has(index) ? floor + 1 : floor));
};

/** A working week from Tuesday: busy on weekdays, quiet on the weekend. */
const WEEK: readonly number[] = [10, 12, 11, 12, 6, 2, 3];

const dayWeights = (offset: number): readonly number[] =>
  Array.from(
    { length: 30 },
    (_, day) => (WEEK[day % 7] ?? 1) * (20 + day) + offset * (day % 4),
  );

const TOTAL_CREDITS = 2300;
const TOTAL_SESSIONS = 340;

const member = (id: string, figures: Figures): UsageRow => {
  const found = MEMBERS.find(({ principal }) => principal.id === id);
  return {
    ...figures,
    id,
    lastActiveAt: found?.lastActiveAt ?? "",
    name: found?.principal.name ?? id,
    ...(found === undefined ? {} : { principal: found.principal }),
  };
};

const project = (id: string, figures: Dated): UsageRow => ({
  ...figures,
  id,
  name: PROJECTS.find((entry) => entry.id === id)?.name ?? id,
});

const model = (name: string, figures: Dated): UsageRow => ({
  ...figures,
  id: name.toLowerCase().replaceAll(" ", "-"),
  name,
});

export const USAGE: UsageData = {
  daily: {
    credits: apportion(TOTAL_CREDITS, dayWeights(0)),
    sessions: apportion(TOTAL_SESSIONS, dayWeights(3)),
  },
  limit: { credits: 2000, resetsAt: "2026-12-01T00:00:00Z", warnAt: 0.8 },
  rows: {
    agent: [
      member("agent-assistant", { credits: 260, sessions: 34, tokens: 4800 }),
      member("agent-release", { credits: 120, sessions: 16, tokens: 2000 }),
      member("agent-store-text", { credits: 70, sessions: 12, tokens: 1200 }),
      member("agent-budget", { credits: 60, sessions: 8, tokens: 1100 }),
      member("agent-triage", { credits: 50, sessions: 10, tokens: 900 }),
    ],
    model: [
      model("Model A", {
        credits: 1250,
        lastActiveAt: "2026-11-25T21:58:00Z",
        sessions: 170,
        tokens: 17_000,
      }),
      model("Model B", {
        credits: 620,
        lastActiveAt: "2026-11-25T21:57:00Z",
        sessions: 100,
        tokens: 14_500,
      }),
      model("Model C", {
        credits: 330,
        lastActiveAt: "2026-11-25T19:20:00Z",
        sessions: 50,
        tokens: 7000,
      }),
      model("Model D", {
        credits: 100,
        lastActiveAt: "2026-11-23T11:05:00Z",
        sessions: 20,
        tokens: 2500,
      }),
    ],
    person: [
      member("person-alex", { credits: 520, sessions: 70, tokens: 9100 }),
      member("person-noor", { credits: 410, sessions: 62, tokens: 7400 }),
      member("person-sam", { credits: 380, sessions: 58, tokens: 6900 }),
      member("person-lea", { credits: 260, sessions: 40, tokens: 4600 }),
      member("person-jun", { credits: 130, sessions: 22, tokens: 2300 }),
      member("person-ines", { credits: 40, sessions: 8, tokens: 700 }),
    ],
    project: [
      project("pantry", {
        credits: 900,
        lastActiveAt: "2026-11-25T21:55:00Z",
        sessions: 130,
        tokens: 15_800,
      }),
      project("harbor", {
        credits: 640,
        lastActiveAt: "2026-11-25T21:58:00Z",
        sessions: 100,
        tokens: 11_700,
      }),
      project("ledger", {
        credits: 480,
        lastActiveAt: "2026-11-25T20:12:00Z",
        sessions: 70,
        tokens: 8900,
      }),
      project("sample-app", {
        credits: 280,
        lastActiveAt: "2026-11-25T21:41:00Z",
        sessions: 40,
        tokens: 4600,
      }),
    ],
  },
};
