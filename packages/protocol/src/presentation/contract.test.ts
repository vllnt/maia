import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog/index.js";
import {
  presentationCatalogParametersSchema,
  presentationCatalogResultSchema,
  presentationDirectoryParametersSchema,
  presentationDirectoryResultSchema,
  presentationSpecSchema,
} from "./contract.js";

const parameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 1,
  page: { limit: 10 },
  viewId: "view_directory",
};
const container = {
  createdAt: "2026-09-20T00:00:00.000Z",
  id: "container_one",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: "2026-09-20T00:00:00.000Z",
};
const reference = {
  children: [],
  props: { containerId: container.id, revision: container.revision },
  type: "WorkspaceReference",
};
const root = {
  children: ["workspace_0"],
  props: {},
  type: "WorkspaceDirectory",
};
const specWith = (leaf: unknown) => ({
  elements: { directory: root, ...Object.fromEntries([["workspace_0", leaf]]) },
  root: "directory",
});
const result = {
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 1,
  method: "presentation.workspace-directory.show",
  nodeInstanceId: "node_instance_one",
  releaseQualified: false,
  resources: { items: [container], method: "container.list" },
  spec: specWith(reference),
  viewId: parameters.viewId,
};

describe("operator-local presentation contract", () => {
  it("admits exact static catalog, empty and populated directory snapshots", () => {
    expect(presentationCatalogParametersSchema.parse({})).toEqual({});
    expect(
      presentationCatalogResultSchema.safeParse({
        actions: [],
        authority: "operator-local",
        catalogDigest: PRESENTATION_CATALOG_DIGEST,
        catalogVersion: PRESENTATION_CATALOG_VERSION,
        components: [
          "WorkspaceDirectory",
          "WorkspaceReference",
          "ProjectList",
          "ProjectReference",
          "SessionList",
          "SessionReference",
        ],
        method: "presentation.catalog.show",
        releaseQualified: false,
      }).success,
    ).toBe(true);
    expect(presentationDirectoryParametersSchema.parse(parameters)).toEqual(
      parameters,
    );
    expect(presentationDirectoryResultSchema.parse(result)).toEqual(result);
    expect(
      presentationDirectoryResultSchema.safeParse({
        ...result,
        resources: { items: [], method: "container.list" },
        spec: {
          elements: { directory: { ...root, children: [] } },
          root: "directory",
        },
      }).success,
    ).toBe(true);
  });
  it("binds the digest to the exact static catalog manifest", () => {
    const manifest = {
      actions: [],
      authority: "operator-local",
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      components: [
        "WorkspaceDirectory",
        "WorkspaceReference",
        "ProjectList",
        "ProjectReference",
        "SessionList",
        "SessionReference",
      ],
      method: "presentation.catalog.show",
      releaseQualified: false,
    };
    const digest = `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`;
    expect(digest).toBe(PRESENTATION_CATALOG_DIGEST);
    expect(
      presentationCatalogResultSchema.safeParse({
        ...manifest,
        catalogDigest: digest,
      }).success,
    ).toBe(true);
    expect(
      presentationCatalogResultSchema.safeParse({
        ...manifest,
        catalogDigest: "sha256:" + "0".repeat(64),
      }).success,
    ).toBe(false);
  });
  it("rejects unknown catalogs, unbounded pages and caller authority", () => {
    [
      { ...parameters, catalogDigest: undefined },
      { ...parameters, catalogDigest: "sha256:" + "0".repeat(64) },
      { ...parameters, catalogVersion: "unknown" },
      { ...parameters, catalogVersion: "maia.presentation.portfolio/v1" },
      { ...parameters, actorId: "actor_fake" },
      { ...parameters, generation: -1 },
      { ...parameters, generation: 2_147_483_648 },
      { ...parameters, page: { limit: 101 } },
      { ...parameters, page: { limit: 1, proof: "secret" } },
    ].forEach((value) => {
      expect(
        presentationDirectoryParametersSchema.safeParse(value).success,
      ).toBe(false);
    });
    expect(
      presentationCatalogParametersSchema.safeParse({ anything: true }).success,
    ).toBe(false);
  });
  it("rejects extra capabilities at every element boundary", () => {
    [
      { on: {} },
      { visible: true },
      { repeat: {} },
      { type: "Unknown" },
      { props: { ...reference.props, name: "Forged" } },
      { props: { ...reference.props, url: "https://example.com" } },
      { props: { ...reference.props, method: "node.shutdown" } },
      { props: { ...reference.props, proof: "secret" } },
      { props: { ...reference.props, containerId: { $state: "target" } } },
    ].forEach((extra) => {
      expect(
        presentationSpecSchema.safeParse(specWith({ ...reference, ...extra }))
          .success,
      ).toBe(false);
    });
  });
  it("rejects missing, orphan, cyclic, duplicate and foreign references", () => {
    [
      { directory: root },
      { ...specWith(reference).elements, orphan: reference },
      {
        ...specWith(reference).elements,
        directory: { ...root, children: ["directory"] },
      },
      {
        ...specWith(reference).elements,
        directory: { ...root, children: ["workspace_0", "workspace_0"] },
      },
    ].forEach((elements) => {
      expect(
        presentationSpecSchema.safeParse({ elements, root: "directory" })
          .success,
      ).toBe(false);
    });
    [
      { containerId: "container_foreign", revision: "1" },
      { containerId: container.id, revision: "2" },
    ].forEach((props) => {
      expect(
        presentationDirectoryResultSchema.safeParse({
          ...result,
          spec: specWith({ ...reference, props }),
        }).success,
      ).toBe(false);
    });
  });
  it("rejects oversize graphs and forged result authority", () => {
    const children = Array.from(
      { length: 101 },
      (_, index) => `workspace_${String(index)}`,
    );
    expect(
      presentationSpecSchema.safeParse({
        elements: {
          directory: { ...root, children },
          ...Object.fromEntries(children.map((child) => [child, reference])),
        },
        root: "directory",
      }).success,
    ).toBe(false);
    [
      { catalogDigest: "sha256:" + "0".repeat(64) },
      { catalogDigest: undefined },
      { userId: "user_fake" },
      { authority: "user" },
      { releaseQualified: true },
      { policyRevision: "1" },
      { homeSessionId: "session_fake" },
    ].forEach((extra) => {
      expect(
        presentationDirectoryResultSchema.safeParse({ ...result, ...extra })
          .success,
      ).toBe(false);
    });
  });
});
