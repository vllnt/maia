import { describe, expect, it } from "vitest";

import { canSee } from "../../../mentions";
import { SAMPLE_DIRECTORY } from "../../../testing/directory";
import { PREVIEW_DATA } from "../../../testing/workspace";

import { mentionSourceOf, presenceOf } from "./source";

const { workspaceId, ...WITHOUT_WORKSPACE } = PREVIEW_DATA;

const labelsOf = (
  source: NonNullable<ReturnType<typeof mentionSourceOf>>,
  seen: boolean,
) =>
  source.candidates
    .filter(({ scope }) => canSee(source.viewer, scope) === seen)
    .map(({ label }) => label);

describe("mentionSourceOf", () => {
  it("is absent when the data names no Workspace", () => {
    expect(workspaceId).toBe("maia-labs");
    expect(mentionSourceOf(WITHOUT_WORKSPACE)).toBeUndefined();
  });

  it("looks through the viewer's eyes", () => {
    const source = mentionSourceOf(PREVIEW_DATA, undefined, SAMPLE_DIRECTORY);
    expect(source?.viewer.principalId).toBe("person-alex");
  });

  it("offers people, Projects and Sessions as candidates", () => {
    const source = mentionSourceOf(PREVIEW_DATA, undefined, SAMPLE_DIRECTORY);
    const seen = source === undefined ? [] : labelsOf(source, true);
    expect(seen).toContain("Sam Okafor");
    expect(seen).toContain("Pantry");
  });

  it("keeps the private Project out of what the viewer may see, yet names it", () => {
    const source = mentionSourceOf(PREVIEW_DATA, undefined, SAMPLE_DIRECTORY);
    if (source === undefined) throw new Error("the sample names a Workspace");
    expect(labelsOf(source, true)).not.toContain("Payroll");
    expect(labelsOf(source, false)).toContain("Payroll");
  });

  it("adds the Projects' managers to the faces", () => {
    const ids = (
      mentionSourceOf(PREVIEW_DATA, undefined, SAMPLE_DIRECTORY)?.principals ??
      []
    ).map(({ id }) => id);
    expect(ids).toContain("person-sam");
    expect(ids).toContain("manager-pantry");
  });

  it("carries the Project the person is in", () => {
    expect(
      mentionSourceOf(PREVIEW_DATA, "pantry", SAMPLE_DIRECTORY)?.projectId,
    ).toBe("pantry");
    expect(
      mentionSourceOf(PREVIEW_DATA, undefined, SAMPLE_DIRECTORY)?.projectId,
    ).toBeUndefined();
  });
});

describe("presenceOf", () => {
  it("is absent when the data names no Workspace", () => {
    expect(presenceOf(WITHOUT_WORKSPACE)).toBeUndefined();
  });

  it("lists who is here in the Workspace", () => {
    expect(presenceOf(PREVIEW_DATA)?.length).toBeGreaterThan(0);
  });
});
