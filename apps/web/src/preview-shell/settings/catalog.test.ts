import { describe, expect, it } from "vitest";

import {
  DEFAULT_SECTION,
  entryOf,
  frameOf,
  MOVED_IDS,
  movedOf,
  SCREENS,
  SECTION_GROUPS,
  SECTION_IDS,
  sectionHref,
  sectionOf,
  SECTIONS,
  SETTINGS_HREF,
} from "./catalog";

describe("the Settings sections", () => {
  it("lists every id once, in the order the page shows them", () => {
    expect(SECTIONS.map(({ id }) => id)).toEqual([...SECTION_IDS]);
    expect(new Set(SECTION_IDS).size).toBe(SECTION_IDS.length);
    expect(SECTION_IDS[0]).toBe("account");
  });

  it("splits the list into the person's sections, the Workspace's, its code's and the Node's, each id once", () => {
    expect(SECTION_GROUPS.map(({ title }) => title)).toEqual([
      "Personal",
      "Workspace",
      "Code",
      "Node and capacity",
    ]);
    expect(
      SECTION_GROUPS.flatMap(({ sections }) => sections.map(({ id }) => id)),
    ).toEqual([...SECTION_IDS]);
    expect(SECTION_GROUPS[0]?.sections.map(({ id }) => id)).toEqual([
      "account",
      "appearance",
      "shortcuts",
      "notifications",
    ]);
  });

  it("holds the 13 sections the purpose review kept, each with live data", () => {
    expect(SECTION_IDS).toEqual([
      "account",
      "appearance",
      "shortcuts",
      "notifications",
      "workspace",
      "usage",
      "skills",
      "instructions",
      "secrets",
      "source-control",
      "clis",
      "machines",
      "node",
    ]);
  });

  it("leads every old section's address to the section or screen that took its capability", () => {
    expect(movedOf("sign-in")).toEqual({ section: "account" });
    expect(movedOf("inbox")).toEqual({ section: "notifications" });
    expect(movedOf("providers")).toEqual({ section: "clis" });
    expect(movedOf("executors")).toEqual({ section: "clis" });
    expect(movedOf("rules")).toEqual({ section: "instructions" });
    expect(movedOf("webhooks")).toEqual({ section: "node" });
    expect(movedOf("updates")).toEqual({ section: "node" });
    expect(movedOf("about")).toEqual({ section: "node" });
    expect(movedOf("projects")).toEqual({ section: "workspace" });
    expect(movedOf("integrations")).toEqual({ section: "source-control" });
    expect(movedOf("agents")).toEqual({ screen: "agents" });
    expect(movedOf("routines")).toEqual({ screen: "routines" });
    expect(movedOf("goals")).toEqual({ screen: "goals" });
    // Every old address still opens somewhere.
    expect(new Set([...SECTION_IDS, ...MOVED_IDS]).size).toBe(31);
    expect(MOVED_IDS.filter((id) => sectionOf(id) !== undefined)).toEqual([]);
    expect(movedOf("account")).toBeUndefined();
    expect(movedOf("toString")).toBeUndefined();
    expect(movedOf()).toBeUndefined();
  });

  it("gives each section a title and a description", () => {
    expect(
      SECTIONS.every(
        ({ description, title }) =>
          title.trim() !== "" && description.trim() !== "",
      ),
    ).toBe(true);
  });

  it("finds the entry of an id without a lookup that can fail", () => {
    expect(entryOf("clis")).toEqual({
      description:
        "The CLIs Sessions run on, the accounts they are signed in with, and how much of each is used.",
      group: "node",
      id: "clis",
      title: "CLIs and accounts",
    });
    expect(SECTION_IDS.map((id) => entryOf(id).id)).toEqual([...SECTION_IDS]);
  });

  it("opens the wide layout on a section that exists", () => {
    expect(sectionOf(DEFAULT_SECTION)?.id).toBe("account");
  });

  it("addresses a section under the Settings address", () => {
    expect(sectionHref("account")).toBe("/preview/settings/account");
    expect(sectionHref("shortcuts").startsWith(`${SETTINGS_HREF}/`)).toBe(true);
  });

  it("finds a section by its address segment and nothing else", () => {
    expect(sectionOf("node")?.title).toBe("Node");
    expect(sectionOf("nodes")).toBeUndefined();
    expect(sectionOf()).toBeUndefined();
    expect(sectionOf("")).toBeUndefined();
  });

  it("reads the layout state from the segment under it", () => {
    expect(frameOf()).toEqual({ inSection: false });
    expect(frameOf("node")).toEqual({ active: "node", inSection: true });
    expect(frameOf("nodes")).toEqual({ inSection: true });
  });

  it("names the screens outside a Workspace that Settings links to", () => {
    expect(SCREENS.updates).toEqual({ href: "/updates" });
    expect(SCREENS.onboarding).toEqual({ href: "/preview/onboarding" });
  });
});
