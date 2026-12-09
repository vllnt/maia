import { describe, expect, it } from "vitest";

import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  isProjectLinkFolderPath,
  MAX_PROJECT_LINKS,
  projectLinkChangeSchema,
  projectLinkRecordSchema,
  projectLinksChangeConfirmParametersSchema,
  projectLinksChangeConfirmResultSchema,
  projectLinksChangePreviewParametersSchema,
  projectLinksChangePreviewResultSchema,
  projectLinksListParametersSchema,
  projectLinksListResultSchema,
  projectLinkTargetSchema,
} from "./index.js";

const at = "2026-12-01T00:00:00.000Z";
const later = "2026-12-01T00:00:30.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const linkId = `link_${"a".repeat(32)}`;
const scope = {
  containerId: "container_main",
  projectId: "project_0123456789abcdef",
} as const;
const repo = {
  host: "github.com",
  kind: "repo",
  repository: "example-org/app",
} as const;
const folder = {
  kind: "folder",
  label: "Design assets",
  path: "/srv/work/design",
} as const;
const record = {
  ...scope,
  actorId: "actor_local_user",
  createdAt: at,
  linkId,
  revision: "1",
  schemaVersion: "maia.project-link/v1",
  state: "active",
  target: folder,
  updatedAt: at,
} as const;
const removed = {
  ...record,
  revision: "2",
  state: "removed",
  updatedAt: later,
} as const;
const unlink = { expectedRevision: "1", kind: "unlink", linkId } as const;
const commandId = "command_link_01";
const receiptFor = (value: typeof record | typeof removed) => ({
  actorId: record.actorId,
  aggregateRevision: value.revision,
  commandId,
  createdAt: value.updatedAt,
  eventCursor: "7",
  method: "project.links.change.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: linkId, type: "project_link" },
  updatedAt: value.updatedAt,
});
const confirmed = (
  kind: "link" | "unlink",
  link: typeof record | typeof removed,
) => ({
  actorId: record.actorId,
  commandId,
  delivery: "new",
  inputDigest: digest,
  kind,
  link,
  method: "project.links.change.confirm",
  receipt: receiptFor(link),
});
const preview = {
  ...scope,
  actorId: record.actorId,
  change: unlink,
  commandId,
  current: record,
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "project.links.change.preview",
  proof,
} as const;

describe("Project links contract", () => {
  it("registers strict operations that only a person changes", () => {
    const cases = [
      [
        "project.links.list",
        projectLinksListParametersSchema,
        scope,
        projectLinksListResultSchema,
        { ...scope, items: [record], method: "project.links.list" },
      ],
      [
        "project.links.change.preview",
        projectLinksChangePreviewParametersSchema,
        { ...scope, change: unlink, commandId },
        projectLinksChangePreviewResultSchema,
        preview,
      ],
      [
        "project.links.change.confirm",
        projectLinksChangeConfirmParametersSchema,
        { ...scope, change: unlink, commandId, inputDigest: digest, proof },
        projectLinksChangeConfirmResultSchema,
        confirmed("unlink", removed),
      ],
    ] as const;
    cases.forEach(([method, input, parameters, output, result]) => {
      expect(input.parse(parameters)).toEqual(parameters);
      expect(output.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(input.safeParse({ ...parameters, actorId: "x" }).success).toBe(
        false,
      );
    });
    expect(agentExposureOf("project.links.change.confirm").access).toBe(
      "human-only",
    );
  });

  it("takes a code host repository, nested groups included, or a folder in normal form", () => {
    [
      repo,
      { ...repo, host: "git.example.com:8443", repository: "group/sub/app" },
      folder,
      { kind: "folder", path: "/srv/notes" },
    ].forEach((value) => {
      expect(projectLinkTargetSchema.parse(value)).toEqual(value);
    });
  });

  it("refuses relative, root and unnormalized folders, and malformed hosts or repositories", () => {
    [
      { ...folder, path: "srv/work" },
      { ...folder, path: "/" },
      { ...folder, path: "/srv/work/" },
      { ...folder, path: "/srv//work" },
      { ...folder, path: "/srv/./work" },
      { ...folder, path: "/srv/../etc" },
      { ...folder, path: "/srv/a\nb" },
      { ...folder, path: `/${"a".repeat(4096)}` },
      { ...folder, label: "" },
      { ...repo, host: "GitHub.com" },
      { ...repo, host: "https://github.com" },
      { ...repo, repository: "app" },
      { ...repo, repository: "org/../app" },
      { ...repo, repository: "/org/app" },
      { ...repo, token: "x" },
      { kind: "url", url: "https://example.com" },
    ].forEach((value) => {
      expect(projectLinkTargetSchema.safeParse(value).success).toBe(false);
    });
    expect(isProjectLinkFolderPath("/srv/work")).toBe(true);
    expect(isProjectLinkFolderPath("/srv/work/..")).toBe(false);
  });

  it("refuses malformed Project and Workspace IDs and an unscoped list", () => {
    [
      { ...scope, projectId: "repo_1" },
      { ...scope, projectId: "project_" },
      { ...scope, projectId: "project_*" },
      { ...scope, containerId: "workspace_1" },
      { projectId: scope.projectId },
      { containerId: scope.containerId },
    ].forEach((value) => {
      expect(projectLinksListParametersSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });

  it("names one link per change and bounds the list to the Project it names", () => {
    expect(
      projectLinkChangeSchema.safeParse({ kind: "link", target: repo }).success,
    ).toBe(true);
    [
      { kind: "unlink", linkId },
      { expectedRevision: "0", kind: "unlink", linkId },
      { expectedRevision: "1", kind: "unlink", linkId: "all" },
      { kind: "move", linkId },
    ].forEach((value) => {
      expect(projectLinkChangeSchema.safeParse(value).success).toBe(false);
    });
    [
      Array.from({ length: MAX_PROJECT_LINKS + 1 }, () => record),
      [removed],
      [{ ...record, projectId: "project_other" }],
      [{ ...record, containerId: "container_other" }],
    ].forEach((items) => {
      expect(
        projectLinksListResultSchema.safeParse({
          ...scope,
          items,
          method: "project.links.list",
        }).success,
      ).toBe(false);
    });
  });

  it("binds a preview to the link at its revision and a confirmation to its receipt", () => {
    [
      { ...preview, current: removed },
      { ...preview, current: { ...record, revision: "2" } },
      { ...preview, current: { ...record, projectId: "project_other" } },
      { ...preview, expiresAt: at },
      { ...preview, change: { kind: "link", target: repo } },
    ].forEach((value) => {
      expect(
        projectLinksChangePreviewResultSchema.safeParse(value).success,
      ).toBe(false);
    });
    expect(
      projectLinksChangeConfirmResultSchema.safeParse(confirmed("link", record))
        .success,
    ).toBe(true);
    expect(
      projectLinksChangeConfirmResultSchema.safeParse(
        confirmed("link", removed),
      ).success,
    ).toBe(false);
    expect(
      projectLinksChangeConfirmResultSchema.safeParse({
        ...confirmed("unlink", removed),
        receipt: {
          ...receiptFor(removed),
          target: { id: "link_x", type: "project_link" },
        },
      }).success,
    ).toBe(false);
    expect(
      projectLinkRecordSchema.safeParse({ ...record, state: "x" }).success,
    ).toBe(false);
  });
});
