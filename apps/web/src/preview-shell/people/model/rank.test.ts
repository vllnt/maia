import { describe, expect, it } from "vitest";

import type { Principal } from "./model";
import {
  byPresence,
  groupByKind,
  hereNowLabelOf,
  hereNowOf,
  matchScore,
  principalMatches,
} from "./rank";

const person = (
  id: string,
  name: string,
  presence: Principal["presence"],
): Principal => ({
  id,
  initials: name.slice(0, 2),
  kind: "person",
  name,
  presence,
});

const agent = (
  id: string,
  name: string,
  agentState: Principal["agentState"],
): Principal => ({
  agentState,
  id,
  initials: name.charAt(0),
  kind: "agent",
  name,
  presence: agentState === "idle" ? "away" : "here",
});

const team = (id: string, name: string): Principal => ({
  id,
  initials: name.slice(0, 2),
  kind: "team",
  memberIds: [],
  name,
  presence: "here",
});

describe("matchScore", () => {
  it("ranks a name prefix, a word prefix, initials, then a substring", () => {
    expect(
      ["sam", "oka", "so", "kaf", "zed"].map((query) =>
        matchScore(query, "Sam Okafor"),
      ),
    ).toEqual([0, 1, 2, 3, undefined]);
  });

  it("ignores case and accents, and matches everything on an empty query", () => {
    expect(matchScore("LÉA", "Lea Martin")).toBe(0);
    expect(matchScore("", "Anyone")).toBe(0);
  });
});

describe("byPresence", () => {
  it("orders here now, away, offline, then people before Agents before Teams", () => {
    const list = [
      team("t", "Mobile"),
      person("c", "Cleo", "offline"),
      agent("a", "Builder", "working"),
      person("b", "Bo", "away"),
      person("a2", "Ann", "here"),
    ];
    expect(list.toSorted(byPresence).map(({ id }) => id)).toEqual([
      "a2",
      "a",
      "t",
      "b",
      "c",
    ]);
  });
});

describe("principalMatches", () => {
  const roster = [
    { ...person("lea", "Lea Martin", "away"), title: "Design" },
    { ...person("sam", "Sam Okafor", "here"), title: "Engineering" },
    agent("rel", "Release manager", "working"),
    { ...person("ines", "Ines Duarte", "offline"), title: "Finance" },
  ];

  it("puts the best match first and breaks ties by presence", () => {
    expect(principalMatches("ma", roster).map(({ id }) => id)).toEqual([
      "rel",
      "lea",
    ]);
  });

  it("matches a title only after every name match", () => {
    expect(principalMatches("fin", roster).map(({ id }) => id)).toEqual([
      "ines",
    ]);
  });

  it("returns everyone by presence on an empty query", () => {
    expect(principalMatches("", roster).map(({ id }) => id)).toEqual([
      "sam",
      "rel",
      "lea",
      "ines",
    ]);
  });
});

describe("groupByKind", () => {
  it("keeps People, Agents, Teams in that order and drops empty groups", () => {
    expect(
      groupByKind([team("t", "Ops"), person("p", "Pat", "here")]).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["person", "team"]);
  });
});

describe("hereNowOf", () => {
  const list = [
    person("a", "Ann", "here"),
    person("b", "Bo", "here"),
    person("c", "Cleo", "away"),
    agent("w", "Writer", "working"),
    agent("q", "Asker", "needs-you"),
    agent("i", "Idle one", "idle"),
    person("d", "Dee", "here"),
  ];

  it("counts people here and Agents working or waiting, people first", () => {
    const here = hereNowOf(list, 4);
    expect(here.faces.map(({ id }) => id)).toEqual(["a", "b", "d", "q"]);
    expect(here.extra).toBe(1);
    expect(here.working.map(({ id }) => id)).toEqual(["w"]);
    expect(hereNowLabelOf(here)).toBe("3 people and 2 Agents here");
  });

  it("names the empty and single cases", () => {
    expect(hereNowLabelOf(hereNowOf([]))).toBe("Just you here");
    expect(hereNowLabelOf(hereNowOf([person("a", "Ann", "here")]))).toBe(
      "1 person here",
    );
  });
});
