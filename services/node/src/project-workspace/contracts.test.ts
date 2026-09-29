import { describe, expect, it } from "vitest";

import {
  isContainerRequest,
  parseContainerRequest,
} from "./container-contract.js";
import {
  isProjectMetadataRequest,
  parseProjectMetadataRequest,
} from "./project-metadata-contract.js";

const containerList = {
  method: "container.list",
  parameters: { limit: 1 },
} as const;
const projectPreview = {
  method: "project.create.preview",
  parameters: {
    commandId: "command_project",
    containerId: "container_one",
    expectedContainerRevision: "1",
    name: "Project",
  },
} as const;
const projectList = {
  method: "project.list",
  parameters: { afterCursor: "0", limit: 1 },
};

describe("project-workspace request contracts", () => {
  it("classifies each request family exclusively", () => {
    expect(isContainerRequest(containerList)).toBe(true);
    expect(isContainerRequest(projectPreview)).toBe(false);
    expect(isProjectMetadataRequest(projectPreview)).toBe(true);
    expect(isProjectMetadataRequest(containerList)).toBe(false);
  });

  it("parses protocol-valid requests of the owned family", () => {
    expect(parseContainerRequest(containerList)).toMatchObject(containerList);
    expect(parseProjectMetadataRequest(projectPreview)).toMatchObject(
      projectPreview,
    );
  });

  it("rejects other request families before storage", () => {
    expect(() => parseContainerRequest(projectList)).toThrow(
      "Expected a container request.",
    );
    expect(() => parseProjectMetadataRequest(projectList)).toThrow(
      "Expected a Project metadata request.",
    );
    expect(() => parseProjectMetadataRequest(containerList)).toThrow(
      "Expected a Project metadata request.",
    );
  });

  it("rejects malformed payloads through the protocol schema", () => {
    expect(() =>
      parseContainerRequest({ method: "container.list", parameters: {} }),
    ).toThrow();
    expect(() =>
      parseProjectMetadataRequest({
        ...projectPreview,
        parameters: { ...projectPreview.parameters, authority: "admin" },
      }),
    ).toThrow();
  });
});
