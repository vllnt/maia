import { describe, expect, it } from "vitest";

import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog.js";
import {
  presentationProjectListParametersEffectSchema,
  presentationProjectListResultEffectSchema,
} from "./project-list-effect-schema.js";

const input = makeEffectRuntimeSchema(
  presentationProjectListParametersEffectSchema,
);
const output = makeEffectRuntimeSchema(
  presentationProjectListResultEffectSchema,
);
const binding = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 1,
  viewId: "view_projects",
};
const container = {
  createdAt: "2026-09-20T00:00:00.000Z",
  id: "container_one",
  name: "Personal",
  revision: "2",
  schemaVersion: "maia.container/v1",
  updatedAt: "2026-09-20T00:00:00.000Z",
};
const project = { id: "project_one", name: "Notes", revision: "3" };
const root = {
  children: ["project_0"],
  props: { containerId: container.id, revision: container.revision },
  type: "ProjectList",
};
const reference = {
  children: [],
  props: { projectId: project.id, revision: project.revision },
  type: "ProjectReference",
};
const result = {
  ...binding,
  authority: "operator-local",
  membershipCursor: "cursor_used",
  method: "presentation.project-list.show",
  nodeInstanceId: "node_one",
  releaseQualified: false,
  resources: {
    container,
    method: "container.show",
    nextCursor: "cursor_next",
    projects: [project],
  },
  spec: {
    elements: { ["project_0"]: reference, projects: root },
    root: "projects",
  },
};

describe("bounded authored Project-list contract", () => {
  it("retains exact parent, revisions and distinct used and next cursors", () => {
    expect(
      input.parse({
        ...binding,
        page: {
          afterCursor: "cursor_used",
          containerId: container.id,
          limit: 20,
        },
      }),
    ).toEqual({
      ...binding,
      page: {
        afterCursor: "cursor_used",
        containerId: container.id,
        limit: 20,
      },
    });
    expect(output.parse(result)).toEqual(result);
    expect(
      output.safeParse({
        ...result,
        resources: { container, method: "container.show", projects: [] },
        spec: {
          elements: { projects: { ...root, children: [] } },
          root: "projects",
        },
      }).success,
    ).toBe(true);
  });
  it("rejects caller authority, unknown catalog, malformed parent and page overflow", () => {
    const parameters = {
      ...binding,
      page: { containerId: container.id, limit: 20 },
    };
    [
      { actorId: "actor_fake" },
      { catalogDigest: "sha256:" + "0".repeat(64) },
      { generation: -1 },
      { page: { containerId: "project_one", limit: 20 } },
      { page: { containerId: container.id, limit: 101 } },
      { page: { containerId: container.id, limit: 20, proof: "secret" } },
    ].forEach((extra) => {
      expect(input.safeParse({ ...parameters, ...extra }).success).toBe(false);
    });
  });
  it("rejects foreign parents, wrong revisions, reordered references and graph authority", () => {
    [
      {
        ["project_0"]: reference,
        projects: {
          ...root,
          props: { ...root.props, containerId: "container_foreign" },
        },
      },
      {
        ["project_0"]: reference,
        projects: { ...root, props: { ...root.props, revision: "1" } },
      },
      {
        ["project_0"]: {
          ...reference,
          props: { ...reference.props, revision: "4" },
        },
        projects: root,
      },
      {
        ["project_0"]: {
          ...reference,
          props: { ...reference.props, projectId: "project_foreign" },
        },
        projects: root,
      },
      {
        ["project_1"]: reference,
        projects: { ...root, children: ["project_1"] },
      },
      {
        ["project_0"]: { ...reference, on: { press: "workspace.select" } },
        projects: root,
      },
      { ["project_0"]: { ...reference, visible: true }, projects: root },
      { orphan: reference, ["project_0"]: reference, projects: root },
      { projects: { ...root, children: ["projects"] } },
    ].forEach((elements) => {
      expect(
        output.safeParse({ ...result, spec: { elements, root: "projects" } })
          .success,
      ).toBe(false);
    });
  });
});
