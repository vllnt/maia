import { describe, expect, it } from "vitest";

import { SAMPLE_DIRECTORY } from "../../testing/directory";
import { rosterOf, SAMPLE_VIEWER_ID } from "../../testing/roster";
import { PREVIEW_DATA } from "../../testing/workspace";
import type { MentionTarget, Viewer } from "../model";
import { viewerOf } from "../model";

import { mentionCatalogOf } from "./catalog";
import {
  applyMention,
  mentionMatches,
  mentionQueryOf,
  triggerOf,
} from "./search";

const LABS = "maia-labs";
const WORKSPACES = ["personal", LABS, "client-work"].map((id) => rosterOf(id));
const alex = viewerOf(SAMPLE_VIEWER_ID, WORKSPACES);
const noor = viewerOf("person-noor", WORKSPACES);

const catalog = mentionCatalogOf({
  data: PREVIEW_DATA,
  directory: SAMPLE_DIRECTORY,
  roster: rosterOf(LABS),
  tasks: [
    { id: "g-launch", title: "Ship the tablet release" },
    { id: "g-payroll", projectId: "payroll", title: "Close the payroll year" },
    { id: "g-sync", projectId: "pantry", title: "Fix the sync conflict" },
  ],
  workspaceId: LABS,
});

const idsOf = (
  query: string,
  viewer: Viewer,
  options: {
    readonly projectId?: string;
    readonly trigger?: "#" | "@" | "~";
  } = {},
) =>
  mentionMatches(query, catalog, { perKind: 50, viewer, ...options }).flatMap(
    ({ targets }) => targets.map(({ id }) => id),
  );

const sessionsIn = (projectId: string) =>
  mentionMatches("", catalog, {
    perKind: 50,
    projectId,
    trigger: "#",
    viewer: alex,
  })
    .find(({ kind }) => kind === "session")
    ?.targets.map(({ projectIds }) => projectIds[0]);

describe("mentionQueryOf", () => {
  it("finds the trigger and query before the caret", () => {
    expect(mentionQueryOf("ask @sa", 7)).toEqual({
      end: 7,
      query: "sa",
      start: 4,
      trigger: "@",
    });
    expect(mentionQueryOf("#", 1)?.trigger).toBe("#");
    expect(mentionQueryOf("(~pan", 5)?.query).toBe("pan");
  });

  it("ignores a trigger inside a word and a caret after a space", () => {
    expect(mentionQueryOf("mail@host", 9)).toBeUndefined();
    expect(mentionQueryOf("@sam okafor", 11)).toBeUndefined();
    expect(mentionQueryOf("plain text", 5)).toBeUndefined();
  });
});

describe("applyMention", () => {
  it("replaces the typed mention with its trigger, label, exact id and a space, so the agent gets the id (B9)", () => {
    const query = mentionQueryOf("ask #fix now", 8);
    const target = catalog.find(({ id }) => id === "g-sync");
    expect(query).toBeDefined();
    expect(target).toBeDefined();
    if (query === undefined || target === undefined) return;
    expect(applyMention("ask #fix now", query, target)).toEqual({
      caret: 36,
      text: "ask #Fix the sync conflict (g-sync)  now",
    });
  });

  it("leaves a person's mention as their name alone", () => {
    const query = mentionQueryOf("ask @sa", 7);
    const person = catalog.find(({ kind }) => kind === "person");
    expect(query).toBeDefined();
    expect(person).toBeDefined();
    if (query === undefined || person === undefined) return;
    expect(applyMention("ask @sa", query, person).text).toBe(
      `ask @${person.label} `,
    );
  });
});

describe("mentionMatches", () => {
  it("groups a plain @ by kind, people first and Workspaces last", () => {
    const kinds = mentionMatches("", catalog, { viewer: alex }).map(
      ({ kind }) => kind,
    );
    expect(kinds).toEqual([
      "person",
      "agent",
      "team",
      "session",
      "task",
      "project",
      "workspace",
    ]);
  });

  it("narrows # to Sessions and tasks and ~ to Projects and Workspaces", () => {
    const kindsOf = (trigger: "#" | "~") =>
      new Set(
        mentionMatches("", catalog, { trigger, viewer: alex }).map(
          ({ kind }) => kind,
        ),
      );
    expect(kindsOf("#")).toEqual(new Set(["session", "task"]));
    expect(kindsOf("~")).toEqual(new Set(["project", "workspace"]));
  });

  it("never shows a hidden Project, its Sessions or its tasks", () => {
    const visible = idsOf("", alex);
    expect(visible).not.toContain("payroll");
    expect(visible).not.toContain("payroll-november");
    expect(visible).not.toContain("payroll-bonus");
    expect(visible).not.toContain("g-payroll");
    expect(idsOf("payroll", alex)).toEqual([]);
    expect(idsOf("", noor)).toEqual(
      expect.arrayContaining(["payroll", "payroll-november", "g-payroll"]),
    );
  });

  it("ranks the current Project's items first, then recent ones", () => {
    expect(sessionsIn("harbor")?.slice(0, 6)).toEqual(
      Array.from({ length: 6 }).fill("harbor"),
    );
    expect(sessionsIn("pantry")?.[0]).toBe("pantry");
  });

  it("puts people here now before those away or offline", () => {
    const people = idsOf("", alex).filter((id) => id.startsWith("person-"));
    expect(people.slice(0, 2).toSorted()).toEqual([
      "person-noor",
      "person-sam",
    ]);
    expect(people).not.toContain(SAMPLE_VIEWER_ID);
  });

  it("caps each kind at perKind", () => {
    const groups = mentionMatches("", catalog, { perKind: 2, viewer: alex });
    expect(groups.every(({ targets }) => targets.length <= 2)).toBe(true);
  });
});

describe("triggerOf", () => {
  it("types each kind with its prefix", () => {
    const kinds: readonly MentionTarget["kind"][] = [
      "person",
      "agent",
      "team",
      "session",
      "task",
      "project",
      "workspace",
    ];
    expect(kinds.map(triggerOf).join("")).toBe("@@@##~~");
  });
});
