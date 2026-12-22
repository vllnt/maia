import type { ProjectInstructions } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  projectInstructionsDeliveryFor,
  projectInstructionsLaunchFor,
} from "./delivery.js";

const record = (revision: string, text: string): ProjectInstructions => ({
  digest: `sha256:${"a".repeat(64)}`,
  projectId: "project_01",
  revision,
  text,
  updatedAt: "2026-11-23T10:00:00.000Z",
});

describe("projectInstructionsDeliveryFor", () => {
  it("sends nothing for a Project that never had instructions", () => {
    expect(projectInstructionsDeliveryFor()).toBeUndefined();
    expect(projectInstructionsDeliveryFor(undefined, "1")).toBeUndefined();
  });

  it("leads with the instructions until their revision is delivered", () => {
    expect(
      projectInstructionsDeliveryFor(record("1", "Run the tests.\nBe brief.")),
    ).toEqual({
      block:
        '<maia-project-instructions project="project_01" revision="1">\nRun the tests.\nBe brief.\n</maia-project-instructions>',
      revision: "1",
    });
    expect(
      projectInstructionsDeliveryFor(record("1", "Run the tests."), "1"),
    ).toBeUndefined();
  });

  it("sends the new revision after a change", () => {
    expect(
      projectInstructionsDeliveryFor(record("3", "Run the linter."), "1"),
    ).toEqual({
      block:
        '<maia-project-instructions project="project_01" revision="3">\nRun the linter.\n</maia-project-instructions>',
      revision: "3",
    });
  });

  it("sends one cleared block for cleared instructions and then nothing", () => {
    expect(projectInstructionsDeliveryFor(record("2", ""), "1")).toEqual({
      block:
        '<maia-project-instructions project="project_01" revision="2" cleared="true"></maia-project-instructions>',
      revision: "2",
    });
    expect(
      projectInstructionsDeliveryFor(record("2", ""), "2"),
    ).toBeUndefined();
  });
});

describe("projectInstructionsLaunchFor", () => {
  it("carries nothing for a Project that never had instructions", () => {
    expect(projectInstructionsLaunchFor()).toBeUndefined();
  });

  it("carries the labelled text and the revision it stands for", () => {
    expect(projectInstructionsLaunchFor(record("2", "Run the tests."))).toEqual(
      {
        block:
          '<maia-project-instructions project="project_01" revision="2">\nRun the tests.\n</maia-project-instructions>',
        revision: "2",
      },
    );
  });

  it("carries the revision alone for cleared instructions, so the launch has no text and the first turn repeats nothing", () => {
    expect(projectInstructionsLaunchFor(record("3", ""))).toEqual({
      revision: "3",
    });
  });

  it("labels the text the way a turn does", () => {
    const stored = record("4", "Be brief.");
    expect(projectInstructionsLaunchFor(stored)?.block).toBe(
      projectInstructionsDeliveryFor(stored)?.block,
    );
  });
});
