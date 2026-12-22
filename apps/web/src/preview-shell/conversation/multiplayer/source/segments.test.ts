import { describe, expect, it } from "vitest";

import type { MentionTarget } from "../../../mentions";

import { segmentsOf } from "./segments";

const target = (
  kind: MentionTarget["kind"],
  id: string,
  label: string,
): MentionTarget => ({
  href: `/${id}`,
  id,
  kind,
  label,
  projectIds: [],
  scope: { workspaceId: "labs" },
});

const SAM = target("person", "sam", "Sam Okafor");
const SAMUEL = target("person", "samuel", "Samuel");
const SAM_SHORT = target("person", "sam-short", "Sam");
const PANTRY = target("project", "pantry", "Pantry");
const SYNC = target("session", "sync", "Fix the sync retry");
const CANDIDATES = [SAM, SAMUEL, SAM_SHORT, PANTRY, SYNC];

const shape = (text: string) =>
  segmentsOf(text, CANDIDATES).map((segment) =>
    segment.kind === "text" ? segment.text : segment.target.id,
  );

describe("segmentsOf", () => {
  it("keeps text without a mention as one run", () => {
    expect(shape("Nothing to see")).toEqual(["Nothing to see"]);
    expect(shape("")).toEqual([]);
  });

  it("turns a trigger and a label with spaces into a mention", () => {
    expect(shape("Ask @Sam Okafor to look")).toEqual([
      "Ask ",
      "sam",
      " to look",
    ]);
  });

  it("matches the trigger of the kind: # Sessions, ~ Projects, @ people", () => {
    expect(shape("#Fix the sync retry then ~Pantry")).toEqual([
      "sync",
      " then ",
      "pantry",
    ]);
    expect(shape("@Pantry")).toEqual(["@Pantry"]);
    expect(shape("~Sam")).toEqual(["~Sam"]);
  });

  it("prefers the longest label", () => {
    expect(shape("@Sam Okafor")).toEqual(["sam"]);
    expect(shape("@Samuel")).toEqual(["samuel"]);
  });

  it("does not match a label that stops inside a longer word", () => {
    expect(shape("@Samson")).toEqual(["@Samson"]);
  });

  it("ends a mention at punctuation", () => {
    expect(shape("(@Sam), @Sam. @Sam!")).toEqual([
      "(",
      "sam-short",
      "), ",
      "sam-short",
      ". ",
      "sam-short",
      "!",
    ]);
  });

  it("needs the trigger at a word start, so an address stays text", () => {
    expect(shape("mail a@Sam or a#Pantry")).toEqual(["mail a@Sam or a#Pantry"]);
  });

  it("numbers each segment by where it starts, for stable keys", () => {
    const at = segmentsOf("Hi @Sam Okafor!", CANDIDATES).map(
      (segment) => segment.at,
    );
    expect(at).toEqual([0, 3, 14]);
  });

  it("names the exact Session by its bracketed id when two share a title, and folds the id into the chip (B9)", () => {
    const twin = target("session", "sync-2", "Fix the sync retry");
    const both = [...CANDIDATES, twin];
    const parts = (text: string) =>
      segmentsOf(text, both).map((segment) =>
        segment.kind === "text" ? segment.text : segment.target.id,
      );
    expect(parts("See #Fix the sync retry (sync-2) now")).toEqual([
      "See ",
      "sync-2",
      " now",
    ]);
    expect(parts("See #Fix the sync retry (sync) now")).toEqual([
      "See ",
      "sync",
      " now",
    ]);
    expect(parts("See #Fix the sync retry (gone) now")).toEqual([
      "See ",
      "sync",
      " (gone) now",
    ]);
  });
});
